// Milestone levelling (plan 9.2 to 9.5 and P4): the bk-levels/1 pack, each
// milestone read from its own event once, pace, caps by length, grants per
// tier, the training limit, attribute and speciality levels, held perk slots
// and seeded perk draws. A campaign without levels.enabled is untouched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { canonicalJson, sha256Hex } from '../src/boxes-and-kitties/rules/canonical.js';
import { rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { levelCap, levelGrant, normaliseLevelChoices, startLevelChoices } from '../src/boxes-and-kitties/rules/levels.js';
import { levelsEnabledData, milestonesFrom, withLevelEvents } from '../src/boxes-and-kitties/rules/levels-flow.js';
import { archetypeSheet, sheetFields } from '../src/boxes-and-kitties/rules/persona-sheet.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import { LEVELS_TABLES, MID_ACT_GRANTS, PERK_LIMIT, PERK_STOCK_TEXT } from '../src/boxes-and-kitties/rules/tables/levels-v1.js';
import {
    ADVENTURE_RULES_HASH,
    BATTLE_RULES_HASH,
    LEVELS_RULES_HASH,
    levelsTerms,
    RULES_HASH,
    SHEET_RULES_HASH,
    sheetTerms,
    TRADE_RULES_HASH,
} from '../src/boxes-and-kitties/rules/version.js';
import { EVENT_TYPES } from '../src/boxes-and-kitties/store/event-types.js';
import { HANDLED_EVENT_TYPES, reduceAll } from '../src/boxes-and-kitties/store/reducer.js';

const PINNED = Object.freeze({
    rules: '49b57c2cc38e641e03e6297fd4f60d4d3f039f4866c1f060b4cc4bfbc84922a0',
    battle: '11ef60de2efb336ce3316a6229cc0e747ce4dcf793c4d51aec181a99d88aafdf',
    adventure: 'a35b4a919969451d75525be4ae49fd32ace2b3785b4402099ae27ea797aedf91',
    trade: 'e96744c879603e381d37a3c753b4701c056068852e6927c40bb72c434388089e',
    sheet: '23cba8ef48df831d83c50369c22d03774dddd14f7e6c7b6e27a60899dc79d478',
});
const PINNED_LEVELS_HASH = '04ea63ed6e8bc15cbae0fc849fee3077099eac72b53a4138b724c1c29da3df46';
const SEED = 'a'.repeat(64);

// A Feral campaign of standard length played for eight turns before persona
// sheets existed (tests/boxes-and-kitties-sheet-replay.node.js records it).
const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/boxes-and-kitties/pre-sheet-campaign.json', import.meta.url), 'utf8'));
const CAMPAIGN = golden.events[0].data?.campaignId ?? 'sheetreplayfixtureab';

const draw = state => level => rollFor(SEED, CAMPAIGN, state.turn, `perk:${level}`);

function run(state, events, tierId = state.tierId) {
    return withLevelEvents(state, events, { tierId, draw: draw(state) });
}

function base({ sheet = false, lengthId = 'standard', tierId = 'feral' } = {}) {
    let state = structuredClone(golden.state);
    state.lengthId = lengthId;
    state.tierId = tierId;
    if (sheet) {
        state = applyPreview(state, [{ type: 'sheet.enabled', turn: state.turn, data: { ...sheetTerms(), source: 'begin', kind: 'archetype', sheet: sheetFields(archetypeSheet('scout')) } }]);
    }
    return state;
}

function enabled(options = {}, choices = {}) {
    const state = base(options);
    return run(state, [{ type: 'levels.enabled', turn: state.turn, data: levelsEnabledData(choices) }]).state;
}

const types = events => events.map(item => item.type);
const roll = (skill, outcome = 'SUCCESS', extra = {}) => ({ type: 'roll.resolved', turn: 9, data: { skill, outcome, slot: 'check', roll: 10, target: 50, turn: 9, ...extra } });
const marks = (state, count) => {
    const out = structuredClone(state);
    out.levels.marks = count;
    return out;
};

test('every rules hash is byte-identical and levelling has a pack of its own', () => {
    assert.equal(RULES_HASH, PINNED.rules);
    assert.equal(BATTLE_RULES_HASH, PINNED.battle);
    assert.equal(ADVENTURE_RULES_HASH, PINNED.adventure);
    assert.equal(TRADE_RULES_HASH, PINNED.trade);
    assert.equal(SHEET_RULES_HASH, PINNED.sheet);
    assert.deepEqual(levelsTerms(), { version: 'bk-levels/1', hash: PINNED_LEVELS_HASH });
    assert.equal(LEVELS_RULES_HASH, sha256Hex(canonicalJson(LEVELS_TABLES)));
    assert.ok(!Object.values(PINNED).includes(LEVELS_RULES_HASH));
    assert.ok(Object.isFrozen(LEVELS_TABLES.MID_ACT_GRANTS.feral));
    for (const type of ['levels.enabled', 'milestone.reached', 'level.gained', 'perk.earned', 'perk.named']) {
        assert.ok(EVENT_TYPES.includes(type), type);
        assert.ok(HANDLED_EVENT_TYPES.includes(type), type);
    }
});

test('a campaign without levels.enabled replays as before and its batches come back unchanged', () => {
    assert.deepEqual(reduceAll(golden.events), golden.state);
    let state = null;
    for (const record of golden.events) {
        if (state) {
            const events = [{ type: record.type, turn: record.turn, data: record.data }];
            const out = withLevelEvents(state, events, { tierId: 'feral', draw: () => 1 });
            assert.equal(out.events, events);
            assert.equal(out.state, null);
        }
        state = reduceAll([record], state);
    }
    assert.equal(state.levels, undefined);
    assert.equal(state.sheet.level, undefined);
});

test('levels.enabled starts at level 1 with no marks, once, with the cap of the length', () => {
    for (const [lengthId, cap] of [['short', 4], ['standard', 5], ['long', 7], ['epic', 9]]) {
        const state = enabled({ lengthId });
        assert.equal(state.levels.level, 1);
        assert.equal(state.levels.marks, 0);
        assert.equal(state.levels.cap, cap);
        assert.equal(state.levels.version, 'bk-levels/1');
        assert.equal(state.levels.hash, PINNED_LEVELS_HASH);
        assert.equal(state.sheet.level, 1);
    }
    const once = enabled();
    const again = applyPreview(once, [{ type: 'levels.enabled', turn: once.turn, data: levelsEnabledData({ pace: 'fast' }) }]);
    assert.equal(again.levels.pace, 'standard', 'levels.enabled never runs twice');
});

test('the cap follows a length change and shortening never removes a level', () => {
    let state = enabled({ lengthId: 'long' });
    state = structuredClone(state);
    state.levels.level = 6;
    state = applyPreview(state, [{ type: 'campaign.length-changed', turn: state.turn, data: { from: 'long', to: 'short' } }]);
    assert.equal(state.levels.level, 6);
    assert.equal(state.levels.cap, 6);
    assert.equal(levelCap(state), 6);
    state = applyPreview(state, [{ type: 'campaign.length-changed', turn: state.turn, data: { from: 'short', to: 'epic' } }]);
    assert.equal(state.levels.cap, 9);
});

test('a passed check at deadly risk is one mark once per act; failures and lower risks are none', () => {
    const state = enabled();
    state.clocks.extra.skillsUsed = {};
    state.current = { turn: 9, choiceId: 'c1', effects: [] };
    state.choices.offered = [{ id: 'c1', skill: 'stealth', risk: 'deadly', band: 'hard' }, { id: 'c2', skill: 'notice', risk: 'medium', band: 'standard' }];
    const passed = run(state, [roll('stealth')]);
    assert.deepEqual(types(passed.events), ['roll.resolved', 'milestone.reached']);
    assert.deepEqual(passed.events[1].data, { kind: 'deadly-survived', marks: 1, ref: 'turn-9', turn: 9 });
    assert.equal(passed.state.levels.marks, 1);
    const twice = structuredClone(passed.state);
    twice.current = { turn: 10, choiceId: 'c1', effects: [] };
    assert.deepEqual(types(run(twice, [roll('stealth')]).events), ['roll.resolved'], 'once per act');
    assert.deepEqual(types(run(state, [roll('stealth', 'FAILURE')]).events), ['roll.resolved']);
    assert.deepEqual(types(run(state, [roll('stealth', 'PARTIAL SUCCESS')]).events), ['roll.resolved']);
    const medium = structuredClone(state);
    medium.current.choiceId = 'c2';
    assert.deepEqual(types(run(medium, [roll('notice')]).events), ['roll.resolved']);
    const nextAct = structuredClone(passed.state);
    nextAct.act = 2;
    nextAct.current = { turn: 12, choiceId: 'c1', effects: [] };
    assert.deepEqual(types(run(nextAct, [roll('stealth')]).events), ['roll.resolved', 'milestone.reached'], 'again in a new act');
});

test('six uses of one skill in an act is one mark, once per act', () => {
    const state = enabled();
    state.clocks.extra.skillsUsed = { stealth: 4 };
    const fifth = run(state, [roll('stealth')]);
    assert.deepEqual(types(fifth.events), ['roll.resolved']);
    const sixth = run(fifth.state, [roll('stealth')]);
    assert.deepEqual(sixth.events[1]?.data, { kind: 'way-of-playing', marks: 1, ref: 'stealth', turn: 9 });
    assert.deepEqual(types(run(sixth.state, [roll('stealth')]).events), ['roll.resolved']);
    const other = structuredClone(sixth.state);
    other.clocks.extra.skillsUsed.notice = 5;
    assert.deepEqual(types(run(other, [roll('notice')]).events), ['roll.resolved'], 'one way of playing per act, whatever the skill');
});

function inBattle(state, { frame = 'fight', boss = false, pcHp = 20 } = {}) {
    const out = structuredClone(state);
    out.mode = 'battle';
    out.battle = {
        encounterId: 'warden', name: 'The Warden', frame, downs: {},
        actors: {
            pc: { id: 'pc', side: 'party', kind: 'pc', hp: pcHp, hpMax: 40 },
            e1: { id: 'e1', side: 'foe', kind: 'enemy', template: boss ? 'boss' : 'brute', defence: boss ? 'boss' : 'brute', hp: 0, hpMax: 30 },
        },
    };
    return out;
}

const ended = (result = 'victory', extra = {}) => ({ type: 'battle.ended', turn: 9, data: { encounterId: 'warden', name: 'The Warden', result, rounds: 3, turns: 1, loyalty: {}, downs: {}, ...extra } });

test('a showdown or a boss won is two marks once per encounter; other battles and losses are none', () => {
    const state = enabled();
    const showdown = run(inBattle(state, { frame: 'showdown' }), [ended('victory', { frame: 'showdown' })]);
    assert.deepEqual(showdown.events.slice(1).map(item => item.data.kind), ['foe-defeated']);
    assert.equal(showdown.state.levels.marks, 2);
    assert.equal(showdown.state.levels.earn.showdown, true);
    const boss = run(inBattle(state, { boss: true }), [ended('victory', { frame: 'fight' })]);
    assert.deepEqual(boss.events.slice(1).map(item => item.data.kind), ['foe-defeated']);
    assert.deepEqual(types(run(inBattle(state), [ended('victory', { frame: 'fight' })]).events), ['battle.ended']);
    for (const result of ['defeat', 'escaped', 'yielded', 'captured']) {
        assert.deepEqual(types(run(inBattle(state, { frame: 'showdown' }), [ended(result, { frame: 'showdown' })]).events), ['battle.ended'], result);
    }
    assert.deepEqual(types(run(inBattle(showdown.state, { frame: 'showdown' }), [ended('victory', { frame: 'showdown' })]).events), ['battle.ended'], 'once per encounter');
});

test('a battle won after being downed or at a quarter of Health counts as a deadly encounter survived', () => {
    const state = enabled();
    const downed = run(inBattle(state, { pcHp: 30 }), [ended('victory', { frame: 'fight', downs: { pc: 1 } })]);
    assert.deepEqual(downed.events.slice(1).map(item => item.data.kind), ['deadly-survived']);
    const low = run(inBattle(state, { pcHp: 10 }), [ended('victory', { frame: 'fight' })]);
    assert.deepEqual(low.events.slice(1).map(item => item.data.kind), ['deadly-survived']);
    assert.deepEqual(types(run(inBattle(state, { pcHp: 11 }), [ended('victory', { frame: 'fight' })]).events), ['battle.ended']);
});

test('a puzzle reaching its last step is two marks once per puzzle', () => {
    const state = enabled();
    state.adventure = { puzzles: { p1: { status: 'open', steps: {}, hints: {} }, p2: { status: 'open', steps: {}, hints: {} } } };
    const step = (id, solved) => ({ type: 'puzzle.advanced', turn: 9, data: { id, step: 's1', by: 'skill', solved, turn: 9 } });
    assert.deepEqual(types(run(state, [step('p1', false)]).events), ['puzzle.advanced']);
    const solved = run(state, [step('p1', true)]);
    assert.deepEqual(solved.events[1].data, { kind: 'mystery-solved', marks: 2, ref: 'p1', turn: 9 });
    assert.deepEqual(types(run(solved.state, [step('p1', true)]).events), ['puzzle.advanced'], 'once per puzzle');
    assert.equal(run(solved.state, [step('p2', true)]).events[1].data.kind, 'mystery-solved');
});

test('a cast member reaching Devoted is one mark once per character', () => {
    const state = enabled();
    state.npcs.ada.disposition = 1;
    const warm = { type: 'effects.applied', turn: 9, data: { effects: [{ type: 'npc.disposition', npc: 'ada', value: 1 }] } };
    const cold = { type: 'effects.applied', turn: 9, data: { effects: [{ type: 'npc.disposition', npc: 'ada', value: -1 }] } };
    const saved = run(state, [warm]);
    assert.deepEqual(saved.events[1].data, { kind: 'someone-saved', marks: 1, ref: 'ada', turn: 9 });
    const again = run(run(saved.state, [cold]).state, [warm]);
    assert.deepEqual(types(again.events), ['effects.applied'], 'once per character');
    assert.deepEqual(milestonesFrom(saved.state, warm, saved.state), [], 'already Devoted is not reaching it');
});

test('finishing act 1 or act 2 is a level outright with no extra training; act 3 is not', () => {
    const state = enabled();
    const skills = structuredClone(state.sheet.skills);
    const done = run(state, [{ type: 'act.completed', turn: 9, data: { act: 1, offers: [] } }]);
    assert.deepEqual(types(done.events), ['act.completed', 'level.gained']);
    assert.deepEqual(done.events[1].data, { level: 2, reasons: [{ kind: 'act-complete', ref: 1 }], training: [], attribute: null, speciality: null, heal: 0, atActEnd: true, marksSpent: 0 });
    assert.deepEqual(done.state.sheet.skills, skills);
    assert.equal(done.state.sheet.level, 2);
    assert.deepEqual(types(run(done.state, [{ type: 'act.completed', turn: 9, data: { act: 1, offers: [] } }]).events), ['act.completed'], 'once per act');
    assert.deepEqual(types(run(state, [{ type: 'act.completed', turn: 9, data: { act: 3, offers: [] } }]).events), ['act.completed']);
});

test('pace sets the marks a level needs and a level spends them', () => {
    const solve = { type: 'puzzle.advanced', turn: 9, data: { id: 'p1', step: 's', solved: true } };
    for (const [pace, needed] of [['slow', 4], ['standard', 3], ['fast', 2]]) {
        const state = enabled({}, { pace });
        state.clocks.extra.skillsUsed = { lore: 5 };
        assert.ok(!types(run(marks(state, needed - 2), [roll('lore')]).events).includes('level.gained'), `${pace}: one mark short`);
        const exact = run(marks(state, needed - 1), [roll('lore')]);
        assert.ok(types(exact.events).includes('level.gained'), pace);
        assert.equal(exact.state.levels.marks, 0);
        const over = run(marks(state, needed - 1), [solve]);
        assert.ok(types(over.events).includes('level.gained'), pace);
        assert.equal(over.state.levels.marks, 1, `${pace}: the extra mark carries over`);
    }
});

test('a level gives as its reasons every milestone since the last level, then starts the list again', () => {
    let state = enabled();
    state.npcs.ada.disposition = 1;
    state.clocks.extra.skillsUsed = { stealth: 5 };
    state = run(state, [{ type: 'effects.applied', turn: 9, data: { effects: [{ type: 'npc.disposition', npc: 'ada', value: 1 }] } }]).state;
    assert.equal(state.levels.marks, 1);
    state.adventure = { puzzles: { p1: { status: 'open', steps: {}, hints: {} } } };
    const out = run(state, [{ type: 'puzzle.advanced', turn: 9, data: { id: 'p1', step: 's', solved: true } }]);
    const level = out.events.find(item => item.type === 'level.gained');
    assert.deepEqual(level.data.reasons, [{ kind: 'someone-saved', ref: 'ada' }, { kind: 'mystery-solved', ref: 'p1' }]);
    assert.deepEqual(out.state.levels.reasons, []);
    const act = run(out.state, [{ type: 'act.completed', turn: 9, data: { act: 1, offers: [] } }]);
    assert.deepEqual(act.events.at(-1).data.reasons, [{ kind: 'act-complete', ref: 1 }]);
});

test('a mid-act level trains the two skills used most since the last level and heals by tier', () => {
    for (const tierId of ['housecat', 'alley-cat', 'feral', 'ironcat']) {
        const state = marks(enabled({ tierId }), 2);
        state.sheet.health.now = 5;
        state.levels.sinceLevel = { lore: 3, notice: 2 };
        state.levels.used = { lore: 3, notice: 2, stealth: 9 };
        state.clocks.extra.skillsUsed = { lore: 5 };
        const out = run(state, [roll('lore')], tierId);
        const level = out.events.find(item => item.type === 'level.gained');
        const grant = MID_ACT_GRANTS[tierId];
        assert.deepEqual(level.data.training, [
            { skill: 'lore', amount: grant.most, now: state.sheet.skills.lore + grant.most },
            { skill: 'notice', amount: grant.second, now: state.sheet.skills.notice + grant.second },
        ], tierId);
        assert.equal(level.data.heal, grant.heal);
        assert.equal(out.state.sheet.health.now, 5 + grant.heal);
        assert.deepEqual(out.state.levels.sinceLevel, {}, 'the count starts again');
        assert.equal(out.state.levels.used.lore, 4, 'the campaign count keeps going');
    }
    assert.equal(MID_ACT_GRANTS.ironcat.heal, 0);
});

test('training stops at 40 and what does not fit goes to the next most used skill', () => {
    const state = marks(enabled({ tierId: 'housecat' }), 3);
    state.sheet.skills.ranged = 39;
    state.levels.sinceLevel = { ranged: 5, stealth: 4, notice: 1 };
    const grant = levelGrant(state, { tierId: 'housecat', reasons: [] });
    assert.deepEqual(grant.training, [
        { skill: 'ranged', amount: 1, now: 40 },
        { skill: 'stealth', amount: 3, now: 18 },
        { skill: 'notice', amount: 2, now: 17 },
    ]);
    state.sheet.skills.ranged = 40;
    assert.deepEqual(levelGrant(state, { tierId: 'housecat', reasons: [] }).training.map(entry => entry.skill), ['stealth', 'notice']);
});

test('levels 5 and 9 raise the attribute behind the most used skill, and Endurance raises maximum Health', () => {
    const state = enabled({ lengthId: 'epic' });
    state.levels.level = 4;
    state.levels.used = { survival: 9, ranged: 4 };
    const before = structuredClone(state.sheet);
    const grant = levelGrant(state, { tierId: 'feral', reasons: [], atActEnd: true });
    assert.deepEqual(grant.attribute, { name: 'endurance', now: before.attributes.endurance + 1 });
    const after = applyPreview(state, [{ type: 'level.gained', turn: 9, data: grant }]);
    assert.equal(after.sheet.attributes.endurance, before.attributes.endurance + 1);
    assert.equal(after.sheet.health.max, before.health.max + 4);
    state.sheet.attributes.endurance = 10;
    assert.equal(levelGrant(state, { tierId: 'feral', reasons: [], atActEnd: true }).attribute.name, 'perception', 'a full attribute passes to the next skill');
    state.levels.level = 5;
    assert.equal(levelGrant(state, { tierId: 'feral', reasons: [], atActEnd: true }).attribute, null);
});

test('levels 4 and 8 lift the most used rank 1 speciality to rank 2', () => {
    const state = enabled({ lengthId: 'epic' });
    state.levels.level = 3;
    state.sheet.specialities = [{ id: 's1', name: 'Lockwork', parent: 'tinker', rank: 1 }, { id: 's2', name: 'Old Maps', parent: 'lore', rank: 1 }];
    state.levels.specialityUses = { s2: 2 };
    const grant = levelGrant(state, { tierId: 'feral', reasons: [], atActEnd: true });
    assert.deepEqual(grant.speciality, { id: 's2', rank: 2 });
    const after = applyPreview(state, [{ type: 'level.gained', turn: 9, data: grant }]);
    assert.equal(after.sheet.specialities[1].rank, 2);
    const used = run(enabled(), [roll('tinker', 'SUCCESS', { check: { target: 50, modifiers: [{ source: 'speciality:s1', value: 5 }] } })]);
    assert.equal(used.state.levels.specialityUses.s1, 1);
});

function levelTo(state, level) {
    let now = state;
    while (now.levels.level < level) {
        now = run(marks(now, 3), [roll('melee', 'FAILURE')]).state;
    }
    return now;
}

test('a perk slot opens at level 3 and is held until an earn condition is in the log', () => {
    const state = enabled({ sheet: true, lengthId: 'epic' });
    const three = levelTo(state, 3);
    assert.equal(three.levels.heldPerkSlots, 1);
    assert.equal(three.sheet.perks.length, 3, 'no condition yet: the slot is held');
    const earned = structuredClone(three);
    earned.levels.earn.showdown = true;
    const four = run(marks(earned, 3), [roll('melee', 'FAILURE')]);
    const perk = four.events.find(item => item.type === 'perk.earned');
    assert.ok(perk, 'the held slot fills at the next level');
    assert.equal(perk.data.earnedBy, 'showdown-won');
    assert.equal(perk.data.name, PERK_STOCK_TEXT['showdown-won'].name);
    assert.equal(perk.data.stock, true);
    assert.equal(four.state.levels.heldPerkSlots, 0);
    assert.equal(four.state.sheet.perks.at(-1).earnedAt, 4);
    assert.equal(four.state.sheet.perks.at(-1).id, 'e1');
    assert.deepEqual(four.state.levels.earn, { groups: {}, showdown: false, mystery: false, devoted: false });
    const repeat = run(marks(earned, 3), [roll('melee', 'FAILURE')]);
    assert.deepEqual(repeat.events, four.events, 'the seeded draw repeats exactly');
});

test('twelve uses of one skill group earn a group perk on that group, never one already owned', () => {
    const state = levelTo(enabled({ sheet: true, lengthId: 'epic' }), 2);
    state.levels.earn.groups = { utility: 11, combat: 2 };
    assert.ok(!types(run(marks(state, 3), [roll('melee', 'FAILURE')]).events).includes('perk.earned'), 'eleven uses are not enough');
    state.levels.earn.groups = { utility: 12, combat: 2 };
    const out = run(marks(state, 3), [roll('melee', 'FAILURE')]);
    const perk = out.events.find(item => item.type === 'perk.earned');
    assert.equal(perk.data.earnedBy, 'group-uses');
    assert.match(perk.data.effectId, /^group-/);
    assert.equal(perk.data.param, 'utility');
    const owned = out.state.sheet.perks.map(entry => `${entry.effectId}|${entry.param}`);
    assert.equal(new Set(owned).size, owned.length);
});

test('no perk without the sheet pack, and never more than eight', () => {
    const plain = levelTo(enabled({ sheet: false, lengthId: 'epic' }), 2);
    plain.levels.earn.showdown = true;
    const out = run(marks(plain, 3), [roll('melee', 'FAILURE')]);
    assert.ok(!types(out.events).includes('perk.earned'));
    const full = levelTo(enabled({ sheet: true, lengthId: 'epic' }), 2);
    full.levels.earn.showdown = true;
    full.sheet.perks = Array.from({ length: PERK_LIMIT }, (_, index) => ({ id: `p${index}`, name: 'P', effectId: 'max-health', param: null }));
    assert.ok(!types(run(marks(full, 3), [roll('melee', 'FAILURE')]).events).includes('perk.earned'));
});

test('at the cap no marks are counted and no level is gained', () => {
    const state = levelTo(enabled({ lengthId: 'short' }), 4);
    assert.equal(state.levels.level, 4);
    state.adventure = { puzzles: { p1: { status: 'open', steps: {}, hints: {} } } };
    const out = run(state, [
        { type: 'puzzle.advanced', turn: 9, data: { id: 'p1', step: 's', solved: true } },
        { type: 'act.completed', turn: 9, data: { act: 2, offers: [] } },
    ]);
    assert.deepEqual(types(out.events), ['puzzle.advanced', 'act.completed']);
    assert.equal(out.state.levels.marks, 0);
});

test('a starting level trains the highest-trained skills and opens no perk slot or power upgrade', () => {
    assert.deepEqual(startLevelChoices('short'), [1, 2]);
    assert.deepEqual(startLevelChoices('standard'), [1, 2, 3]);
    assert.deepEqual(startLevelChoices('epic'), [1, 2, 3]);
    assert.deepEqual(normaliseLevelChoices({ pace: 'warp', startLevel: 3 }, 'short'), { enabled: true, pace: 'standard', startLevel: 1 });
    assert.deepEqual(normaliseLevelChoices({ enabled: false, pace: 'slow', startLevel: 2 }, 'short'), { enabled: false, pace: 'slow', startLevel: 2 });
    const state = base({ sheet: true });
    state.powers = { cards: [{ id: 'k1' }], hash: null, budget: null, notes: [], earned: 0 };
    const out = run(state, [{ type: 'levels.enabled', turn: state.turn, data: levelsEnabledData({ startLevel: 3 }) }]);
    assert.deepEqual(types(out.events), ['levels.enabled', 'level.gained', 'level.gained']);
    assert.deepEqual(out.events[1].data.training.map(entry => entry.skill), ['ranged', 'stealth'], 'ties by the fixed skill order');
    assert.equal(out.events[1].data.heal, 0);
    assert.equal(out.state.levels.level, 3);
    assert.equal(out.state.levels.heldPerkSlots, 0);
    assert.equal(out.state.levels.pendingPowerUpgrades, 0);
});

test('levels 3, 6 and 9 hold a power upgrade for a character with powers, and none without', () => {
    const state = enabled({ lengthId: 'epic' });
    const none = levelTo(state, 3);
    assert.equal(none.levels.pendingPowerUpgrades, 0);
    const withPowers = structuredClone(state);
    withPowers.powers = { cards: [{ id: 'k1' }], hash: null, budget: null, notes: [], earned: 0 };
    assert.equal(levelTo(withPowers, 6).levels.pendingPowerUpgrades, 2);
});

test('levelling events never come from model output: a narrated turn reaches no milestone', () => {
    const state = enabled();
    const narrated = { type: 'turn.narrated', turn: 9, data: { text: 'You level up! You defeat the boss and solve the mystery.', source: 'model' } };
    assert.deepEqual(milestonesFrom(state, narrated, state), []);
});
