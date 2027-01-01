// A campaign build's Bible entries and keepsakes (plan 1.6, 3.5, milestone M11):
// both are frozen into the campaign at Begin as story notes. Bible entries
// reach scene prompts through lore retrieval within its token budget, and no
// World Info book is made or changed; keepsakes show in the opening and on
// the character sheet, never in the inventory, and change no roll.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { exportBuildFile, readBuildFile } from '../src/boxes-and-kitties/builder/transfer.js';
import { BUILD_COUNTS, newBuild, sanitisePartValue, setPart } from '../src/boxes-and-kitties/builder/model.js';
import { BIBLE_BOOK, bibleLore, campaignKeepsakes } from '../src/boxes-and-kitties/builder/notes.js';
import { retrieveLoreForScene } from '../src/boxes-and-kitties/lore.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { readCampaignMeta } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { readBuild as storedBuild } from '../src/boxes-and-kitties/store/builds.js';
import { AT, completeBuild } from './boxes-and-kitties-build-fixture.js';
import { MIRA_TEXT, SEED, call, makeBuild, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { setConfigFilePath } from '../src/util.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

// Lore retrieval counts tokens with the app's own counter, which reads the config.
setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const CHARACTER = { character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'standard' };
const TITLE = completeBuild({ seed: SEED }).parts.premise.value.title;
const BIBLE = [
    { title: 'The Hedge Wardens', kind: 'faction', keys: [TITLE.split(/\s+/).at(-1)], text: 'The Hedge Wardens keep the briar gates and answer to no crown.' },
    { title: 'The Long Frost', kind: 'history', keys: ['frost'], text: 'Forty winters ago the river froze to the sea and the old court fell.' },
];
const KEEPSAKES = [
    { owner: 'player', name: 'Bent tin whistle', about: 'It was a gift from a sister who went to sea.' },
    { owner: 'mira.png', name: 'Lantern', about: 'The lantern she keeps lit.' },
    { owner: 'mira.png', name: 'Brass compass', about: 'Her card says nothing of a compass.' },
];

function fixtureParts({ bible = null, keepsakes = null } = {}) {
    const parts = {};
    for (const [part, record] of Object.entries(completeBuild({ seed: SEED }).parts)) {
        if (record.status === 'empty') continue;
        parts[part] = { value: record.value, status: record.status };
    }
    if (bible) parts.bible = { value: bible, status: 'edited' };
    if (keepsakes) parts.keepsakes = { value: keepsakes, status: 'edited' };
    return parts;
}

async function begin(server, buildId, extra = {}) {
    const made = await call(server, 'POST', '/drafts', { buildId });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const cast = made.data.draft.build.cast;
    const begun = await call(server, 'POST', `/drafts/${made.data.draft.id}/begin`, {
        revision: made.data.draft.revision,
        ...CHARACTER,
        ...(cast ? { castSelection: { id: cast.id, revision: cast.revision, manifestHash: cast.manifestHash } } : {}),
        ...extra,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    await testing.idle();
    return begun.data.campaignId;
}

const promptOf = request => JSON.stringify(request);
const worldsDir = server => path.join(server.accountRoot, 'worlds');

test('the Bible and keepsake limits are pinned: 24 entries of 4,000 characters, four keepsakes each, no bonus', () => {
    assert.equal(BUILD_COUNTS.bibleEntries, 24);
    assert.equal(BUILD_COUNTS.bibleText, 4000);
    assert.equal(BUILD_COUNTS.keepsakesPerOwner, 4);
    const ctx = { advisories: [], errors: [] };
    const entries = Array.from({ length: 25 }, (_, i) => ({ title: `Entry ${i + 1}`, kind: 'custom', keys: [], text: 'x'.repeat(4001) }));
    const bible = sanitisePartValue('bible', entries, ctx);
    assert.equal(bible.length, 24);
    assert.ok(bible.every(entry => entry.text.length === 4000));
    assert.ok(ctx.advisories.includes('bible:trimmed'));
    assert.ok(ctx.advisories.includes('bible.0.text:trimmed'));

    const { build } = newBuild({ id: 'abcdefghijklmnopqrst', seed: SEED, at: AT });
    const four = Array.from({ length: 4 }, (_, i) => ({ owner: 'player', name: `Thing ${i + 1}`, about: '' }));
    assert.equal(setPart(build, 'keepsakes', [...four, ...four.map(item => ({ ...item, owner: 'ally' }))]).parts.keepsakes.value.length, 8);
    assert.throws(() => setPart(build, 'keepsakes', [...four, { owner: 'player', name: 'Fifth', about: '' }]), error => error.code === 'bad_part_value' && error.errors.includes('keepsakes:too_many'));
    assert.throws(() => setPart(build, 'keepsakes', [{ owner: 'player', name: 'Lucky coin', about: '', bonus: { skill: 'luck', value: 2 } }]), error => error.errors.includes('keepsakes.0:bonus'));
});

test('an invited character carries a keepsake only when their card already says so', () => {
    const members = [{ key: 'mira.png', avatar: 'mira.png', name: 'Mira', description: MIRA_TEXT, personality: 'Quiet and stubborn.' }];
    const kept = campaignKeepsakes([...KEEPSAKES, { owner: 'named:mira', name: 'silver hair', about: '' }, { owner: 'named:Hesketh', name: 'Sword', about: '' }, { owner: 'ally', name: 'Map', about: '' }], { player: 'Pip', ally: null, members });
    assert.deepEqual(kept.map(item => [item.owner, item.name]), [['Pip', 'Bent tin whistle'], ['Mira', 'Lantern'], ['Mira', 'silver hair']]);
    assert.equal(kept[0].mine, true);
    assert.equal(kept[1].mine, false);
});

test('an exported build names the keepsake owner by card name only, and an import keeps that name', () => {
    const { build } = newBuild({ id: 'abcdefghijklmnopqrst', seed: SEED, at: AT });
    const withKeepsakes = setPart(build, 'keepsakes', KEEPSAKES.slice(0, 2));
    const file = exportBuildFile(withKeepsakes, { cards: [{ name: 'Mira', role: 'main', fingerprint: null }], names: new Map([['mira.png', 'Mira']]) });
    assert.deepEqual(file.parts.keepsakes.value.map(item => item.owner), ['player', 'named:Mira']);
    assert.equal(JSON.stringify(file).includes('mira.png'), false, 'the account\'s file name for the card stays home');
    const read = readBuildFile(JSON.parse(JSON.stringify(file)));
    assert.deepEqual(read.init.parts.keepsakes.value.map(item => item.owner), ['player', 'named:Mira']);
    assert.deepEqual(exportBuildFile(withKeepsakes).parts.keepsakes.value.map(item => item.owner), ['player', 'named:mira']);
});

test('Bible entries join lore retrieval under the one token budget, and a lorebook of the same name keeps its own', async () => {
    const big = Array.from({ length: 24 }, (_, i) => ({ id: `entry-${i + 1}`, title: `Warden law ${i + 1}`, kind: 'custom', keys: ['warden'], text: `Rule ${i + 1}. ${'The wardens keep the gate. '.repeat(150)}`.slice(0, 4000) }));
    const lore = await bibleLore(big, null, () => assert.fail('no lorebook is read when none is attached'));
    assert.deepEqual(lore.loreConfig, { books: [BIBLE_BOOK], pathfinder: false });
    const result = await retrieveLoreForScene({ loreConfig: lore.loreConfig, preloaded: lore.preloaded, scanText: 'A warden stands at the gate.', tokenBudget: 3000, countTokens: text => Math.ceil(text.length / 4) });
    assert.ok(result.entries.length >= 1 && result.entries.length < 24, String(result.entries.length));
    assert.ok(result.tokens <= 3000, String(result.tokens));
    assert.ok(result.entries.every(entry => entry.book === BIBLE_BOOK));
    const own = await bibleLore(BIBLE, { books: [BIBLE_BOOK], pathfinder: true }, async books => ({ books: {}, entries: [{ uid: 0, world: books[0], key: ['x'], content: 'mine' }], missing: [] }));
    assert.deepEqual(own.loreConfig, { books: [BIBLE_BOOK, `${BIBLE_BOOK} (build)`], pathfinder: true });
    assert.deepEqual(own.preloaded.entries.map(entry => entry.world), [BIBLE_BOOK, `${BIBLE_BOOK} (build)`, `${BIBLE_BOOK} (build)`]);
});

test('Begin freezes the Bible and keepsakes into the campaign: the opening reads both, the sheet shows the keepsakes, and none goes in the inventory', async t => {
    const server = await startServer(t);
    const build = await makeBuild(server, { parts: fixtureParts({ bible: BIBLE, keepsakes: KEEPSAKES }), withCard: true });
    const before = server.model.requests.length;
    const id = await begin(server, build.id);
    const meta = readCampaignMeta(campaignDir(server.root, id));
    assert.deepEqual(meta.bible.map(entry => entry.title), BIBLE.map(entry => entry.title));
    assert.deepEqual(meta.keepsakes, [
        { owner: 'Pip', mine: true, name: 'Bent tin whistle', about: KEEPSAKES[0].about },
        { owner: 'Mira', mine: false, name: 'Lantern', about: KEEPSAKES[1].about },
    ]);
    assert.equal(meta.frozen.bible, undefined, 'the frozen rules terms are unchanged');
    assert.equal(fs.existsSync(worldsDir(server)), false, 'no World Info book is made');

    const opening = server.model.requests.slice(before).filter(request => /:opening/.test(String(request.stepNamespace ?? '')));
    assert.ok(opening.length > 0, 'the opening was written');
    const text = opening.map(promptOf).join('\n');
    assert.ok(text.includes('Bent tin whistle'), 'the keepsake reaches the opening');
    assert.ok(text.includes('Lantern, carried by Mira'), 'an invited character\'s keepsake reaches the opening');
    assert.ok(text.includes('give no bonus and change no roll'));
    assert.ok(text.includes('The Hedge Wardens keep the briar gates'), 'a Bible entry the scene wakes reaches the prompt');
    assert.equal(text.includes('Forty winters ago'), false, 'an entry the scene does not wake stays out');
    assert.equal(text.includes('Brass compass'), false, 'a keepsake the card does not name is left out');

    const view = (await call(server, 'GET', `/campaigns/${id}`)).data;
    assert.deepEqual(view.keepsakes.map(item => item.name), ['Bent tin whistle', 'Lantern']);
    // The inventory holds the usual starting kit and no keepsake: no rules table reads them.
    const names = view.state.sheet.inventory.map(item => item.name);
    assert.ok(names.length > 0);
    assert.equal(names.some(name => /whistle|lantern/i.test(name)), false, JSON.stringify(names));
    assert.equal(JSON.stringify(view).includes('Forty winters ago'), false, 'the Bible is the Game Master\'s reference, not the player\'s view');
    // The build itself keeps every keepsake as written.
    assert.equal(storedBuild(server.root, build.id).build.parts.keepsakes.value.length, 3);
    // 'Keep as a build' brings the Bible and the keepsakes along, an invited character's by card name.
    const kept = await call(server, 'POST', `/builds/from-campaign/${id}`, {});
    assert.equal(kept.status, 201, JSON.stringify(kept.data));
    const again = storedBuild(server.root, kept.data.build.id).build;
    assert.deepEqual(again.parts.bible.value.map(entry => entry.text), BIBLE.map(entry => entry.text));
    assert.deepEqual(again.parts.keepsakes.value.map(item => [item.owner, item.name]), [['player', 'Bent tin whistle'], ['named:Mira', 'Lantern']]);
});

test('a campaign with keepsakes rolls exactly as one without, from the same seed', async t => {
    // A roll is keyed on the campaign's secret seed and its id. Each campaign is begun in an account of its
    // own with the same stream of random bytes, so both get the same seed and the same id; only the build differs.
    let counter = 0;
    t.mock.method(crypto, 'randomBytes', (size, callback) => {
        const out = Buffer.alloc(size);
        for (let at = 0; at < size; at += 32) crypto.createHash('sha256').update(`bk-notes-${counter++}`).digest().copy(out, at);
        if (typeof callback === 'function') return void queueMicrotask(() => callback(null, out));
        return out;
    });
    // Plain prose for every story call: the rolls come from the rules and the seed alone.
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'notes-mock', fingerprint: 'fp-notes' },
        orchestration: 'off',
        storyCalls: 'single',
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            return { text: 'The hedge gate creaks open and the lane runs on under the thorns.\nRain ticks on the leaves while the road waits.', model: 'mock' };
        },
    });
    t.after(() => testing.setNarrator(null));
    const runs = [];
    for (const notes of [{}, { bible: BIBLE, keepsakes: KEEPSAKES.slice(0, 1) }]) {
        counter = 0;
        const server = await startServer(t);
        const build = await makeBuild(server, { parts: fixtureParts(notes) });
        const id = await begin(server, build.id);
        assert.equal(Boolean(readCampaignMeta(campaignDir(server.root, id)).keepsakes), Boolean(notes.keepsakes));
        const rolls = [];
        for (let turn = 0; turn < 3; turn += 1) {
            const view = (await call(server, 'GET', `/campaigns/${id}`)).data;
            assert.ok(view.state.choices?.offered?.length, JSON.stringify({ phase: view.state.phase, turn }));
            const choice = view.state.choices.offered.find(entry => entry.risk !== 'deadly') ?? view.state.choices.offered[0];
            const chosen = await call(server, 'POST', `/campaigns/${id}/choose`, { seq: view.state.seq, choiceId: choice.id });
            assert.equal(chosen.status, 202, JSON.stringify(chosen.data));
            const ruling = chosen.data.ruling;
            assert.ok(ruling?.choiceId, JSON.stringify(chosen.data));
            rolls.push(ruling);
            await testing.idle();
        }
        const final = (await call(server, 'GET', `/campaigns/${id}`)).data;
        runs.push({ id, rolls, sheet: final.state.sheet, clocks: final.state.clocks });
    }
    assert.equal(runs[1].id, runs[0].id);
    assert.ok(runs[0].rolls.every(ruling => Number.isInteger(ruling.roll)), JSON.stringify(runs[0].rolls));
    assert.deepEqual(runs[1], runs[0]);
});
