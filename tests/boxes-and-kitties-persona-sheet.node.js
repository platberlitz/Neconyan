// Persona sheet rules (plan 8.2, 8.3, 8.5 and milestone P1): the budgets, the
// closed effect catalogue, the checker's clamps and rebalancing, the modifiers
// one check receives, the sheet.enabled event and the hashes every older
// campaign was frozen with.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { canonicalJson, sha256Hex } from '../src/boxes-and-kitties/rules/canonical.js';
import { buildCharacter, computeTarget } from '../src/boxes-and-kitties/rules/character.js';
import {
    acceptedSpeciality,
    applySheetEnabled,
    archetypeSheet,
    cleanSheetText,
    conditionHolds,
    entryAllowed,
    explorationContext,
    memberModifiers,
    memberTrait,
    nearestArchetype,
    normaliseSheet,
    ruleText,
    scaleWord,
    sheetBudgetUse,
    sheetFields,
    sheetHarmDelta,
    sheetMaxDeltas,
    sheetModifiers,
    sheetNerveDelta,
    sheetRestDelta,
    sheetStatusTurns,
    sheetWithinBudget,
} from '../src/boxes-and-kitties/rules/persona-sheet.js';
import { ARCHETYPES, ATTRIBUTES, SKILLS, STAKES, TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import {
    ARCHETYPE_SETS,
    MEMBER_TRAITS,
    SHEET_CONDITIONS,
    SHEET_EFFECTS,
    SHEET_RULES_VERSION,
    SHEET_TABLES,
    SPECIALITY_RULES,
} from '../src/boxes-and-kitties/rules/tables/sheet-v1.js';
import {
    ADVENTURE_RULES_HASH,
    BATTLE_RULES_HASH,
    RULES_HASH,
    SHEET_RULES_HASH,
    TRADE_RULES_HASH,
    sheetTerms,
} from '../src/boxes-and-kitties/rules/version.js';
import { EVENT_TYPES } from '../src/boxes-and-kitties/store/event-types.js';
import { HANDLED_EVENT_TYPES, reduceAll } from '../src/boxes-and-kitties/store/reducer.js';

// The hashes every campaign begun so far was frozen with. Persona sheets add a
// pack of their own; none of these may move.
const PINNED = Object.freeze({
    rules: '49b57c2cc38e641e03e6297fd4f60d4d3f039f4866c1f060b4cc4bfbc84922a0',
    battle: '11ef60de2efb336ce3316a6229cc0e747ce4dcf793c4d51aec181a99d88aafdf',
    adventure: 'a35b4a919969451d75525be4ae49fd32ace2b3785b4402099ae27ea797aedf91',
    trade: 'e96744c879603e381d37a3c753b4701c056068852e6927c40bb72c434388089e',
});
const PINNED_SHEET_HASH = '23cba8ef48df831d83c50369c22d03774dddd14f7e6c7b6e27a60899dc79d478';

// A small seeded generator, so the fuzzed proposals are the same on every run.
function rng(seed) {
    let value = seed >>> 0;
    return () => {
        value = (value * 1664525 + 1013904223) >>> 0;
        return value / 4294967296;
    };
}

function pick(next, list) {
    return list[Math.floor(next() * list.length)];
}

const EFFECT_IDS = Object.keys(SHEET_EFFECTS);
const SKILL_IDS = Object.keys(SKILLS);

function paramFor(next, effectId) {
    switch (SHEET_EFFECTS[effectId].param) {
        case 'skill': return pick(next, SKILL_IDS);
        case 'group': return pick(next, ['combat', 'utility', 'social', 'special', 'magic']);
        case 'stake': return pick(next, [...STAKES, 'money']);
        case 'status': return pick(next, ['bleeding', 'poisoned', 'frightened', 'wounded', 'hidden', 'cursed']);
        default: return next() < 0.9 ? null : 'melee';
    }
}

function randomProposal(next) {
    const attributes = Object.fromEntries(ATTRIBUTES.map(name => [name, Math.floor(next() * 14) - 1]));
    const training = Object.fromEntries(SKILL_IDS.filter(() => next() < 0.6).map(skill => [skill, Math.floor(next() * 50) - 5]));
    if (next() < 0.2) training.cooking = 12;
    const entry = () => {
        const effectId = next() < 0.1 ? 'fly' : pick(next, EFFECT_IDS);
        return { effectId, param: SHEET_EFFECTS[effectId] ? paramFor(next, effectId) : null, name: `Entry ${Math.floor(next() * 99)}`, sentence: 'Strong \u2014 and quick, 100 times over.' };
    };
    return {
        attributes,
        training,
        skillLabels: Object.fromEntries(SKILL_IDS.filter(() => next() < 0.3).map(skill => [skill, pick(next, ['Field Repairs', 'Brawling', 'Brawling', 'Sneak', 'A very long display name for one skill'])])),
        specialities: Array.from({ length: Math.floor(next() * 7) }, () => ({
            name: pick(next, ['Lockwork', 'Knife Fighting', 'Old Maps', 'Lockwork', '']),
            parent: pick(next, [...SKILL_IDS, 'cooking']),
            rank: Math.floor(next() * 5) - 1,
            battleCondition: pick(next, ['first-round', 'range-far', 'sunset', undefined]),
        })),
        traits: Array.from({ length: Math.floor(next() * 5) }, () => {
            const edge = entry();
            const flaw = entry();
            return { name: 'Trait', sentence: 'A trait.', edgeId: edge.effectId, edgeParam: edge.param, flawId: flaw.effectId, flawParam: flaw.param };
        }),
        perks: Array.from({ length: Math.floor(next() * 6) }, entry),
        weaknesses: Array.from({ length: Math.floor(next() * 6) }, entry),
    };
}

test('the rules, battle, adventure and trade hashes are byte-identical to before persona sheets', () => {
    assert.equal(RULES_HASH, PINNED.rules);
    assert.equal(BATTLE_RULES_HASH, PINNED.battle);
    assert.equal(ADVENTURE_RULES_HASH, PINNED.adventure);
    assert.equal(TRADE_RULES_HASH, PINNED.trade);
    assert.equal(SHEET_RULES_VERSION, 'bk-sheet/1');
    assert.deepEqual(sheetTerms(), { version: 'bk-sheet/1', hash: PINNED_SHEET_HASH });
    assert.equal(SHEET_RULES_HASH, PINNED_SHEET_HASH);
    assert.equal(sha256Hex(canonicalJson(SHEET_TABLES)), PINNED_SHEET_HASH);
    assert.ok(![PINNED.rules, PINNED.battle, PINNED.adventure, PINNED.trade].includes(SHEET_RULES_HASH));
    assert.ok(Object.isFrozen(SHEET_TABLES) && Object.isFrozen(SHEET_EFFECTS['skill-alone']));
});

test('every catalogue entry has a price, a known effect and a condition code can test', () => {
    const ctxs = [
        {}, { alone: true }, { alone: false }, { risk: 'high' }, { risk: 'deadly' }, { hurt: true }, { battle: true, frame: 'fight' },
        { battle: true, frame: 'showdown' }, { battle: true, frame: 'chase' }, { kind: 'assist' },
        ...STAKES.map(stake => ({ stakes: [stake] })), { statuses: ['wounded', 'frightened', 'hidden', 'marked', 'cornered', 'exhausted', 'poisoned', 'bleeding'] },
    ];
    for (const [id, entry] of Object.entries(SHEET_EFFECTS)) {
        assert.ok([1, 2].includes(entry.points), `${id} has a price`);
        assert.ok(['target', 'harm', 'nerve', 'status-length', 'max-health', 'max-resolve', 'rest'].includes(entry.effect), `${id} effect`);
        assert.ok(SHEET_CONDITIONS[entry.condition], `${id} condition is in the closed list`);
        const param = entry.param === 'skill' ? 'stealth' : entry.param === 'group' ? 'utility' : entry.param === 'stake' ? 'harm' : entry.param === 'status' ? (entry.effect === 'status-length' ? 'bleeding' : 'wounded') : null;
        assert.ok(entryAllowed(id, param), `${id} accepts a valid parameter`);
        assert.ok(ctxs.some(ctx => conditionHolds(entry.condition, param, ctx)), `${id} can hold`);
        if (entry.condition !== 'always') assert.ok(ctxs.some(ctx => !conditionHolds(entry.condition, param, ctx)), `${id} can fail to hold`);
        assert.ok(ruleText(id, param, 1).length > 4 && ruleText(id, param, -1).length > 4, `${id} reads in plain words`);
        // Price follows the table of plan 8.2.
        if (entry.effect === 'target') {
            const expected = entry.scope === 'skill' ? entry.amount / 5 : 2;
            assert.equal(entry.points, expected, `${id} price`);
        } else {
            assert.equal(entry.points, 1, `${id} price`);
        }
    }
    assert.equal(ruleText('skill-alone', 'stealth', 1), '+5 to Stealth when acting alone');
    assert.equal(ruleText('group-hurt', 'social', -1), '-5 to Social checks at half Health or less');
    assert.equal(ruleText('all-stake', 'relationship', 1), '+5 to every check when a relationship is at stake');
    assert.equal(ruleText('skill-alone', 'tinker', 1, { tinker: 'Field Repairs' }), '+5 to Field Repairs when acting alone');
});

test('no entry grants a reroll, a second wind or an instant heal, and no recovery strength is allowed on Ironcat', () => {
    for (const entry of Object.values(SHEET_EFFECTS)) {
        assert.ok(!['reroll', 'second-wind', 'heal', 'revive'].includes(entry.effect));
    }
    assert.equal(entryAllowed('rest', null, { side: 'edge', tierId: 'ironcat' }), false);
    assert.equal(entryAllowed('rest', null, { side: 'flaw', tierId: 'ironcat' }), true);
    assert.equal(entryAllowed('rest', null, { side: 'edge', tierId: 'feral' }), true);
    const sheet = normaliseSheet({
        attributes: { strength: 5, perception: 5, endurance: 5, presence: 5, intelligence: 5, agility: 5, luck: 5 },
        perks: [{ name: 'Second Breath', effectId: 'rest' }, { name: 'Tough', effectId: 'max-health' }, { name: 'Brawler', effectId: 'skill-ten-battle', param: 'melee' }],
        traits: [{ name: 'Mender', edgeId: 'rest', flawId: 'skill-alone', flawParam: 'stealth' }],
    }, { tierId: 'ironcat' });
    assert.ok(sheetWithinBudget(sheet, { tierId: 'ironcat' }));
    assert.ok(!sheet.perks.some(perk => perk.effectId === 'rest'));
    assert.ok(!sheet.traits.some(trait => trait.edgeId === 'rest'));
    assert.ok(sheet.clampNotes.some(note => note.includes('Second Breath')));
    assert.equal(sheetRestDelta({ ...sheet, statuses: [] }), 0);
});

test('every archetype default set balances and keeps today\'s numbers exactly', () => {
    for (const id of Object.keys(ARCHETYPES)) {
        const sheet = archetypeSheet(id);
        assert.deepEqual(ATTRIBUTES.map(name => sheet.attributes[name]), ARCHETYPES[id].attributes);
        for (const skill of SKILL_IDS) assert.equal(sheet.training[skill], ARCHETYPES[id].training[skill] ?? 0);
        assert.deepEqual(sheet.specialities, []);
        for (const tierId of TIER_ORDER) assert.ok(sheetWithinBudget(sheet, { tierId }), `${id} on ${tierId}`);
        const use = sheetBudgetUse(sheet);
        assert.deepEqual([use.attributes, use.training, use.perkPoints, use.weaknessPoints], [35, 60, 4, 4]);
        // Target and harm or Resolve entries only: an archetype keeps Health, Resolve and rest as today.
        assert.deepEqual(sheetMaxDeltas(sheet), { health: 0, resolve: 0 });
        assert.equal(sheetRestDelta(sheet), 0);
        assert.equal(ARCHETYPE_SETS[id].traits.length, 2);
    }
    for (const [role, trait] of Object.entries(MEMBER_TRAITS)) {
        assert.ok(SHEET_EFFECTS[trait.edge[0]].member && SHEET_EFFECTS[trait.flaw[0]].member, role);
        assert.equal(SHEET_EFFECTS[trait.edge[0]].points, SHEET_EFFECTS[trait.flaw[0]].points, role);
    }
});

test('the checker clamps, rebalances and explains, and the same input always gives the same sheet', () => {
    const proposal = {
        attributes: { strength: 10, perception: 9, endurance: 7, presence: 2, intelligence: 8, agility: 8, luck: 1 },
        training: { tinker: 40, lore: 20, notice: 20, stealth: 10 },
        skillLabels: { tinker: 'Field Repairs', lore: 'Melee' },
        specialities: [
            { name: 'Lockwork', parent: 'tinker', rank: 2 },
            { name: 'Knife Fighting', parent: 'melee', rank: 2, battleCondition: 'range-close' },
            { name: 'Old Maps', parent: 'lore', rank: 1 },
        ],
        traits: [
            { name: 'Clever Fingers', sentence: 'Opens 3 locks at once \u2014 really.', edgeId: 'skill-alone', edgeParam: 'tinker', flawId: 'nerve-alone' },
            { name: 'Never Fought', sentence: 'Hopeless with a blade.', edgeId: 'skill-alone', edgeParam: 'lore', flawId: 'skill-battle', flawParam: 'melee' },
        ],
        perks: [{ name: 'Sharp', effectId: 'skill-alone', param: 'notice' }],
        weaknesses: [{ name: 'Clumsy', effectId: 'group-hurt', param: 'utility' }, { name: 'Brittle', effectId: 'harm-hurt' }],
    };
    const sheet = normaliseSheet(proposal, { tierId: 'feral' });
    assert.deepEqual(normaliseSheet(structuredClone(proposal), { tierId: 'feral' }), sheet);
    assert.ok(sheetWithinBudget(sheet, { tierId: 'feral' }));
    assert.deepEqual(ATTRIBUTES.map(name => sheet.attributes[name]), [5, 6, 6, 3, 6, 6, 3]);
    assert.ok(sheet.clampNotes.includes('Strength 10 lowered to 8: the limit at creation is 8.'));
    assert.ok(sheet.clampNotes.some(note => note.startsWith('Attributes came to ')));
    // Two rank-2 specialities leave no room for the third: four ranks in all.
    assert.deepEqual(sheet.specialities.map(entry => [entry.name, entry.rank]), [['Lockwork', 2], ['Knife Fighting', 2]]);
    assert.equal(sheet.specialities[1].battleCondition, 'range-close');
    assert.equal(sheet.specialities[0].battleCondition, null);
    assert.equal(SPECIALITY_RULES.rankCost, 5);
    assert.equal(Object.values(sheet.training).reduce((a, b) => a + b, 0), 60 - 4 * 5);
    assert.equal(sheet.training.tinker, 10);
    assert.ok(sheet.clampNotes.includes('Tinker training 40 lowered to 25: the limit at creation is 25.'));
    assert.deepEqual(sheet.skillLabels, { tinker: 'Field Repairs' });
    assert.ok(sheet.clampNotes.some(note => note.includes('\'Melee\'')));
    assert.equal(sheet.traits[0].sentence, 'Opens locks at once, really.');
    assert.ok(sheet.clampNotes.some(note => note.includes('Numbers were taken out')));
    assert.ok(sheet.clampNotes.includes('The trait \'Never Fought\' was dropped: its cost falls on a skill the sheet barely trains.'));
    assert.equal(sheet.traits.length, 2);
    // The model's one perk keeps its place among the 1-point entries; the gaps come from the nearest archetype.
    assert.deepEqual(sheet.perks.map(perk => [perk.name, perk.effectId]), [['Problem Solver', 'group-alone'], ['Sharp', 'skill-alone'], ['Trick Shot', 'skill-battle']]);
    assert.equal(sheet.perks[1].sentence, '');
    assert.ok(sheet.clampNotes.includes('Training came to 75; the highest skills were lowered to the total of 40 (60 less 20 for specialities).'));
    assert.equal(sheet.weaknesses[0].name, 'Clumsy');
    assert.equal(nearestArchetype(sheet.attributes), nearestArchetype({ ...sheet.attributes }));
});

test('any input at all becomes a sheet inside every budget', () => {
    const next = rng(20261222);
    for (let round = 0; round < 400; round++) {
        const tierId = TIER_ORDER[round % TIER_ORDER.length];
        const proposal = randomProposal(next);
        const sheet = normaliseSheet(proposal, { tierId });
        assert.ok(sheetWithinBudget(sheet, { tierId }), `round ${round}`);
        assert.deepEqual(normaliseSheet(proposal, { tierId }), sheet);
        for (const entry of [...sheet.traits, ...sheet.perks, ...sheet.weaknesses, ...sheet.specialities]) {
            assert.ok(!/[0-9\u2014]/.test(`${entry.name} ${entry.sentence ?? ''}`), 'no numbers or dashes in names');
            assert.ok(entry.name.length > 0 && entry.name.length <= 32);
        }
        // The sheet builds a legal character once its specialities' points are counted.
        assert.doesNotThrow(() => buildCharacter({ name: 'Pip', attributes: sheet.attributes, training: sheet.training }, tierId, { trainingPoints: 60 - sheetBudgetUse(sheet).ranks * SPECIALITY_RULES.rankCost }));
    }
    assert.ok(sheetWithinBudget(normaliseSheet(null)));
    assert.ok(sheetWithinBudget(normaliseSheet('nonsense')));
    assert.equal(cleanSheetText('  Quick\u2014Hands 99  ', 32), 'Quick, Hands');
});

test('sheet modifiers reach a check through computeTarget and never pass the situational limit', () => {
    const base = buildCharacter({ name: 'Pip', archetype: 'scout' }, 'alley-cat');
    const sheet = {
        ...base,
        specialities: [{ id: 'sp1', name: 'Shadow Step', parent: 'stealth', rank: 2, battleCondition: null }, { id: 'sp2', name: 'Point Blank', parent: 'ranged', rank: 1, battleCondition: 'range-close' }],
        traits: [{ id: 't1', name: 'Quiet', edgeId: 'skill-alone', edgeParam: 'stealth', flawId: 'skill-party', flawParam: 'stealth' }],
        perks: [
            { id: 'p1', name: 'Ghost', effectId: 'skill-ten-alone', param: 'stealth' },
            { id: 'p2', name: 'Calm', effectId: 'all-status', param: 'hidden' },
            { id: 'p3', name: 'Grit', effectId: 'harm-risky', param: null },
        ],
        weaknesses: [
            { id: 'w1', name: 'Shaky', effectId: 'group-hurt', param: 'combat' },
            { id: 'w2', name: 'Soft', effectId: 'nerve-risky', param: null },
            { id: 'w3', name: 'Slow', effectId: 'status-length', param: 'bleeding' },
        ],
        statuses: [{ id: 'hidden', since: 1 }],
    };
    const alone = sheetModifiers(sheet, { skill: 'stealth', alone: true, speciality: 'sp1' });
    assert.deepEqual(alone.map(entry => [entry.source, entry.value, entry.label]), [
        ['speciality:sp1', 10, 'Shadow Step'],
        ['trait:t1', 5, 'Quiet'],
        ['perk:p1', 10, 'Ghost'],
        ['perk:p2', 5, 'Calm'],
    ]);
    const checked = computeTarget({ sheet, skill: 'stealth', band: 'standard', tierId: 'alley-cat', extra: alone });
    const situational = checked.modifiers.filter(entry => !entry.source.startsWith('band:') && !entry.source.startsWith('tier:'));
    assert.equal(situational.reduce((sum, entry) => sum + entry.value, 0), 20);
    assert.ok(checked.modifiers.some(entry => entry.source === 'cap:situational'));
    assert.ok(checked.modifiers.some(entry => entry.source === 'perk:p1' && entry.label === 'Ghost'));
    // With the party, the trait's cost applies instead, and no speciality without its tag.
    assert.deepEqual(sheetModifiers(sheet, { skill: 'stealth', alone: false }).map(entry => [entry.source, entry.value]), [['trait:t1', -5], ['perk:p2', 5]]);
    assert.deepEqual(sheetModifiers({ ...sheet, statuses: [] }, { skill: 'melee', hurt: true }).map(entry => [entry.source, entry.value]), [['weakness:w1', -5]]);
    assert.deepEqual(sheetModifiers(sheet, { skill: 'fate', alone: true }), []);
    // A combat speciality applies in battle only under its battle condition, never by tag.
    assert.deepEqual(sheetModifiers({ ...sheet, statuses: [] }, { skill: 'ranged', battle: true, range: 'close' }).map(entry => entry.source), ['speciality:sp2']);
    assert.deepEqual(sheetModifiers({ ...sheet, statuses: [] }, { skill: 'ranged', battle: true, range: 'far' }), []);
    assert.deepEqual(sheetModifiers({ ...sheet, statuses: [] }, { skill: 'ranged', battle: true, speciality: 'sp2', range: 'far' }), []);
    assert.equal(sheetHarmDelta(sheet, { risk: 'deadly' }), -2);
    assert.equal(sheetHarmDelta(sheet, { risk: 'low' }), 0);
    assert.equal(sheetNerveDelta(sheet, { risk: 'high' }), 1);
    assert.equal(sheetStatusTurns(sheet, 'bleeding'), 1);
    assert.equal(sheetStatusTurns(sheet, 'poisoned'), 0);
    assert.deepEqual(sheetModifiers(base, { skill: 'stealth', alone: true, speciality: 'sp1' }), []);
});

test('a speciality tag is accepted only for its owner and its parent skill', () => {
    const sheet = { specialities: [{ id: 'sp1', name: 'Lockwork', parent: 'tinker', rank: 1 }] };
    assert.equal(acceptedSpeciality(sheet, 'tinker', 'sp1'), 'sp1');
    assert.equal(acceptedSpeciality(sheet, 'lore', 'sp1'), null);
    assert.equal(acceptedSpeciality(sheet, 'tinker', 'sp9'), null);
    assert.equal(acceptedSpeciality({}, 'tinker', 'sp1'), null);
    const state = { sheet: { health: { now: 10, max: 40 } }, party: { active: [] }, avatar: null };
    assert.deepEqual(explorationContext(state, { skill: 'tinker', risk: 'high', stakes: ['harm'], speciality: 'sp1' }), {
        skill: 'tinker', risk: 'high', stakes: ['harm'], kind: 'act', battle: false, alone: true, hurt: true, speciality: 'sp1',
    });
    assert.equal(explorationContext({ ...state, party: { active: ['ally'] } }, { skill: 'tinker' }).alone, false);
});

test('a party member\'s light sheet adds one trait inside battle conditions only', () => {
    const trait = memberTrait('vanguard');
    assert.equal(trait.name, 'Front Liner');
    assert.deepEqual(memberModifiers(trait, { battle: true, frame: 'fight' }).map(entry => entry.value), [5]);
    assert.deepEqual(memberModifiers(trait, { battle: true, frame: 'showdown' }).map(entry => entry.value), [-5]);
    assert.deepEqual(memberModifiers(trait, { battle: false }), []);
    assert.equal(memberTrait('unknown-role'), null);
});

test('sheet.enabled adds the sheet\'s words once, changes maximum Health and Resolve by the catalogue, and nothing else', () => {
    assert.ok(EVENT_TYPES.includes('sheet.enabled'));
    assert.ok(HANDLED_EVENT_TYPES.includes('sheet.enabled'));
    const sheet = buildCharacter({ name: 'Pip', archetype: 'survivor' }, 'feral');
    const state = { turn: 1, sheet };
    const checked = normaliseSheet({
        attributes: { strength: 5, perception: 6, endurance: 8, presence: 3, intelligence: 4, agility: 5, luck: 4 },
        perks: [{ name: 'Tough', effectId: 'max-health' }],
        weaknesses: [{ name: 'Brittle Nerve', effectId: 'max-resolve' }],
    }, { tierId: 'feral' });
    const data = { ...sheetTerms(), source: 'begin', kind: 'persona', sheet: sheetFields(checked) };
    const before = structuredClone(state);
    applySheetEnabled(state, data);
    assert.equal(state.sheetPack.version, 'bk-sheet/1');
    assert.equal(state.sheet.health.max, before.sheet.health.max + 2);
    assert.equal(state.sheet.resolve.max, before.sheet.resolve.max - 1);
    assert.equal(state.sheet.level, 1);
    assert.deepEqual(state.sheet.attributes, before.sheet.attributes);
    assert.deepEqual(state.sheet.skills, before.sheet.skills);
    const again = structuredClone(state);
    applySheetEnabled(state, { ...data, sheet: sheetFields(archetypeSheet('scout')) });
    assert.deepEqual(state, again, 'sheet.enabled never runs twice');
});

test('an older app refuses a save with an event type it does not know, loudly', () => {
    // Recorded against HEAD a2c0b6b74 (before sheets): reduceAll threw
    // StoreError 500 unknown_event 'Unknown event type sheet.enabled.', so an
    // older app never opens a newer save silently. Today's reducer does the same
    // for a type it does not know yet (levels.enabled was that example until
    // levelling arrived).
    const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/boxes-and-kitties/pre-sheet-campaign.json', import.meta.url), 'utf8'));
    const last = golden.events.at(-1);
    const records = [...golden.events, { ...last, seq: last.seq + 1, type: 'chatroom.enabled', data: {} }];
    assert.throws(() => reduceAll(records), error => error.code === 'unknown_event' && /chatroom\.enabled/.test(error.message));
});

test('scale words follow the Agent and stop at High', () => {
    assert.deepEqual([5, 10, 11, 25, 30, 46, 61, 75, 80].map(scaleWord), ['Very Low', 'Very Low', 'Low', 'Low', 'Below Average', 'Average', 'Above Average', 'Above Average', 'High']);
});
