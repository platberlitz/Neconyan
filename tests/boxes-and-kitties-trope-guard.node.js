import test from 'node:test';
import assert from 'node:assert/strict';

import {
    TROPE_GUARD_DEFAULTS,
    normaliseTropeGuardSettings,
    resolveTropeTags,
    tropeGuardAvoidanceBlock,
} from '../src/boxes-and-kitties/prompts/trope-guard.js';
import {
    applyTropeGuard,
    parseTropeGuardReport,
} from '../src/boxes-and-kitties/modules/trope-guard.js';
import { compilePrompt } from '../src/boxes-and-kitties/prompts/compiler.js';
import { RULES_PROMPT_VERSION } from '../src/boxes-and-kitties/prompts/rules-core.js';
import { createStepContext } from '../src/boxes-and-kitties/run-step.js';
import { TROPE_GUARD_PRESETS } from '../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';

function fakeStepHarness(replies) {
    const calls = [];
    const steps = [];
    let index = 0;
    const jobContext = createStepContext({
        limits: { context: 65536, maxTokens: 4096 },
        onStep: event => steps.push(event),
    });
    const generate = async (req) => {
        calls.push(req);
        const next = replies[Math.min(index, replies.length - 1)];
        index += 1;
        if (typeof next === 'function') return next(req);
        return { text: next, usage: { input: 80, output: 60 } };
    };
    return { jobContext, generate, calls, steps };
}

function sampleContext(overrides = {}) {
    return {
        tierId: 'normal',
        outcome: 'fail',
        bad: true,
        writeForPlayer: false,
        prose: { directorStyle: 'standard', styleBudget: 'compact', groundedRules: 'off' },
        tropeGuard: {
            enabled: true,
            tropes: ['Characters repeating each other', 'Instant forgiveness for {{user}}'],
            mode: 'prevent-and-check',
            autoRewrite: false,
            showCard: true,
        },
        persona: { name: 'Pip', pronoun: 'they' },
        sheet: { name: 'Pip', health: { now: 10, max: 10 }, secondWinds: 1 },
        world: {
            title: 'The Lantern Below',
            cast: [
                { id: 'npc-gareth', name: 'Gareth', role: 'watchman', alive: true, present: true },
            ],
        },
        speakers: {
            'npc-gareth': { id: 'npc-gareth', name: 'Gareth', role: 'watchman', alive: true, present: true },
        },
        names: { 'npc-gareth': 'Gareth' },
        ruling: {
            kind: 'check',
            outcome: 'fail',
            skill: 'stealth',
            effects: [{ type: 'hp', delta: -2 }],
        },
        ...overrides,
    };
}

test('shares Neconyan exact 14 TROPE_GUARD_PRESETS and normalises settings', () => {
    assert.equal(TROPE_GUARD_PRESETS.length, 14);
    assert.equal(TROPE_GUARD_DEFAULTS.enabled, false);
    assert.equal(TROPE_GUARD_DEFAULTS.autoRewrite, false);
    assert.equal(TROPE_GUARD_DEFAULTS.mode, 'prevent-and-check');
    const norm = normaliseTropeGuardSettings({
        enabled: true,
        tropes: '  Sudden amnesia \n\n Instant forgiveness for {{user}} \n sudden amnesia ',
        mode: 'prevent',
        autoRewrite: true,
        showCard: false,
    });
    assert.deepEqual(norm.tropes, ['Sudden amnesia', 'Instant forgiveness for {{user}}']);
    assert.equal(norm.mode, 'prevent');
    assert.equal(norm.autoRewrite, true);
    assert.equal(norm.showCard, false);
});

test('tropeGuardAvoidanceBlock expands {{user}} and injects Layer L5e below immutable L0', () => {
    const tg = {
        enabled: true,
        tropes: ['Instant forgiveness for {{user}}', 'Smirking villain monologue'],
        mode: 'prevent-and-check',
        autoRewrite: false,
        showCard: true,
    };
    assert.deepEqual(resolveTropeTags(tg, 'Pip'), [
        'Instant forgiveness for Pip',
        'Smirking villain monologue',
    ]);
    const block = tropeGuardAvoidanceBlock(tg, 'Pip');
    assert.match(block, /Instant forgiveness for Pip/);
    assert.match(block, /Smirking villain monologue/);

    const compiled = compilePrompt({
        moduleId: 'narration',
        rulesVersion: RULES_PROMPT_VERSION,
        tierId: 'normal',
        ruling: '# RULING\nOutcome: fail',
        tropeGuardText: block,
        task: 'Narrate the settled turn.',
    });
    const ids = compiled.layers.map(layer => layer.id);
    assert.equal(ids[0], 'L0');
    assert.ok(ids.includes('L5e'));
    assert.ok(ids.indexOf('L5e') > ids.indexOf('L0'));
});

test('parseTropeGuardReport parses Verdict, Caught, At risk, and Fresh pivots', () => {
    const parsed = parseTropeGuardReport([
        'Verdict: Slipped',
        'Caught:',
        '- Instant forgiveness for Pip: Gareth forgave the mistake in one line.',
        'At risk:',
        '- Smirking villain monologue: The captain is starting to gloat.',
        'Fresh pivots:',
        '- Gareth demands collateral before letting Pip back onto the pier.',
        '- The foghorn cuts the captain off mid-sentence.',
    ].join('\n'));
    assert.equal(parsed.verdict, 'slipped');
    assert.equal(parsed.caught.length, 1);
    assert.equal(parsed.atRisk.length, 1);
    assert.equal(parsed.pivots.length, 2);
});

test('applyTropeGuard stays off when disabled or in prevent-only mode', async () => {
    const draft = {
        value: {
            plain: 'The wet cobbles slip beneath your boot and bruise your knee.',
            lines: [
                { tag: 'narrate', text: 'The wet cobbles slip beneath your boot and bruise your knee.' },
                { tag: 'say', speaker: 'npc-gareth', expression: 'tense', text: 'Watch the curb.' },
            ],
        },
        source: 'model',
    };
    const { jobContext, generate, calls } = fakeStepHarness(['Verdict: Slipped']);

    const offResult = await applyTropeGuard(jobContext, {
        artifact: draft,
        ctx: sampleContext({ tropeGuard: { ...TROPE_GUARD_DEFAULTS, enabled: false, tropes: ['Test trope'] } }),
        binding: { model: 'test-model' },
        generate,
    });
    assert.equal(calls.length, 0);
    assert.equal(offResult.tropeGuard ?? null, null);

    const preventOnly = await applyTropeGuard(jobContext, {
        artifact: draft,
        ctx: sampleContext({
            tropeGuard: { enabled: true, tropes: ['Test trope'], mode: 'prevent', autoRewrite: true, showCard: true },
        }),
        binding: { model: 'test-model' },
        generate,
    });
    assert.equal(calls.length, 0);
    assert.equal(preventOnly.tropeGuard ?? null, null);
});

test('applyTropeGuard runs Verdict check and never auto-rewrites unless explicitly opted in', async () => {
    const draft = {
        value: {
            plain: 'Your heel slides on the wet slate and costs you blood.',
            lines: [
                { tag: 'narrate', text: 'Your heel slides on the wet slate and costs you blood.' },
                { tag: 'say', speaker: 'npc-gareth', expression: 'tense', text: 'Hold your lantern low.' },
            ],
        },
        source: 'model',
    };
    const { jobContext, generate, calls, steps } = fakeStepHarness([
        [
            'Verdict: Slipped',
            'Caught:',
            '- Instant forgiveness for Pip: Gareth softened too fast.',
            'Fresh pivots:',
            '- Gareth keeps his hand on the iron latch.',
        ].join('\n'),
    ]);

    const res = await applyTropeGuard(jobContext, {
        artifact: draft,
        ctx: sampleContext(),
        binding: { model: 'test-model' },
        generate,
    });
    assert.equal(calls.length, 1);
    assert.equal(steps[0].step, 'trope-check');
    assert.equal(res.tropeGuard.verdict, 'slipped');
    assert.equal(res.tropeGuard.rewritten, false);
    assert.equal(res.value.plain, draft.value.plain);
});

test('applyTropeGuard opt-in auto-rewrite runs at most 1 pass and rejects mechanical softening', async () => {
    const draft = {
        value: {
            plain: 'Your foot catches the iron ring and your shoulder slams against the wet stone, leaving a jagged cut.',
            lines: [
                { tag: 'narrate', text: 'Your foot catches the iron ring and your shoulder slams against the wet stone, leaving a jagged cut.' },
                { tag: 'say', speaker: 'npc-gareth', expression: 'tense', text: 'All is forgiven, friend.' },
            ],
        },
        source: 'model',
    };

    // Case 1: valid rewrite replaces the slipped trope while keeping the failed outcome and @say line.
    const good = fakeStepHarness([
        'Verdict: Slipped\nCaught:\n- Instant forgiveness for Pip: Gareth forgave immediately.\nFresh pivots:\n- Gareth stays wary and asks for the manifest.',
        '@narrate: Your foot catches the iron ring and your shoulder slams against the wet stone, leaving a jagged cut.\n@say npc-gareth (tense): You still owe me the dock manifest before we square this.',
    ]);
    const okCtx = sampleContext({
        tropeGuard: {
            enabled: true,
            tropes: ['Instant forgiveness for {{user}}'],
            mode: 'prevent-and-check',
            autoRewrite: true,
            showCard: true,
        },
    });
    const okRes = await applyTropeGuard(good.jobContext, {
        artifact: draft,
        ctx: okCtx,
        binding: { model: 'test-model' },
        generate: good.generate,
    });
    assert.equal(good.calls.length, 2);
    assert.deepEqual(good.steps.filter(s => s.phase === 'polishing').map(s => s.step), ['trope-check', 'trope-rewrite']);
    assert.equal(okRes.tropeGuard.rewritten, true);
    assert.match(okRes.value.lines[1].text, /manifest/);
    assert.match(okRes.value.plain, /manifest/);

    // Case 2: rewrite tries to soften the failed roll ("luckily you manage to succeed") -> rejected!
    const softened = fakeStepHarness([
        'Verdict: Slipped\nCaught:\n- Instant forgiveness for Pip: Too warm.\nFresh pivots:\n- Stay wary.',
        '@narrate: Luckily you manage to succeed and land cleanly without a scratch on the pier.\n@say npc-gareth (tense): Keep moving.',
    ]);
    const keptRes = await applyTropeGuard(softened.jobContext, {
        artifact: draft,
        ctx: okCtx,
        binding: { model: 'test-model' },
        generate: softened.generate,
    });
    assert.equal(softened.calls.length, 2);
    assert.equal(keptRes.tropeGuard.rewritten, false);
    assert.equal(keptRes.tropeGuard.rewriteFailed, true);
    assert.equal(keptRes.value.plain, draft.value.plain);

    // Case 3: rewrite reassigns an NPC aside to a GM aside -> rejected!
    const asideDraft = {
        value: {
            plain: 'Your heel slides on the wet slate and costs you blood.\n\nGareth: (Not a word about the manifest.)',
            lines: [
                { tag: 'narrate', text: 'Your heel slides on the wet slate and costs you blood.' },
                { tag: 'aside', speaker: 'npc-gareth', expression: 'tense', text: 'Not a word about the manifest.' },
            ],
        },
        source: 'model',
    };
    const badAside = fakeStepHarness([
        'Verdict: Slipped\nCaught:\n- Instant forgiveness for Pip: Too warm.\nFresh pivots:\n- Stay guarded.',
        '@narrate: Your heel slides on the wet slate and costs you blood.\n@aside: Not a word about the manifest.',
    ]);
    const keptAside = await applyTropeGuard(badAside.jobContext, {
        artifact: asideDraft,
        ctx: okCtx,
        binding: { model: 'test-model' },
        generate: badAside.generate,
    });
    assert.equal(keptAside.tropeGuard.rewritten, false);
    assert.equal(keptAside.tropeGuard.rewriteFailed, true);
    assert.equal(keptAside.value.lines[1].speaker, 'npc-gareth');
});
