// The story pictures of the bundled campaigns and kamige: which one shows when, and what stays hidden.
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { buildStoryChapter } from '../scripts/boxes-and-kitties-story-packs.js';
import { ART_MANIFEST, scenarioCoverId, uprightUrlFor } from '../src/boxes-and-kitties/art/manifest.js';
import { matchBackdrop, matchCampaignArt, matchScenarioSprite } from '../src/boxes-and-kitties/art/match.js';
import { artTesting, chapterDir, listArtPacks, PACK_RECEIPT_FILE, resolveArtAsset } from '../src/boxes-and-kitties/art/packs.js';
import { saveCampaignAsset } from '../src/boxes-and-kitties/art/store.js';
import { currentStoryCg, endingStoryCg, seenStoryCgs, storyBackground, storyChapterId, storyIds } from '../src/boxes-and-kitties/art/story-art.js';
import { openStoryPicture, storyPictureList } from '../src/boxes-and-kitties/art/story-view.js';
import { advanceOffers } from '../src/boxes-and-kitties/rules/arc.js';
import { evaluateEnding } from '../src/boxes-and-kitties/rules/endings.js';
import { advance } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { bundledEntry, bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { forgetTellings } from '../src/boxes-and-kitties/store/carry.js';
import { archiveDir, campaignDir, carryPath } from '../src/boxes-and-kitties/store/paths.js';
import { sealCampaign } from '../src/boxes-and-kitties/store/seal.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { begin, ok } from './boxes-and-kitties-kamige-server.js';
import { openRun } from './boxes-and-kitties-kamige-stored.js';
import { finish, requestId, stop } from './boxes-and-kitties-kamige-tellings.js';

const PICTURES = JSON.parse(fs.readFileSync(new URL('../src/boxes-and-kitties/art/story-pictures.json', import.meta.url), 'utf8')).stories;
const WORKROOM = JSON.parse(fs.readFileSync(new URL('../src/boxes-and-kitties/art/workroom-pictures.json', import.meta.url), 'utf8')).stories;
const CROWN = 'crown-of-thistles';
const PEOPLE = JSON.parse(fs.readFileSync(new URL('../scripts/boxes-and-kitties-pack-details.json', import.meta.url), 'utf8')).people;
const KNEADING = bundledKamige().entries['kneading-you'];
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
        const pictures = { ...PICTURES, ...WORKROOM };
        assert.equal(storyIds().length, 18);
        assert.deepEqual(storyIds().sort(), Object.keys(pictures).sort());
        for (const [story, { backgrounds, cgs }] of Object.entries(pictures)) {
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

    it('opens one Stall Goes Dark picture from each route and has an upright Fryer picture for phones', () => {
        const story = 'noon-at-midnight';
        for (const suffix of ['-mecha-kris', '-soraia', '-kovacs', '']) {
            const proof = `ending:the-stall-goes-dark${suffix}`;
            assert.deepEqual(seenStoryCgs(saveWith(proof), story).map(cg => cg.id), ['cg-10ca6f4d67']);
        }
        const fryer = cgOf(story, 'scene:under-the-fryer');
        assert.ok(DRAWN.has(fryer.id));
        assert.match(uprightUrlFor(fryer.id), /variant=phone-portrait/);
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

    it('show the right ending picture for the finale and early losses of every campaign', () => {
        const campaigns = storyIds().filter(id => bundledEntry(id));
        assert.equal(campaigns.length, 14);
        for (const story of campaigns) {
            const { world } = bundledEntry(story);
            const lose = (changes, options = {}) => {
                const state = { status: 'active', mode: 'story', turn: 9, noFights: world.sealed.noFights, flags: {}, scars: [], battles: [], turns: [], choices: { finale: Boolean(options.finale) }, sheet: { health: { now: 5, max: 5 }, resolve: { now: 5, max: 5 } }, clocks: { doom: { now: 2, max: 6 } }, ...changes };
                const finished = { ...state, status: 'archived', ending: evaluateEnding(state, world, options) };
                const pictures = seenStoryCgs(finished, story)
                    .filter(cg => cg.proof.some(proof => proof.startsWith('ending:'))).map(cg => cg.id);
                assert.equal(endingStoryCg(finished, story)?.id, pictures[0], `${story}: ending page and Album agree`);
                return pictures;
            };
            const full = { clocks: { doom: { now: 6, max: 6 } } };
            const finale = { finale: { outcome: 'failure' } };
            const lost = lose({}, finale);
            assert.equal(lost.length, 1, `${story} keeps the picture of its lost finale`);
            const exhaustion = story === 'doors-at-six' ? ['cg-9439fbc9b9'] : [];
            const doom = story === 'the-pale-blue-envelope' ? ['cg-d74046cb99'] : exhaustion;
            assert.deepEqual(lose(full), doom, `${story}: doom in an ordinary turn`);
            assert.deepEqual(lose(full, finale), doom, `${story}: doom on the finale turn`);
            assert.deepEqual(lose({}, { forfeit: true }), [], `${story}: walking away`);
            assert.deepEqual(lose({ sheet: { health: { now: 0, max: 5 }, resolve: { now: 5, max: 5 } } }), exhaustion, `${story}: health`);
            assert.deepEqual(lose({ sheet: { health: { now: 5, max: 5 }, resolve: { now: 0, max: 5 } } }), exhaustion, `${story}: resolve`);
            const classes = new Set(world.sealed.endings.map(ending => ending.class));
            for (const early of ['death', 'broken', 'forfeit']) assert.ok(!classes.has(early), `${story} writes no ending for ${early}`);
        }
    });

    for (const [name, way] of Object.entries({
        'an ordinary turn': { doom: true },
        'an act break': { doom: true, actBreak: true },
        'the finale turn': { doom: true, finale: true },
        'a lost finale': { finale: true },
    })) {
        it(`show the right ending picture everywhere after ${name}`, async t => {
            const { server, id, commit } = await crown(t);
            const lost = cgOf(CROWN, 'ending:end-defeat');
            if (way.finale) commit([{ type: 'choices.offered', data: { turn: 1, set: 1, source: 'template', finale: true, choices: [] } }]);
            if (way.doom) {
                const { now, max } = loadCampaign(server.root, id).state.clocks.doom;
                commit([{ type: 'effects.applied', data: { effects: [{ type: 'doom', value: max - now, source: 'outcome' }], stage: 'outcome' } }]);
            }
            if (way.actBreak) {
                const { state } = loadCampaign(server.root, id);
                commit([{ type: 'act.completed', data: { act: state.act, offers: advanceOffers(state), settled: true } }]);
                const { state: atBreak, game, step } = openRun({ root: server.root }, id);
                step(atBreak, advance(atBreak, game, { seq: atBreak.seq, advanceId: 'hardy' }).events);
            } else {
                const { state, world } = openRun({ root: server.root }, id);
                const ending = evaluateEnding(state, world, way.finale ? { finale: { outcome: 'failure' } } : {});
                commit([{ type: 'ending.triggered', data: { ...ending, at: '2026-12-27T00:00:00.000Z' } }]);
            }
            const { state } = loadCampaign(server.root, id);
            assert.equal(state.ending.id, 'end-defeat', 'the saved ending is the same either way');

            const picture = async () => (await call(server, 'GET', `/campaigns/${id}/story/${lost.id}`)).status;
            const has = list => list.some(entry => entry.id === lost.id);
            const own = !way.doom;
            assert.equal(has((await ok(server, 'GET', `/campaigns/${id}/assets`)).storyPictures), own, 'Workshop');
            const unknown = await call(server, 'GET', `/campaigns/${id}/story/cg-0000000000`);
            if (own) assert.equal((await fetch(`${server.url}/campaigns/${id}/story/${lost.id}`)).status, 200);
            else assert.deepEqual(await call(server, 'GET', `/campaigns/${id}/story/${lost.id}`), unknown);

            sealCampaign(server.root, id);
            const page = await ok(server, 'GET', `/archive/${id}`);
            assert.equal(has(page.storyPictures), own, 'Chronicle');
            assert.equal(Boolean(page.art.plateUprightUrl), own, 'ending page');
            assert.equal(String(page.art.plateUrl).includes(lost.id), own, 'ending page');
            if (!own) assert.equal(await picture(), 404);
        });
    }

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

    it('answer alike in a kamige for a scene still ahead and a made-up name, down to the headers', async t => {
        const server = await startServer(t);
        for (const kamige of [KNEADING, SUPPER]) {
            const story = kamige.scenario.id;
            install(path.dirname(server.accountRoot), storyChapterId(story));
            const id = await begin(server, kamige);
            const ask = async (name, variant) => {
                const response = await fetch(`${server.url}/campaigns/${id}/story/${name}?variant=${variant}`);
                const headers = Object.fromEntries(response.headers);
                delete headers.date;
                return { status: response.status, headers, body: Buffer.from(await response.arrayBuffer()).toString('latin1') };
            };
            const compare = async (when, state) => {
                const reached = new Set(seenStoryCgs(state, story).map(cg => cg.id));
                const { cgs } = PICTURES[story];
                for (const variant of ['full', 'phone', 'phone-portrait']) {
                    const madeUp = await ask('cg-0000000000', variant);
                    assert.equal(madeUp.status, 404);
                    for (const cg of cgs) {
                        const answer = await ask(cg.id, variant);
                        if (reached.has(cg.id)) assert.deepEqual([answer.status, answer.headers['content-type']], [200, 'image/webp'], `${when}: ${cg.id}`);
                        else assert.deepEqual(answer, madeUp, `${when}: ${cg.id}`);
                    }
                }
                return [reached.size, cgs.length - reached.size];
            };
            const [, ahead] = await compare(`${story}, at the start`, loadCampaign(server.root, id).state);
            assert.ok(ahead > 0, `${story} has pictures ahead`);
            if (kamige !== SUPPER) continue;
            const ended = finish(server.root, id, kamige, 'a-place-laid-for-you');
            const [reached, missed] = await compare(`${story}, finished`, ended);
            assert.ok(reached > 0 && missed > 0, `${reached} reached, ${missed} missed`);
        }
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

    it('reads a finished game once for its pictures, and again only when its story has another pack', async t => {
        const server = await startServer(t);
        const dataRoot = path.dirname(server.accountRoot);
        const played = [];
        const lose = [
            [SUPPER, (root, id) => finish(root, id, SUPPER, 'a-place-laid-for-you')],
            [KNEADING, (root, id) => stop(root, id, 'health')],
        ];
        for (const [entry, end] of lose) {
            const id = await begin(server, entry);
            end(server.root, id);
            played.push({ id, story: entry.scenario.id, dir: archiveDir(server.root, id) });
        }
        const album = async () => (await ok(server, 'GET', '/kamige/album')).kamige;
        const reads = async () => {
            const spy = mock.method(fs, 'readFileSync');
            try {
                await album();
                return played.map(({ dir }) => spy.mock.calls.filter(({ arguments: [file] }) => String(file).startsWith(dir) && /state\.json$/.test(String(file))).length);
            } finally {
                spy.mock.restore();
            }
        };
        await album();
        assert.deepEqual(await reads(), [0, 0], 'without a pack there is nothing to look for');

        install(dataRoot, ...played.map(({ story }) => storyChapterId(story)));
        assert.ok((await reads()).every(count => count > 0), 'the packs have arrived');
        assert.deepEqual(await reads(), [0, 0], 'also when a game reached none of its pictures');

        const file = carryPath(server.root, SUPPER.scenario.id);
        const carry = JSON.parse(fs.readFileSync(file, 'utf8'));
        const [name] = Object.keys(carry.pictures);
        for (const mark of [true, 'an earlier pack']) {
            const older = structuredClone(carry);
            delete older.pictures[name];
            older.runs[played[0].id].storyPictures = mark;
            fs.writeFileSync(file, JSON.stringify(older));
            const { pictures } = (await album()).find(entry => entry.id === SUPPER.scenario.id);
            assert.equal(pictures.length, Object.keys(carry.pictures).length, 'a picture the pack gained is found');
        }
        assert.deepEqual(await reads(), [0, 0]);
    });

    it('come with the story people, who keep standing in for themselves once the pack is there', async t => {
        const startingCompanions = {
            'the-pale-blue-envelope': ['ally-unit-44-b-clatter', "Unit 44-B 'Clatter'"],
            'doors-at-six': ['ally-wilf-halloran', 'Wilf Halloran'],
        };
        for (const [story, people] of Object.entries(PEOPLE)) {
            const { cast, allies } = worldOf(story).sealed;
            const names = cast
                .filter(person => !person.houseFace && !(['doors-at-six', 'the-parcel-for-nobody'].includes(story) && ['Miso', 'Taro', 'Nori'].includes(person.name)))
                .map(person => person.name);
            if (startingCompanions[story]) {
                const [id, name] = startingCompanions[story];
                const companion = allies.find(ally => ally.id === id && ally.joinsAct === 1);
                assert.equal(companion?.name, name, `${name} joins ${story} in Act 1`);
                names.push(name);
                const drawing = people.find(person => person.name === name);
                assert.ok(drawing, `${name} has a packed drawing`);
                const installedChapters = new Set([storyChapterId(story)]);
                const hit = matchScenarioSprite({ actor: companion, scenarioId: story, installedChapters });
                assert.equal(hit?.assetId, `${drawing.id}${drawing.neutralSuffix ?? ''}`);
            }
            assert.deepEqual(people.map(person => person.name).sort(), names.sort(), `${story} has a drawing for everyone in it`);
        }
        const server = await startServer(t);
        const dataRoot = path.dirname(server.accountRoot);
        const id = await begin(server, SUPPER);
        const drawn = async () => Object.entries((await ok(server, 'GET', `/campaigns/${id}`)).art.actorSprites ?? {})
            .filter(([, url]) => String(url).includes('sc-twelve-for-supper-'));
        assert.deepEqual(await drawn(), []);
        install(dataRoot, storyChapterId(SUPPER.scenario.id));
        const found = await drawn();
        assert.ok(found.some(([key]) => /^cast:[^:]+$/.test(key)), 'the neutral picture');
        assert.ok(found.some(([key]) => /^cast:[^:]+:worried$/.test(key)), 'and the feelings');
    });
});

describe('Story packs', () => {
    it('are added beside the packs of the first release, which stay as they are', () => {
        const old = ART_MANIFEST.chapters.slice(0, 34);
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify(old.map(({ id, archive, bytes, sha256 }) => [id, archive, bytes, sha256]))).digest('hex');
        assert.equal(fingerprint, '939c4d630718a38d8863ca4e65250c288c2f68e4be3fb4f60d46a2a6c71efe65');
        assert.equal(ART_MANIFEST.artVersion, '1.0.0');
        assert.equal(ART_MANIFEST.releaseTag, 'art-v1.0.0');
        assert.equal(ART_MANIFEST.catalogue.revision, 5);
        const added = ART_MANIFEST.chapters.slice(18);
        assert.deepEqual(added.map(chapter => chapter.id).sort(), ['covers-stories', 'genre-romance', 'people-workroom', ...storyIds().map(storyChapterId)].sort());
        assert.ok(added.every(chapter => chapter.bytes < 48 * 1024 * 1024));
    });

    it('gives both Workroom stories wide and upright covers and backgrounds', () => {
        assert.equal(ART_MANIFEST.chapters.find(chapter => chapter.id === 'people-workroom')?.fileCount, 108);
        for (const [story, fileCount] of [['doors-at-six', 90], ['the-parcel-for-nobody', 164]]) {
            const chapter = ART_MANIFEST.chapters.find(entry => entry.id === storyChapterId(story));
            assert.equal(chapter.fileCount, fileCount);
            assert.ok(chapter.bytes < 48 * 1024 * 1024);
            const installed = new Set([chapter.id]);
            assert.match(uprightUrlFor(scenarioCoverId(story, installed)), /variant=phone-portrait/);
            for (const row of WORKROOM[story].backgrounds) {
                const state = {
                    scene: { location: row.place },
                    ...(row.scenes && { kamige: { scene: { id: row.scenes[0] } } }),
                };
                assert.equal(storyBackground({ state, storyId: story, installedChapters: new Set() }), null);
                assert.equal(storyBackground({ state, storyId: story, installedChapters: installed }).assetId, row.id);
                assert.match(uprightUrlFor(row.id), /variant=phone-portrait/);
            }
        }
    });

    it('offers only proved Workroom moments and opens the drawing chosen for that telling', async t => {
        const server = await startServer(t);
        const dataRoot = path.dirname(server.accountRoot);
        for (const story of Object.keys(WORKROOM)) {
            const chapter = storyChapterId(story);
            install(dataRoot, chapter);
            const campaign = { frozen: { scenario: { id: story }, storyGenders: {} } };
            for (const row of WORKROOM[story].cgs) {
                const request = { dataRoot, variant: 'phone-portrait' };
                assert.equal(openStoryPicture(campaign, saveWith('scene:never-reached'), row.id, request), null);
                for (const [gender, assetId] of Object.entries({ neutral: row.id, ...row.variants })) {
                    if (row.person) campaign.frozen.storyGenders[row.person] = gender;
                    for (const proof of row.proof) {
                        const state = saveWith(proof);
                        const pictures = storyPictureList('workroom-game', campaign, state, dataRoot);
                        assert.ok(pictures.some(picture => picture.id === row.id && picture.uprightUrl?.endsWith(`/${row.id}?variant=phone-portrait`)));
                        const file = openStoryPicture(campaign, state, row.id, request);
                        const variant = resolveArtAsset(assetId, { ...request, storyPicture: true });
                        assert.ok(file && variant);
                        assert.deepEqual(file, variant);
                        if (assetId !== row.id) assert.equal(openStoryPicture(campaign, state, assetId, request), null);
                    }
                }
            }
        }
    });

    it('give a Romance place its own background in both shapes', () => {
        const at = (locationName, chapters) => matchBackdrop({
            descriptor: { id: 'romance', genre: 'romance', locationName, artCue: '' }, installedChapters: new Set(chapters), useArtPacks: true,
        });
        assert.equal(at('Night Market', ['genre-romance']).assetId, 'bg-ro-night-market');
        assert.equal(at('Railway Platform', ['genre-romance']).assetId, 'bg-ro-railway-platform');
        assert.ok(!String(at('Night Market', [])?.assetId).startsWith('bg-ro-'));
        assert.match(uprightUrlFor('bg-ro-night-market'), /variant=phone-portrait/);
    });

    it('leave a person out while one of their drawings is missing', () => {
        const [person] = PEOPLE['twelve-for-supper'];
        const pack = buildStoryChapter({
            id: 'story-twelve-for-supper', title: 'Twelve for Supper', scenario: { id: 'twelve-for-supper', genre: 'gothic-horror' },
            pictures: [], people: [person], expressions: ['pleased', 'worried'],
            findFile: name => (name === `${person.id}-worried.webp` ? null : name), baseUrl: 'https://example.invalid', version: '1.0.0',
        });
        assert.deepEqual(pack.missing, [person.id]);
        assert.equal(pack.chapter, null);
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
