/* global globalThis */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { MOMENT_ART_MAX, detectMoment, momentPeople } from '../src/boxes-and-kitties/art/moments.js';
import { buildMomentPrompt } from '../src/boxes-and-kitties/art/qig.js';
import { listCampaignAssets } from '../src/boxes-and-kitties/art/store.js';
import {
    beginCampaign,
    getCampaign,
    listCampaignArtJobs,
    rememberDirectories,
    setTable,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
);
const QIG_READY = Object.freeze({ enabled: true, provider: 'gptimage', gptImageKey: 'test-key', gptImageModel: 'gpt-image-1', size: '1024x1024' });
const PEOPLE = [
    { name: 'Pip', look: 'a small scout in a green cloak', player: true },
    { name: 'Beau', look: 'a tall cat butler in a tailcoat' },
    { name: 'Ada Marsh', look: 'a harbourmaster in oilskins' },
];

function makeAccount(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-moments-'));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const accountRoot = path.join(base, 'data', 'default-user');
    const avatars = path.join(accountRoot, 'User Avatars');
    const userImages = path.join(accountRoot, 'user', 'images');
    fs.mkdirSync(avatars, { recursive: true });
    fs.mkdirSync(userImages, { recursive: true });
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({ power_user: { personas: {}, persona_descriptions: {} } }));
    rememberDirectories(accountRoot, { root: accountRoot, avatars, userImages });
    return accountRoot;
}

async function waitFor(pred, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await pred()) return true;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    return false;
}

function narrate(accountRoot, id, n, narration) {
    const root = featureRoot(accountRoot);
    const loaded = loadCampaign(root, id);
    commitEvents(root, id, loaded.state, [{ type: 'turn.narrated', turn: n, data: { turn: n, narration, source: 'template' } }], { campaign: loaded.campaign });
}

test('a hug, comfort, celebration or farewell with someone named is a moment; anything else is not', () => {
    const hug = detectMoment({ n: 3, narration: 'The rain eases. Beau throws his arms around you, laughing.' }, PEOPLE);
    assert.deepEqual(
        { key: hug.key, kind: hug.kind, caption: hug.caption, who: hug.who.map(person => person.name) },
        { key: 't3-hug', kind: 'hug', caption: 'A hug', who: ['Beau', 'Pip'] },
    );
    assert.equal(detectMoment({ n: 4, narration: 'Ada Marsh squeezes your hand.' }, PEOPLE).kind, 'comfort');
    assert.equal(detectMoment({ n: 5, narration: 'Cheers go up as Beau raises a glass.' }, PEOPLE).kind, 'celebrate');
    assert.equal(detectMoment({ n: 6, narration: 'Ada Marsh waves goodbye from the quay.' }, PEOPLE).kind, 'farewell');
    // Lines spoken aloud do not count, only what the narration shows.
    assert.equal(detectMoment({ n: 7, lines: [{ tag: 'say', speaker: 'beau', text: 'Beau would hug you if he could.' }, { tag: 'narrate', text: 'The lamp gutters.' }] }, PEOPLE), null);
    assert.equal(detectMoment({ n: 8, narration: 'Pip hugs the cold railing.' }, PEOPLE), null, 'the hero alone is not a moment');
    assert.equal(detectMoment({ n: 9, narration: 'A stranger hugs you.' }, PEOPLE), null, 'nobody the story knows by name');
    assert.equal(detectMoment({ n: 10, narration: 'Beau checks the tide tables and frowns.' }, PEOPLE), null);
});

test('the moment prompt draws the people together where they are, with no text', () => {
    const moment = detectMoment({ n: 3, narration: 'Beau throws his arms around you, laughing.' }, PEOPLE);
    const { prompt, negative } = buildMomentPrompt({
        world: { sealed: { locations: [{ id: 'quay', name: 'Saltmere Quay' }] } },
        state: { scene: { location: 'quay' } },
        moment,
    });
    assert.match(prompt, /^Wide 16:9 visual novel event illustration set in a quay: Beau throws his arms around you, laughing\./);
    assert.doesNotMatch(prompt, /Saltmere/, 'the place name is not there to be painted');
    assert.match(prompt, /Beau: a tall cat butler in a tailcoat\. Pip: a small scout in a green cloak\./);
    assert.match(prompt, /Paint no lettering of any kind/);
    assert.match(negative, /speech bubble/);
});

test('people come from the hero, the Game Master, the cast, the party and invited guests', () => {
    const people = momentPeople({
        state: { sheet: { name: 'Pip' }, party: { members: { tam: { name: 'Tam Wren' } } } },
        world: { sealed: { cast: [{ name: 'Ada Marsh', role: 'harbourmaster' }] } },
        gm: { displayName: 'Beau' },
        cast: { members: [{ name: 'Wren Halloway', description: 'a diver' }] },
    });
    assert.deepEqual(people.map(person => [person.name, person.player]), [
        ['Pip', true], ['Beau', false], ['Ada Marsh', false], ['Tam Wren', false], ['Wren Halloway', false],
    ]);
});

test('opted-in moments are drawn once each, capped, never into a slot, and shown on the table view', async t => {
    const prev = globalThis.DATA_ROOT;
    t.after(() => {
        testing.setQig(null);
        if (prev === undefined) delete globalThis.DATA_ROOT;
        else globalThis.DATA_ROOT = prev;
    });
    delete globalThis.DATA_ROOT;
    const accountRoot = makeAccount(t);
    const calls = [];
    let release = () => {};
    let gate = Promise.resolve();
    testing.setQig({
        settings: QIG_READY,
        runner: async req => {
            calls.push({ kind: req.kind, slot: req.slot, prompt: req.prompt });
            await gate;
            return { bytes: TINY_PNG };
        },
    });
    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const id = begun.body.campaign.id;
    const root = featureRoot(accountRoot);
    const gmName = loadCampaign(root, id).campaign.frozen.gm.displayName;
    const settle = () => waitFor(async () => (await listCampaignArtJobs(accountRoot, id)).pendingCount === 0);

    // Off by default: a hug costs nothing.
    narrate(accountRoot, id, 1, `${gmName} hugs you on the quay.`);
    assert.equal(await testing.queueMomentArt(accountRoot, id), null);
    assert.equal((await getCampaign(accountRoot, id)).moment, null);
    assert.equal(calls.length, 0);

    const seq = loadCampaign(root, id).state.seq;
    const turnedOn = await setTable(accountRoot, id, { seq, moments: true });
    assert.equal(turnedOn.body.state.table.moments, true);
    assert.equal(calls.length, 0, 'turning it on draws nothing by itself');

    // Drawing: one job, a second check while it runs adds nothing.
    gate = new Promise(resolve => { release = resolve; });
    narrate(accountRoot, id, 2, `${gmName} wraps his arms around you.`);
    const first = await testing.queueMomentArt(accountRoot, id);
    assert.equal(first.queued, true);
    assert.equal(first.moment, 't2-hug');
    const again = await testing.queueMomentArt(accountRoot, id);
    assert.equal(again.queued, false);
    assert.equal(again.skipped, 'moment_drawn');
    assert.equal((await getCampaign(accountRoot, id)).moment.status, 'drawing');
    release();
    assert.equal(await settle(), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, 'background');
    assert.match(calls[0].prompt, /visual novel event illustration/);

    const view = await getCampaign(accountRoot, id);
    assert.equal(view.moment.status, 'ready');
    assert.equal(view.moment.key, 't2-hug');
    assert.match(view.moment.url, /\/assets\/qig-/);
    const listed = listCampaignAssets(root, id);
    assert.equal(listed.assets.length, 1);
    assert.deepEqual(listed.assets[0].moment, { key: 't2-hug', kind: 'hug' });
    assert.equal(listed.assets[0].auto, false, 'moments never use the automatic background budget');
    assert.deepEqual(Object.keys(loadCampaign(root, id).state.assets ?? {}), [], 'no slot was assigned');
    assert.equal((await testing.queueMomentArt(accountRoot, id)).skipped, 'moment_drawn', 'a reload or second check never redraws it');

    // A plain turn clears it from the table; the cap holds after MOMENT_ART_MAX pictures.
    narrate(accountRoot, id, 3, 'The fog thickens over the water.');
    assert.equal((await getCampaign(accountRoot, id)).moment, null);
    for (let n = 4; n < 3 + MOMENT_ART_MAX; n++) {
        narrate(accountRoot, id, n, `${gmName} waves goodbye from the stair.`);
        assert.equal((await testing.queueMomentArt(accountRoot, id)).queued, true);
        await settle();
    }
    assert.equal(calls.length, MOMENT_ART_MAX);
    assert.equal(listCampaignAssets(root, id).assets.length, MOMENT_ART_MAX);
    narrate(accountRoot, id, 20, `${gmName} hugs you once more.`);
    assert.equal((await testing.queueMomentArt(accountRoot, id)).skipped, 'moment_budget');
    assert.equal(calls.length, MOMENT_ART_MAX);
});

test('without Quick Image Gen a moment is never queued', async t => {
    t.after(() => testing.setQig(null));
    const accountRoot = makeAccount(t);
    testing.setQig(null);
    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'short', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    await testing.idle();
    const id = begun.body.campaign.id;
    const root = featureRoot(accountRoot);
    await setTable(accountRoot, id, { seq: loadCampaign(root, id).state.seq, moments: true });
    narrate(accountRoot, id, 1, `${loadCampaign(root, id).campaign.frozen.gm.displayName} hugs you.`);
    assert.equal(await testing.queueMomentArt(accountRoot, id), null);
    assert.equal((await getCampaign(accountRoot, id)).moment, null);
});
