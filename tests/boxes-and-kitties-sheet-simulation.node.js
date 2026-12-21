// The balance gate of plan 8.5: a seeded simulation plays the eight archetypes
// (with their default traits, perks and weaknesses) and the strongest legal
// persona sheets through every tier and length with one fixed choice policy:
// three choices are offered, the one with the highest target is taken, and an
// owned speciality is tagged on the first offered choice of its parent skill.
// Gate: the strongest persona sheet's average target stays within 3 points of
// the best archetype's, and its failure rate stays inside the archetypes'
// range less the same 3 points. Nothing here is random between runs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildCharacter, computeTarget } from '../src/boxes-and-kitties/rules/character.js';
import { archetypeSheet, normaliseSheet, sheetBudgetUse, sheetModifiers, sheetWithinBudget } from '../src/boxes-and-kitties/rules/persona-sheet.js';
import { ARCHETYPES, ATTRIBUTES, LENGTHS, LENGTH_ORDER, SKILLS, STAKES, TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { SHEET_EFFECTS, SPECIALITY_RULES } from '../src/boxes-and-kitties/rules/tables/sheet-v1.js';

const SKILL_IDS = Object.keys(SKILLS);
const COMBAT = SKILL_IDS.filter(skill => SKILLS[skill].group === 'combat');
const BANDS = [['easy', 25], ['standard', 45], ['hard', 25], ['severe', 5]];
const RISKS = [['low', 30], ['medium', 40], ['high', 22], ['deadly', 8]];
const RUNS = 12;
const BATTLE_SHARE = 0.2;
const GATE_TARGET = 3;
const GATE_FAILURE = 0.03;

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

function character(checked, tierId) {
    const ranks = sheetBudgetUse(checked).ranks;
    const base = buildCharacter({ name: 'Sim', attributes: checked.attributes, training: checked.training }, tierId, { trainingPoints: 60 - ranks * SPECIALITY_RULES.rankCost });
    return { ...base, specialities: checked.specialities, traits: checked.traits, perks: checked.perks, weaknesses: checked.weaknesses };
}

function play(sheet, tierId, lengthId, seed) {
    const next = rng(seed);
    let targets = 0;
    let failures = 0;
    let checks = 0;
    for (let run = 0; run < RUNS; run++) {
        for (let turn = 0; turn < LENGTHS[lengthId].targetTurns; turn++) {
            const battle = next() < BATTLE_SHARE;
            const scene = {
                alone: next() < 0.5,
                hurt: next() < 0.25,
                battle,
                frame: battle ? ['fight', 'showdown', 'chase'][Math.floor(next() * 3)] : null,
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
            const tagged = new Set();
            for (const choice of offered) {
                const speciality = (sheet.specialities ?? []).find(entry => entry.parent === choice.skill && !tagged.has(entry.id));
                if (!battle && speciality) {
                    choice.speciality = speciality.id;
                    tagged.add(speciality.id);
                }
            }
            let best = 0;
            for (const choice of offered) {
                const extra = sheetModifiers(sheet, { ...scene, ...choice });
                if (choice.kind === 'assist') extra.push({ source: 'assist', value: 10 });
                const { target } = computeTarget({ sheet, skill: choice.skill, band: choice.band, tierId, extra });
                best = Math.max(best, target);
            }
            targets += best;
            failures += (100 - best) / 100;
            checks += 1;
        }
    }
    return { target: targets / checks, failure: failures / checks };
}

// Proposals a determined min-maxer could hand the checker: every catalogue
// strength stacked on the skills the sheet is best at, every cost on the ones
// it never uses, and the attributes and training of each archetype or a
// sharper spread, with the largest specialities the budget allows.
function strongProposals() {
    const out = [];
    const spreads = [
        ...Object.values(ARCHETYPES).map(entry => entry.attributes),
        [8, 8, 7, 3, 3, 3, 3], [3, 8, 3, 8, 3, 7, 3], [7, 7, 3, 3, 3, 8, 4], [8, 3, 8, 3, 3, 7, 3], [5, 5, 5, 5, 5, 5, 5],
    ];
    for (const spread of spreads) {
        const attributes = Object.fromEntries(ATTRIBUTES.map((name, index) => [name, spread[index]]));
        const rating = skill => {
            const attribute = SKILLS[skill].attribute;
            return Array.isArray(attribute) ? Math.max(...attribute.map(name => attributes[name])) : attributes[attribute];
        };
        const ranked = [...SKILL_IDS].sort((a, b) => rating(b) - rating(a) || SKILL_IDS.indexOf(a) - SKILL_IDS.indexOf(b));
        const top = ranked.slice(0, 4);
        const low = ranked.slice(-4);
        const weakGroup = ['combat', 'utility', 'social'].find(group => !top.some(skill => SKILLS[skill].group === group)) ?? 'social';
        for (const condition of ['alone', 'party', 'risky', 'battle']) {
            const ten = `skill-ten-${condition}`;
            const five = `skill-${condition}`;
            out.push({
                attributes,
                training: Object.fromEntries(top.map((skill, index) => [skill, [25, 17, 6, 0][index]])),
                specialities: [{ name: 'First Knack', parent: top[0], rank: 2, battleCondition: 'first-round' }, { name: 'Second Knack', parent: top[1], rank: 2, battleCondition: 'frame-fight' }],
                traits: [
                    { name: 'Edge One', edgeId: five, edgeParam: top[0], flawId: 'skill-alone', flawParam: low[0] },
                    { name: 'Edge Two', edgeId: five, edgeParam: top[1], flawId: 'skill-party', flawParam: low[1] },
                    { name: 'Edge Three', edgeId: five, edgeParam: top[2], flawId: 'skill-risky', flawParam: low[2] },
                ],
                perks: [
                    { name: 'Big Perk', effectId: SHEET_EFFECTS[ten] ? ten : 'group-alone', param: SHEET_EFFECTS[ten] ? top[0] : SKILLS[top[0]].group },
                    { name: 'Small Perk', effectId: 'skill-hurt', param: top[0] },
                    { name: 'Small Perk Two', effectId: 'skill-assisting', param: top[0] },
                ],
                weaknesses: [
                    { name: 'Big Weakness', effectId: 'group-hurt', param: weakGroup },
                    { name: 'Small Weakness', effectId: 'skill-hurt', param: low[3] },
                    { name: 'Small Weakness Two', effectId: 'skill-alone', param: low[2] },
                ],
            });
        }
    }
    return out;
}

// A seeded spread of ordinary proposals beside the crafted ones.
function randomProposals(count) {
    const next = rng(424242);
    const effects = Object.keys(SHEET_EFFECTS);
    const param = id => {
        const kind = SHEET_EFFECTS[id].param;
        if (kind === 'skill') return SKILL_IDS[Math.floor(next() * SKILL_IDS.length)];
        if (kind === 'group') return ['combat', 'utility', 'social'][Math.floor(next() * 3)];
        if (kind === 'stake') return STAKES[Math.floor(next() * STAKES.length)];
        if (kind === 'status') return ['bleeding', 'poisoned', 'frightened', 'wounded', 'hidden'][Math.floor(next() * 5)];
        return null;
    };
    const entry = () => {
        const id = effects[Math.floor(next() * effects.length)];
        return { effectId: id, param: param(id), name: 'Entry' };
    };
    return Array.from({ length: count }, () => ({
        attributes: Object.fromEntries(ATTRIBUTES.map(name => [name, 3 + Math.floor(next() * 6)])),
        training: Object.fromEntries(SKILL_IDS.map(skill => [skill, Math.floor(next() * 26)])),
        specialities: Array.from({ length: 2 + Math.floor(next() * 3) }, (_, index) => ({ name: `Knack ${'abcd'[index]}`, parent: SKILL_IDS[Math.floor(next() * SKILL_IDS.length)], rank: 1 + Math.floor(next() * 2) })),
        traits: Array.from({ length: 3 }, () => {
            const edge = entry();
            const flaw = entry();
            return { name: 'Trait', edgeId: edge.effectId, edgeParam: edge.param, flawId: flaw.effectId, flawParam: flaw.param };
        }),
        perks: Array.from({ length: 4 }, entry),
        weaknesses: Array.from({ length: 4 }, entry),
    }));
}

test('the strongest legal persona sheets stay inside the balance gate on every tier and length', () => {
    const report = [];
    for (const tierId of TIER_ORDER) {
        for (const lengthId of LENGTH_ORDER) {
            const seed = 7919 * (TIER_ORDER.indexOf(tierId) + 1) + 104729 * (LENGTH_ORDER.indexOf(lengthId) + 1);
            const archetypes = Object.keys(ARCHETYPES).map(id => play(character(archetypeSheet(id), tierId), tierId, lengthId, seed));
            const bestTarget = Math.max(...archetypes.map(result => result.target));
            const lowestFailure = Math.min(...archetypes.map(result => result.failure));
            let strongest = { target: 0, failure: 1 };
            for (const proposal of [...strongProposals(), ...randomProposals(60)]) {
                const checked = normaliseSheet(proposal, { tierId });
                assert.ok(sheetWithinBudget(checked, { tierId }));
                const result = play(character(checked, tierId), tierId, lengthId, seed);
                if (result.target > strongest.target) strongest = result;
            }
            report.push(`${tierId}/${lengthId}: best archetype ${bestTarget.toFixed(2)}, strongest persona ${strongest.target.toFixed(2)}`);
            assert.ok(strongest.target - bestTarget <= GATE_TARGET, `${tierId}/${lengthId}: ${strongest.target.toFixed(2)} against ${bestTarget.toFixed(2)}`);
            assert.ok(strongest.failure >= lowestFailure - GATE_FAILURE, `${tierId}/${lengthId}: failure ${strongest.failure.toFixed(3)} against ${lowestFailure.toFixed(3)}`);
        }
    }
    if (process.env.BK_SHEET_SIM_REPORT === '1') console.log(report.join('\n'));
});
