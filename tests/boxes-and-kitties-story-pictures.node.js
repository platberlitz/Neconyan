// The story pictures of the bundled campaigns and kamige: which one shows when, and what stays hidden.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ART_MANIFEST } from '../src/boxes-and-kitties/art/manifest.js';
import { matchCampaignArt } from '../src/boxes-and-kitties/art/match.js';
import { artTesting, chapterDir, listArtPacks, PACK_RECEIPT_FILE, resolveArtAsset } from '../src/boxes-and-kitties/art/packs.js';
import { saveCampaignAsset } from '../src/boxes-and-kitties/art/store.js';
import { currentStoryCg, seenStoryCgs, storyBackground, storyChapterId, storyIds } from '../src/boxes-and-kitties/art/story-art.js';
import { bundledEntry, bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { forgetTellings } from '../src/boxes-and-kitties/store/carry.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { begin, ok } from './boxes-and-kitties-kamige-server.js';
import { finish, requestId } from './boxes-and-kitties-kamige-tellings.js';

const PICTURES = JSON.parse(fs.readFileSync(new URL('../src/boxes-and-kitties/art/story-pictures.json', import.meta.url), 'utf8')).stories;
const CROWN = 'crown-of-thistles';
const SUPPER = bundledKamige().entries['twelve-for-supper'];
const DRAWN = new Set(ART_MANIFEST.assets.map(asset => asset.id));
const worldOf = id => (bundledEntry(id) ?? bundledKamige().entries[id]).world;
const cgOf = (story, proof) => PICTURES[story].cgs.find(cg => cg.proof.includes(proof));
const placeOf = (story, place, puzzle) => PICTURES[story].backgrounds.find(row => row.place === place && row.puzzle === puzzle);

/** Writes a pack folder as a finished download leaves it. The contents are blank; the sizes are real. */
function install(dataRoot, ...ids) {
    for (const id of ids) {
        const chapter = ART_MANIFEST.chapters.find(entry => entry.id === id);
        const dir = chapterDir(id, dataRoot);
        fs.mkdirSync(dir, { recursive: true });
        for (const file of chapter.files) fs.writeFileSync(path.join(dir, file.file), Buffer.alloc(file.bytes));
        fs.writeFileSync(path.join(dir, PACK_RECEIPT_FILE), JSON.stringify({
            schema: 'bk.art-pack-receipt/1', version: ART_MANIFEST.artVersion, chapter: id,
            installedAt: '2026-12-27T00:00:00.000Z', bytes: chapter.bytes, fileCount: chapter.fileCount,
        }));
    }
    artTesting.reset();
}

/** The least a save has to hold for one proof. */
function saveWith(proof) {
    const [kind, id] = proof.split(':');
    const state = { status: 'active', mode: 'story', turn: 4, flags: {}, battles: [], choices: { finale: false }, turns: [] };
    const kamige = extra => ({ ...state, kamige: { scene: null, past: [], bonds: {}, solved: {}, ...extra } });
    switch (kind) {
        case 'battle': return { ...state, battles: [{ encounterId: id }] };
        case 'flag': return { ...state, flags: { [id]: true } };
        case 'finale': return { ...state, choices: { finale: true } };
        case 'ending': return { ...state, status: 'ended', ending: { id } };
        case 'scene': return kamige({ past: [id] });
        case 'heart': return kamige({ bonds: { someone: { events: [{ id }] } } });
        default: return kamige({ solved: { [id]: 'solved' } });
    }
}

async function crown(t, { packs = true } = {}) {
    const server = await startServer(t);
    const dataRoot = path.dirname(server.accountRoot);
    if (packs) install(dataRoot, storyChapterId(CROWN));
    const id = await begin(server, bundledEntry(CROWN));
    const commit = events => {
        const { state, campaign } = loadCampaign(server.root, id);
        return commitEvents(server.root, id, state, events.map(event => ({ turn: state.turn, ...event })), { campaign });
    };
    const flag = name => ({ type: 'effects.applied', data: { effects: [{ type: 'flag.set', id: name, source: 'puzzle' }], stage: 'outcome' } });
    const tell = (n, narration) => ({ type: 'turn.narrated', turn: n, data: { turn: n, narration, source: 'template' } });
    const won = turn => [
        { type: 'choice.locked', turn, data: { turn, set: 1, choiceId: 'a' } },
        { ...flag('wil_harrow_trusts_you'), turn },
        tell(turn, 'He holds out the reins.'),
    ];
    return { server, dataRoot, id, commit, tell, won, view: () => ok(server, 'GET', `/campaigns/${id}`) };
}

describe('Story pictures', () => {
    it('name only places, scenes and events that exist in their story', () => {
        assert.equal(storyIds().length, 14);
        for (const [story, { backgrounds, cgs }] of Object.entries(PICTURES)) {
            const world = JSON.stringify(worldOf(story));
            const known = id => assert.ok(world.includes(`"${id}"`), `${story}: ${id}`);
            for (const row of backgrounds) [row.place, row.puzzle, ...(row.scenes ?? [])].filter(Boolean).forEach(known);
            for (const { proof } of cgs) proof.filter(entry => entry !== 'finale').forEach(entry => known(entry.split(':')[1]));
        }
    });

    it('open on their own proof and on nothing else', () => {
        for (const [story, { cgs }] of Object.entries(PICTURES)) {
            for (const proof of cgs.flatMap(cg => cg.proof)) {
                const expected = cgs.filter(cg => cg.proof.includes(proof) && DRAWN.has(cg.id)).map(cg => cg.id);
                assert.deepEqual(seenStoryCgs(saveWith(proof), story).map(cg => cg.id), expected, `${story}: ${proof}`);
            }
        }
        assert.deepEqual(seenStoryCgs(saveWith('ending:health'), CROWN), [], 'an early loss keeps the shared plate');
        const failed = { ...saveWith('scene:x'), kamige: { scene: null, past: [], bonds: {}, solved: { 'never-reached': 'failed' } } };
        assert.deepEqual(seenStoryCgs(failed, 'twelve-for-supper'), []);
    });

    it('follow the place, and a solved puzzle changes it', () => {
        const installedChapters = new Set([storyChapterId(CROWN)]);
        const at = (location, extra) => storyBackground({ state: { scene: { location }, ...extra }, storyId: CROWN, installedChapters })?.assetId;
        assert.equal(at('greyheather-moor'), placeOf(CROWN, 'greyheather-moor').id);
        assert.equal(at('the-thornwood-barrow'), placeOf(CROWN, 'the-thornwood-barrow').id);
        const puzzles = status => ({ adventure: { puzzles: { 'pz-2': { status } } } });
        assert.equal(at('the-thornwood-barrow', puzzles('open')), placeOf(CROWN, 'the-thornwood-barrow').id);
        assert.equal(at('the-thornwood-barrow', puzzles('solved')), placeOf(CROWN, 'the-thornwood-barrow', 'pz-2').id);
        assert.equal(at('nowhere'), undefined);
        assert.equal(storyBackground({ state: { scene: { location: 'greyheather-moor' } }, storyId: CROWN, installedChapters: new Set() }), null);
    });

    it('follow the open scene of a kamige', () => {
        const story = 'kneading-you';
        for (const row of PICTURES[story].backgrounds) {
            for (const scene of row.scenes ?? []) {
                const state = { scene: { location: row.place }, kamige: { scene: { id: scene, done: [] }, past: [] } };
                assert.equal(storyBackground({ state, storyId: story, installedChapters: new Set([storyChapterId(story)]) }).assetId, row.id, scene);
            }
        }
    });

    it('show a battle picture only before the first move of its battle, and none that was passed earlier', () => {
        const encounter = 'enc-first-blood';
        const running = { ...saveWith('finale'), choices: {}, mode: 'battle', battle: { encounterId: encounter } };
        assert.equal(currentStoryCg(running, CROWN).id, cgOf(CROWN, `battle:${encounter}`).id);
        assert.equal(currentStoryCg({ ...running, battle: { encounterId: encounter, round: 1 } }, CROWN).id, cgOf(CROWN, `battle:${encounter}`).id);
        assert.equal(currentStoryCg({ ...running, battle: { encounterId: encounter, round: 2 } }, CROWN), null);
        assert.equal(currentStoryCg(saveWith(`battle:${encounter}`), CROWN), null);
        assert.equal(currentStoryCg(saveWith('flag:wil_harrow_trusts_you'), CROWN), null, 'an old save opens nothing by itself');
        const talked = solvedTurn => ({
            ...saveWith('flag:wil_harrow_trusts_you'),
            turn: 5,
            turns: [{ n: 4, effects: [] }],
            adventure: { puzzles: { 'pz-1': { status: 'solved', solvedTurn, def: { rewards: [{ type: 'flag.set', id: 'wil_harrow_trusts_you' }] } } } },
        });
        assert.equal(currentStoryCg(talked(5), CROWN).id, cgOf(CROWN, 'flag:wil_harrow_trusts_you').id, 'a lead solved in a talk');
        assert.equal(currentStoryCg(talked(3), CROWN), null);
    });

    it('stay hidden until the save holds the proof, whatever the storyteller writes', async t => {
        const { server, id, commit, tell, won, view } = await crown(t);
        const trust = cgOf(CROWN, 'flag:wil_harrow_trusts_you');
        const finale = cgOf(CROWN, 'finale');
        const secrets = PICTURES[CROWN].cgs.flatMap(cg => [cg.id, cg.alt]);
        const hidden = (data, allowed = []) => {
            const text = JSON.stringify(data);
            for (const secret of secrets) if (!allowed.includes(secret)) assert.ok(!text.includes(secret), secret);
        };

        commit([tell(1, `Wil Harrow trusts you. ${finale.caption}: the finale begins, and the crown blooms.`)]);
        const first = await view();
        assert.equal(first.moment ?? null, null);
        assert.match(first.art.sceneBg, new RegExp(placeOf(CROWN, first.state.scene.location).id));
        assert.match(first.art.sceneBgUpright, /variant=phone-portrait/);
        hidden(first);
        hidden(await ok(server, 'GET', `/campaigns/${id}/assets`));
        hidden(await ok(server, 'GET', '/art/packs'));
        const unseen = await call(server, 'GET', `/campaigns/${id}/story/${trust.id}`);
        assert.equal(unseen.status, 404);
        assert.deepEqual(await call(server, 'GET', `/campaigns/${id}/story/cg-0000000000`), unseen, 'unseen and unknown answer alike');

        const turn = first.state.turn + 1;
        commit(won(turn));
        const opened = await view();
        assert.equal(opened.moment.kind, 'story');
        assert.equal(opened.moment.caption, trust.caption);
        hidden(opened, [trust.id, trust.alt]);
        for (const url of [opened.moment.url, opened.moment.uprightUrl]) {
            const response = await fetch(server.url + url.replace('/api/boxes-and-kitties', ''));
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('content-type'), 'image/webp');
        }

        commit([tell(turn + 1, 'You ride on.')]);
        assert.equal((await view()).moment ?? null, null, 'the next turn ends it');
        const { storyPictures } = await ok(server, 'GET', `/campaigns/${id}/assets`);
        assert.deepEqual(storyPictures.map(picture => picture.caption), [trust.caption]);
        assert.equal((await call(server, 'GET', `/campaigns/${id}/story/${finale.id}`)).status, 404);
    });

    it('never come from the general picture address', async t => {
        const { server, dataRoot } = await crown(t);
        const { id } = cgOf(CROWN, 'finale');
        assert.equal(resolveArtAsset(id, { dataRoot }).error, 'unknown_asset');
        const known = await call(server, 'GET', `/art/asset/${id}`);
        const unknown = await call(server, 'GET', '/art/asset/cg-0000000000');
        assert.equal(known.status, 404);
        assert.deepEqual(known, unknown);
    });

    it('give way to the player\'s own pictures', async t => {
        const { server, id, commit, won, view } = await crown(t);
        const { state } = await view();
        const slot = `location:${state.scene.location}`;
        const mine = saveCampaignAsset(server.root, id, { bytes: Buffer.from('mine'), label: 'My moor', kind: 'background', source: 'upload', slot });
        commit([{ type: 'asset.assigned', turn: state.turn, data: { slot, asset: mine } }]);
        const turn = state.turn + 1;
        commit(won(turn));
        assert.match((await view()).art.sceneBg, new RegExp(`/campaigns/${id}/assets/`));
        assert.equal((await view()).art.sceneBgUpright ?? null, null, 'no upright drawing of another picture');
        const own = loadCampaign(server.root, id);
        const off = matchCampaignArt({ campaign: own.campaign, state: own.state, world: readWorld(campaignDir(server.root, id)), installedChapters: new Set([storyChapterId(CROWN)]), useArtPacks: false });
        assert.doesNotMatch(String(off.sceneBg), /cb-/);
    });

    it('fall back quietly without the download or without one file', async t => {
        const { server, dataRoot, id, commit, won, view } = await crown(t, { packs: false });
        const { state, art } = await view();
        assert.doesNotMatch(String(art.sceneBg), /cb-/);
        const turn = state.turn + 1;
        commit(won(turn));
        assert.equal((await view()).moment ?? null, null);
        const trust = cgOf(CROWN, 'flag:wil_harrow_trusts_you');
        assert.equal((await call(server, 'GET', `/campaigns/${id}/story/${trust.id}`)).status, 404);

        install(dataRoot, storyChapterId(CROWN));
        assert.equal((await view()).moment.caption, trust.caption, 'a later download shows it at once');
        fs.rmSync(path.join(chapterDir(storyChapterId(CROWN), dataRoot), `${trust.id}.webp`));
        artTesting.reset();
        const broken = await view();
        assert.equal(broken.moment ?? null, null);
        assert.equal((await call(server, 'GET', `/campaigns/${id}/story/${trust.id}`)).status, 404);
    });

    it('stay in the Album across tellings until it is forgotten', async t => {
        const server = await startServer(t);
        const dataRoot = path.dirname(server.accountRoot);
        const story = SUPPER.scenario.id;
        install(dataRoot, storyChapterId(story));
        const album = async () => (await ok(server, 'GET', '/kamige/album')).kamige.find(entry => entry.id === story).pictures;
        const id = await begin(server, SUPPER);
        assert.deepEqual(await album(), []);
        finish(server.root, id, SUPPER, 'a-place-laid-for-you');

        const ending = cgOf(story, 'ending:a-place-laid-for-you');
        const lane = cgOf(story, 'scene:the-lane-at-night');
        const first = await album();
        const labels = first.map(picture => picture.label);
        assert.ok(labels.includes(ending.caption) && labels.includes(lane.caption), labels.join());
        const other = cgOf(story, 'ending:bryony-who');
        assert.ok(!JSON.stringify(first).includes(other.id) && !labels.includes(other.caption));
        const { art } = await ok(server, 'GET', `/archive/${id}`);
        assert.match(art.plateUrl, new RegExp(ending.id));
        const picture = await fetch(server.url + first[0].url.replace('/api/boxes-and-kitties', ''));
        assert.equal(picture.status, 200);

        const second = (await ok(server, 'POST', `/archive/${id}/restart`, { from: 'beginning', requestId: requestId(), confirm: true })).id;
        finish(server.root, second, SUPPER, 'a-place-laid-for-you');
        assert.deepEqual((await album()).map(entry => entry.label).sort(), [...labels].sort(), 'once each');

        fs.rmSync(chapterDir(storyChapterId(story), dataRoot), { recursive: true });
        artTesting.reset();
        const without = (await ok(server, 'GET', '/kamige/album')).kamige.find(entry => entry.id === story);
        assert.equal(without.download, true, 'its pictures are a download away');
        assert.deepEqual(without.pictures, []);
        const said = JSON.stringify({ ...without, endings: [] });
        assert.ok(![...labels, ...PICTURES[story].cgs.map(cg => cg.id)].some(secret => said.includes(secret)), 'nor does it say which they were');
        install(dataRoot, storyChapterId(story));
        assert.deepEqual((await album()).map(entry => entry.label).sort(), [...labels].sort(), 'the moments still count');

        forgetTellings(server.root, story);
        assert.deepEqual(await album(), []);
    });

    it('tells a player who never downloaded them that they are a download, once the story was played', async t => {
        const server = await startServer(t);
        const entry = async () => (await ok(server, 'GET', '/kamige/album')).kamige.find(found => found.id === SUPPER.scenario.id);
        assert.equal((await entry()).download, undefined, 'nothing to say before the first telling');
        finish(server.root, await begin(server, SUPPER), SUPPER, 'a-place-laid-for-you');
        const played = await entry();
        assert.equal(played.download, true);
        assert.deepEqual(played.pictures, [], 'nor a word on which or how many there are');
        install(path.dirname(server.accountRoot), storyChapterId(SUPPER.scenario.id));
        assert.equal((await entry()).download, undefined);
        assert.ok((await entry()).pictures.length > 0);
    });
});

describe('Story packs', () => {
    it('are added beside the packs of the first release, which stay as they are', () => {
        const old = ART_MANIFEST.chapters.slice(0, 18);
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify(old.map(({ id, archive, bytes, sha256 }) => [id, archive, bytes, sha256]))).digest('hex');
        assert.equal(fingerprint, '802c50eb032aae7b2adc065a4aad6b2c152ab6285d55bd6b012edf5f6853fd8e');
        assert.equal(ART_MANIFEST.artVersion, '1.0.0');
        assert.equal(ART_MANIFEST.releaseTag, 'art-v1.0.0');
        assert.equal(ART_MANIFEST.catalogue.revision, 5);
        const added = ART_MANIFEST.chapters.slice(18);
        assert.deepEqual(added.map(chapter => chapter.id).sort(), ['covers-stories', ...storyIds().map(storyChapterId)].sort());
        assert.ok(added.every(chapter => chapter.bytes < 48 * 1024 * 1024));
    });

    it('tell their story and size, and not how many pictures are inside', async t => {
        const server = await startServer(t);
        install(path.dirname(server.accountRoot), 'covers');
        const listing = listArtPacks({ dataRoot: path.dirname(server.accountRoot) });
        assert.equal(listing.packs.filter(pack => pack.installed).map(pack => pack.id).join(), 'covers', 'only the new packs are left to fetch');
        for (const pack of listing.packs.filter(entry => entry.id.startsWith('story-'))) {
            assert.ok(pack.title && pack.bytes > 0);
            assert.ok(!('assetCount' in pack) && !('fileCount' in pack));
        }
    });

    it('describe a story picture as nothing more than that', () => {
        const pictures = ART_MANIFEST.assets.filter(asset => asset.kind.startsWith('story-'));
        assert.ok(pictures.length > 0);
        for (const picture of pictures) {
            assert.match(picture.id, /^c[bg]-[0-9a-f]{10}$/);
            assert.equal(picture.alt, 'Story picture');
            assert.deepEqual(picture.tags, []);
            assert.ok(!('provenance' in picture));
        }
    });
});
