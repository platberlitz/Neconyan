import test from 'node:test';
import assert from 'node:assert/strict';

import narrationModule from '../src/boxes-and-kitties/modules/narration.js';
import openingModule from '../src/boxes-and-kitties/modules/opening.js';
import { castShown, missingMains, nextParticipation, participationFor, resolveSceneCast } from '../src/boxes-and-kitties/scene-cast.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { emptyParty } from '../src/boxes-and-kitties/rules/party.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';
import { PLAIN_VOICE } from '../src/boxes-and-kitties/prompts/voice.js';
import { rulesPromptTerms } from '../src/boxes-and-kitties/prompts/rules-core.js';
import { parseNarration } from '../src/boxes-and-kitties/prompts/narration-format.js';
import { narrativePolicy } from '../src/boxes-and-kitties/narrative-policy.js';
import { makeWorld } from './boxes-and-kitties-fixtures.js';

const PROFILE = { kind: 'profile', profileId: 'mock', fingerprint: 'f' };
const CAST = {
    members: [
        { id: 'kit-marlowe', name: 'Kit Marlowe', role: 'starter' },
        { id: 'ines', name: 'Ines', role: 'starter' },
        { id: 'odd-guest', name: 'Odd Guest', role: 'guest' },
    ],
};

function partyWith(...ids) {
    const party = emptyParty();
    for (const id of ids) {
        party.members[id] = { id, name: id, status: 'active', alive: true };
        party.active.push(id);
    }
    return party;
}

function scripted(replies) {
    const calls = [];
    const generate = async request => {
        calls.push(request);
        const next = replies.shift();
        if (next === undefined) return { outcome: 'no-reply', text: '' };
        return { text: next, model: 'mock-model' };
    };
    return { calls, generate };
}

function sceneCtx(kind, sceneCast, overrides = {}) {
    const speakers = { beau: { alive: true } };
    const names = { beau: 'Beau' };
    for (const main of sceneCast.required) {
        speakers[main.id] = { alive: true };
        names[main.id] = main.name;
    }
    return {
        kind,
        campaign: { id: 'bk_cast', frozen: { ...rulesPromptTerms(), genre: 'cosmic-horror' } },
        world: { public: { title: 'The Lantern Below', pitch: 'A cellar under a lighthouse.', setting: 'A cold coast.' } },
        history: { summary: '', recent: [], scene: 'Location: the cellar door.' },
        persona: { name: 'Pip', role: 'Scout' },
        gm: { id: 'house-gm', voiceSheet: PLAIN_VOICE },
        ruling: { action: 'Force the door', line: 'Force the door (Might): SUCCESS', outcome: 'SUCCESS', mustShow: ['The door opens.'], sheet: '' },
        speakers,
        names,
        sceneCast,
        openingCast: kind === 'opening' ? sceneCast.required.map(({ id, name }) => ({ id, name })) : [],
        bad: false,
        critical: false,
        death: false,
        template: { text: 'Force the door. It opens.' },
        ...overrides,
    };
}

const WITHOUT_KIT = [
    '@narrate: The cellar door gives with a dry crack, and lamplight spills across the flagstones where the old receipts lie in damp heaps.',
    '@say beau (neutral): "Well, darling, somebody kept very careful books down here."',
    '@say ines (worried): "Careful books and a fresh lock. Somebody still comes here."',
    '@narrate: Water ticks behind the shelves while the lamp gutters and waits for you.',
].join('\n');
const WITH_KIT = `${WITHOUT_KIT}\n@say kit-marlowe (grim): "Then we wait for them, and we ask about the ink."`;

test('chosen mains are required unless they fell, parted or never joined', () => {
    const everyone = resolveSceneCast({ state: { party: emptyParty() }, cast: CAST });
    assert.deepEqual(everyone.required.map(main => main.id), ['kit-marlowe', 'ines']);
    assert.deepEqual(everyone.absent, []);
    assert.deepEqual(everyone.due, []);

    const party = partyWith('kit-marlowe', 'ines', 'bren');
    party.fallen.push({ id: 'kit-marlowe', name: 'Kit Marlowe', turn: 4 });
    const fell = resolveSceneCast({ state: { party }, cast: CAST });
    assert.deepEqual(fell.required.map(main => main.id), ['ines']);
    assert.deepEqual(fell.absent, [{ id: 'kit-marlowe', name: 'Kit Marlowe', reason: 'fallen', sinceTurn: 4 }]);

    const partedParty = partyWith('kit-marlowe', 'bren');
    partedParty.parted.push({ id: 'ines', name: 'Ines', turn: 6, reason: 'deserted' });
    const parted = resolveSceneCast({ state: { party: partedParty }, cast: CAST });
    assert.deepEqual(parted.absent.map(({ id, reason, sinceTurn }) => ({ id, reason, sinceTurn })), [{ id: 'ines', reason: 'parted', sinceTurn: 6 }]);

    const missing = resolveSceneCast({ state: { party: partyWith('bren') }, cast: CAST });
    assert.deepEqual(missing.absent.map(entry => entry.reason), ['not-in-party', 'not-in-party']);
    assert.equal(missing.required.length, 0);
});

test('one missed turn is allowed and the second miss in a row is due a repair', () => {
    const sceneCast = resolveSceneCast({ state: { party: emptyParty() }, cast: CAST });
    const lines = parseNarration(WITHOUT_KIT, { speakers: { beau: {}, ines: {} } }).lines;
    const shown = castShown(lines, sceneCast.required);
    assert.deepEqual(shown, { seen: ['ines'], spoke: ['ines'], aside: [] });
    assert.deepEqual(missingMains(lines, sceneCast, { kind: 'turn' }), []);
    assert.deepEqual(missingMains(lines, sceneCast, { kind: 'opening' }).map(main => main.id), ['kit-marlowe']);

    const first = nextParticipation({}, participationFor(sceneCast, lines), 3);
    assert.deepEqual(first['kit-marlowe'], { lastSeenTurn: null, lastSpokeTurn: null, lastAsideTurn: null, consecutiveMisses: 1 });
    assert.deepEqual(first.ines, { lastSeenTurn: 3, lastSpokeTurn: 3, lastAsideTurn: null, consecutiveMisses: 0 });

    const due = resolveSceneCast({ state: { party: emptyParty(), castParticipation: first }, cast: CAST });
    assert.deepEqual(due.due, ['kit-marlowe']);
    assert.deepEqual(missingMains(lines, due, { kind: 'turn' }).map(main => main.name), ['Kit Marlowe']);

    const named = parseNarration(`${WITHOUT_KIT}\n@narrate: Kit leans on the doorframe and counts the exits.`, { speakers: { beau: {}, ines: {} } }).lines;
    assert.deepEqual(missingMains(named, due, { kind: 'turn' }), []);
    const second = nextParticipation(first, participationFor(due, named), 4);
    assert.deepEqual(second['kit-marlowe'], { lastSeenTurn: 4, lastSpokeTurn: null, lastAsideTurn: null, consecutiveMisses: 0 });
});

test('absent mains are recorded with their reason and never counted as misses', () => {
    const party = partyWith('kit-marlowe', 'ines');
    party.fallen.push({ id: 'ines', name: 'Ines', turn: 7 });
    const sceneCast = resolveSceneCast({ state: { party }, cast: CAST });
    const record = nextParticipation({ ines: { lastSeenTurn: 6, lastSpokeTurn: 6, lastAsideTurn: null, consecutiveMisses: 1 } }, participationFor(sceneCast, []), 8);
    assert.deepEqual(record.ines, { lastSeenTurn: 6, lastSpokeTurn: 6, lastAsideTurn: null, consecutiveMisses: 0, absence: { reason: 'fallen', sinceTurn: 7 } });
    assert.equal(record['kit-marlowe'].consecutiveMisses, 1);
});

test('the reducer keeps participation from narrated turns and the opening', () => {
    const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, 'alley-cat');
    let state = createInitialState({ sheet, world: makeWorld(), tierId: 'alley-cat', lengthId: 'standard' });
    assert.equal(state.castParticipation, undefined);
    state = reduce(state, { type: 'opening.narrated', seq: 2, hash: 'a', data: { narration: 'Open.', source: 'model', participation: { required: ['kit-marlowe'], seen: ['kit-marlowe'], spoke: ['kit-marlowe'], aside: [], absent: [] } } });
    assert.deepEqual(state.castParticipation['kit-marlowe'], { lastSeenTurn: 0, lastSpokeTurn: 0, lastAsideTurn: null, consecutiveMisses: 0 });
    state = reduce(state, { type: 'turn.narrated', seq: 3, hash: 'b', data: { turn: 1, narration: 'Turn.', source: 'model', participation: { required: ['kit-marlowe'], seen: [], spoke: [], aside: [], absent: [] } } });
    assert.equal(state.castParticipation['kit-marlowe'].consecutiveMisses, 1);
    assert.deepEqual(state.turns.at(-1).participation.required, ['kit-marlowe']);
    const plain = reduce(state, { type: 'turn.narrated', seq: 4, hash: 'c', data: { turn: 2, narration: 'Template.', source: 'template' } });
    assert.equal(plain.castParticipation['kit-marlowe'].consecutiveMisses, 1);
    assert.equal(plain.turns.at(-1).participation, undefined);
});

test('a main missing for the second turn running earns one repair that names them', async () => {
    const sceneCast = resolveSceneCast({ state: { party: emptyParty(), castParticipation: { 'kit-marlowe': { consecutiveMisses: 1 } } }, cast: CAST });
    const job = createStepContext();
    const { calls, generate } = scripted([WITHOUT_KIT, WITH_KIT]);
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx: sceneCtx('turn', sceneCast), binding: PROFILE, namespace: 'bk:c:turn-1', generate });
    assert.equal(calls.length, 2);
    assert.equal(job.usage.repairs, 1);
    assert.equal(calls[1].messages.at(-1).role, 'user');
    assert.match(calls[1].messages.at(-1).content, /Main characters to bring in by name.*Kit Marlowe/);
    assert.equal(artifact.source, 'repair');
    assert.ok(artifact.value.lines.some(line => line.speaker === 'kit-marlowe'));
});

test('a single missed turn is not repaired, and a still-missing main is kept as a recorded miss', async () => {
    const fresh = resolveSceneCast({ state: { party: emptyParty() }, cast: CAST });
    const once = scripted([WITHOUT_KIT]);
    const kept = await runBkModelStep(createStepContext(), { module: narrationModule, ctx: sceneCtx('turn', fresh), binding: PROFILE, namespace: 'bk:c:turn-2', generate: once.generate });
    assert.equal(once.calls.length, 1);
    assert.equal(kept.source, 'model');

    const due = resolveSceneCast({ state: { party: emptyParty(), castParticipation: { 'kit-marlowe': { consecutiveMisses: 1 } } }, cast: CAST });
    const twice = scripted([WITHOUT_KIT, WITHOUT_KIT]);
    const job = createStepContext();
    const still = await runBkModelStep(job, { module: narrationModule, ctx: sceneCtx('turn', due), binding: PROFILE, namespace: 'bk:c:turn-3', generate: twice.generate });
    assert.equal(twice.calls.length, 2);
    assert.equal(job.usage.fallbacks, 0);
    assert.equal(still.source, 'model');
    assert.ok(still.advisories.includes('missing-main-character'));
    const record = participationFor(due, still.value.lines);
    assert.deepEqual(record.seen, ['ines']);
});

test('every chosen main must appear in the opening, in any world', async () => {
    const sceneCast = resolveSceneCast({ state: { party: emptyParty() }, cast: CAST });
    const { calls, generate } = scripted([WITHOUT_KIT, WITH_KIT]);
    const artifact = await runBkModelStep(createStepContext(), { module: openingModule, ctx: sceneCtx('opening', sceneCast), binding: PROFILE, namespace: 'bk:c:opening', generate });
    assert.equal(calls.length, 2);
    assert.match(calls[1].messages.at(-1).content, /Kit Marlowe/);
    assert.equal(artifact.source, 'repair');
});

test('a 70-beat turn with 40 spoken lines parses and replays in order', () => {
    const policy = narrativePolicy({ kind: 'turn', story: { targetWords: 1200, minExchanges: 24 } });
    const speakers = { beau: {}, ines: {}, 'kit-marlowe': {} };
    const rows = [];
    for (let i = 0; i < 24; i += 1) {
        rows.push(`@say ${i % 2 ? 'ines' : 'kit-marlowe'} (neutral): "Line ${i + 1}: the tide log says the bell rang twice."`);
        rows.push(`@say beau (neutral): "Answer ${i + 1}: then somebody rang it for a reason, darling."`);
        rows.push(`@narrate: Beat ${i + 1}. The lamp swings, and the shadows trade places on the wall.`);
    }
    const parsed = parseNarration(`@narrate: The cellar opens.\n${rows.join('\n')}`, { speakers, maxChars: policy.maxChars, maxLines: policy.maxLines });
    assert.ok(parsed.lines.length >= 70, `expected 70+ beats, got ${parsed.lines.length}`);
    assert.ok(parsed.lines.filter(line => line.tag === 'say').length >= 40);
    assert.equal(parsed.flags.includes('too-long'), false);
    assert.equal(parsed.lines.at(-1).text, 'Beat 24. The lamp swings, and the shadows trade places on the wall.');
    assert.deepEqual(parsed.lines.filter(line => line.tag === 'say').slice(0, 2).map(line => line.speaker), ['kit-marlowe', 'beau']);
});
