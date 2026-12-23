// Levelling in play (plan 9.6 to 9.8, P5's server half): Begin switches it
// on from Setup's choices, every committed batch earns its milestones and
// levels in the same batch, an earned perk is named by one small call with
// the stock words standing when it fails, the RULING tells the Game Master
// to show the growth, and the view carries the level, the latest level-up
// with its cue and the act break's level.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { advance, beginCampaign, choose, getCampaign, resume, skipNarration, testing } from '../src/boxes-and-kitties/service.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { turnContext } from '../src/boxes-and-kitties/prompts/context.js';
import { levelGrowthLine } from '../src/boxes-and-kitties/prompts/character-sheet.js';
import { createStepContext } from '../src/boxes-and-kitties/run-step.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import { levelsEnabledData } from '../src/boxes-and-kitties/rules/levels-flow.js';
import { archetypeSheet, sheetFields } from '../src/boxes-and-kitties/rules/persona-sheet.js';
import { sheetTerms } from '../src/boxes-and-kitties/rules/version.js';
import { PERK_STOCK_TEXT } from '../src/boxes-and-kitties/rules/tables/levels-v1.js';
import { publicLevels } from '../src/boxes-and-kitties/store/public-levels.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';

const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/boxes-and-kitties/pre-sheet-campaign.json', import.meta.url), 'utf8'));

function account(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-levels-play-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    t.after(async () => {
        await testing.idle();
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return accountRoot;
}

async function begin(accountRoot, extra = {}) {
    const result = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
        ...extra,
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    await testing.idle();
    return result.body.campaignId;
}

function rootOf(accountRoot) {
    return featureRoot(accountRoot);
}

function logOf(accountRoot, id) {
    return loadCampaign(rootOf(accountRoot), id).log.events;
}

test('Begin switches levelling on at Standard pace by default, honours Setup\'s choices and always starts at level 1', async t => {
    const accountRoot = account(t);
    const plain = await begin(accountRoot);
    const enabled = logOf(accountRoot, plain).filter(record => record.type === 'levels.enabled');
    assert.equal(enabled.length, 1);
    assert.equal(enabled[0].data.version, 'bk-levels/1');
    assert.equal(enabled[0].data.source, 'begin');
    assert.equal(enabled[0].data.pace, 'standard');
    const view = await getCampaign(accountRoot, plain);
    assert.equal(view.state.levels.level, 1);
    assert.equal(view.state.levels.cap, 4, 'a short campaign caps at 4');
    assert.equal(view.state.levels.needed, 3);
    assert.equal(view.state.levels.latest, null);

    const fast = await begin(accountRoot, { levels: { pace: 'fast', startLevel: 3 } });
    const fastView = await getCampaign(accountRoot, fast);
    assert.equal(fastView.state.levels.pace, 'fast');
    assert.equal(fastView.state.levels.level, 1, 'Setup never starts above level 1');
    assert.ok(!logOf(accountRoot, fast).some(record => record.type === 'level.gained'));

    const off = await begin(accountRoot, { levels: { enabled: false } });
    assert.ok(!logOf(accountRoot, off).some(record => record.type === 'levels.enabled'));
    assert.equal((await getCampaign(accountRoot, off)).state.levels, undefined);
});

test('the Begin route takes Setup\'s levels choice and refuses anything else', async t => {
    const server = await startServer(t);
    const body = { scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'short', accept: true, character: { name: 'Pip', archetype: 'scout' } };
    const fast = await call(server, 'POST', '/begin', { ...body, levels: { pace: 'fast' } });
    assert.equal(fast.status, 201, JSON.stringify(fast.data));
    await testing.idle();
    const view = (await call(server, 'GET', `/campaigns/${fast.data.campaignId}`)).data;
    assert.equal(view.state.levels.pace, 'fast');
    for (const levels of [{ pace: 'warp' }, { enabled: 'yes' }, { startLevel: 4 }, { colour: 'red' }, 'fast']) {
        const refused = await call(server, 'POST', '/begin', { ...body, levels });
        assert.equal(refused.status, 400, JSON.stringify(levels));
    }
});

test('a committed batch earns its level in the same batch, and the act break shows it with the cue', async t => {
    const accountRoot = account(t);
    const id = await begin(accountRoot);
    const root = rootOf(accountRoot);
    const loaded = loadCampaign(root, id);
    const before = loaded.state.seq;
    const state = commitEvents(root, id, loaded.state, [{ type: 'act.completed', turn: loaded.state.turn, data: { act: 1, offers: [{ id: 'hardy', maxHealth: 2, heal: 2 }], settled: true } }], { campaign: loaded.campaign });
    const batch = loadCampaign(root, id).log.events.filter(record => record.seq > before);
    assert.deepEqual(batch.map(record => record.type).filter(type => type !== 'batch.end'), ['act.completed', 'level.gained']);
    assert.equal(state.levels.level, 2);
    assert.equal(state.sheet.level, 2);
    const view = await getCampaign(accountRoot, id);
    assert.equal(view.state.levels.latest.level, 2);
    assert.equal(view.state.levels.latest.cue, 'stinger-level-up');
    assert.equal(view.state.levels.latest.atActEnd, true);
    assert.deepEqual(view.state.levels.latest.reasons, ['You finished act one']);
    assert.equal(view.state.advance.level.level, 2, 'the act break carries the level for its header');
    assert.deepEqual(reduceAll(loadCampaign(root, id).log.events), loadCampaign(root, id).state, 'the log replays to the same state');
});

test('a short campaign levels at every act 1 and act 2 end and never passes its cap', async t => {
    const accountRoot = account(t);
    // Housecat and the safest card each turn, so the run reaches its act ends rather than an early death.
    const id = await begin(accountRoot, { tier: 'housecat' });
    // The log is read while the campaign is live: a run that ends early is sealed and archived.
    let live = null;
    for (let step = 0; step < 300; step += 1) {
        await testing.idle();
        let view;
        try {
            view = await getCampaign(accountRoot, id);
            live = loadCampaign(rootOf(accountRoot), id);
        } catch (error) {
            if (error.code === 'campaign_sealed') break;
            throw error;
        }
        const { state } = view;
        if (state.status !== 'active' || state.act >= 3) break;
        const safest = [...(state.choices?.offered ?? [])].sort((a, b) => (Number(b.chance ?? b.target) || 0) - (Number(a.chance ?? a.target) || 0))[0];
        if (state.phase === 'awaiting-choice') await choose(accountRoot, id, { seq: state.seq, choiceId: safest.id });
        else if (state.phase === 'awaiting-advance') await advance(accountRoot, id, { seq: state.seq, advanceId: 'hardy', rest: 0 });
        else if (state.phase === 'paused-error' && view.storyteller?.notice?.reason === 'checks_failed') await skipNarration(accountRoot, id);
        else if (state.phase === 'paused-error') await resume(accountRoot, id, { seq: state.seq });
    }
    const log = live.log.events;
    const levels = log.filter(record => record.type === 'level.gained');
    const atActEnd = levels.filter(record => record.data.atActEnd).map(record => record.data.reasons[0].ref);
    const acts = log.filter(record => record.type === 'act.completed').map(record => record.data.act).filter(act => act <= 2);
    assert.ok(acts.length >= 1, 'the run reached an act end');
    assert.deepEqual(atActEnd, acts, 'every act 1 and act 2 end is a level');
    assert.ok(live.state.levels.level <= 4);
    assert.equal(live.state.levels.level, 1 + levels.length);
    for (const record of log.filter(item => item.type === 'milestone.reached')) {
        const index = log.indexOf(record);
        assert.ok(['roll.resolved', 'battle.ended', 'puzzle.advanced', 'effects.applied', 'milestone.reached'].includes(log[index - 1].type), `${record.data.kind} follows its own event`);
    }
});

// A state one mark short of level 3 with a showdown won since the last perk.
function nearPerk() {
    let state = structuredClone(golden.state);
    state.tierId = 'feral';
    state = applyPreview(state, [
        { type: 'sheet.enabled', turn: state.turn, data: { ...sheetTerms(), source: 'begin', kind: 'archetype', sheet: sheetFields(archetypeSheet('scout')) } },
        { type: 'levels.enabled', turn: state.turn, data: levelsEnabledData() },
    ]);
    state.levels.level = 2;
    state.levels.marks = 2;
    state.levels.earn.showdown = true;
    state.clocks.extra.skillsUsed = { stealth: 5 };
    return state;
}

const ROLL = { type: 'roll.resolved', turn: 9, data: { skill: 'stealth', outcome: 'FAILURE', slot: 'check', roll: 90, target: 40, turn: 9 } };

async function narrate(state, answer) {
    const calls = [];
    const out = await narrateJobEvents({
        loaded: { campaign: { id: 'levelsplayfixtureab', frozen: { genre: 'cosmic-horror' } }, state, seed: 'b'.repeat(64), persona: { name: 'Pip' }, world: {} },
        events: [ROLL],
        gm: {},
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async request => {
            calls.push(request);
            return answer(request);
        },
        jobContext: createStepContext({}),
    });
    return { events: out.events, calls };
}

test('an earned perk is named by one small call, and a failed call keeps the stock words and the perk', async () => {
    const named = await narrate(nearPerk(), () => ({ text: '{"name": "Iron Nerve", "sentence": "Once you have faced the worst, the rest feels smaller."}', model: 'mock' }));
    assert.deepEqual(named.events.map(item => item.type), ['roll.resolved', 'milestone.reached', 'level.gained', 'perk.earned']);
    const perk = named.events.at(-1).data;
    assert.equal(perk.name, 'Iron Nerve');
    assert.equal(perk.sentence, 'Once you have faced the worst, the rest feels smaller.');
    assert.equal(perk.stock, false);
    assert.equal(perk.earnedBy, 'showdown-won');
    assert.equal(named.calls.length, 1, 'one call per earned perk');
    assert.match(String(named.calls[0].stepNamespace), /perk-name/);

    const numbers = await narrate(nearPerk(), () => ({ text: '{"name": "Plus 5 Nerve", "sentence": "Adds 5 to every check."}', model: 'mock' }));
    assert.equal(numbers.events.at(-1).data.name, PERK_STOCK_TEXT['showdown-won'].name, 'numbers never pass');
    const failed = await narrate(nearPerk(), () => ({ outcome: 'error', text: '' }));
    const kept = failed.events.at(-1);
    assert.equal(kept.type, 'perk.earned', 'the perk is never lost');
    assert.equal(kept.data.name, PERK_STOCK_TEXT['showdown-won'].name);
    assert.equal(kept.data.stock, true);
    assert.deepEqual({ ...kept.data, name: null, sentence: null, stock: null }, { ...named.events.at(-1).data, name: null, sentence: null, stock: null }, 'the same effect either way');
});

test('a perk the choice already earned is named before the narration by a perk.named event', async () => {
    const earned = applyPreview(nearPerk(), [
        ROLL,
        { type: 'milestone.reached', turn: 9, data: { kind: 'way-of-playing', marks: 1, ref: 'stealth', turn: 9 } },
        { type: 'level.gained', turn: 9, data: { level: 3, reasons: [], training: [], attribute: null, speciality: null, heal: 0, atActEnd: false, marksSpent: 3 } },
        { type: 'perk.earned', turn: 9, data: { level: 3, effectId: 'all-showdown', param: null, ...PERK_STOCK_TEXT['showdown-won'], earnedBy: 'showdown-won', stock: true } },
    ]);
    earned.turn = 9;
    const calls = [];
    const out = await narrateJobEvents({
        loaded: { campaign: { id: 'levelsplayfixtureab', frozen: { genre: 'cosmic-horror' } }, state: earned, seed: 'b'.repeat(64), persona: { name: 'Pip' }, world: {} },
        events: [],
        gm: {},
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async request => {
            calls.push(request);
            return { text: '{"name": "Iron Nerve", "sentence": "Once you have faced the worst, the rest feels smaller."}', model: 'mock' };
        },
        jobContext: createStepContext({}),
    });
    assert.deepEqual(out.events, [{ type: 'perk.named', turn: 9, data: { id: 'e1', name: 'Iron Nerve', sentence: 'Once you have faced the worst, the rest feels smaller.' } }]);
    assert.equal(calls.length, 1);
    const named = applyPreview(earned, out.events);
    assert.equal(named.sheet.perks.at(-1).name, 'Iron Nerve');
    assert.equal(named.sheet.perks.at(-1).stock, false);
    assert.deepEqual(applyPreview(named, out.events).sheet.perks, named.sheet.perks, 'a named perk is never renamed');
    const later = structuredClone(earned);
    later.turn = 10;
    const none = await narrateJobEvents({
        loaded: { campaign: { id: 'levelsplayfixtureab', frozen: { genre: 'cosmic-horror' } }, state: later, seed: 'b'.repeat(64), persona: { name: 'Pip' }, world: {} },
        events: [],
        gm: {},
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async () => { throw new Error('no call expected'); },
        jobContext: createStepContext({}),
    });
    assert.deepEqual(none.events, [], 'one call per earned perk: a later turn never tries again');
});

test('the RULING has the Game Master show the growth with names and no numbers', () => {
    const state = applyPreview(nearPerk(), [ROLL]);
    const after = applyPreview(state, [
        { type: 'milestone.reached', turn: 9, data: { kind: 'way-of-playing', marks: 1, ref: 'stealth', turn: 9 } },
        { type: 'level.gained', turn: 9, data: { level: 3, reasons: [{ kind: 'way-of-playing', ref: 'stealth' }], training: [{ skill: 'stealth', amount: 2, now: 17 }, { skill: 'ranged', amount: 2, now: 22 }], attribute: null, speciality: null, heal: 2, atActEnd: false, marksSpent: 3 } },
        { type: 'perk.earned', turn: 9, data: { level: 3, effectId: 'all-showdown', param: null, name: 'Iron Nerve', sentence: 'Steady now.', earnedBy: 'showdown-won', stock: false } },
    ]);
    after.turn = 9;
    const line = levelGrowthLine(after);
    assert.equal(line, 'Level three. Stealth grew. Ranged grew. New perk: Iron Nerve.');
    assert.ok(!/[0-9]/.test(line));
    const ctx = turnContext({ campaign: { id: 'x', frozen: { genre: 'cosmic-horror' } }, world: {}, state: after, persona: { name: 'Pip' }, gm: {} }, { line: 'You slip past.', outcome: 'FAILURE' }, { text: '' });
    assert.ok(ctx.ruling.mustShow.includes(`The character grows: ${line}`));
    const view = publicLevels(after, {});
    assert.equal(view.latest.level, 3);
    assert.deepEqual(view.latest.growth.map(item => [item.label, item.amount]), [['Stealth', 2], ['Ranged', 2]]);
    assert.deepEqual(view.latest.perks, [{ name: 'Iron Nerve', sentence: 'Steady now.', earnedBy: 'showdown-won' }]);
    assert.deepEqual(view.latest.reasons, ['You made Stealth your own']);
    const later = structuredClone(after);
    later.turn = 10;
    assert.equal(levelGrowthLine(later), '', 'only on the turn it happened');
});

test('a campaign begun before levelling shows no level and its view has no levels field', () => {
    assert.equal(publicLevels(golden.state), null);
    assert.equal(levelGrowthLine(golden.state), '');
});

test('the campaign folder keeps no levelling file of its own', async t => {
    const accountRoot = account(t);
    const id = await begin(accountRoot);
    const files = fs.readdirSync(campaignDir(rootOf(accountRoot), id));
    assert.ok(!files.some(name => /level/i.test(name)));
});
