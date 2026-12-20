/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ROLE_IDS,
    SPECIALIST_ROLE_IDS,
    expandRoleChoices,
    roleForModuleId,
    validateEditorRole,
} from '../src/boxes-and-kitties/model-routing.js';
import { createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';

test('summary role defaults to Storyteller inheritance, keeps dedicated chain isolated, and fails over cleanly', async () => {
    assert.ok(ROLE_IDS.includes('summary'));
    assert.ok(SPECIALIST_ROLE_IDS.includes('summary'));
    assert.equal(roleForModuleId('summary'), 'summary');

    // 1. Default inherits Storyteller primary + Storyteller fallbacks.
    const inherited = expandRoleChoices('summary', {
        narrator: { kind: 'profile', profileId: 'story-main' },
        narratorFallbacks: [{ kind: 'profile', profileId: 'story-fb1' }],
        summary: { primary: { kind: 'story' }, fallbacks: [] },
    });
    assert.deepEqual(
        inherited.choices.map(c => c.profileId),
        ['story-main', 'story-fb1'],
    );

    // 2. Dedicated summary chain uses ONLY its own primary + fallback1 + fallback2 (no silent crossover to Storyteller).
    const valid = validateEditorRole({
        primary: { kind: 'profile', profileId: 'sum-main' },
        fallbacks: [
            { kind: 'profile', profileId: 'sum-fb1' },
            { kind: 'profile', profileId: 'sum-fb2' },
        ],
    });
    assert.equal(valid.ok, true);
    const dedicated = expandRoleChoices('summary', {
        narrator: { kind: 'profile', profileId: 'story-main' },
        narratorFallbacks: [{ kind: 'profile', profileId: 'story-fb1' }],
        summary: valid.value,
    });
    assert.deepEqual(
        dedicated.choices.map(c => c.profileId),
        ['sum-main', 'sum-fb1', 'sum-fb2'],
    );

    // 3. Automatic failover: primary throws -> fallback1 returns invalid -> fallback2 succeeds.
    const called = [];
    const routes = {
        summary: {
            offline: false,
            candidates: ['sum-main', 'sum-fb1', 'sum-fb2'].map((profileId, idx) => ({
                role: 'summary',
                choice: { kind: 'profile', profileId },
                profileId,
                label: profileId,
                binding: { kind: 'profile', profileId },
                limits: null,
                isFallback: idx > 0,
                unavailableReason: null,
            })),
        },
    };
    const notices = [];
    const jobContext = createStepContext({
        routes,
        onRouteNotice: notice => notices.push(notice),
    });
    const summaryModule = {
        id: 'summary',
        maxTokens: 512,
        buildMessages: () => ({ messages: [{ role: 'user', content: 'Summarise turns.' }], prefill: '' }),
        parse: text => text.trim(),
        validate: text => (text === 'OK SUMMARY' ? { ok: true, value: text } : { ok: false, errors: ['bad_format'] }),
        repairHint: () => 'Return OK SUMMARY only.',
        fallback: () => 'PREVIOUS SUMMARY',
    };
    const res = await runBkModelStep(jobContext, {
        module: summaryModule,
        ctx: {},
        namespace: 'bk:test:summary',
        generate: async req => {
            called.push(req.binding.profileId);
            if (req.binding.profileId === 'sum-main') throw new Error('HTTP 429 rate limit');
            if (req.binding.profileId === 'sum-fb1') return { text: 'BROKEN' };
            return { text: 'OK SUMMARY' };
        },
    });
    assert.equal(res.source, 'model');
    assert.equal(res.value, 'OK SUMMARY');
    assert.deepEqual(called, ['sum-main', 'sum-fb1', 'sum-fb1', 'sum-fb2']);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].usedFallback, true);
    assert.equal(notices[0].profileId, 'sum-fb2');

    // 4. Exhaustion preserves previous fallback summary without touching Storyteller.
    const exhaustedCalls = [];
    const exhausted = await runBkModelStep(createStepContext({ routes }), {
        module: summaryModule,
        ctx: {},
        namespace: 'bk:test:summary-fail',
        generate: async req => {
            exhaustedCalls.push(req.binding.profileId);
            throw new Error('down');
        },
    });
    assert.equal(exhausted.source, 'fallback');
    assert.equal(exhausted.value, 'PREVIOUS SUMMARY');
    assert.deepEqual(exhaustedCalls, ['sum-main', 'sum-fb1', 'sum-fb2']);
});
