// The levelling gate of plan 9.4: a seeded simulation plays the eight
// archetypes (with their default traits, perks and weaknesses) through every
// tier and length at Standard pace, once with levelling and once without,
// with one fixed choice policy: three choices are offered and the one with the
// highest target is taken; at each act end the 'train-most' advance is taken.
// Both runs draw the same numbers in the same order, so levelling is the only
// difference. Milestones come from the same rules the game uses: a passed
// deadly check, six uses of one skill in an act, a showdown won, a puzzle
// solved and a cast member turning Devoted.
// Gate: the average Act 3 target rises by at most 6 points on every tier and
// length, and the Act 3 failure rate on Feral and Ironcat moves by at most 5
// percentage points. Nothing here is random between runs.
//
// Print the table: BK_LEVELS_SIM_REPORT=1 node --test tests/boxes-and-kitties-levels-simulation.node.js

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { advanceOffers } from '../src/boxes-and-kitties/rules/arc.js';
import { buildCharacter, computeTarget } from '../src/boxes-and-kitties/rules/character.js';
import { TRAINING_CAP } from '../src/boxes-and-kitties/rules/constants.js';
import {
    applyLevelGained,
    applyLevelsEnabled,
    applyMilestone,
    applyPerkEarned,
    levelCap,
    levelGrant,
    marksNeeded,
    milestoneCounted,
    noteLevelUse,
    perkGrant,
} from '../src/boxes-and-kitties/rules/levels.js';
import { applySheetEnabled, archetypeSheet, sheetFields, sheetModifiers } from '../src/boxes-and-kitties/rules/persona-sheet.js';
import { ARCHETYPES, LENGTHS, LENGTH_ORDER, SKILLS, STAKES, TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { MILESTONES, WAY_OF_PLAYING_USES } from '../src/boxes-and-kitties/rules/tables/levels-v1.js';
import { PUZZLES_PER_LENGTH } from '../src/boxes-and-kitties/rules/tables/adventure-v1.js';
import { levelsTerms } from '../src/boxes-and-kitties/rules/version.js';

const SKILL_IDS = Object.keys(SKILLS);
const COMBAT = SKILL_IDS.filter(skill => SKILLS[skill].group === 'combat');
const BANDS = [['easy', 25], ['standard', 45], ['hard', 25], ['severe', 5]];
const RISKS = [['low', 30], ['medium', 40], ['high', 22], ['deadly', 8]];
const RUNS = 12;
const BATTLE_SHARE = 0.2;
const SHOWDOWN_SHARE = 0.3;
const DEVOTED_PER_TURN = 0.04;
const GATE_TARGET = 6;
const GATE_FAILURE = 0.05;
const GATE_FAILURE_TIERS = ['feral', 'ironcat'];

function rng(seed) {
    let value = seed >>> 0;
    return () => {
        value = (value * 1664525 + 1013904223) >>> 0;
        return value / 4294967296;
    };
}

function weighted(next, table) {
    const total = table.reduce((sum, [, weight]) => sum + weight, 0);
    let roll = next() * total;
    for (const [value, weight] of table) {
        roll -= weight;
        if (roll < 0) return value;
    }
    return table.at(-1)[0];
}

function newState(archetype, tierId, lengthId, levelling) {
    const sheet = buildCharacter({ name: 'Sim', archetype }, tierId);
    const state = { tierId, lengthId, act: 1, turn: 1, sheet, clocks: { extra: { skillsUsed: {} } } };
    applySheetEnabled(state, { version: 'bk-sheet/1', hash: '', source: 'begin', kind: 'archetype', sheet: sheetFields(archetypeSheet(archetype)) });
    if (levelling) applyLevelsEnabled(state, { ...levelsTerms(), source: 'begin', pace: 'standard', startLevel: 1 });
    return state;
}

function reach(state, kind, ref, tierId, roll) {
    if (!state.levels || state.levels.level >= levelCap(state) || milestoneCounted(state, kind, ref)) return;
    applyMilestone(state, { kind, ref, marks: MILESTONES[kind].marks });
    while (state.levels.level < levelCap(state) && state.levels.marks >= marksNeeded(state.levels.pace)) {
        applyLevelGained(state, levelGrant(state, { tierId, reasons: [{ kind, ref }] }));
        earnPerk(state, tierId, roll);
    }
}

function earnPerk(state, tierId, roll) {
    const perk = perkGrant(state, { tierId, roll });
    if (perk) applyPerkEarned(state, perk);
}

function play(archetype, tierId, lengthId, seed, levelling) {
    const next = rng(seed);
    let targets = 0;
    let failures = 0;
    let checks = 0;
    const turns = LENGTHS[lengthId].targetTurns;
    const puzzleChance = (PUZZLES_PER_LENGTH[lengthId] + 2) / turns;
    for (let run = 0; run < RUNS; run++) {
        const state = newState(archetype, tierId, lengthId, levelling);
        for (let turn = 0; turn < turns; turn++) {
            state.turn = turn + 1;
            const act = Math.min(3, 1 + Math.floor((turn * 3) / turns));
            if (act !== state.act) {
                // The act break: today's train-most advance on both runs, then the act-end level.
                const offer = advanceOffers(state).find(entry => entry.id === 'train-most');
                for (const [skill, amount] of Object.entries(offer.training)) state.sheet.skills[skill] = Math.min(TRAINING_CAP, state.sheet.skills[skill] + amount);
                if (state.levels && state.levels.level < levelCap(state) && !state.levels.seen.acts.includes(state.act)) {
                    applyLevelGained(state, levelGrant(state, { tierId, reasons: [{ kind: 'act-complete', ref: state.act }], atActEnd: true }));
                    earnPerk(state, tierId, 1 + Math.floor(next() * 100));
                } else {
                    next();
                }
                state.act = act;
                state.clocks.extra.skillsUsed = {};
            }
            const battle = next() < BATTLE_SHARE;
            const frame = battle ? (next() < SHOWDOWN_SHARE ? 'showdown' : 'fight') : null;
            const scene = {
                alone: next() < 0.5,
                hurt: next() < 0.25,
                battle,
                frame,
                range: ['close', 'mid', 'far'][Math.floor(next() * 3)],
                round: battle ? 1 + Math.floor(next() * 4) : null,
                targetHurt: next() < 0.4,
            };
            const offered = Array.from({ length: 3 }, () => ({
                skill: battle && next() < 0.7 ? COMBAT[Math.floor(next() * COMBAT.length)] : SKILL_IDS[Math.floor(next() * SKILL_IDS.length)],
                band: weighted(next, BANDS),
                risk: weighted(next, RISKS),
                stakes: [STAKES[Math.floor(next() * STAKES.length)]],
                kind: next() < 0.15 ? 'assist' : 'act',
            }));
            const die = 1 + Math.floor(next() * 100);
            const puzzle = next() < puzzleChance;
            const devoted = next() < DEVOTED_PER_TURN;
            const perkRoll = 1 + Math.floor(next() * 100);
            let best = { target: 0, choice: offered[0] };
            for (const choice of offered) {
                const extra = sheetModifiers(state.sheet, { ...scene, ...choice });
                if (choice.kind === 'assist') extra.push({ source: 'assist', value: 10 });
                const { target } = computeTarget({ sheet: state.sheet, skill: choice.skill, band: choice.band, tierId, extra });
                if (target > best.target) best = { target, choice };
            }
            if (state.act === 3) {
                targets += best.target;
                failures += (100 - best.target) / 100;
                checks += 1;
            }
            const passed = die <= best.target;
            const skill = best.choice.skill;
            state.clocks.extra.skillsUsed[skill] = (state.clocks.extra.skillsUsed[skill] ?? 0) + 1;
            noteLevelUse(state, { skill });
            if (!state.levels) continue;
            if (battle && passed && frame === 'showdown') reach(state, 'foe-defeated', `battle-${turn}`, tierId, perkRoll);
            if (passed && best.choice.risk === 'deadly') reach(state, 'deadly-survived', `turn-${turn}`, tierId, perkRoll);
            if (state.clocks.extra.skillsUsed[skill] >= WAY_OF_PLAYING_USES) reach(state, 'way-of-playing', skill, tierId, perkRoll);
            if (puzzle && passed) reach(state, 'mystery-solved', `puzzle-${turn}`, tierId, perkRoll);
            if (devoted) reach(state, 'someone-saved', `npc-${turn}`, tierId, perkRoll);
        }
    }
    return { target: targets / checks, failure: failures / checks };
}

test('levelling stays inside the gate of plan 9.4 on every tier and length at Standard pace', () => {
    const report = [];
    for (const tierId of TIER_ORDER) {
        for (const lengthId of LENGTH_ORDER) {
            const seed = 7919 * (TIER_ORDER.indexOf(tierId) + 1) + 104729 * (LENGTH_ORDER.indexOf(lengthId) + 1);
            const ids = Object.keys(ARCHETYPES);
            const without = ids.map(id => play(id, tierId, lengthId, seed, false));
            const withLevels = ids.map(id => play(id, tierId, lengthId, seed, true));
            const mean = (list, key) => list.reduce((sum, entry) => sum + entry[key], 0) / list.length;
            const rise = mean(withLevels, 'target') - mean(without, 'target');
            const moved = mean(without, 'failure') - mean(withLevels, 'failure');
            report.push(`${tierId}/${lengthId}: act 3 target ${mean(without, 'target').toFixed(2)} -> ${mean(withLevels, 'target').toFixed(2)} (+${rise.toFixed(2)}), failure ${(mean(without, 'failure') * 100).toFixed(1)}% -> ${(mean(withLevels, 'failure') * 100).toFixed(1)}%`);
            if (process.env.BK_LEVELS_SIM_REPORT === '1') console.log(report.at(-1));
            assert.ok(rise >= 0, `${tierId}/${lengthId}: levelling never makes a character weaker`);
            assert.ok(rise <= GATE_TARGET, `${tierId}/${lengthId}: act 3 target rises ${rise.toFixed(2)}`);
            if (GATE_FAILURE_TIERS.includes(tierId)) assert.ok(moved <= GATE_FAILURE, `${tierId}/${lengthId}: failure moves ${(moved * 100).toFixed(1)} points`);
            for (const [index, entry] of withLevels.entries()) {
                assert.ok(entry.target - without[index].target <= GATE_TARGET + 2, `${tierId}/${lengthId}/${ids[index]}: one archetype rises ${(entry.target - without[index].target).toFixed(2)}`);
            }
        }
    }
});
