// Saving, loading and ending a kamige through the real server (milestone V7).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { advanceOffers } from '../src/boxes-and-kitties/rules/arc.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { runsOf, syncCarry } from '../src/boxes-and-kitties/store/carry.js';
import { readReading } from '../src/boxes-and-kitties/store/reading.js';
import { readFamilyDraws } from '../src/boxes-and-kitties/store/saves.js';
import { campaignDir, featureRoot, kamigeSlotsDir } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { begin, next, ok, settledState } from './boxes-and-kitties-kamige-server.js';

const STORY = bundledKamige().entries['kneading-you'];
/** The tellings that count for the next one, by their families. */
const endedTellings = (root, key) => [...new Set(runsOf(syncCarry(root).get(key)).map(run => run.family))];
let asked = 0;
const requestId = () => `request-${++asked}`;
const press = async (server, id, state, card) => {
    await ok(server, 'POST', `/campaigns/${id}/choose`, { seq: state.seq, choiceId: card.id });
    return settledState(server, id);
};
const save = (server, id, state, slot, more = {}) => call(server, 'POST', `/campaigns/${id}/save`, { seq: state.seq, slot, requestId: requestId(), confirm: true, ...more });
const load = async (server, id, slot) => (await ok(server, 'POST', `/campaigns/${id}/load`, { slot, requestId: requestId(), confirm: true })).id;
const giveUp = async (server, id) => {
    const { seq } = await settledState(server, id);
    await ok(server, 'POST', `/campaigns/${id}/forfeit`, { seq, confirm: 'forfeit' });
    for (let tries = 0; tries < 100; tries++) {
        if ((await call(server, 'GET', `/archive/${id}`)).status === 200) return;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('never sealed');
};

describe('Saving and loading a kamige through the server', () => {
    it('loads an old chapter break without offering Hardy and goes on with training', async t => {
        const server = await startServer(t);
        const root = featureRoot(server.accountRoot);
        const id = await begin(server, STORY);
        let state = await settledState(server, id);
        for (let steps = 0; state.phase !== 'awaiting-advance'; steps++) {
            assert.ok(steps < 200 && state.status === 'active', 'chapter one ends');
            state = await press(server, id, state, next(state));
        }

        const { campaign, state: stored } = loadCampaign(root, id);
        // Older tellings filed this third offer at the chapter break, even with fights off.
        const offers = advanceOffers({ ...stored, kamige: null });
        const damage = Math.min(9, stored.sheet.health.now - 1);
        assert.ok(damage > 0);
        commitEvents(root, id, stored, [{
            type: 'act.completed',
            turn: stored.turn,
            data: { act: stored.act, settled: true, offers },
        }, {
            type: 'effects.applied',
            turn: stored.turn,
            data: { effects: [{ type: 'health', value: -damage, source: 'physical' }], stage: 'turn' },
        }], { campaign });
        assert.equal((await save(server, id, await settledState(server, id), '1')).status, 201);
        const loaded = await load(server, id, '1');
        assert.ok(loadCampaign(root, loaded).state.advance.offers.some(offer => offer.id === 'hardy'), 'the original record is kept');
        state = await settledState(server, loaded);
        assert.equal(state.phase, 'awaiting-advance');
        assert.deepEqual(state.advance.offers.map(offer => offer.id), ['train-most', 'train-two']);
        assert.equal(state.advance.chapterRecovery, 8);
        const health = state.sheet.health;
        await ok(server, 'POST', `/campaigns/${loaded}/advance`, { seq: state.seq, advanceId: 'train-most', rest: 0 });
        state = await settledState(server, loaded);
        assert.equal(state.act, 2);
        assert.equal(state.phase, 'awaiting-choice');
        assert.deepEqual(state.sheet.health, { now: Math.min(health.max, health.now + 8), max: health.max });
    });

    it('keeps a roll through every load, and rolls afresh in a new telling', async t => {
        const server = await startServer(t);
        const root = featureRoot(server.accountRoot);
        let id = await begin(server, STORY);
        const family = id;
        let state = await settledState(server, id);
        const rolled = () => state.choices.offered.find(card => card.skill && !card.decision && Number.isInteger(card.target));
        for (let steps = 0; !rolled(); steps++) {
            assert.ok(steps < 200, 'a rolled action is offered');
            if (state.phase !== 'awaiting-advance') {
                state = await press(server, id, state, next(state));
                continue;
            }
            const offer = state.advance.offers.find(entry => entry.id === 'train-most');
            assert.ok(offer, 'a fight-free chapter still offers training');
            await ok(server, 'POST', `/campaigns/${id}/advance`, { seq: state.seq, advanceId: offer.id, rest: 0 });
            state = await settledState(server, id);
        }
        const card = rolled();
        assert.equal((await save(server, id, state, '1')).status, 201);
        assert.equal((await save(server, id, state, '1')).data.code ?? 'slot_taken', 'slot_taken');
        const rolls = new Set();
        for (let n = 0; n < 4; n++) {
            state = await settledState(server, id);
            const again = state.choices.offered.find(entry => entry.text === card.text);
            assert.ok(again, 'the same card is offered');
            state = await press(server, id, state, again);
            rolls.add(state.turns.at(-1).ruling?.roll ?? state.turns.at(-1).roll);
            id = await load(server, id, '1');
        }
        assert.equal(rolls.size, 1);
        assert.ok(Number.isInteger([...rolls][0]));
        assert.ok(Object.keys(readFamilyDraws(root, family)).length > 0);

        await giveUp(server, id);
        const seed = campaignSeed(campaignDir(root, id).replace('campaigns', 'archive'));
        const fresh = await ok(server, 'POST', `/archive/${id}/restart`, { from: 'beginning', requestId: requestId(), confirm: true });
        const { data: list } = await call(server, 'GET', `/campaigns/${fresh.id}/saves`);
        assert.equal(list.slots.filter(entry => entry.saved && !entry.auto).length, 0, 'saves of its own');
        assert.equal(Object.keys(readFamilyDraws(root, fresh.id) ?? {}).length, 0);
        assert.notDeepEqual(campaignSeed(campaignDir(root, fresh.id)), seed);
    });

    it('counts every telling that ends once, and only those', async t => {
        const server = await startServer(t);
        const root = featureRoot(server.accountRoot);
        const key = STORY.scenario.id;
        const first = await begin(server, STORY);
        let state = await settledState(server, first);
        assert.equal((await save(server, first, state, '1')).status, 201);
        state = await press(server, first, state, next(state));
        const second = await load(server, first, '1');
        assert.deepEqual(endedTellings(root, key), [], 'a run a load set aside is not an ending');
        assert.equal((await call(server, 'GET', `/archive/${first}`)).status !== 200, true);

        await giveUp(server, second);
        assert.deepEqual(endedTellings(root, key), [first], 'giving up counts');
        let saves = await ok(server, 'GET', `/campaigns/${second}/saves`);
        assert.equal(saves.ended, true);
        const third = await load(server, second, '1');
        saves = await ok(server, 'GET', `/campaigns/${third}/saves`);
        const { art } = await ok(server, 'GET', `/campaigns/${third}`);
        assert.equal(saves.slots.find(entry => entry.slot === '1').saved.picture, art?.sceneBg ?? null, 'a save shows the stage it was made on');
        assert.equal((await call(server, 'GET', `/archive/${second}`)).status, 200, 'the ending is kept');
        await giveUp(server, third);
        assert.deepEqual(endedTellings(root, key), [first], 'ending again after a load is the same telling');

        const open = await begin(server, STORY);
        assert.deepEqual(endedTellings(root, key), [first], 'an unfinished telling does not count');
        const { title: unfinished } = await ok(server, 'GET', `/campaigns/${open}`);
        await ok(server, 'POST', `/campaigns/${open}/remove`, { confirm: unfinished });
        assert.deepEqual(endedTellings(root, key), [first], 'nor does it once it is deleted');

        const other = await begin(server, STORY);
        assert.deepEqual(endedTellings(root, key), [first], 'an unfinished telling does not count');
        await giveUp(server, other);
        assert.deepEqual(endedTellings(root, key).sort(), [first, other].sort());
        const { title } = (await ok(server, 'GET', `/archive/${other}`)).chronicle;
        await ok(server, 'POST', `/archive/${other}/remove`, { confirm: title });
        assert.deepEqual(endedTellings(root, key).sort(), [first, other].sort(), 'a finished one still counts once its game is deleted');
        assert.ok(Object.keys(readReading(root, key)).length > 0, 'what was read stays');
    });

    it('says what to do when a request names no slot, and removes a save', async t => {
        const server = await startServer(t);
        const id = await begin(server, STORY);
        const state = await settledState(server, id);
        const none = await call(server, 'POST', `/campaigns/${id}/save`, { seq: state.seq, requestId: requestId(), confirm: true });
        assert.equal(none.status, 400);
        assert.match(JSON.stringify(none.data), /Choose a slot, then save\./);
        const unknown = await call(server, 'POST', `/campaigns/${id}/load`, { requestId: requestId(), confirm: true });
        assert.match(JSON.stringify(unknown.data), /Choose a save, then load it\./);
        assert.equal((await save(server, id, state, '20')).status, 201);
        const view = await ok(server, 'GET', `/campaigns/${id}`);
        assert.equal(view.save.slots, true);
        assert.equal(view.save.canSave, true, 'saving again is allowed');
        const list = await ok(server, 'DELETE', `/campaigns/${id}/saves/20`);
        assert.equal(list.slots.find(entry => entry.slot === '20').saved, null);
        assert.equal((await call(server, 'DELETE', `/campaigns/${id}/saves/21`)).status, 400);
    });

    it('refuses to remove a save while a page is being written', async t => {
        const server = await startServer(t);
        const root = featureRoot(server.accountRoot);
        const id = await begin(server, STORY);
        const state = await settledState(server, id);
        assert.equal((await save(server, id, state, '1')).status, 201);
        let release;
        let asking;
        const held = new Promise(resolve => { release = resolve; });
        const asked = new Promise(resolve => { asking = resolve; });
        testing.setNarrator({
            binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
            orchestration: 'off',
            generate: async () => {
                // The first request only asks whether the action is possible. Nothing is filed yet.
                if (loadCampaign(root, id).state.phase === 'narrating') {
                    asking();
                    await held;
                }
                return { text: 'The oven ticks as it cools, and the street outside stays quiet.', model: 'mock' };
            },
        });
        t.after(async () => {
            release();
            await testing.idle();
            testing.setNarrator(null);
        });
        const typed = call(server, 'POST', `/campaigns/${id}/choose`, { seq: state.seq, freeAction: 'I look closely at the old oven.' });
        await asked;
        const refused = await call(server, 'DELETE', `/campaigns/${id}/saves/1`);
        const list = await call(server, 'GET', `/campaigns/${id}/saves`);
        // Let go before the checks: a reply still held would keep the server from closing.
        release();
        assert.equal(refused.status, 409);
        assert.match(JSON.stringify(refused.data), /The next page is still being written\. Wait for it, then delete\./);
        const saved = answer => answer.slots.find(entry => entry.slot === '1').saved;
        assert.ok(saved(list.data), 'the save is still there');
        assert.ok((await typed).status < 300);
        await settledState(server, id);
        await testing.idle();
        assert.equal(saved(await ok(server, 'DELETE', `/campaigns/${id}/saves/1`)), null);
    });

    it('opens the Hall and plays on when the save list is damaged, and says so in the list', async t => {
        const server = await startServer(t);
        const root = featureRoot(server.accountRoot);
        const id = await begin(server, STORY);
        let state = await settledState(server, id);
        assert.equal((await save(server, id, state, '1')).status, 201);
        assert.equal('notice' in await ok(server, 'GET', `/campaigns/${id}/saves`), false);
        const data = path.join(kamigeSlotsDir(root, id), 'data');
        const folders = fs.readdirSync(data);
        fs.writeFileSync(path.join(kamigeSlotsDir(root, id), 'index.json'), '{"schema":"bk.slots/1","slo');

        await ok(server, 'GET', '/overview?kind=kamige');
        assert.equal((await ok(server, 'GET', `/campaigns/${id}`)).save.canLoad, true);
        for (let steps = 0; steps < 3; steps++) state = await press(server, id, state, next(state));
        const notice = 'The saves of this kamige cannot be read. They are kept on this device, and saving again starts a new list.';
        const list = await ok(server, 'GET', `/campaigns/${id}/saves`);
        assert.deepEqual([list.notice, list.canSave, list.slots.some(entry => entry.saved)], [notice, true, false]);
        const refused = await call(server, 'POST', `/campaigns/${id}/load`, { slot: '1', requestId: requestId(), confirm: true });
        assert.equal(refused.status, 409);
        assert.ok(JSON.stringify(refused.data).includes(notice));
        assert.equal((await call(server, 'DELETE', `/campaigns/${id}/saves/1`)).status, 409);

        const saved = await save(server, id, state, '2');
        assert.equal(saved.status, 201);
        assert.equal('notice' in saved.data, false, 'a new list has begun');
        assert.deepEqual(folders.filter(name => !fs.readdirSync(data).includes(name)), []);
        const back = await load(server, id, '2');
        fs.writeFileSync(path.join(kamigeSlotsDir(root, id), 'index.json'), '');
        await giveUp(server, back);
        await ok(server, 'GET', '/archive?kind=kamige');
        await ok(server, 'GET', `/archive/${back}`);
    });
});
