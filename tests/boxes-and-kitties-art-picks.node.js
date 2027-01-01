/* global globalThis */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { artPickCatalogue, installedPacksKey, readArtPicks, saveArtPicks, undecidedArtTargets } from '../src/boxes-and-kitties/art/art-picks.js';
import { ART_MANIFEST } from '../src/boxes-and-kitties/art/manifest.js';
import { artPickTargets, matchCampaignArt } from '../src/boxes-and-kitties/art/match.js';
import { artPacksRoot, artTesting, chapterDir, PACK_RECEIPT_FILE } from '../src/boxes-and-kitties/art/packs.js';
import artPickModule from '../src/boxes-and-kitties/modules/art-pick.js';
import { beginCampaign, getCampaign, listCampaignArtAssets, listCampaignArtJobs, rememberDirectories, setTable, testing, getSettings, putSettings } from '../src/boxes-and-kitties/service.js';
import { readAccountArtSettings } from '../src/boxes-and-kitties/store/art-settings.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
);
const QIG_READY = Object.freeze({
    enabled: true, provider: 'gptimage', gptImageKey: 'test-key', gptImageModel: 'gpt-image-1', size: '1024x1024',
});
const AUTO_OFF = Object.freeze({ backgrounds: false, sprites: false, limit: 4 });
const PACKS = new Set(['genre-high-fantasy', 'genre-cosmic-horror']);

const campaign = { id: 'c-test', seed: 7, frozen: { genre: 'high-fantasy' } };

function stateWith(extra = {}) {
    return {
        status: 'active',
        table: { useArtPacks: true, autoArt: { ...AUTO_OFF } },
        scene: { location: 'mill', heading: 'The old mill at dusk' },
        party: { active: ['bram'], members: { bram: { id: 'bram', name: 'Bram', role: 'retired doctor' } } },
        turns: [],
        assets: {},
        ...extra,
    };
}

function targetsFor(state, extra = {}) {
    return artPickTargets({ campaign, state, installedChapters: PACKS, ...extra });
}

function record(id, who, packs = installedPacksKey(PACKS)) {
    return { id, who, packs };
}

function firstOf(kind, genre) {
    return ART_MANIFEST.assets.find(asset => asset.kind === kind && asset.genre === genre).id;
}

test('the model is asked only about pictures that are not drawn automatically', () => {
    const state = stateWith();
    assert.deepEqual(targetsFor(state).map(target => target.key), ['location:mill', 'ally:bram']);
    state.table.autoArt.backgrounds = true;
    assert.deepEqual(targetsFor(state).map(target => target.key), ['ally:bram']);
    state.table.autoArt = { ...AUTO_OFF, sprites: true };
    assert.deepEqual(targetsFor(state).map(target => target.key), ['location:mill']);
    state.table = { useArtPacks: false, autoArt: { ...AUTO_OFF } };
    assert.deepEqual(targetsFor(state), []);
});

test('a picture the player set by hand is never put to the model, an automatic drawing is', () => {
    const manual = stateWith({ assets: {
        'location:mill': { url: '/mill.png', assetId: 'mill-1' },
        'party:bram': { url: '/bram.png', assetId: 'bram-1' },
    } });
    assert.deepEqual(targetsFor(manual), []);
    const auto = stateWith({ assets: { 'location:mill': { url: '/mill.png', assetId: 'mill-1', auto: true } } });
    assert.equal(targetsFor(auto)[0].key, 'location:mill');
});

test('a pick leads over keyword matching and may come from another downloaded genre', () => {
    const state = stateWith();
    const backdrop = firstOf('background', 'cosmic-horror');
    const portrait = firstOf('companion-portrait', 'cosmic-horror');
    const args = { campaign, state, installedChapters: PACKS };
    const keyword = matchCampaignArt(args);
    assert.notEqual(keyword.sceneBgAssetId, backdrop);

    const who = targetsFor(state).find(target => target.key === 'ally:bram').who;
    const artPicks = { 'location:mill': record(backdrop, ''), 'ally:bram': record(portrait, who) };
    const art = matchCampaignArt({ ...args, artPicks });
    assert.equal(art.sceneBgAssetId, backdrop);
    assert.equal(art.sceneBgSource, 'pack');
    assert.match(art.actorSprites['party:bram'], new RegExp(`/${portrait}$`));

    // Automatic drawing on: keyword matching decides again.
    const drawing = stateWith({ table: { useArtPacks: true, autoArt: { backgrounds: true, sprites: true, limit: 4 } } });
    assert.equal(matchCampaignArt({ ...args, state: drawing, artPicks }).sceneBgAssetId, keyword.sceneBgAssetId);
    // A removed pack or a changed person falls back too.
    assert.notEqual(matchCampaignArt({ ...args, installedChapters: new Set(['genre-high-fantasy']), artPicks }).sceneBgAssetId, backdrop);
    const renamed = { ...artPicks, 'ally:bram': record(portrait, 'somebody else') };
    assert.doesNotMatch(String(matchCampaignArt({ ...args, artPicks: renamed }).actorSprites['party:bram'] ?? ''), new RegExp(portrait));
});

test('a pick of none shows no borrowed portrait and leaves the bundled backdrop', () => {
    const state = stateWith({ party: null, battle: { enemies: [{ id: 'e1', name: 'Paper Lantern', archetype: 'brute' }] } });
    const targets = targetsFor(state);
    const foe = targets.find(target => target.type === 'foe');
    assert.ok(foe, 'the foe is put to the model');
    const args = { campaign, state, installedChapters: PACKS };
    assert.ok(matchCampaignArt(args).actorSprites['enemy:e1']);
    const art = matchCampaignArt({ ...args, artPicks: { 'location:mill': record(null, ''), [foe.key]: record(null, foe.who) } });
    assert.equal(art.actorSprites['enemy:e1'], undefined);
    assert.notEqual(art.sceneBgSource, 'pack');
});

test('decided pictures are not asked about again until the installed packs change', () => {
    const args = { campaign, state: stateWith({ party: null }), installedChapters: PACKS };
    const picks = { 'location:mill': record(null, '') };
    assert.equal(undecidedArtTargets(args).length, 1);
    assert.equal(undecidedArtTargets({ ...args, picks }).length, 0);
    assert.equal(undecidedArtTargets({ ...args, picks, installedChapters: new Set([...PACKS, 'genre-noir']) }).length, 1);
    assert.equal(undecidedArtTargets({ ...args, installedChapters: new Set() }).length, 0);
});

test('the catalogue holds installed art only, own genre first, and shrinks for a small context', () => {
    const targets = [{ key: 'location:mill', type: 'scene' }];
    const all = artPickCatalogue({ targets, installedChapters: PACKS, genres: ['high-fantasy'] });
    assert.equal(all.length, 12);
    assert.ok(all.every(entry => entry.type === 'scene' && entry.alt));
    assert.equal(all[0].genre, 'high-fantasy');
    const few = artPickCatalogue({ targets, installedChapters: PACKS, genres: ['high-fantasy'], inputBudget: 3300 });
    assert.ok(few.length > 0 && few.length < all.length);
    assert.ok(few.every(entry => entry.genre === 'high-fantasy'));
});

test('only catalogue ids of the right kind are accepted', () => {
    const ctx = {
        targets: [{ key: 'location:mill', type: 'scene', text: 'mill' }, { key: 'ally:bram', type: 'ally', text: 'Bram' }],
        catalogue: [{ id: 'bg-a', type: 'scene', genre: 'x', alt: 'a' }, { id: 'ally-b', type: 'ally', genre: 'x', alt: 'b' }],
    };
    const check = picks => artPickModule.validate({ picks }, ctx);
    assert.deepEqual(check({ 'location:mill': 'bg-a', 'ally:bram': null }).value, { 'location:mill': 'bg-a', 'ally:bram': null });
    assert.equal(check({ 'location:mill': 'ally-b', 'ally:bram': null }).ok, false);
    assert.equal(check({ 'location:mill': 'bg-invented', 'ally:bram': null }).ok, false);
    assert.equal(check({ 'location:mill': 'bg-a' }).ok, false);
    assert.equal(artPickModule.validate({}, ctx).ok, false);
});

test('a damaged picks file counts as undecided', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-art-picks-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    assert.deepEqual(readArtPicks(dir), {});
    saveArtPicks(dir, { scene: record('bg-a', 'x') });
    assert.equal(readArtPicks(dir).scene.id, 'bg-a');
    fs.writeFileSync(path.join(dir, 'art-picks.json'), '{');
    assert.deepEqual(readArtPicks(dir), {});
});

function makeAccount(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-art-picks-'));
    const previous = globalThis.DATA_ROOT;
    const dataRoot = path.join(base, 'data');
    const accountRoot = path.join(dataRoot, 'test-user');
    const avatars = path.join(accountRoot, 'User Avatars');
    const userImages = path.join(accountRoot, 'user', 'images');
    fs.mkdirSync(avatars, { recursive: true });
    fs.mkdirSync(userImages, { recursive: true });
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({ power_user: { personas: {}, persona_descriptions: {} } }));
    globalThis.DATA_ROOT = dataRoot;
    rememberDirectories(accountRoot, { root: accountRoot, avatars, userImages });
    t.after(async () => {
        await testing.idle();
        testing.setNarrator(null);
        testing.setQig(null);
        if (previous === undefined) delete globalThis.DATA_ROOT;
        else globalThis.DATA_ROOT = previous;
        artTesting.reset();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, dataRoot };
}

function installChapter(dataRoot, id) {
    const chapter = ART_MANIFEST.chapters.find(entry => entry.id === id);
    const dir = chapterDir(id, dataRoot);
    fs.mkdirSync(artPacksRoot(dataRoot), { recursive: true });
    for (const file of chapter.files) {
        const full = path.join(dir, file.file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        const bytes = Buffer.alloc(file.bytes, 0);
        TINY_PNG.copy(bytes);
        fs.writeFileSync(full, bytes);
    }
    fs.writeFileSync(path.join(dir, PACK_RECEIPT_FILE), JSON.stringify({
        schema: 'bk.art-pack-receipt/1', version: ART_MANIFEST.artVersion, chapter: id,
        installedAt: '2026-12-19T00:00:00.000Z', bytes: chapter.bytes, fileCount: chapter.fileCount,
    }));
    artTesting.reset();
}

async function patchArtSettings(accountRoot, patch, expected) {
    const current = await getSettings(accountRoot);
    const saved = await putSettings(accountRoot, { revision: current.revision, patch });
    const readBack = await getSettings(accountRoot);
    for (const view of [saved, readBack]) {
        assert.equal(view.values.useArtPacks, expected.useArtPacks);
        assert.deepEqual(view.values.autoArt, expected.autoArt);
    }
    await testing.idle();
    return saved;
}

const STORY = 'The brass lantern dips as the cellar trapdoor lifts.\nCold stone smells of rain and old cedar while the shadows settle around your paws.';

// Answers art picks with `choose(key)` and leaves every other step to its fallback.
function narratorPicking(choose) {
    const asked = [];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'art-mock', fingerprint: 'fp-art' },
        orchestration: 'off',
        generate: async request => {
            const prompt = JSON.stringify(request.messages ?? request);
            if (!prompt.includes('Choose the downloaded picture')) return { text: STORY, model: 'mock' };
            const keys = [...new Set([...prompt.matchAll(/- ((?:location|ally|foe):[^ ]+|scene) \[(?:scene|ally|foe)\]/g)].map(match => match[1]))];
            asked.push(keys);
            return { text: JSON.stringify({ picks: Object.fromEntries(keys.map(key => [key, choose(key)])) }), model: 'mock' };
        },
    });
    return asked;
}

const BEGIN = Object.freeze({
    scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'short',
    character: { name: 'Rowan', archetype: 'scout' }, accept: true,
});

test('a campaign without automatic drawing shows the backdrop the model chose, asking once', async t => {
    const { accountRoot, dataRoot } = makeAccount(t);
    installChapter(dataRoot, 'genre-cosmic-horror');
    const asked = narratorPicking(key => (key.startsWith('location:') || key === 'scene' ? 'bg-ch-marsh' : null));
    const begun = await beginCampaign(accountRoot, { ...BEGIN, useArtPacks: true, autoArt: { ...AUTO_OFF } });
    const id = begun.body.campaign.id;
    await testing.idle();
    const view = await getCampaign(accountRoot, id);
    assert.equal(asked.length, 1);
    assert.match(view.art.sceneBg, /bg-ch-marsh/);
    assert.equal(view.art.sceneBgSource, 'pack');

    await setTable(accountRoot, id, { seq: view.state.seq, useArtPacks: true });
    await testing.idle();
    assert.equal(asked.length, 1, 'a decided place is not asked about again');
});

test('an unusable answer leaves keyword matching in charge', async t => {
    const { accountRoot, dataRoot } = makeAccount(t);
    installChapter(dataRoot, 'genre-cosmic-horror');
    const asked = narratorPicking(() => 'bg-invented');
    const begun = await beginCampaign(accountRoot, { ...BEGIN, useArtPacks: true, autoArt: { ...AUTO_OFF } });
    await testing.idle();
    const view = await getCampaign(accountRoot, begun.body.campaign.id);
    assert.ok(asked.length > 0, 'the model was asked');
    assert.match(view.art.sceneBg, /bg-ch-harbour/);
});

test('changing global art settings asks the story model again only when downloaded art becomes newly available', async t => {
    const { accountRoot, dataRoot } = makeAccount(t);
    installChapter(dataRoot, 'genre-cosmic-horror');
    const initial = await getSettings(accountRoot);
    assert.equal(initial.values.useArtPacks, true);
    assert.deepEqual(initial.values.autoArt, { backgrounds: false, sprites: false, limit: 4 });
    const asked = narratorPicking(() => 'bg-invented');
    const begun = await beginCampaign(accountRoot, { ...BEGIN });
    assert.equal(begun.status, 201);
    await testing.idle();
    const baseline = asked.length;
    assert.ok(baseline > 0, 'the model was asked when the campaign began');
    let count = baseline;
    const patch = (next, expected) => patchArtSettings(accountRoot, next, expected);

    await patch({ autoArt: { limit: 2 } }, { useArtPacks: true, autoArt: { backgrounds: false, sprites: false, limit: 2 } });
    assert.equal(asked.length, count, 'changing only the picture limit does not clear the wait');
    await patch({ autoArt: { sprites: true } }, { useArtPacks: true, autoArt: { backgrounds: false, sprites: true, limit: 2 } });
    assert.equal(asked.length, count, 'moving one kind to automatic drawing while the other uses downloaded pictures does not clear the wait');
    await patch({ autoArt: { sprites: false } }, { useArtPacks: true, autoArt: { backgrounds: false, sprites: false, limit: 2 } });
    assert.ok(asked.length > count, 'returning a kind to downloaded pictures asks again');
    count = asked.length;
    await patch({ autoArt: { backgrounds: true, sprites: true } }, { useArtPacks: true, autoArt: { backgrounds: true, sprites: true, limit: 2 } });
    assert.equal(asked.length, count, 'setting both kinds to automatic drawing does not clear the wait');
    await patch({ useArtPacks: false }, { useArtPacks: false, autoArt: { backgrounds: true, sprites: true, limit: 2 } });
    assert.equal(asked.length, count, 'turning downloaded pictures off does not clear the wait');
    await patch({ useArtPacks: true }, { useArtPacks: true, autoArt: { backgrounds: true, sprites: true, limit: 2 } });
    assert.equal(asked.length, count, 'turning downloaded pictures on with every kind automatic does not clear the wait');
    await patch({ autoArt: { backgrounds: false } }, { useArtPacks: true, autoArt: { backgrounds: false, sprites: true, limit: 2 } });
    assert.ok(asked.length > count, 'a kind returning to downloaded pictures with packs on asks again');
});

test('a story that overrides automatic drawing still inherits a global downloaded picture switch', async t => {
    const { accountRoot, dataRoot } = makeAccount(t);
    installChapter(dataRoot, 'genre-cosmic-horror');
    const asked = narratorPicking(() => 'bg-invented');
    await patchArtSettings(accountRoot, { useArtPacks: false, autoArt: { backgrounds: true, sprites: true, limit: 4 } },
        { useArtPacks: false, autoArt: { backgrounds: true, sprites: true, limit: 4 } });
    const begun = await beginCampaign(accountRoot, { ...BEGIN, autoArt: { backgrounds: false, sprites: false, limit: 4 } });
    assert.equal(begun.status, 201);
    const id = begun.body.campaign.id;
    await testing.idle();
    assert.equal(asked.length, 0, 'no downloaded pictures while downloads are off');
    let view = await getCampaign(accountRoot, id);
    assert.equal(view.state.table.useArtPacks, false);
    assert.deepEqual(view.state.table.autoArt, { backgrounds: false, sprites: false, limit: 4 });

    await patchArtSettings(accountRoot, { useArtPacks: true },
        { useArtPacks: true, autoArt: { backgrounds: true, sprites: true, limit: 4 } });
    assert.ok(asked.length > 0, 'enabling downloads globally opens the picture choice despite the automatic drawing override');
    const afterOpen = asked.length;
    view = await getCampaign(accountRoot, id);
    assert.equal(view.state.table.useArtPacks, true);
    assert.deepEqual(view.state.table.autoArt, { backgrounds: false, sprites: false, limit: 4 });

    await patchArtSettings(accountRoot, { autoArt: { backgrounds: false } },
        { useArtPacks: true, autoArt: { backgrounds: false, sprites: true, limit: 4 } });
    assert.equal(asked.length, afterOpen, 'a global automatic drawing change does not clear the wait when the story overrides it');
});

test('a story that overrides downloaded pictures still inherits global automatic drawing changes', async t => {
    const { accountRoot, dataRoot } = makeAccount(t);
    installChapter(dataRoot, 'genre-cosmic-horror');
    const asked = narratorPicking(() => 'bg-invented');
    await patchArtSettings(accountRoot, { useArtPacks: false, autoArt: { backgrounds: true, sprites: true, limit: 4 } },
        { useArtPacks: false, autoArt: { backgrounds: true, sprites: true, limit: 4 } });
    const begun = await beginCampaign(accountRoot, { ...BEGIN, useArtPacks: true });
    assert.equal(begun.status, 201);
    const id = begun.body.campaign.id;
    await testing.idle();
    assert.equal(asked.length, 0, 'no downloaded pictures while both kinds are automatic');
    let view = await getCampaign(accountRoot, id);
    assert.equal(view.state.table.useArtPacks, true);
    assert.deepEqual(view.state.table.autoArt, { backgrounds: true, sprites: true, limit: 4 });

    await patchArtSettings(accountRoot, { autoArt: { backgrounds: false } },
        { useArtPacks: false, autoArt: { backgrounds: false, sprites: true, limit: 4 } });
    assert.ok(asked.length > 0, 'turning backgrounds back to downloaded pictures asks the story despite its download override');
    const afterOpen = asked.length;
    view = await getCampaign(accountRoot, id);
    assert.equal(view.state.table.useArtPacks, true);
    assert.deepEqual(view.state.table.autoArt, { backgrounds: false, sprites: true, limit: 4 });

    await patchArtSettings(accountRoot, { useArtPacks: true },
        { useArtPacks: true, autoArt: { backgrounds: false, sprites: true, limit: 4 } });
    assert.equal(asked.length, afterOpen, 'a global download change does not clear the wait when the story overrides it');
});

test('switching mid-campaign stops automatic drawing and hands the choice to the model', async t => {
    const { accountRoot, dataRoot } = makeAccount(t);
    installChapter(dataRoot, 'genre-cosmic-horror');
    const asked = narratorPicking(key => (key.startsWith('location:') || key === 'scene' ? 'bg-ch-cellar' : null));
    let started = 0;
    let aborted = 0;
    testing.setQig({
        settings: QIG_READY,
        runner: ({ signal } = {}) => new Promise((resolve, reject) => {
            started += 1;
            signal?.addEventListener('abort', () => {
                aborted += 1;
                reject(Object.assign(new Error('stopped'), { name: 'AbortError' }));
            }, { once: true });
        }),
    });
    const begun = await beginCampaign(accountRoot, {
        ...BEGIN, useArtPacks: false,
        autoArt: { backgrounds: true, sprites: false, limit: 4 },
        openingArt: { background: true, gm: false },
    });
    const id = begun.body.campaign.id;
    await testing.idle();
    for (let i = 0; i < 300 && !started; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(started > 0, 'automatic drawing is under way');
    assert.equal(asked.length, 0, 'the model is not asked while automatic drawing is on');

    const before = await getCampaign(accountRoot, id);
    const switched = await setTable(accountRoot, id, { seq: before.state.seq, useArtPacks: true, autoArt: { ...AUTO_OFF } });
    assert.equal(switched.status, 200);
    await testing.idle();
    for (let i = 0; i < 300 && (await listCampaignArtJobs(accountRoot, id)).pendingCount; i++) await new Promise(resolve => setTimeout(resolve, 10));

    assert.equal((await listCampaignArtJobs(accountRoot, id)).pendingCount, 0);
    assert.ok(aborted > 0, 'the running drawing was stopped');
    const after = await getCampaign(accountRoot, id);
    assert.equal(after.state.table.autoArt.backgrounds, false);
    assert.match(after.art.sceneBg, /bg-ch-cellar/);
    const assets = await listCampaignArtAssets(accountRoot, id);
    assert.equal((assets.body ?? assets).packDefaults.hasGenrePacks, true);
});

test('global art settings reject malformed booleans and keep separate kinds and cap', async t => {
    const { accountRoot } = makeAccount(t);
    const initial = await getSettings(accountRoot);
    assert.equal(initial.values.openingArt, false);
    assert.deepEqual(initial.values.autoArt, AUTO_OFF);
    await assert.rejects(putSettings(accountRoot, { revision: initial.revision, patch: { openingArt: 'false' } }), { code: 'bad_opening_art' });
    let fresh = await getSettings(accountRoot);
    await assert.rejects(putSettings(accountRoot, { revision: fresh.revision, patch: { autoArt: { backgrounds: 'false', sprites: true } } }), { code: 'bad_auto_art' });
    fresh = await getSettings(accountRoot);
    await assert.rejects(putSettings(accountRoot, { revision: fresh.revision, patch: { autoArt: { backgrounds: true, sprites: true, limit: 9 } } }), { code: 'bad_auto_art' });
    fresh = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: fresh.revision, patch: { autoArt: { backgrounds: true, sprites: false, limit: 2 }, useArtPacks: false, openingArt: true } });
    fresh = await getSettings(accountRoot);
    assert.equal(fresh.values.useArtPacks, false);
    assert.equal(fresh.values.openingArt, true);
    assert.deepEqual(fresh.values.autoArt, { backgrounds: true, sprites: false, limit: 2 });
    await putSettings(accountRoot, { revision: fresh.revision, patch: { autoArt: { sprites: true } } });
    fresh = await getSettings(accountRoot);
    assert.deepEqual(fresh.values.autoArt, { backgrounds: true, sprites: true, limit: 2 });
});

test('malformed saved art settings never opt into spending and accounts stay isolated', async t => {
    const { accountRoot, dataRoot } = makeAccount(t);
    const secondRoot = path.join(dataRoot, 'second-user');
    fs.mkdirSync(secondRoot, { recursive: true });
    fs.mkdirSync(featureRoot(accountRoot), { recursive: true });
    fs.writeFileSync(path.join(featureRoot(accountRoot), 'settings.json'), JSON.stringify({
        schema: 'bk.settings/1',
        revision: 0,
        values: { useArtPacks: 'false', openingArt: 'true', autoArt: { backgrounds: 'true', sprites: 'true', limit: '3' } },
    }));
    const parsed = readAccountArtSettings(featureRoot(accountRoot));
    assert.equal(parsed.useArtPacks, true);
    assert.equal(parsed.openingArt, false);
    assert.deepEqual(parsed.autoArt, { backgrounds: false, sprites: false, limit: 4 });
    const updated = await getSettings(secondRoot);
    await putSettings(secondRoot, { revision: updated.revision, patch: { useArtPacks: false, openingArt: true, autoArt: { backgrounds: true, sprites: false, limit: 2 } } });
    const other = readAccountArtSettings(featureRoot(secondRoot));
    assert.deepEqual(other, { useArtPacks: false, openingArt: true, autoArt: { backgrounds: true, sprites: false, limit: 2 } });
    assert.deepEqual(readAccountArtSettings(featureRoot(accountRoot)), { useArtPacks: true, openingArt: false, autoArt: { backgrounds: false, sprites: false, limit: 4 } });
});

test('old saves follow global art switches while explicit legacy campaigns keep their choices', async t => {
    const { accountRoot } = makeAccount(t);
    const first = await beginCampaign(accountRoot, { ...BEGIN });
    await testing.idle();
    const oldId = first.body.campaign.id;
    const legacy = await beginCampaign(accountRoot, {
        ...BEGIN,
        useArtPacks: false,
        autoArt: { backgrounds: false, sprites: true, limit: 2 },
    });
    await testing.idle();
    const legacyId = legacy.body.campaign.id;
    let settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { useArtPacks: false, autoArt: { backgrounds: true, sprites: false, limit: 3 } } });
    await testing.idle();
    const oldView = await getCampaign(accountRoot, oldId);
    assert.equal(oldView.state.table.useArtPacks, false);
    assert.deepEqual(oldView.state.table.autoArt, { backgrounds: true, sprites: false, limit: 3 });
    const legacyView = await getCampaign(accountRoot, legacyId);
    assert.equal(legacyView.state.table.useArtPacks, false);
    assert.deepEqual(legacyView.state.table.autoArt, { backgrounds: false, sprites: true, limit: 2 });
    settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { useArtPacks: true, autoArt: { backgrounds: false, sprites: true, limit: 4 } } });
    await testing.idle();
    const switched = await getCampaign(accountRoot, oldId);
    assert.equal(switched.state.table.useArtPacks, true);
    assert.deepEqual(switched.state.table.autoArt, { backgrounds: false, sprites: true, limit: 4 });
    const legacyStill = await getCampaign(accountRoot, legacyId);
    assert.deepEqual(legacyStill.state.table.autoArt, { backgrounds: false, sprites: true, limit: 2 });
});

test('a global Kamige follows account art switches after Begin', async t => {
    const { accountRoot } = makeAccount(t);
    let settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { useArtPacks: false, autoArt: { backgrounds: true, sprites: false, limit: 2 } } });
    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'twelve-for-supper',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Rowan', archetype: 'scout' },
        accept: true,
    });
    assert.equal(begun.status, 201);
    await testing.idle();
    const id = begun.body.campaign.id;
    let view = await getCampaign(accountRoot, id);
    assert.equal(view.state.table.useArtPacks, false);
    assert.deepEqual(view.state.table.autoArt, { backgrounds: true, sprites: false, limit: 2 });
    settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { useArtPacks: true, autoArt: { backgrounds: false, sprites: true, limit: 3 } } });
    await testing.idle();
    view = await getCampaign(accountRoot, id);
    assert.equal(view.state.table.useArtPacks, true);
    assert.deepEqual(view.state.table.autoArt, { backgrounds: false, sprites: true, limit: 3 });
});

test('disabling one global art kind cancels its pending job without starting another or waiting for a reload', async t => {
    const { accountRoot, dataRoot } = makeAccount(t);
    installChapter(dataRoot, 'genre-cosmic-horror');
    let started = 0;
    let aborted = 0;
    testing.setQig({
        settings: QIG_READY,
        runner: ({ signal } = {}) => new Promise((resolve, reject) => {
            started += 1;
            signal?.addEventListener('abort', () => {
                aborted += 1;
                reject(Object.assign(new Error('stopped'), { name: 'AbortError' }));
            }, { once: true });
        }),
    });
    testing.setNarrator(narratorPicking(() => 'bg-ch-cellar'));
    let settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { useArtPacks: false, autoArt: { backgrounds: true, sprites: false, limit: 4 } } });
    const begun = await beginCampaign(accountRoot, { ...BEGIN, openingArt: { background: true, gm: false } });
    assert.equal(begun.status, 201);
    const id = begun.body.campaignId ?? begun.body.campaign.id;
    await testing.idle();
    const wait = async check => {
        for (let i = 0; i < 300 && !(await check()); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    };
    await wait(() => started > 0);
    assert.ok(started > 0);
    const beforeToggle = started;
    settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { autoArt: { backgrounds: false, sprites: true, limit: 4 } } });
    await testing.idle();
    await wait(async () => (await listCampaignArtJobs(accountRoot, id)).pendingCount === 0);
    assert.equal((await listCampaignArtJobs(accountRoot, id)).pendingCount, 0);
    assert.ok(aborted > 0);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(started, beforeToggle);
    const view = await getCampaign(accountRoot, id);
    assert.deepEqual(view.state.table.autoArt, { backgrounds: false, sprites: true, limit: 4 });
    settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch: { autoArt: { backgrounds: false, sprites: false, limit: 4 } } });
    await testing.idle();
});
