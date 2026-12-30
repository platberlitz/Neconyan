/* eslint playwright/expect-expect: off -- Uses node:assert, not Playwright expect. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { autoCorrectNarrationText, dedupeErrors } from '../src/boxes-and-kitties/modules/narration-autocorrect.js';
import { narrationHint, narrationState } from '../src/boxes-and-kitties/decision-sites.js';
import { runBkRewrite } from '../src/boxes-and-kitties/run-step.js';

test('autoCorrectNarrationText repairs wrappers and tag typos without inventing prose', () => {
    const wrapped = [
        'Here is the scene:',
        '```text',
        '@narrator (thinking): The bolt slides free with a heavy clack.',
        '- @dialogue bren (shocked): "Watch the beam!"',
        '**@narration:** You duck just before dust showers the lamp.',
        '```',
    ].join('\n');
    const innerOnly = wrapped.replace(/^Here is the scene:\n```text\n|\n```$/g, '');
    const res = autoCorrectNarrationText(innerOnly);
    assert.equal(res.changed, true);
    assert.match(res.text, /^@narrate \(thinking\): The bolt slides free/);
    assert.match(res.text, /@say bren \(shocked\): "Watch the beam!"/);
    assert.match(res.text, /@narrate: You duck just before dust showers the lamp\./);

    const fenced = '```\n@narrate: Rain rattles the slate.\n```';
    const unfenced = autoCorrectNarrationText(fenced);
    assert.equal(unfenced.changed, true);
    assert.equal(unfenced.text, '@narrate: Rain rattles the slate.');

    const preamble = 'Sure, here you go:\n@narrate: The door swings open.';
    const stripped = autoCorrectNarrationText(preamble);
    assert.equal(stripped.changed, true);
    assert.equal(stripped.text, '@narrate: The door swings open.');

    // Empty and non-tagged prose are NEVER fabricated into fake narration.
    assert.equal(autoCorrectNarrationText('').changed, false);
    assert.equal(autoCorrectNarrationText('Just plain prose with no tags.').changed, false);

    // Arbitrary prose prefix before a tag is NEVER silently dropped.
    const realProsePrefix = 'The iron gate slams behind you.\n@narrate: Dust settles over the threshold.';
    assert.equal(autoCorrectNarrationText(realProsePrefix).changed, false);

    // Leading emphasis inside the body after ':' is preserved intact.
    const emphasis = '**@narrate:** *Crash!* The rope snaps.';
    assert.equal(autoCorrectNarrationText(emphasis).text, '@narrate: *Crash!* The rope snaps.');
});

test('dedupeErrors removes repeated raw error codes while preserving order', () => {
    assert.deepEqual(
        dedupeErrors(['j3:outcome_shown', 'j3:outcome_shown', 'j3:rescue', 'j3:outcome_shown', '']),
        ['j3:outcome_shown', 'j3:rescue'],
    );
});

test('narrationState preserves late consequences past 2,400 chars and narrationHint includes block.mustShow', () => {
    const filler = 'Lamp light sweeps across wet flagstones. '.repeat(90); // ~3,600 chars
    const lateConsequence = 'At the end of the hall, the guard drops the brass key and seals the vault.';
    const stateText = narrationState({
        ruling: { outcome: 'PARTIAL SUCCESS', action: 'Slip past the guard', mustShow: ['You grab the brass logbook.'] },
        block: { mustShow: ['The guard seals the vault behind you.'] },
    }, `${filler}${lateConsequence}`);
    assert.ok(stateText.includes(lateConsequence), 'J3 must see consequences beyond 2,400 characters');

    const hint = narrationHint(['outcome_shown'], {
        ruling: { mustShow: ['You grab the brass logbook.'] },
        block: { mustShow: ['The guard seals the vault behind you.'] },
    });
    assert.ok(hint.includes('You grab the brass logbook.'), 'hint must include ruling.mustShow');
    assert.ok(hint.includes('The guard seals the vault behind you.'), 'hint must include block.mustShow');
});

test('runBkRewrite respects startIndex and skipIndices so spent profiles are never repeated', async () => {
    const seenNamespaces = [];
    const jobContext = {
        artifacts: new Map(),
        usage: { repairs: 0, fallbacks: 0, calls: 0, tokensIn: 0, tokensOut: 0 },
        routes: {
            story: {
                offline: false,
                candidates: [
                    { role: 'story', profileId: 'p0', label: 'Primary', binding: { kind: 'profile', profileId: 'p0' } },
                    { role: 'story', profileId: 'p1', label: 'Fallback 1', binding: { kind: 'profile', profileId: 'p1' } },
                    { role: 'story', profileId: 'p2', label: 'Fallback 2', binding: { kind: 'profile', profileId: 'p2' } },
                ],
            },
        },
    };
    const mod = {
        id: 'narration',
        maxTokens: 2048,
        buildMessages: () => ({ messages: [{ role: 'user', content: 'write' }], prefill: '' }),
        parse: text => text,
        validate: text => (text.includes('GOOD') ? { ok: true, value: text } : { ok: false, errors: ['bad'] }),
        fallback: () => 'FALLBACK',
    };
    const generate = async req => {
        seenNamespaces.push(req.stepNamespace);
        return { text: req.stepNamespace.includes('fb2') ? 'GOOD reply' : 'bad reply', model: req.binding.profileId };
    };

    const result = await runBkRewrite(jobContext, {
        module: mod,
        ctx: {},
        namespace: 't1',
        generate,
        previous: 'draft',
        hint: 'fix it',
        tag: 'j3-fb2',
        startIndex: 2,
        skipIndices: new Set([0, 1]),
        priorAttempts: [
            { attempt: 1, label: 'Primary', profileId: 'p0', ok: false, reason: 'j3:outcome_shown' },
            { attempt: 2, label: 'Fallback 1', profileId: 'p1', ok: false, reason: 'j3:outcome_shown' },
        ],
    });
    assert.equal(result.source, 'repair');
    assert.equal(result.model, 'p2');
    assert.deepEqual(seenNamespaces, ['t1:narration:fb2:j3-fb2']);
    assert.equal(result.route.attempts.length, 3);
    assert.equal(result.route.usedFallback, true);
});

test('UI storyteller notices no longer hardcode twice on rule rejections', () => {
    const storytellerSrc = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/components/storyteller.js', import.meta.url), 'utf8');
    const tableSrc = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/views/table.js', import.meta.url), 'utf8');
    assert.doesNotMatch(storytellerSrc, /did not follow the table rules twice/i);
    assert.doesNotMatch(tableSrc, /did not follow the table rules twice/i);
    assert.match(storytellerSrc, /The Decision check turned down the reply/);
    assert.match(storytellerSrc, /The Storyteller reply did not follow the table rules/);
});

test('runBkModelStep repairs wrapped narration locally in a single call and never repairs non-narration modules', async () => {
    const { runBkModelStep } = await import('../src/boxes-and-kitties/run-step.js');
    let calls = 0;
    const jobContext = {
        artifacts: new Map(),
        usage: { repairs: 0, fallbacks: 0, calls: 0, tokensIn: 0, tokensOut: 0 },
    };
    const narrationMod = {
        id: 'narration',
        maxTokens: 2048,
        buildMessages: () => ({ messages: [{ role: 'user', content: 'write' }], prefill: '' }),
        parse: text => (text.startsWith('@narrate:') ? text : (() => { throw Object.assign(new Error('bad'), { errors: ['bad_tag'] }); })()),
        validate: text => ({ ok: true, value: text }),
        fallback: () => 'FALLBACK',
    };
    const good = await runBkModelStep(jobContext, {
        module: narrationMod,
        ctx: {},
        binding: { kind: 'active' },
        namespace: 'local-fix',
        generate: async () => {
            calls += 1;
            return { text: '```\n@narrator: Rain falls.\n```', model: 'mock' };
        },
    });
    assert.equal(good.source, 'model');
    assert.equal(good.value, '@narrate: Rain falls.');
    assert.equal(calls, 1, 'local auto-correct must avoid any LLM retry call');

    let nonNarrCalls = 0;
    const otherMod = { ...narrationMod, id: 'choices', fallback: () => 'FALLBACK' };
    const untouched = await runBkModelStep(jobContext, {
        module: otherMod,
        ctx: {},
        binding: { kind: 'active' },
        namespace: 'non-narr',
        allowRetry: false,
        generate: async () => {
            nonNarrCalls += 1;
            return { text: '```\n@narrator: Rain falls.\n```', model: 'mock' };
        },
    });
    assert.equal(untouched.source, 'fallback');
    assert.equal(nonNarrCalls, 1);
});

test('runBkRewrite stops immediately on terminal provider_outcome_unknown and defers fallback notice', async () => {
    const seen = [];
    const notices = [];
    const jobContext = {
        artifacts: new Map(),
        routeHistory: [],
        onRouteNotice: n => notices.push(n),
        usage: { repairs: 0, fallbacks: 0, calls: 0, tokensIn: 0, tokensOut: 0 },
        routes: {
            story: {
                offline: false,
                candidates: [
                    { role: 'story', profileId: 'p0', label: 'Primary', binding: { kind: 'profile', profileId: 'p0' } },
                    { role: 'story', profileId: 'p1', label: 'Fallback 1', binding: { kind: 'profile', profileId: 'p1' } },
                    { role: 'story', profileId: 'p2', label: 'Fallback 2', binding: { kind: 'profile', profileId: 'p2' } },
                ],
            },
        },
    };
    const mod = {
        id: 'narration',
        maxTokens: 2048,
        buildMessages: () => ({ messages: [{ role: 'user', content: 'write' }], prefill: '' }),
        parse: text => text,
        validate: text => ({ ok: true, value: text }),
        fallback: () => 'FALLBACK',
    };
    const res = await runBkRewrite(jobContext, {
        module: mod,
        ctx: {},
        namespace: 'term',
        previous: 'draft',
        hint: 'fix',
        tag: 'j3-term',
        startIndex: 0,
        skipIndices: new Set([1, 2]),
        deferNotice: true,
        generate: async req => {
            seen.push(req.binding.profileId);
            return { text: '', outcome: 'unknown', model: req.binding.profileId };
        },
    });
    assert.deepEqual(seen, ['p0']);
    assert.equal(res.source, 'fallback');
    assert.ok(res.errors.includes('provider_outcome_unknown') || res.errors.includes('empty'));
    assert.equal(notices.length, 0);
});

test('describeChecksFailure uses plain sentences across single, all-tried, skipped and Decision vs Storyteller cases', async () => {
    const vm = await import('node:vm');
    const storytellerSrc = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/components/storyteller.js', import.meta.url), 'utf8');
    const slice = storytellerSrc.slice(
        storytellerSrc.indexOf('const FORMAT_RULE_LABELS ='),
        storytellerSrc.indexOf('const SPECIALIST_ROLES ='),
    );
    const fnSrc = slice.replace('export function describeChecksFailure', 'function describeChecksFailure');
    const describeChecksFailure = vm.runInNewContext(`${fnSrc}\ndescribeChecksFailure;`);

    // Mixed: Decision check with tried + skipped (no stacked parentheses).
    assert.equal(
        describeChecksFailure({
            step: 'turn',
            reason: 'checks_failed',
            detail: 'j3:outcome_shown j3:outcome_shown',
            retry: true,
            route: {
                attempts: [
                    { label: 'Gemini Helium', ok: false, stage: 'decision', reason: 'j3:outcome_shown' },
                    { label: 'Fallback 1', ok: false, stage: 'decision', reason: 'j3:outcome_shown' },
                    { label: 'Fallback 2', ok: false, reason: 'no_connection' },
                ],
            },
        }),
        'The Decision check turned down the reply: it was missing the settled ruling outcome. Tried: Gemini Helium, Fallback 1. Skipped: Fallback 2 (no connection).',
    );

    // Single model, none skipped.
    assert.equal(
        describeChecksFailure({
            step: 'turn',
            reason: 'checks_failed',
            detail: 'j3:rescue',
            route: { attempts: [{ label: 'Gemini Helium', ok: false, stage: 'decision', reason: 'j3:rescue' }] },
        }),
        'The Decision check turned down the reply: it was softening a loss that must land. Tried: Gemini Helium.',
    );

    // All tried, none skipped, Storyteller (non-Decision) check, multiple rules -> Storyteller naming.
    assert.equal(
        describeChecksFailure({
            step: 'turn',
            reason: 'checks_failed',
            detail: 'bad_format',
            route: {
                attempts: [
                    { label: 'Primary', ok: false, reason: 'bad_format' },
                    { label: 'Backup', ok: false, reason: 'bad_format' },
                ],
            },
        }),
        'The Storyteller reply did not follow the table rules. Tried: Primary, Backup.',
    );

    // None tried, all skipped, multiple Decision reasons.
    assert.equal(
        describeChecksFailure({
            step: 'turn',
            reason: 'checks_failed',
            detail: 'j3:outcome_shown j3:dead_acting',
            route: {
                attempts: [
                    { label: 'Primary', ok: false, reason: 'no_connection' },
                    { label: 'Backup', ok: false, reason: 'unavailable' },
                ],
            },
        }),
        'The Decision check turned down the reply: it was missing the settled ruling outcome and letting a dead character act. Skipped: Primary (no connection), Backup (unavailable).',
    );

    const serviceSrc = fs.readFileSync(new URL('../src/boxes-and-kitties/service.js', import.meta.url), 'utf8');
    assert.match(serviceSrc, /sanitiseNoticeRoute\(step\?\.route\)/);
    const tableSrc = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/views/table.js', import.meta.url), 'utf8');
    assert.match(tableSrc, /describeChecksFailure\(notice\)/);
    assert.doesNotMatch(tableSrc, /describeChecksFailure\(notice\)\}\./);
    assert.match(storytellerSrc, /talk: 'so the prepared reply was used'/);
    assert.match(storytellerSrc, /lead: 'so the stock lead was used'/);
    assert.match(storytellerSrc, /STEP_FALLBACKS\[notice\.step\]\?\.replace\(\/\^so t\/, 'T'\)/);
});
