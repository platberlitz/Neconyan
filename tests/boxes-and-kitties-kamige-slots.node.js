// Saving and loading a kamige freely (milestone V7): twenty slots, automatic
// saves, 'Before your last load', and a server that stops between any two steps.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { listLiveCampaignIds } from '../src/boxes-and-kitties/store/campaign-store.js';
import { armCrash, disarmCrashes } from '../src/boxes-and-kitties/store/crash-points.js';
import { archiveRoot, kamigeHeldDir, kamigeLoadDir, kamigeSlotsDir, readRecordPath } from '../src/boxes-and-kitties/store/paths.js';
import { readReading } from '../src/boxes-and-kitties/store/reading.js';
import { recoverAccount } from '../src/boxes-and-kitties/store/recover.js';
import { readRegister } from '../src/boxes-and-kitties/store/register.js';
import { MANUAL_SLOTS, deleteSlot, keepAutomaticSave, loadFromSlot, publicSlots, saveToSlot } from '../src/boxes-and-kitties/store/save-slots.js';
import { sealCampaign } from '../src/boxes-and-kitties/store/seal.js';
import { playKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { player } from './boxes-and-kitties-kamige-reader.js';
import { beginStored, openRun } from './boxes-and-kitties-kamige-stored.js';
import { AT, makeAccount } from './boxes-and-kitties-store-fixture.js';

const KEY = 'test-scenario';
const read = (run, { until, steps = 600 } = {}) => {
    let n = 0;
    return playKamige(run, player(run.world), { solve: true, tell: false, maxSteps: steps + 1, until: state => until?.(state) || n++ >= steps });
};
const kept = ({ sheet, meters, turn, scene, mode, talk, testimony }) => ({ sheet, meters, turn, scene, mode, talk, testimony });
/** What the player had: the place, the meters, the items and what was under way. */
const place = ({ state }) => structuredClone(kept({
    sheet: { ...state.sheet, portrait: null }, meters: state.kamige.meters, turn: state.turn, scene: state.kamige.scene,
    mode: state.mode, talk: state.adventure.talk ?? null, testimony: state.kamige.testimony ?? null,
}));
let asked = 0;
const load = (account, id, slot, options = {}) => loadFromSlot(account.root, { campaignId: id, slot, requestId: `load-${++asked}`, at: AT, shadowDir: account.shadowDir, ...options });
const save = (account, run, slot, options = {}) => saveToSlot(account.root, run, slot, { at: AT, ...options });
const folders = dir => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const slotOf = (account, family, slot) => publicSlots(account.root, family).find(entry => entry.slot === slot).saved;

describe('Saving and loading a kamige', () => {
    it('keeps twenty saves, replaces one and removes one', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        assert.equal(MANUAL_SLOTS.length, 20);
        for (const slot of MANUAL_SLOTS) await save(account, run, slot);
        const first = slotOf(account, run.id, '3');
        assert.equal(first.turn, run.state.turn);
        assert.ok(first.sceneTitle && first.place);
        read(run, { steps: 6 });
        await assert.rejects(save(account, run, '3'), { code: 'slot_taken' });
        await save(account, run, '3', { replace: true });
        assert.equal(slotOf(account, run.id, '3').turn, run.state.turn);
        assert.equal(folders(path.join(kamigeSlotsDir(account.root, run.id), 'data')).length, 20, 'a replaced save leaves nothing behind');
        await deleteSlot(account.root, run.id, '3');
        assert.equal(slotOf(account, run.id, '3'), null);
        assert.equal(folders(path.join(kamigeSlotsDir(account.root, run.id), 'data')).length, 19);
        await assert.rejects(async () => load(account, run.id, '3'), { code: 'slot_unknown' });
        await assert.rejects(async () => save(account, run, '21'), { code: 'slot_unknown' });
        await assert.rejects(async () => save(account, run, 'before'), { code: 'slot_unknown' });
    });

    it('is refused while a reply is being written, and changes nothing', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        await save(account, run, '1');
        await assert.rejects(save(account, run, '2', { busy: true }), error => error.code === 'save_not_ready' && error.message === 'The next page is still being written. Wait for it, then save.');
        await assert.rejects(load(account, run.id, '1', { isJobActive: () => true }), { status: 409 });
        assert.equal(slotOf(account, run.id, '2'), null);
        assert.equal(slotOf(account, run.id, 'before'), null);
        assert.deepEqual(listLiveCampaignIds(account.root), [run.id]);
    });

    for (const [what, story, until] of [
        ['a conversation', 'kneading-you', state => Boolean(state.adventure.talk)],
        ['a testimony', 'twelve-for-supper', state => state.kamige.testimony && state.kamige.testimony.pressed?.length > 0],
    ]) {
        it(`comes back to the middle of ${what}`, async t => {
            const account = makeAccount(t);
            const run = read(beginStored(account, story), { until });
            assert.ok(until(run.state));
            const before = place(run);
            await save(account, run, '1');
            read(run, { steps: 3 });
            const { id } = await load(account, run.id, '1');
            const back = openRun(account, id);
            assert.deepEqual(place(back), before);
            read(back, { steps: 3 });
            assert.ok(back.state.seq > 1, 'the story goes on from there');
        });
    }

    it('holds one live run and one save of the last place after fifty loads', async t => {
        const account = makeAccount(t);
        const first = beginStored(account, 'kneading-you');
        read(first, { steps: 4 });
        await save(account, first, '1');
        let run = first;
        let left = null;
        for (let n = 0; n < 50; n++) {
            read(run, { steps: 1 + n % 4 });
            left = place(run);
            run = openRun(account, (await load(account, run.id, '1')).id);
        }
        assert.deepEqual(listLiveCampaignIds(account.root), [run.id]);
        assert.deepEqual(folders(archiveRoot(account.root)), []);
        assert.equal(publicSlots(account.root, first.id).filter(entry => entry.saved).length, 2);
        assert.equal(Object.values(readRegister(account.root).campaigns).filter(row => row.status !== 'removed').length, 1);
        assert.deepEqual(folders(kamigeHeldDir(account.root, first.id)), []);
        const returned = openRun(account, (await load(account, run.id, 'before')).id);
        assert.deepEqual(place(returned), left);
        const actions = recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
        assert.ok(actions, 'recovery finds nothing broken');
        assert.deepEqual(listLiveCampaignIds(account.root), [returned.id]);
    });

    it('swaps the two places when the last place itself is loaded', async t => {
        const account = makeAccount(t);
        const run = read(beginStored(account, 'kneading-you'), { steps: 3 });
        await save(account, run, '1');
        const saved = place(run);
        read(run, { steps: 5 });
        const later = place(run);
        const second = await load(account, run.id, '1');
        const third = await load(account, second.id, 'before');
        assert.deepEqual(place(openRun(account, third.id)), later);
        const fourth = await load(account, third.id, 'before');
        assert.deepEqual(place(openRun(account, fourth.id)), saved);
    });

    it('answers a repeated request with the same run', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        await save(account, run, '1');
        const once = await load(account, run.id, '1', { requestId: 'same' });
        const again = await load(account, run.id, '1', { requestId: 'same' });
        assert.equal(again.id, once.id);
        assert.equal(again.idempotent, true);
        assert.deepEqual(listLiveCampaignIds(account.root), [once.id]);
    });

    it('keeps an ending that was reached, and no last place', async t => {
        const account = makeAccount(t);
        const run = read(beginStored(account, 'kneading-you'), { steps: 3 });
        await save(account, run, '1');
        run.state = run.step(run.state, [{ type: 'ending.triggered', turn: run.state.turn, data: { class: 'triumph', id: 'both-names-on-the-door', title: 'Both Names on the Door', cause: 'Ended the story', turn: run.state.turn, at: AT } }]);
        await sealCampaign(account.root, run.id, { at: AT, shadowDir: account.shadowDir });
        const { id } = await load(account, run.id, '1');
        assert.equal(slotOf(account, run.id, 'before'), null);
        assert.deepEqual(folders(archiveRoot(account.root)), [run.id]);
        const row = readRegister(account.root).campaigns[run.id];
        assert.equal(row.ending.id, 'both-names-on-the-door');
        assert.notEqual(row.closure, 'continued-from-save');
        assert.deepEqual(listLiveCampaignIds(account.root), [id]);
    });

    it('saves by itself at a chapter, a route choice and the finale', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        keepAutomaticSave(account.root, run, { at: AT });
        assert.equal(slotOf(account, run.id, 'chapter').turn, run.state.turn);
        for (const [slot, kind] of [['lock', 'route-lock'], ['finale', 'finale']]) {
            read(run, { until: state => state.kamige.scene.kind === kind });
            keepAutomaticSave(account.root, run, { at: AT });
            assert.equal(slotOf(account, run.id, slot).turn, run.state.turn, slot);
        }
        const at = slotOf(account, run.id, 'finale');
        press(run, run.state.choices.offered[0]);
        keepAutomaticSave(account.root, run, { at: AT });
        assert.deepEqual(slotOf(account, run.id, 'finale'), at, 'only just before it');
    });

    for (const point of ['after-copy', 'after-intent', 'after-before', 'after-reading', 'before-rename', 'after-rename', 'after-held', 'before-remove', 'after-family']) {
        for (const slot of ['1', 'before']) {
            it(`ends in one whole place when the server stops ${point.replace('-', ' ')}, loading ${slot}`, async t => {
                const account = makeAccount(t);
                const run = read(beginStored(account, 'kneading-you'), { steps: 3 });
                await save(account, run, '1');
                read(run, { steps: 4 });
                const second = read(openRun(account, (await load(account, run.id, '1')).id), { steps: 2 });
                const wanted = slot === '1' ? '1' : 'before';
                const held = slotOf(account, run.id, wanted);
                const goal = wanted === '1' ? held.turn : slotOf(account, run.id, 'before').turn;
                const here = place(second);
                armCrash(`kamige-load:${point}`);
                try {
                    await assert.rejects(load(account, second.id, slot, { requestId: 'stopped' }), { name: 'SimulatedCrash' });
                } finally {
                    disarmCrashes();
                }
                recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
                assert.equal(listLiveCampaignIds(account.root).length, 1, 'one live run');
                assert.equal(fs.existsSync(kamigeLoadDir(account.root, run.id)), false);
                const [live] = listLiveCampaignIds(account.root);
                if (live === second.id) assert.deepEqual(place(openRun(account, live)), here, 'nothing changed');
                const { id } = await load(account, live, slot, { requestId: 'stopped' });
                assert.equal(openRun(account, id).state.turn, goal);
                assert.deepEqual(folders(kamigeHeldDir(account.root, run.id)), []);
                const lines = Object.values(readReading(account.root, KEY)).flatMap(scene => scene.lines);
                assert.ok(lines.length > 0, 'what was read is written down');
                assert.equal(listLiveCampaignIds(account.root).length, 1);
            });
        }
    }

    it('keeps a run aside until what was read in it can be written down', async t => {
        const account = makeAccount(t);
        const run = read(beginStored(account, 'kneading-you'), { steps: 3 });
        await save(account, run, '1');
        read(run, { steps: 6 });
        const file = readRecordPath(account.root, KEY);
        fs.mkdirSync(file, { recursive: true });
        const second = await load(account, run.id, '1');
        assert.deepEqual(folders(kamigeHeldDir(account.root, run.id)), [run.id]);
        assert.deepEqual(listLiveCampaignIds(account.root), [second.id]);
        fs.rmSync(file, { recursive: true });
        recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
        assert.deepEqual(folders(kamigeHeldDir(account.root, run.id)), []);
        assert.ok(Object.keys(readReading(account.root, KEY)).length > 0);
    });
});
