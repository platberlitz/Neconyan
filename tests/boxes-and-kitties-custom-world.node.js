import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';
import { beginDraft, choose, createDraft, getCampaign, getDraft, requestWorld, testing } from '../src/boxes-and-kitties/service.js';
import { BUNDLED_GENRE_IDS, GENRES, genreSummaries, hasGenre, isCustomWorld, rulesFor, styleFor, validateGenre } from '../src/boxes-and-kitties/genres.js';
import { OPEN_TABLE, OPEN_TABLE_ID } from '../src/boxes-and-kitties/rules/open-table.js';
import { missingOpeningCast } from '../src/boxes-and-kitties/narration-verify.js';
import { openingCastFor } from '../src/boxes-and-kitties/prompts/context.js';
import { BK_OUTPUT_FLOOR, createStepContext } from '../src/boxes-and-kitties/run-step.js';
import { loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { drawSurprise, surpriseOptions } from '../src/boxes-and-kitties/surprise.js';
import { checkWorld } from '../src/boxes-and-kitties/worldgen/checks.js';
import { runWorldgen, worldgenInput } from '../src/boxes-and-kitties/worldgen/run.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

// A Sumeru City world as a player would type it: nothing in it comes from a genre pack.
const SUMERU = {
    'Write the world core': {
        digest: 'The Akademiya hides a sealed dream in the Sanctuary of Surasthana.',
        places: ['Sumeru City', 'The Grand Bazaar', 'House of Daena', 'Lambad\'s Tavern', 'Port Ormos', 'Vimara Village'],
        acts: [1, 2, 3].map(n => ({ title: `Dream ${n}`, goal: `Wake the next sleeper ${n}`, beats: ['A lamp gutters', 'A scholar lies', 'A seed glows'] })),
    },
    'Name and describe the six people': {
        people: ['Nahida', 'Tighnari', 'Cyno', 'Nilou', 'Alhaitham', 'Dehya'].map(name => ({ name, role: 'scholar', secret: 'Remembers a dream.' })),
    },
    'Name the things': { items: Array.from({ length: 14 }, (_, i) => `Dendro sigil ${i + 1}`) },
    'five ways': { actions: ['Read the Akasha', 'Plant the seed', 'Wake the sleeper', 'Cross the bazaar roofs', 'Ask Nahida for help'] },
    'how each ending reads': { endings: [1, 2, 3, 4].map(n => ({ title: `Morning ${n}`, epilogue: 'The city wakes from the dream.' })) },
    'complication card': { cards: Array.from({ length: 10 }, (_, i) => ({ title: `Withering ${i + 1}`, mustDepict: 'Leaves curl and grey.' })) },
    'what the player can try at each place': { places: Array.from({ length: 6 }, () => ({ actions: Array.from({ length: 5 }, (_, i) => `Search the shelves ${i + 1}`) })) },
    // One foe name per group the skeleton lists, whatever the rules kit drew.
    'Name and set each battle': task => task.slice(task.indexOf('Name and set each battle'), task.indexOf('Write one line per battle')).split('\n').filter(line => /^\d+\. /.test(line)).map((line, index) => {
        const groups = line.slice(line.lastIndexOf(': ') + 2).split(', ');
        const foes = groups.map((group, at) => (at ? 'Withered Fungus' : 'Eremite Raider'));
        return `${index + 1} | title=Eremites at Gate ${index + 1} | prompt=Desert mercenaries block the city gate. | foes=${foes.join(', ')}`;
    }).join('\n'),
    'Describe each kind of foe': Array.from({ length: 6 }, (_, i) => `${i ? `${i + 1} |` : ''} look=Sand-worn cloak and a curved blade, foe ${i + 1}. | weak=ranged, melee | resist=intimidate`).join('\n'),
};

function fakeModel(overrides = {}) {
    const replies = { ...SUMERU, ...overrides };
    const calls = [];
    const generate = async ({ messages }) => {
        const task = messages.map(message => message.content).join('\n');
        for (const [marker, value] of Object.entries(replies)) {
            if (task.includes(marker)) {
                calls.push(marker);
                const reply = typeof value === 'function' ? value(task) : value;
                return { text: typeof reply === 'string' ? reply : JSON.stringify(reply).slice(1), model: 'fake' };
            }
        }
        return { text: 'not json' };
    };
    return { generate, calls, binding: { kind: 'profile', profileId: 'mock' } };
}

const sumeruInput = (genreId = OPEN_TABLE_ID) => worldgenInput({
    genreId,
    seed: 'sumeru',
    title: 'The Sleeping Akademiya',
    pitch: 'Wake Sumeru City from a stolen dream.',
    premise: { setting: 'Sumeru City, a forest city of scholars.', objective: 'Wake the sleepers' },
});

// Every name a genre pack could slip into a world: people, places, allies, foes, loot and complications.
function packWords() {
    const words = new Set();
    for (const id of BUNDLED_GENRE_IDS) {
        const pack = GENRES[id];
        for (const name of [
            ...pack.namingBank.people,
            ...pack.namingBank.places,
            ...pack.allyArchetypes.map(entry => entry.name),
            ...pack.enemyArchetypes.map(entry => entry.name),
            ...pack.locationSeeds,
            ...pack.lootTheme,
            ...pack.complicationDeck.map(card => card.title),
        ]) {
            if (typeof name === 'string' && name.length >= 5) words.add(name);
        }
    }
    return [...words];
}

function setup(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-custom-world-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    t.after(async () => {
        await testing.idle();
        testing.clearFaults();
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot) };
}

const BEGIN = Object.freeze({ tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true });

test('the open table is a neutral rules kit, never offered as a style pack', () => {
    assert.equal(validateGenre(OPEN_TABLE).ok ?? true, true);
    assert.ok(hasGenre(OPEN_TABLE_ID));
    assert.ok(!BUNDLED_GENRE_IDS.includes(OPEN_TABLE_ID));
    assert.ok(!genreSummaries().some(genre => genre.id === OPEN_TABLE_ID));
    assert.equal(genreSummaries().length, 16);
    const custom = { schema: 2, worldMode: 'custom', rulesKit: OPEN_TABLE_ID, stylePack: null, genre: OPEN_TABLE_ID };
    assert.equal(isCustomWorld(custom), true);
    assert.equal(rulesFor(custom).id, OPEN_TABLE_ID);
    assert.equal(styleFor(custom), null);
    const noir = { schema: 2, worldMode: 'pack', rulesKit: 'noir-detective', stylePack: 'noir-detective', genre: 'noir-detective' };
    assert.equal(isCustomWorld(noir), false);
    assert.equal(styleFor(noir).id, 'noir-detective');
    const legacy = { genre: 'noir-detective' };
    assert.equal(isCustomWorld(legacy), false, 'a saved campaign without a schema stays a pack campaign');
    assert.equal(rulesFor(legacy).id, 'noir-detective');
});

test('a custom world is written only from the model, with no pack names and no stock ally', async () => {
    const { generate, binding } = fakeModel();
    const result = await runWorldgen(createStepContext(), { input: sumeruInput(), binding, generate });
    assert.deepEqual(result.stockUsed, []);
    assert.ok(result.world, 'the world was built');
    assert.equal(checkWorld(result.world).ok, true);
    const sealed = result.world.sealed;
    assert.deepEqual(sealed.allies ?? [], [], 'no stock ally joins a custom world');
    assert.ok(sealed.cast.some(member => member.name === 'Nahida'));
    const text = JSON.stringify(result.world);
    const leaked = packWords().filter(word => text.includes(word));
    assert.deepEqual(leaked, [], 'no genre pack name bleeds into the world');
    for (const name of ['Jack Marlowe', 'Eddie Sloane', 'Frankie Dunn', 'Lillian Novak']) assert.ok(!text.includes(name), name);
});

test('a custom world never falls back to stock parts', async () => {
    const offline = await runWorldgen(createStepContext(), { input: sumeruInput() });
    assert.equal(offline.world, null, 'no model, no world');
    assert.ok(offline.failure);

    const { generate, binding } = fakeModel({ 'complication card': '"cards": "no"}' });
    const partial = await runWorldgen(createStepContext(), { input: sumeruInput(), binding, generate });
    assert.equal(partial.world, null, 'one failed part means an honest failure, not stock words');
    assert.ok(partial.stockUsed.includes('calamities'));

    const pack = await runWorldgen(createStepContext(), { input: sumeruInput('noir-detective') });
    assert.ok(pack.world, 'a pack the player chose by name still has its sample table');
});

test('a custom draft fails honestly without a model and begins as a custom world with one', async t => {
    const { accountRoot, root } = setup(t);
    const created = await createDraft(accountRoot, { genre: OPEN_TABLE_ID, premise: { setting: 'Sumeru City', objective: 'Wake the sleepers' } });
    const { id, revision } = created.body.draft;
    await requestWorld(accountRoot, id, { revision });
    await testing.idle();
    const failed = await getDraft(accountRoot, id);
    assert.equal(failed.draft.worldReady, false);
    assert.ok(failed.draft.worldFailed?.reason, 'the draft says why');
    assert.equal(failed.job.progress.stage, 'failed');
    await assert.rejects(beginDraft(accountRoot, id, { revision, ...BEGIN }), error => error.code === 'world_not_ready');

    testing.setNarrator(fakeModel());
    await requestWorld(accountRoot, id, { revision });
    await testing.idle();
    const ready = await getDraft(accountRoot, id);
    assert.equal(ready.draft.worldReady, true);
    assert.equal(ready.draft.worldFailed, undefined, 'a retry clears the failure');

    const begun = await beginDraft(accountRoot, id, { revision, ...BEGIN, gmInStory: true });
    const loaded = loadCampaign(root, begun.body.campaignId);
    const frozen = loaded.campaign.frozen;
    assert.equal(frozen.schema, 2);
    assert.equal(frozen.worldMode, 'custom');
    assert.equal(frozen.rulesKit, OPEN_TABLE_ID);
    assert.equal(frozen.stylePack, null);
    assert.equal(frozen.wardrobeGenre, null, 'House GMs keep their classic look');
    const world = readWorld(campaignDir(root, begun.body.campaignId));
    assert.deepEqual(world.sealed.allies ?? [], []);
    const party = JSON.stringify(loaded.state.party ?? []);
    for (const word of packWords()) assert.ok(!party.includes(word), word);
    const members = loaded.state.party?.members ?? {};
    assert.ok(Object.keys(members).length >= 1, party);
    assert.ok(Object.values(members).every(member => member.gm), `only the Game Master companion travels without invited main characters: ${party}`);
});

test('main characters travel with the player and must appear in the opening scene', () => {
    const campaign = { frozen: { schema: 2, worldMode: 'custom', rulesKit: OPEN_TABLE_ID, stylePack: null, genre: OPEN_TABLE_ID } };
    const cast = { members: [
        { id: 'c-guest', name: 'Dehya', role: 'guest' },
        { id: 'c-nahida', name: 'Nahida', role: 'starter' },
        { id: 'c-cyno', name: 'Cyno', role: 'guest' },
    ] };
    assert.deepEqual(openingCastFor(campaign, cast), [{ id: 'c-nahida', name: 'Nahida' }, { id: 'c-guest', name: 'Dehya' }]);
    assert.deepEqual(openingCastFor({ frozen: { genre: 'noir-detective' } }, cast), [], 'pack campaigns keep their own opening');

    const ctx = { kind: 'opening', openingCast: [{ id: 'c-nahida', name: 'Nahida' }, { id: 'c-guest', name: 'Dehya' }] };
    const parsed = { lines: [{ tag: 'narrate', text: 'Lamps glow over the Grand Bazaar. Nahida waits by the fountain.' }] };
    assert.deepEqual(missingOpeningCast(parsed, parsed.lines[0].text, ctx).map(member => member.name), ['Dehya']);
    const spoken = { lines: [...parsed.lines, { tag: 'say', speaker: 'c-guest', text: 'Keep up.' }] };
    assert.deepEqual(missingOpeningCast(spoken, parsed.lines[0].text, ctx), []);
});

test('a typed Surprise brief is the player\'s own world unless a pack is named', () => {
    const own = drawSurprise({ seed: 'abcd1234abcd1234abcd1234abcd1234', draftId: 'bkdraft_1', options: surpriseOptions({ instructions: 'Sumeru City from Genshin Impact' }) });
    assert.equal(own.genre, OPEN_TABLE_ID);
    assert.equal(own.secondaryGenre, null);
    const named = drawSurprise({ seed: 'abcd1234abcd1234abcd1234abcd1234', draftId: 'bkdraft_1', options: surpriseOptions({ instructions: 'A rainy case', genres: ['noir-detective'] }) });
    assert.equal(named.genre, 'noir-detective');
});

test('custom world opening, turn and extraction requests keep the output floor and end on the player', async t => {
    const { accountRoot } = setup(t);
    const requests = [];
    const world = fakeModel();
    const story = ' Lamps glow over the Grand Bazaar while Nahida waits beside the fountain, and a scholar in a green hood watches you from the steps of the House of Daena.';
    const generate = async request => {
        const live = liveChoiceText(request);
        if (live !== null) return { text: live, model: 'mock' };
        const task = request.messages.map(message => message.content).join('\n');
        if (Object.keys(SUMERU).some(marker => task.includes(marker))) return world.generate(request);
        requests.push(request);
        if (/scene-extract/.test(request.stepNamespace)) return { text: 'location: Sumeru City\nnewPerson: Layla | student | sleepy eyes | quiet', model: 'fake' };
        return { text: story, model: 'fake' };
    };
    testing.setNarrator({ generate, binding: world.binding });
    const created = await createDraft(accountRoot, { genre: OPEN_TABLE_ID, premise: { setting: 'Sumeru City', objective: 'Wake the sleepers' } });
    const { id, revision } = created.body.draft;
    await requestWorld(accountRoot, id, { revision });
    await testing.idle();
    const begun = await beginDraft(accountRoot, id, { revision, ...BEGIN });
    await testing.idle();
    const campaignId = begun.body.campaignId;
    const opened = await getCampaign(accountRoot, campaignId);
    await choose(accountRoot, campaignId, { seq: opened.state.seq, choiceId: opened.state.choices.offered[0].id });
    await testing.idle();

    const steps = new Set(requests.map(request => String(request.stepNamespace).split(':').at(-1)));
    assert.ok([...steps].some(step => /opening/.test(step)), [...steps].join(', '));
    assert.ok(steps.has('narration') || [...steps].some(step => /turn|narration/.test(step)), [...steps].join(', '));
    for (const request of requests) {
        assert.ok(request.maxTokens >= BK_OUTPUT_FLOOR, `${request.stepNamespace} asked for ${request.maxTokens}`);
        assert.equal(request.messages.at(-1).role, 'user', `${request.stepNamespace} ended on ${request.messages.at(-1).role}`);
    }
});
