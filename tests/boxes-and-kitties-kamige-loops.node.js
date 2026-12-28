// What one telling of a kamige leaves for the next, and the Album (milestone V8).
// Every later telling here is begun the way a player begins one, through the server.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { readAssetManifest, saveCampaignAsset, writeAssetManifest } from '../src/boxes-and-kitties/art/store.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { getCampaign, listCampaignArtJobs, setTable, testing } from '../src/boxes-and-kitties/service.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { forgetTellings, keepMoments, readAlbumPicture, syncCarry } from '../src/boxes-and-kitties/store/carry.js';
import { armCrash, disarmCrashes } from '../src/boxes-and-kitties/store/crash-points.js';
import { archiveDir, campaignDir, carryPath, featureRoot, kamigeSlotsDir, readRecordPath } from '../src/boxes-and-kitties/store/paths.js';
import { readReading } from '../src/boxes-and-kitties/store/reading.js';
import { sealCampaign } from '../src/boxes-and-kitties/store/seal.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { playKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { ENDINGS, player, start } from './boxes-and-kitties-kamige-reader.js';
import { begin, ok, settledState } from './boxes-and-kitties-kamige-server.js';
import { openRun } from './boxes-and-kitties-kamige-stored.js';
import { finish, later, open, requestId, stop } from './boxes-and-kitties-kamige-tellings.js';

const BAKERY = bundledKamige().entries['kneading-you'];
const SUPPER = bundledKamige().entries['twelve-for-supper'];
const SECRET = 'noor-works-for-the-landlord';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const again = async (server, id) => (await ok(server, 'POST', `/archive/${id}/restart`, { from: 'beginning', requestId: requestId(), confirm: true })).id;
const album = async (server, id) => (await ok(server, 'GET', '/kamige/album')).kamige.find(entry => entry.id === id);
const carriedBy = (root, id) => openRun({ root }, id).state.kamige.carried;
const titleOf = (story, id) => story.world.sealed.endings.find(ending => ending.id === id).title;

async function place(t) {
    const server = await startServer(t);
    return { server, root: featureRoot(server.accountRoot) };
}

describe('The tellings of a kamige', () => {
    for (const ending of ['a-very-good-reference', 'see-you-at-the-terminus']) {
        it(`opens Noor's story after '${ending}', and plays it to both its endings`, async t => {
            const { server, root } = await place(t);
            const first = await begin(server, BAKERY);
            assert.equal(carriedBy(root, first), null, 'a first telling remembers nothing');
            finish(root, first, BAKERY, ending);
            const second = await again(server, first);
            assert.equal(carriedBy(root, second).telling, 2);
            assert.ok(carriedBy(root, second).facts.includes(SECRET));
            finish(root, second, BAKERY, 'declared-interest');
            const third = await begin(server, BAKERY);
            assert.equal(carriedBy(root, third).telling, 3, 'New kamige begins a telling as Play again does');
            finish(root, third, BAKERY, 'satisfactory-with-notes');
            const found = await album(server, BAKERY.scenario.id);
            assert.deepEqual(found.endings.map(entry => entry.title), [ending, 'declared-interest', 'satisfactory-with-notes'].map(id => titleOf(BAKERY, id)));
        });
    }

    it('keeps Noor\'s story shut after the solo ending and after an early stop', async t => {
        const { server, root } = await place(t);
        const first = await begin(server, BAKERY);
        finish(root, first, BAKERY, 'the-light-in-the-window');
        const second = await again(server, first);
        stop(root, second, 'resolve');
        const third = await again(server, second);
        const carried = carriedBy(root, third);
        assert.deepEqual([carried.telling, carried.routes, carried.endings], [3, ['own'], ['the-light-in-the-window']]);
        const found = await album(server, BAKERY.scenario.id);
        assert.equal(found.endings.length, 1);
        assert.deepEqual(found.early.map(entry => entry.title), [BAKERY.world.sealed.kamige.earlyEndings.resolve.title]);
        assert.equal([...found.endings, ...found.early].some(entry => entry.opens), false);
    });

    it('reaches \'Thirteen for Supper\' only by what the two other stories taught', async t => {
        const { server, root } = await place(t);
        const { prefer } = ENDINGS['twelve-for-supper']['thirteen-for-supper'];
        const first = await begin(server, SUPPER);
        const alone = open(root, first);
        playKamige(alone, player(alone.world, { prefer }), { solve: true });
        assert.notEqual(alone.state.ending.id, 'thirteen-for-supper', 'the same answers fail in a first telling');
        sealCampaign(root, first, { at: later() });
        const second = await again(server, first);
        finish(root, second, SUPPER, 'two-tickets-out');
        const third = await again(server, second);
        finish(root, third, SUPPER, 'an-empty-grave');
        const fourth = await again(server, third);
        const { facts, telling } = carriedBy(root, fourth);
        assert.equal(telling, 4);
        for (const fact of ['bryony-held-rumia-down', 'rumia-was-buried-alive']) assert.ok(facts.includes(fact), fact);
        const { state } = await ok(server, 'GET', `/campaigns/${fourth}`);
        assert.ok(state.kamige.earlier.length >= 2, 'the Journal has them');
        assert.equal(state.revealedFacts.some(fact => facts.includes(fact.id)), false, 'they are no evidence');
        finish(root, fourth, SUPPER, 'thirteen-for-supper');
    });

    it('counts an ending at once, and opens what it unlocks in the next telling only', async t => {
        const { server, root } = await place(t);
        const id = BAKERY.scenario.id;
        const first = await begin(server, BAKERY);
        const { seq } = await settledState(server, first);
        await ok(server, 'POST', `/campaigns/${first}/save`, { seq, slot: '1', requestId: requestId(), confirm: true });
        finish(root, first, BAKERY, 'both-names-on-the-door');
        const loaded = (await ok(server, 'POST', `/campaigns/${first}/load`, { slot: '1', requestId: requestId(), confirm: true })).id;
        assert.equal(carriedBy(root, loaded), null, 'a save plays on with the set its telling began with');
        let found = await album(server, id);
        assert.equal(found.endings.length, 1);
        assert.equal(found.endings[0].opens, true);
        assert.deepEqual((await ok(server, 'GET', `/archive/${first}`)).album, { again: false, opens: true });
        finish(root, loaded, BAKERY, 'both-names-on-the-door');
        assert.deepEqual((await ok(server, 'GET', `/archive/${loaded}`)).album, { again: true, opens: false });
        const next = await again(server, loaded);
        assert.deepEqual([carriedBy(root, next).telling, carriedBy(root, next).routes], [2, ['toby']], 'one telling, though it ended twice');
        found = await album(server, id);
        assert.equal(found.endings[0].opens, false, 'it is open now');
        const { bundled } = await ok(server, 'GET', '/scenarios?kind=kamige');
        assert.deepEqual(bundled.filter(card => card.finished).map(card => card.id), [id]);
        const { items, total } = await ok(server, 'GET', '/archive?kind=kamige');
        assert.deepEqual([total, items[0].kamigeId, items[0].found], [1, id, [titleOf(BAKERY, 'both-names-on-the-door')]]);
    });

    it('never sends the name of an ending or a story that was not found', async t => {
        const { server, root } = await place(t);
        const first = await begin(server, SUPPER);
        finish(root, first, SUPPER, 'the-first-bus-home');
        const sent = JSON.stringify([await ok(server, 'GET', '/kamige/album'), await ok(server, 'GET', '/archive?kind=kamige'), await ok(server, 'GET', `/archive/${first}`)]);
        const found = await album(server, SUPPER.scenario.id);
        assert.equal(found.total, 7);
        for (const ending of [...SUPPER.world.sealed.endings, ...BAKERY.world.sealed.endings].filter(entry => entry.id !== 'the-first-bus-home')) {
            assert.equal(sent.includes(ending.title), false, ending.title);
        }
        for (const title of ['The Shop With the Lamp On', 'What the Sexton Buried']) assert.equal(sent.includes(title), false, title);
    });

    it('forgets the Album, what carries over and what was read, and nothing else', async t => {
        const { server, root } = await place(t);
        const id = BAKERY.scenario.id;
        const first = await begin(server, BAKERY);
        finish(root, first, BAKERY, 'both-names-on-the-door');
        const going = await again(server, first);
        const before = carriedBy(root, going);
        const state = await settledState(server, going);
        await ok(server, 'POST', `/campaigns/${going}/save`, { seq: state.seq, slot: '1', requestId: requestId(), confirm: true });
        assert.ok(Object.keys(readReading(root, id)).length);
        const refused = await call(server, 'POST', `/kamige/${id}/forget`, {});
        assert.equal(refused.status, 400);
        await ok(server, 'POST', `/kamige/${id}/forget`, { confirm: true });
        const found = await album(server, id);
        assert.deepEqual([found.endings, found.early, found.stories, found.pictures, found.canForget], [[], [], [], [], false]);
        assert.deepEqual(readReading(root, id), {});
        assert.deepEqual(carriedBy(root, going), before, 'a game in progress keeps remembering');
        assert.ok((await ok(server, 'GET', `/campaigns/${going}/saves`)).slots.find(entry => entry.slot === '1').saved);
        assert.equal((await call(server, 'GET', `/archive/${first}`)).status, 200, 'the finished game stays');
        assert.equal((await call(server, 'POST', `/kamige/${id}/forget`, { confirm: true })).status, 409);
        assert.equal(carriedBy(root, await begin(server, BAKERY)), null, 'the count is back at one');
        finish(root, going, BAKERY, 'request-stop');
        assert.deepEqual((await album(server, id)).endings.map(entry => entry.title), [titleOf(BAKERY, 'request-stop')]);
    });

    it('finishes a Forget that stopped half-way', async t => {
        const { server, root } = await place(t);
        const id = BAKERY.scenario.id;
        for (const point of ['forget:after-write', 'forget:after-clear']) {
            const run = await begin(server, BAKERY);
            finish(root, run, BAKERY, 'both-names-on-the-door');
            syncCarry(root);
            armCrash(point);
            assert.throws(() => forgetTellings(root, id));
            disarmCrashes();
            assert.deepEqual((await album(server, id)).endings, [], point);
            assert.equal(fs.existsSync(readRecordPath(root, id)), false, point);
            assert.equal(JSON.parse(fs.readFileSync(carryPath(root, id), 'utf8')).clearing, undefined);
        }
    });

    it('leads to every telling that found the same ending, and to each one alone', async t => {
        const { server, root } = await place(t);
        const id = BAKERY.scenario.id;
        const ending = 'both-names-on-the-door';
        const foundIn = async () => (await album(server, id)).endings.map(({ archiveId, older = [] }) => [archiveId, ...older.map(entry => [entry.telling, entry.archiveId])]);
        const first = await begin(server, BAKERY);
        const { seq } = await settledState(server, first);
        await ok(server, 'POST', `/campaigns/${first}/save`, { seq, slot: '1', requestId: requestId(), confirm: true });
        finish(root, first, BAKERY, ending);
        const second = await again(server, first);
        finish(root, second, BAKERY, ending);
        assert.deepEqual(await foundIn(), [[second, [1, first]]]);
        assert.equal((await ok(server, 'GET', '/archive?kind=kamige')).items.length, 1, 'the Hall of Records keeps one row');

        const loaded = (await ok(server, 'POST', `/campaigns/${first}/load`, { slot: '1', requestId: requestId(), confirm: true })).id;
        finish(root, loaded, BAKERY, ending);
        assert.deepEqual(await foundIn(), [[loaded, [2, second]]], 'the same telling again is not a third');
        const third = await again(server, second);
        finish(root, third, BAKERY, ending);
        assert.deepEqual(await foundIn(), [[third, [1, loaded], [2, second]]], 'newest first, each with its own number');

        const { title } = (await ok(server, 'GET', `/archive/${loaded}`)).chronicle;
        await ok(server, 'POST', `/archive/${loaded}/remove`, { confirm: title });
        const left = await foundIn();
        assert.deepEqual(left, [[third, [2, second]]], 'a deleted game is not listed, and the others keep their numbers');
        await ok(server, 'GET', `/archive/${second}`);
        await ok(server, 'POST', `/archive/${third}/remove`, { confirm: title });
        assert.deepEqual(await foundIn(), [[second]]);
    });

    it('leads to every telling that was given up the same way', async t => {
        const { server, root } = await place(t);
        const first = await begin(server, SUPPER);
        stop(root, first, 'health');
        const second = await again(server, first);
        stop(root, second, 'health');
        const { early } = await album(server, SUPPER.scenario.id);
        assert.deepEqual(early.map(({ archiveId, older }) => [archiveId, older]), [[second, [{ telling: 1, archiveId: first }]]]);
    });

    it('keeps everything when a finished game is deleted, and still counts its telling', async t => {
        const { server, root } = await place(t);
        const id = BAKERY.scenario.id;
        const first = await begin(server, BAKERY);
        finish(root, first, BAKERY, 'both-names-on-the-door');
        const { title } = (await ok(server, 'GET', `/archive/${first}`)).chronicle;
        await ok(server, 'POST', `/archive/${first}/remove`, { confirm: title });
        const found = await album(server, id);
        assert.deepEqual([found.endings.length, found.endings[0].archiveId, found.stories.length], [1, null, 1]);
        assert.ok(Object.keys(readReading(root, id)).length);
        const carried = carriedBy(root, await begin(server, BAKERY));
        assert.deepEqual([carried.telling, carried.routes], [2, ['toby']]);
        assert.ok(carried.facts.includes(SECRET));
    });

    it('counts one telling however often it ended, and one given up, also when their games are deleted', async t => {
        const { server, root } = await place(t);
        const remove = async id => {
            const { title } = (await ok(server, 'GET', `/archive/${id}`)).chronicle;
            await ok(server, 'POST', `/archive/${id}/remove`, { confirm: title });
        };
        const first = await begin(server, BAKERY);
        const { seq } = await settledState(server, first);
        await ok(server, 'POST', `/campaigns/${first}/save`, { seq, slot: '1', requestId: requestId(), confirm: true });
        finish(root, first, BAKERY, 'both-names-on-the-door');
        const back = (await ok(server, 'POST', `/campaigns/${first}/load`, { slot: '1', requestId: requestId(), confirm: true })).id;
        stop(root, back, 'resolve');
        const second = await again(server, back);
        assert.equal(carriedBy(root, second).telling, 2, 'two endings of one telling');
        await remove(back);

        await ok(server, 'POST', `/campaigns/${second}/forfeit`, { seq: (await settledState(server, second)).seq, confirm: 'forfeit' });
        for (let tries = 0; tries < 100 && (await call(server, 'GET', `/archive/${second}`)).status !== 200; tries++) await new Promise(resolve => setTimeout(resolve, 25));
        await remove(second);
        assert.equal(carriedBy(root, await begin(server, BAKERY)).telling, 3, 'the one given up counts too');
    });

    for (const [story, scene, question, npc, fact, route] of [
        ['kneading-you', 'last-tram-first-loaf', 'kr-chapel', 'billie-oduya', 'line-may-be-cut', 'toby'],
        ['kneading-you', 'the-tasting', 'kr-mothers-loaf', 'tobias-toby-penhallow', 'the-loaf-was-his-mothers', 'toby'],
        ['twelve-for-supper', 'the-bus-does-not-wait', 'tr-blame-the-cat', 'bryony-sallow', 'bryony-has-scratches', 'kit'],
        ['twelve-for-supper', 'twelve-chairs', 'tr-old-custom', 'mrs-agnes-thistlewood', 'twelfth-place-left-handed', 'kit'],
    ]) {
        it(`offers '${question}' first to who remembers it, and never in a first telling`, () => {
            const asked = carried => {
                const play = start(story, { carried });
                playKamige(play, player(play.game.world), { solve: true, until: state => state.kamige.scene.id === scene });
                assert.equal(play.state.kamige.scene.id, scene);
                press(play, play.state.choices.talks.find(card => card.npc === npc));
                return play.state.choices.offered.map(card => card.line?.topic);
            };
            assert.equal(asked({ telling: 2, routes: [route], endings: [], scenes: [], facts: [fact] })[0], `line-${question}`);
            const first = asked(null);
            assert.ok(first.length && !first.includes(`line-${question}`));
        });
    }

    it('keeps a special moment as soon as it is drawn, and after its game is deleted', async t => {
        const { server, root } = await place(t);
        const id = await begin(server, BAKERY);
        const bytes = Buffer.from('a picture');
        saveCampaignAsset(root, id, { bytes, label: 'The first loaf', moment: { key: 't4-embrace', kind: 'embrace' } });
        keepMoments(root, id);
        const [picture] = (await album(server, BAKERY.scenario.id)).pictures;
        assert.equal(picture.label, 'The first loaf');
        const name = picture.url.split('/').at(-1);
        assert.deepEqual(readAlbumPicture(root, BAKERY.scenario.id, name), bytes);
        stop(root, id, 'resolve');
        const { title } = (await ok(server, 'GET', `/archive/${id}`)).chronicle;
        await ok(server, 'POST', `/archive/${id}/remove`, { confirm: title });
        assert.deepEqual((await album(server, BAKERY.scenario.id)).pictures, [picture], 'once, and still there');
        assert.equal((await call(server, 'GET', `/kamige/${BAKERY.scenario.id}/album/${name}`)).status, 200);
    });

    it('loses nothing of earlier tellings when a damaged save list starts anew', async t => {
        const { server, root } = await place(t);
        const story = BAKERY.scenario.id;
        const first = await begin(server, BAKERY);
        finish(root, first, BAKERY, 'both-names-on-the-door');
        const id = await again(server, first);
        const save = async slot => {
            const { seq } = await settledState(server, id);
            await ok(server, 'POST', `/campaigns/${id}/save`, { seq, slot, requestId: requestId(), confirm: true });
        };
        await save('1');
        const kept = async () => JSON.stringify([await album(server, story), carriedBy(root, id), readReading(root, story)]);
        const before = await kept();
        assert.ok(carriedBy(root, id).facts.includes(SECRET));
        fs.writeFileSync(path.join(kamigeSlotsDir(root, id), 'index.json'), '{"schema":"bk.slots/1","slo');
        assert.equal(await kept(), before, 'while the list cannot be read');
        await save('2');
        assert.equal(await kept(), before, 'once a new list has begun');
        const back = (await ok(server, 'POST', `/campaigns/${id}/load`, { slot: '2', requestId: requestId(), confirm: true })).id;
        assert.deepEqual(carriedBy(root, back).facts, JSON.parse(before)[1].facts, 'and after loading from it');
        assert.deepEqual((await album(server, story)).endings.length, 1);
    });

    describe('the special moments of a new telling', () => {
        const draw = (root, id, key, label, bytes = Buffer.from(label)) => {
            saveCampaignAsset(root, id, { bytes, label, moment: { key, kind: 'embrace' } });
            keepMoments(root, id);
        };
        const labels = async server => (await album(server, BAKERY.scenario.id)).pictures.map(picture => picture.label).sort();
        const itemsOf = (root, id) => Object.values(readAssetManifest(campaignDir(root, id)).items);

        /** A finished telling with a portrait and two moments, and the one begun after it. */
        async function twoTellings(t) {
            const { server, root } = await place(t);
            const first = await begin(server, BAKERY);
            saveCampaignAsset(root, first, { bytes: Buffer.from('a face'), kind: 'sprite', label: 'A portrait' });
            draw(root, first, 't4-embrace', 'The first loaf');
            draw(root, first, 't6-embrace', 'The tram');
            finish(root, first, BAKERY, 'both-names-on-the-door');
            return { server, root, first, second: await again(server, first) };
        }

        /** Puts the first telling's moments back into the second, as an older app copied them. */
        function oldCopies(root, first, second) {
            const from = archiveDir(root, first);
            const to = campaignDir(root, second);
            const manifest = readAssetManifest(to);
            for (const item of Object.values(readAssetManifest(from).items).filter(entry => entry.moment)) {
                fs.mkdirSync(path.join(to, 'assets'), { recursive: true });
                fs.copyFileSync(path.join(from, 'assets', `${item.id}.webp`), path.join(to, 'assets', `${item.id}.webp`));
                manifest.items[item.id] = item;
            }
            writeAssetManifest(to, manifest);
        }

        it('are its own: none at first, and the Album shows each moment once', async t => {
            const { server, root, second } = await twoTellings(t);
            assert.deepEqual(itemsOf(root, second).map(item => item.label), ['A portrait'], 'only what it still needs is copied');
            keepMoments(root, second);
            assert.deepEqual(await labels(server), ['The first loaf', 'The tram']);
            draw(root, second, 't4-embrace', 'The second loaf');
            assert.deepEqual(await labels(server), ['The first loaf', 'The second loaf', 'The tram']);
            finish(root, second, BAKERY, 'a-very-good-reference');
            assert.deepEqual(await labels(server), ['The first loaf', 'The second loaf', 'The tram']);
        });

        it('stay with it when a save is loaded', async t => {
            const { server, root, second } = await twoTellings(t);
            const { seq } = await settledState(server, second);
            await ok(server, 'POST', `/campaigns/${second}/save`, { seq, slot: '1', requestId: requestId(), confirm: true });
            draw(root, second, 't4-embrace', 'The second loaf');
            const back = (await ok(server, 'POST', `/campaigns/${second}/load`, { slot: '1', requestId: requestId(), confirm: true })).id;
            assert.deepEqual(itemsOf(root, back).filter(item => item.moment).map(item => item.label), ['The second loaf']);
            keepMoments(root, back);
            assert.deepEqual(await labels(server), ['The first loaf', 'The second loaf', 'The tram']);
        });

        it('do not come back after Forget from a telling begun before it', async t => {
            const { server, root, second } = await twoTellings(t);
            await ok(server, 'POST', `/kamige/${BAKERY.scenario.id}/forget`, { confirm: true });
            keepMoments(root, second);
            finish(root, second, BAKERY, 'a-very-good-reference');
            assert.deepEqual(await labels(server), []);
        });

        // The last telling drew a hug in turn 2, and none in turn 7.
        for (const [turn, older] of [[2, false], [2, true], [7, false], [7, true]]) {
            it(`have all six places to themselves in turn ${turn}${older ? ', also beside copies an older app made' : ''}`, async t => {
                const { server, root } = await place(t);
                const first = await begin(server, BAKERY);
                for (let n = 1; n <= 6; n++) draw(root, first, `t${n}-hug`, `Moment ${n}`);
                finish(root, first, BAKERY, 'both-names-on-the-door');
                const second = await again(server, first);
                if (older) oldCopies(root, first, second);
                testing.setQig({
                    settings: { enabled: true, provider: 'gptimage', gptImageKey: 'test-key', gptImageModel: 'gpt-image-1', size: '1024x1024' },
                    runner: async () => ({ bytes: PIXEL }),
                });
                t.after(() => testing.setQig(null));
                const { seq } = await settledState(server, second);
                await setTable(server.accountRoot, second, { seq, moments: true });
                const loaded = loadCampaign(root, second);
                const narration = `${loaded.campaign.frozen.gm.displayName} hugs you by the ovens.`;
                commitEvents(root, second, loaded.state, [{ type: 'turn.narrated', turn, data: { turn, narration, source: 'template' } }], { campaign: loaded.campaign });
                assert.equal((await getCampaign(server.accountRoot, second)).moment, null, 'the last telling\'s picture is not this one\'s');
                const queued = await testing.queueMomentArt(server.accountRoot, second);
                assert.deepEqual([queued.queued, queued.moment ?? queued.skipped], [true, `t${turn}-hug`]);
                for (let tries = 0; tries < 400 && (await listCampaignArtJobs(server.accountRoot, second)).pendingCount; tries++) await new Promise(resolve => setTimeout(resolve, 10));
                assert.equal((await getCampaign(server.accountRoot, second)).moment.status, 'ready');
                assert.equal((await labels(server)).length, 7);
                assert.equal((await testing.queueMomentArt(server.accountRoot, second)).skipped, 'moment_drawn');
            });
        }

        it('are shown once even when an Album has filed the copy already', async t => {
            const { server, root, first, second } = await twoTellings(t);
            const file = carryPath(root, BAKERY.scenario.id);
            const carry = JSON.parse(fs.readFileSync(file, 'utf8'));
            for (const [name, picture] of Object.entries(carry.pictures)) carry.pictures[name.replace(first, second)] = picture;
            assert.equal(Object.keys(carry.pictures).length, 4);
            fs.writeFileSync(file, JSON.stringify(carry));
            assert.deepEqual(await labels(server), ['The first loaf', 'The tram']);
        });

        it('are told apart from the copies an older app made', async t => {
            const { server, root, first, second } = await twoTellings(t);
            oldCopies(root, first, second);
            keepMoments(root, second);
            assert.deepEqual(await labels(server), ['The first loaf', 'The tram']);
            const { seq } = await settledState(server, second);
            await ok(server, 'POST', `/campaigns/${second}/save`, { seq, slot: '1', requestId: requestId(), confirm: true });
            const back = (await ok(server, 'POST', `/campaigns/${second}/load`, { slot: '1', requestId: requestId(), confirm: true })).id;
            await ok(server, 'POST', `/kamige/${BAKERY.scenario.id}/forget`, { confirm: true });
            finish(root, back, BAKERY, 'a-very-good-reference');
            assert.deepEqual(await labels(server), []);
        });
    });

    for (const recorded of [true, false]) {
        it(`skips a finished game whose folder is gone, ${recorded ? 'after' : 'before'} its ending was kept`, async t => {
            const { server, root } = await place(t);
            const first = await begin(server, BAKERY);
            finish(root, first, BAKERY, 'both-names-on-the-door');
            // Whatever asks for the Album files every ending there is, so the folder has to go first.
            if (recorded) await album(server, BAKERY.scenario.id);
            fs.rmSync(archiveDir(root, first), { recursive: true });
            const second = await begin(server, SUPPER);
            stop(root, second, 'health');
            assert.deepEqual((await ok(server, 'GET', '/archive?kind=kamige')).items.map(row => row.id), [second]);
            assert.equal((await ok(server, 'GET', '/overview?kind=kamige')).archivedCount, 1);
            const found = await album(server, BAKERY.scenario.id);
            assert.deepEqual(found.endings.map(entry => entry.archiveId), recorded ? [null] : []);
            assert.equal((await album(server, SUPPER.scenario.id)).early.length, 1);
            assert.equal(carriedBy(root, await begin(server, SUPPER)).telling, 2);
        });
    }

    for (const [what, spoil] of [
        ['cut short', text => text.slice(0, text.length / 2)],
        ['of the wrong shape', () => JSON.stringify({ schema: 'bk.carry/1', runs: [] })],
    ]) {
        it(`keeps a damaged Album to its own kamige when its file is ${what}`, async t => {
            const { server, root } = await place(t);
            const id = BAKERY.scenario.id;
            const first = await begin(server, BAKERY);
            finish(root, first, BAKERY, 'both-names-on-the-door');
            const other = await begin(server, SUPPER);
            stop(root, other, 'health');
            await album(server, id);
            const file = carryPath(root, id);
            const whole = fs.readFileSync(file, 'utf8');
            const text = spoil(whole);
            fs.writeFileSync(file, text);

            assert.equal((await ok(server, 'GET', '/overview?kind=kamige')).scenarios.length, 2);
            const rows = (await ok(server, 'GET', '/archive?kind=kamige')).items;
            assert.deepEqual(rows.map(row => [row.id, row.found.length]).sort(), [[first, 0], [other, 0]].sort());
            const lost = await album(server, id);
            assert.deepEqual([lost.damaged, lost.title, lost.endings, lost.canForget], [true, BAKERY.scenario.title, [], false]);
            const kept = await album(server, SUPPER.scenario.id);
            assert.deepEqual(['damaged' in kept, kept.early.length], [false, 1]);
            assert.equal(carriedBy(root, await begin(server, SUPPER)).telling, 2, 'the others play as usual');

            const second = await begin(server, BAKERY);
            assert.equal(carriedBy(root, second), null, 'it remembers nothing');
            saveCampaignAsset(root, second, { bytes: PIXEL, label: 'The tram', moment: { key: 't4-embrace', kind: 'embrace' } });
            keepMoments(root, second);
            finish(root, second, BAKERY, 'see-you-at-the-terminus');
            assert.equal((await ok(server, 'GET', `/archive/${second}`)).album, null);
            const refused = await call(server, 'POST', `/kamige/${id}/forget`, { confirm: true });
            assert.equal(refused.status, 409);
            assert.match(JSON.stringify(refused.data), /Couldn't open the Album\. Nothing in it has been lost\. Try again\./);
            assert.equal(fs.readFileSync(file, 'utf8'), text, 'nothing is written over it');

            fs.writeFileSync(file, whole);
            const back = await album(server, id);
            assert.deepEqual([back.endings.length, back.pictures.length, 'damaged' in back], [2, 1, false], 'once it can be read, nothing is missing');
            assert.equal(carriedBy(root, await begin(server, BAKERY)).telling, 3);
        });
    }

    for (const point of [null, 'after-aside', 'after-write']) {
        it(`rebuilds a damaged Album from the finished games${point ? `, also when it stops at '${point}'` : ''}`, async t => {
            const { server, root } = await place(t);
            const id = BAKERY.scenario.id;
            const first = await begin(server, BAKERY);
            saveCampaignAsset(root, first, { bytes: PIXEL, label: 'The tram', moment: { key: 't4-embrace', kind: 'embrace' } });
            finish(root, first, BAKERY, 'both-names-on-the-door');
            const second = await again(server, first);
            finish(root, second, BAKERY, 'see-you-at-the-terminus');
            const before = await album(server, id);
            const facts = [...syncCarry(root).get(id).runs[first].facts].sort();
            const file = carryPath(root, id);
            const text = fs.readFileSync(file, 'utf8').slice(0, 90);
            fs.writeFileSync(file, text);
            const rebuild = () => call(server, 'POST', `/kamige/${id}/rebuild`, { confirm: true });
            const aside = () => fs.readdirSync(path.dirname(file)).filter(name => name.startsWith('carry.damaged-'));

            assert.equal((await call(server, 'POST', `/kamige/${id}/rebuild`, {})).status, 400);
            assert.deepEqual(aside(), []);
            if (point) {
                armCrash(`rebuild:${point}`);
                assert.ok((await rebuild()).status >= 500);
                disarmCrashes();
                assert.ok(aside().every(name => fs.readFileSync(path.join(path.dirname(file), name), 'utf8') === text));
                if (point === 'after-aside') assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file still stands in its place');
            }
            assert.equal((await rebuild()).status, 200);
            assert.ok(aside().length);
            assert.ok(aside().every(name => fs.readFileSync(path.join(path.dirname(file), name), 'utf8') === text), 'the damaged file is kept');
            const found = await album(server, id);
            assert.deepEqual([found.endings.map(entry => entry.title), found.stories, found.total, found.pictures.length], [before.endings.map(entry => entry.title), before.stories, before.total, 1]);
            const carried = carriedBy(root, await begin(server, BAKERY));
            assert.deepEqual([carried.telling, [...carried.routes].sort()], [3, ['billie', 'toby']]);
            assert.deepEqual(facts.filter(fact => !carried.facts.includes(fact)), []);

            const whole = fs.readFileSync(file, 'utf8');
            const kept = aside();
            assert.equal((await rebuild()).status, 200);
            assert.deepEqual([fs.readFileSync(file, 'utf8'), aside()], [whole, kept], 'an Album that can be read is left alone');
        });
    }

    it('answers a kamige it does not know and a picture that is gone', async t => {
        const { server } = await place(t);
        const unknown = await call(server, 'POST', '/kamige/no-such-story/forget', { confirm: true });
        assert.deepEqual([unknown.status, /Only a kamige has an Album/.test(JSON.stringify(unknown.data))], [404, true]);
        assert.equal((await call(server, 'GET', `/kamige/${BAKERY.scenario.id}/album/nothing`)).status, 404);
        assert.equal((await call(server, 'GET', `/kamige/${BAKERY.scenario.id}/album/..%2Fcarry`)).status, 404);
    });

    it('leaves a first telling as it was, beside a record outside every game', async t => {
        const { server, root } = await place(t);
        const id = await begin(server, BAKERY);
        const [begun] = openRun({ root }, id).state ? [fs.readFileSync(path.join(root, 'campaigns', id, 'events.jsonl'), 'utf8')] : [];
        assert.equal(begun.includes('"carried":{'), false);
    });
});
