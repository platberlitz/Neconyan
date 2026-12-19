import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { baseContext } from '../src/boxes-and-kitties/prompts/context.js';
import { RECENT_TURNS_KEPT } from '../src/boxes-and-kitties/rules/constants.js';
import { loadState, statePath } from '../src/boxes-and-kitties/store/state.js';
import { foldTurns, needsStoryBackfill, storyTurnText } from '../src/boxes-and-kitties/store/story-so-far.js';
import { makeAccount, newCampaign, playTurn } from './boxes-and-kitties-store-fixture.js';

function playMany(root, id, state, shadowDir, count) {
    let next = state;
    for (let i = 0; i < count; i++) next = playTurn(root, id, next, { shadowDir });
    return next;
}

test('a turn leaving the kept window is folded whole into the Story so far, with what the hero tried and said', () => {
    const summary = foldTurns({ text: '', throughTurn: 0 }, [
        { n: 1, sceneTitle: 'The quay', narration: 'The tide went out.\nAda waved.', spoken: 'Wait for me!', freeAction: { rawText: `climb the sea wall ${'carefully '.repeat(80)}FREE-TAIL` } },
        { n: 2, narration: 'The lamp went dark.' },
    ], { pc: 'Pip' });
    assert.equal(summary.throughTurn, 2);
    assert.match(summary.text, /^Turn 1 \(The quay\): The tide went out\. Ada waved\. Pip tried: climb the sea wall/);
    assert.match(summary.text, /FREE-TAIL Pip said: "Wait for me!"/);
    assert.match(summary.text, /\n\nTurn 2: The lamp went dark\.$/);
    assert.equal(storyTurnText({ n: 3, narration: 'Quiet.' }), 'Turn 3: Quiet.');
});

test('a long campaign keeps every turn: older ones in the Story so far, the last eight as recent turns', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, campaign, state } = newCampaign(root, { shadowDir });
    const played = playMany(root, id, state, shadowDir, RECENT_TURNS_KEPT + 4);
    assert.equal(played.turns.length, RECENT_TURNS_KEPT);
    assert.equal(played.summary.throughTurn, played.turns[0].n - 1);
    assert.match(played.summary.text, /^Turn 1 \(The Quay\): /);

    const ctx = baseContext({ campaign, world: campaign.world, state: played });
    const told = ctx.history.summary;
    for (let n = 1; n <= played.turns.at(-9).n; n++) {
        assert.match(told, new RegExp(`(^|\\n\\n)Turn ${n} \\(The Quay\\): `), `turn ${n} reaches the Story so far`);
    }
    assert.equal(ctx.history.recent.length, 8);
    const recentText = ctx.history.recent.map(entry => (typeof entry === 'string' ? entry : entry.text)).join('\n');
    assert.match(recentText, new RegExp(`Turn ${played.turns.at(-1).n}: `));
    assert.doesNotMatch(told, new RegExp(`(^|\\n\\n)Turn ${played.turns.at(-1).n} `), 'recent turns are not repeated');
});

test('a campaign saved before the Story so far existed is backfilled once from its log', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    const played = playMany(root, id, state, shadowDir, RECENT_TURNS_KEPT + 2);
    const old = { ...played, summary: { text: '', throughTurn: 0 } };
    fs.writeFileSync(statePath(dir), JSON.stringify(old));

    const loaded = loadState(dir, id);
    assert.equal(loaded.rebuilt, true);
    assert.match(loaded.state.summary.text, /^Turn 1 \(The Quay\): [\s\S]*\n\nTurn 2 \(The Quay\): /);
    assert.equal(needsStoryBackfill(loaded.state, loaded.log.events), false);
    assert.equal(loadState(dir, id).rebuilt, false, 'the backfill happens once');
});

test('the journal reaches the prompt context beside the Story so far', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { campaign, state } = newCampaign(root, { shadowDir });
    const ctx = baseContext({ campaign, world: campaign.world, state: { ...state, journal: ['Ada owes Pip a favour.', ''] } });
    assert.deepEqual(ctx.history.journal, ['Ada owes Pip a favour.']);
});
