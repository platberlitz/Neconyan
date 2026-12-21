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
        '**@narration:** You duck just before dust showers the lantern.',
        '```',
    ].join('\n');
    const innerOnly = wrapped.replace(/^Here is the scene:\n```text\n|\n```$/g, '');
    const res = autoCorrectNarrationText(innerOnly);
    assert.equal(res.changed, true);
    assert.match(res.text, /^@narrate \(thinking\): The bolt slides free/);
    assert.match(res.text, /@say bren \(shocked\): "Watch the beam!"/);
    assert.match(res.text, /@narrate: You duck just before dust showers the lantern\./);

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
});

test('dedupeErrors removes repeated raw error codes while preserving order', () => {
    assert.deepEqual(
        dedupeErrors(['j3:outcome_shown', 'j3:outcome_shown', 'j3:rescue', 'j3:outcome_shown', '']),
        ['j3:outcome_shown', 'j3:rescue'],
    );
});

test('narrationState preserves late consequences past 2,400 chars and narrationHint includes block.mustShow', () => {
    const filler = 'Lantern light sweeps across wet flagstones. '.repeat(90); // ~3,960 chars
    const lateConsequence = 'At the end of the hall, the guard drops the brass key and seals the vault.';
    const stateText = narrationState({
        ruling: { outcome: 'PARTIAL SUCCESS', action: 'Slip past the guard', mustShow: ['You grab the ledger.'] },
        block: { mustShow: ['The guard seals the vault behind you.'] },
    }, `${filler}${lateConsequence}`);
    assert.ok(stateText.includes(lateConsequence), 'J3 must see consequences beyond 2,400 characters');

    const hint = narrationHint(['outcome_shown'], {
        ruling: { mustShow: ['You grab the ledger.'] },
        block: { mustShow: ['The guard seals the vault behind you.'] },
    });
    assert.ok(hint.includes('You grab the ledger.'), 'hint must include ruling.mustShow');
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
});
