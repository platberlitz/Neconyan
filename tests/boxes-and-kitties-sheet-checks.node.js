// Persona sheets in checks and battles (plan 8.5, 8.8 and milestone P2): the
// sheet's modifiers reach a check by name inside the situational limit, harm,
// Resolve, status length and rest move by the catalogue, a speciality tag is
// kept only for its owner, Ironcat gains nothing that heals, and the prompts
// carry the <character_sheet> block and rules prompt version 3 only for
// campaigns that have a sheet.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compilePrompt } from '../src/boxes-and-kitties/prompts/compiler.js';
import { characterSheetText, sheetAtWorkLine } from '../src/boxes-and-kitties/prompts/character-sheet.js';
import { RULES_PROMPTS, rulesPromptTerms } from '../src/boxes-and-kitties/prompts/rules-core.js';
import { boundaryEffects } from '../src/boxes-and-kitties/rules/arc.js';
import { memberTarget, pcTarget } from '../src/boxes-and-kitties/rules/battle-math.js';
import { buildCheckRecord, publicCheck } from '../src/boxes-and-kitties/rules/check-record.js';
import { turnTickEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { validateAndNormalizeAdjudication } from '../src/boxes-and-kitties/rules/free-action-adjudicator.js';
import { applySheetEnabled, archetypeSheet, memberTrait, normaliseSheet, sheetFields } from '../src/boxes-and-kitties/rules/persona-sheet.js';
import { sealChoice, sealFreeAction, stakeCost } from '../src/boxes-and-kitties/rules/stakes.js';
import { TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { sheetTerms } from '../src/boxes-and-kitties/rules/version.js';
import { acceptModelChoices, parseChoices } from '../src/boxes-and-kitties/modules/choices.js';
import { chipText } from '../public/scripts/boxes-and-kitties/shared/check-labels.js';
import { makeCtx, makeState } from './boxes-and-kitties-fixtures.js';

const ENTRIES = {
    skillLabels: { stealth: 'Shadow Work' },
    specialities: [{ id: 'sp1', name: 'Quiet Steps', parent: 'stealth', rank: 2, battleCondition: null }, { id: 'sp2', name: 'Point Blank', parent: 'ranged', rank: 1, battleCondition: 'range-close' }],
    traits: [{ id: 't1', name: 'Night Owl', sentence: 'Sharp after dark, slow in company.', edgeId: 'skill-alone', edgeParam: 'notice', flawId: 'skill-party', flawParam: 'notice' }],
    perks: [
        { id: 'p1', name: 'Ghost', sentence: 'Gone before anyone looks.', effectId: 'skill-ten-alone', param: 'stealth' },
        { id: 'p2', name: 'Thick Hide', sentence: 'Shrugs off knocks.', effectId: 'harm-risky', param: null },
        { id: 'p3', name: 'Quick Mend', sentence: 'Wounds close fast.', effectId: 'status-length', param: 'bleeding' },
    ],
    weaknesses: [
        { id: 'w1', name: 'Faint Heart', sentence: 'Danger rattles them.', effectId: 'all-status', param: 'frightened' },
        { id: 'w2', name: 'Worrier', sentence: 'Frets over risks.', effectId: 'nerve-risky', param: null },
        { id: 'w3', name: 'Poor Sleeper', sentence: 'Rest does less for them.', effectId: 'rest', param: null },
    ],
};

function sheeted(state, entries = ENTRIES) {
    return applySheetEnabled(state, { ...sheetTerms(), source: 'begin', kind: 'persona', sheet: sheetFields({ kind: 'persona', ...entries, clampNotes: [] }) });
}

const CHOICE = { text: 'Slip past the guard along the dark wall', skill: 'stealth', band: 'standard', risk: 'high', stakes: ['harm'], reward: ['progress'] };

test('a matching perk and speciality reach the target by name, inside the situational limit', () => {
    const plain = makeState({ party: { active: [], reserve: [], members: {}, fallen: [], parted: [] } });
    const before = sealChoice({ ...CHOICE, speciality: 'sp1' }, makeCtx(plain));
    const state = sheeted(makeState({ party: { active: [], reserve: [], members: {}, fallen: [], parted: [] } }));
    const sealed = sealChoice({ ...CHOICE, speciality: 'sp1' }, makeCtx(state));
    assert.equal(sealed.speciality, 'sp1');
    const named = sealed.modifiers.filter(entry => /^(speciality|perk|weakness|trait):/.test(entry.source));
    assert.deepEqual(named.map(entry => [entry.source, entry.value, entry.label]), [['speciality:sp1', 10, 'Quiet Steps'], ['perk:p1', 10, 'Ghost']]);
    assert.equal(sealed.target, Math.min(95, before.target + 20));
    // A status adds to the stack: the sum is still held to +20 and the card says so.
    state.sheet.statuses.push({ id: 'hidden', since: 1 });
    const capped = sealChoice({ ...CHOICE, speciality: 'sp1' }, makeCtx(state));
    assert.ok(capped.modifiers.some(entry => entry.source === 'cap:situational' && entry.value === -10));
    assert.equal(capped.target, sealed.target);
    // The ruling card: the record keeps the names, the browser shows them.
    const record = publicCheck(buildCheckRecord({ sheet: state.sheet, skill: 'stealth', target: sealed.target, modifiers: sealed.modifiers, roll: 40, tier: TIERS['alley-cat'] }));
    assert.deepEqual(record.modifiers.filter(entry => entry.label).map(entry => chipText(entry)), ['+10 Quiet Steps', '+10 Ghost']);
    assert.equal(sheetAtWorkLine(record.modifiers), 'The sheet at work: Quiet Steps (speciality), Ghost (perk).');
    // A plain record from before keeps exactly its old shape.
    assert.deepEqual(publicCheck(buildCheckRecord({ sheet: plain.sheet, skill: 'stealth', target: before.target, modifiers: before.modifiers, roll: 40, tier: TIERS['alley-cat'] })).modifiers, before.modifiers.map(({ source, value }) => ({ source, value })));
});

test('a sheet without entries seals exactly as before', () => {
    const state = makeState();
    const again = makeState();
    again.sheet.specialities = [];
    assert.deepEqual(sealChoice({ ...CHOICE, speciality: 'sp1' }, makeCtx(again)), sealChoice(CHOICE, makeCtx(state)));
});

test('a speciality outside the character\'s own list, or on another skill, is dropped', () => {
    const state = sheeted(makeState());
    const unknown = sealChoice({ ...CHOICE, speciality: 'sp9' }, makeCtx(state));
    assert.equal(unknown.speciality, undefined);
    assert.ok(!unknown.modifiers.some(entry => entry.source.startsWith('speciality:')));
    const wrongSkill = sealChoice({ ...CHOICE, skill: 'athletics', speciality: 'sp1' }, makeCtx(state));
    assert.equal(wrongSkill.speciality, undefined);
    // The choices step reads 'sp=' and keeps one tag per speciality.
    const parsed = parseChoices([
        '1 | stealth | standard | medium | exposure | progress | Creep along the hedge to the gate | sp=sp1',
        '2 | stealth | hard | high | harm | position | Drop silently from the roof beam | sp=sp1',
        '3 | notice | easy | low | time | info | Study the patrol from cover | sp=sp1',
        '4 | ranged | standard | medium | resource | progress | Loose a bolt at the lantern | sp=sp7',
    ].join('\n'));
    assert.deepEqual(parsed.choices.map(choice => choice.speciality), ['sp1', 'sp1', 'sp1', 'sp7']);
    const offer = { state, world: makeCtx(state).world, seal: { tierId: 'alley-cat' } };
    const { proposals } = acceptModelChoices(parsed.choices, offer);
    assert.deepEqual(proposals.map(proposal => proposal.speciality ?? null), ['sp1', null, null, null]);
    // The free-action adjudicator keeps only a speciality the character owns for that skill.
    const own = validateAndNormalizeAdjudication({ classification: 'check', skill: 'stealth', speciality: 'sp1' }, { rawText: 'I creep', state });
    const other = validateAndNormalizeAdjudication({ classification: 'check', skill: 'lore', speciality: 'sp1' }, { rawText: 'I recall', state });
    assert.equal(own.speciality, 'sp1');
    assert.equal(other.speciality, undefined);
    const freeAction = sealFreeAction({ ...own, rawText: 'I creep' }, makeCtx(state));
    assert.ok(freeAction.modifiers.some(entry => entry.source === 'speciality:sp1'));
});

test('harm, Resolve, status length and rest move by the catalogue, and harm never drops below 1', () => {
    const plain = makeState();
    const state = sheeted(makeState());
    const risky = { ...CHOICE, stakes: ['harm', 'nerve'] };
    const before = stakeCost('harm', risky, false, makeCtx(plain))[0].value;
    assert.equal(stakeCost('harm', risky, false, makeCtx(state))[0].value, before + 2);
    assert.equal(stakeCost('nerve', risky, false, makeCtx(state))[0].value, stakeCost('nerve', risky, false, makeCtx(plain))[0].value - 1);
    const tough = sheeted(makeState(), { ...ENTRIES, perks: [{ id: 'p1', name: 'Iron', effectId: 'harm-risky', param: null }], weaknesses: [] });
    tough.sheet.perks.push({ id: 'p2', name: 'Iron Two', effectId: 'harm-alone', param: null });
    const tiny = stakeCost('harm', { ...risky, risk: 'high' }, false, makeCtx({ ...tough, party: { active: [] } }));
    assert.ok(tiny[0].value <= -1);
    // Bleeding wears off a turn sooner; rest restores 2 less Health.
    plain.sheet.statuses.push({ id: 'bleeding', since: 1 });
    state.sheet.statuses.push({ id: 'bleeding', since: 1 });
    const at = turn => ({ ...state, turn });
    assert.ok(!turnTickEffects({ ...plain, turn: 2 }, { tierId: 'alley-cat', lengthId: 'standard' }).some(effect => effect.type === 'status.remove' && effect.id === 'bleeding'));
    assert.ok(turnTickEffects(at(2), { tierId: 'alley-cat', lengthId: 'standard' }).some(effect => effect.type === 'status.remove' && effect.id === 'bleeding'));
    const restPlain = boundaryEffects(plain, { tierId: 'alley-cat', rest: 1 }).find(effect => effect.source === 'rest' && effect.type === 'health');
    const restSheet = boundaryEffects(state, { tierId: 'alley-cat', rest: 1 }).find(effect => effect.source === 'rest' && effect.type === 'health');
    assert.equal(restSheet.value, restPlain.value - 2);
});

test('an Ironcat campaign gains no reroll, second wind or healing from any sheet entry', () => {
    const proposal = {
        attributes: { strength: 6, perception: 6, endurance: 6, presence: 4, intelligence: 4, agility: 5, luck: 4 },
        training: { melee: 20, defence: 15, survival: 15, notice: 10 },
        traits: [{ name: 'Mender', edgeId: 'rest', flawId: 'skill-alone', flawParam: 'melee' }],
        perks: [{ name: 'Second Breath', effectId: 'rest' }, { name: 'Tough', effectId: 'max-health' }, { name: 'Brawler', effectId: 'skill-ten-battle', param: 'melee' }],
    };
    const checked = normaliseSheet(proposal, { tierId: 'ironcat' });
    const state = makeState({ tierId: 'ironcat' });
    const before = structuredClone(state);
    applySheetEnabled(state, { ...sheetTerms(), source: 'begin', kind: 'persona', sheet: sheetFields(checked) });
    assert.equal(state.sheet.secondWinds, before.sheet.secondWinds);
    assert.equal(state.sheet.secondWinds, 0);
    const restBefore = boundaryEffects(before, { tierId: 'ironcat', rest: 1 }).filter(effect => effect.type === 'health');
    const restAfter = boundaryEffects(state, { tierId: 'ironcat', rest: 1 }).filter(effect => effect.type === 'health');
    assert.ok(restAfter.every((effect, index) => effect.value <= restBefore[index].value));
    for (const entry of [...checked.perks, ...checked.traits.map(trait => ({ effectId: trait.edgeId }))]) assert.notEqual(entry.effectId, 'rest');
});

test('battle checks take the sheet under its battle conditions, and party members their one trait', () => {
    const state = sheeted(makeState());
    const actor = { id: 'pc', kind: 'pc', side: 'party', hp: 30, hpMax: 30, position: 'close', statuses: [] };
    const plain = pcTarget({ sheet: makeState().sheet, actor, skill: 'ranged', band: 'standard', tierId: 'alley-cat' });
    const close = pcTarget({ sheet: state.sheet, actor, skill: 'ranged', band: 'standard', tierId: 'alley-cat', situation: { frame: 'fight', round: 2, range: 'close', alone: false } });
    const far = pcTarget({ sheet: state.sheet, actor, skill: 'ranged', band: 'standard', tierId: 'alley-cat', situation: { frame: 'fight', round: 2, range: 'far', alone: false } });
    assert.equal(close.target, plain.target + 5);
    assert.ok(close.modifiers.some(entry => entry.source === 'speciality:sp2' && entry.label === 'Point Blank'));
    assert.equal(far.target, plain.target);
    // Without a situation (every battle before sheets) nothing changes.
    assert.deepEqual(pcTarget({ sheet: state.sheet, actor, skill: 'ranged', band: 'standard', tierId: 'alley-cat' }), plain);
    const member = { id: 'm1', kind: 'member', side: 'party', role: 'vanguard', rating: 55, hp: 20, hpMax: 20, statuses: [] };
    const bare = memberTarget({ actor: member, band: 'standard', tierId: 'alley-cat', frame: 'fight' });
    const withTrait = memberTarget({ actor: { ...member, trait: memberTrait('vanguard') }, band: 'standard', tierId: 'alley-cat', frame: 'fight' });
    const showdown = memberTarget({ actor: { ...member, trait: memberTrait('vanguard') }, band: 'standard', tierId: 'alley-cat', frame: 'showdown' });
    assert.equal(withTrait.target, bare.target + 5);
    assert.equal(showdown.target, bare.target - 5);
});

test('the character sheet block names entries without numbers and only for campaigns with a sheet', () => {
    const state = sheeted(makeState());
    // Without levelling the block names no level (plan 9.9); with it, the level is in words.
    assert.doesNotMatch(characterSheetText(state), /Level/);
    state.levels = { level: 1 };
    const block = characterSheetText(state);
    assert.match(block, /<character_sheet>/);
    assert.match(block, /Level one/);
    assert.match(block, /stealth \(Shadow Work\)/);
    assert.match(block, /Quiet Steps \(stealth \(Shadow Work\)\)/);
    assert.match(block, /Perks: Ghost: Gone before anyone looks\./);
    assert.doesNotMatch(block, /[0-9]/);
    assert.ok(block.length / 4 < 300, 'about 250 tokens at most');
    assert.equal(characterSheetText(makeState()), '');
    const persona = { name: 'Pip', description: 'A quiet scout.' };
    const base = { moduleId: 'narration', campaign: { frozen: { rulesPromptVersion: 'bk-rules-prompt/2' } }, persona, ruling: { line: 'It works.', outcome: 'SUCCESS', mustShow: [] }, task: 'Narrate.' };
    const old = compilePrompt(base);
    const withSheet = compilePrompt({ ...base, campaign: { frozen: rulesPromptTerms() }, characterSheet: block });
    assert.ok(!old.messages.some(message => message.content.includes('<character_sheet>')));
    assert.ok(old.messages[0].content.includes(RULES_PROMPTS['bk-rules-prompt/2'].full));
    assert.ok(!old.messages[0].content.includes('belong to the character sheet'));
    assert.ok(withSheet.messages[0].content.includes('<character_sheet>'));
    assert.ok(withSheet.messages[0].content.includes('13. Traits, perks, weaknesses, specialities and levels belong to the character sheet.'));
    assert.equal(rulesPromptTerms().rulesPromptVersion, 'bk-rules-prompt/3');
    assert.ok(archetypeSheet('scout').perks.length === 3);
});
