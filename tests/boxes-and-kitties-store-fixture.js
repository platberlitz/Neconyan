// Shared helpers for the Boxes & Kitties store tests (Node runner and Jest).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { buildCheckRecord } from '../src/boxes-and-kitties/rules/check-record.js';
import { rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { resolveEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { bkOutcome, outcomeKey } from '../src/boxes-and-kitties/rules/outcome.js';
import { sealChoice } from '../src/boxes-and-kitties/rules/stakes.js';
import { LENGTHS, TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { rulesTerms } from '../src/boxes-and-kitties/rules/version.js';
import { commitEvents, createCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { makeWorld } from './boxes-and-kitties-fixtures.js';

export const AT = '2026-12-09T10:00:00.000Z';

export function makeAccount(t, prefix = 'neconyan-bk-store-') {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const shadowDir = path.join(base, '_cache', 'boxes-and-kitties');
    if (t?.after) {
        t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    }
    return { base, accountRoot, root: featureRoot(accountRoot), shadowDir };
}

export function frozenTerms(tierId = 'alley-cat', lengthId = 'standard') {
    const tier = TIERS[tierId];
    const length = LENGTHS[lengthId];
    return {
        ...rulesTerms(),
        tier: tierId,
        length: lengthId,
        genre: 'cosmic-horror',
        secondaryGenre: null,
        scenario: { id: 'test-scenario', source: 'bundled', hash: 'scenario-hash' },
        gm: { id: 'default-gm', kind: 'bundled', hash: 'gm-hash' },
        limits: {
            rerollsPerTurn: tier.rerollsPerTurn,
            rerollsPerCampaign: tier.rerollsPerCampaign && typeof tier.rerollsPerCampaign === 'object'
                ? tier.rerollsPerCampaign[lengthId]
                : tier.rerollsPerCampaign,
            secondWinds: tier.secondWinds,
            turnCap: length.turnCap,
            speech: { maxChars: 280 },
        },
    };
}

export function newCampaign(root, { tierId = 'alley-cat', lengthId = 'standard', shadowDir, id, at = AT, world = makeWorld(), title = 'The Test Campaign' } = {}) {
    const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, tierId);
    const initialState = createInitialState({ sheet, world, tierId, lengthId });
    return createCampaign(root, {
        id,
        title,
        frozen: frozenTerms(tierId, lengthId),
        world,
        persona: { schema: 'bk.persona/1', name: 'Pip', avatar: null },
        initialState,
        at,
        shadowDir,
    });
}

const CHOICE_DRAFTS = [
    { text: 'Stop and study the quay before moving', skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'] },
    { text: 'Slip along the sea wall towards the lamp', skill: 'stealth', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'] },
    { text: 'Ask Ada what she saw last night', skill: 'persuade', band: 'standard', risk: 'low', stakes: ['relationship'], reward: ['ally'], npc: 'ada' },
];

export function offerFor(state, world, { id, seed, set = 0 }) {
    return CHOICE_DRAFTS.map((draft, index) => sealChoice(draft, {
        state,
        world,
        tierId: state.tierId,
        turn: state.turn,
        set,
        index,
        seed,
        campaignId: id,
    }));
}

/**
 * Plays one turn the way the turn machine will: offers a set when none is open, locks the first choice,
 * resolves it with the campaign seed and commits the narration.
 */
// `check` records the roll as today's turn machine does; left off, the log matches archives sealed before check records.
// `edge` ('edge' or 'setback') rolls two dice on 'check' and 'check:b' and keeps the lower or the higher.
export function playTurn(root, id, state, { world = makeWorld(), at = AT, shadowDir, pick = 0, check = false, edge = null } = {}) {
    const seed = campaignSeed(campaignDir(root, id));
    let next = state;
    if (!next.choices.offered.length || next.phase !== 'awaiting-choice') {
        next = commitEvents(root, id, next, [{
            type: 'choices.offered',
            turn: next.turn,
            data: { turn: next.turn, set: 0, source: 'template', finale: false, choices: offerFor(next, world, { id, seed }) },
        }], { at, shadowDir });
    }
    const choice = next.choices.offered[pick];
    const turn = next.turn;
    const rolls = edge ? [rollFor(seed, id, turn, 'check'), rollFor(seed, id, turn, 'check:b')] : [rollFor(seed, id, turn, 'check')];
    const keep = edge === 'setback' ? 'higher' : 'lower';
    const roll = edge ? (keep === 'lower' ? Math.min(...rolls) : Math.max(...rolls)) : rolls[0];
    const pair = edge ? { slots: ['check', 'check:b'], rolls, keep } : null;
    const outcome = bkOutcome(roll, choice.target, TIERS[next.tierId]);
    const resolved = resolveEffects(next, choice.sealed[outcomeKey(outcome)], { seed, campaignId: id, turn, world, tierId: next.tierId });
    const built = check || edge
        ? buildCheckRecord({ sheet: next.sheet, skill: choice.skill, target: choice.target, modifiers: choice.modifiers, roll, tier: TIERS[next.tierId] })
        : null;
    const record = built && edge ? { ...built, dice: rolls, kept: rolls.indexOf(roll), edge } : built;
    next = commitEvents(root, id, next, [
        { type: 'choice.locked', turn, data: { turn, set: next.choices.set, choiceId: choice.id, spokenDialogue: null, speechGuard: null } },
        { type: 'roll.resolved', turn, data: { turn, choiceId: choice.id, slot: 'check', roll, target: choice.target, outcome, skill: choice.skill, fallback: false, ...(pair ? { pair } : {}), ...(record ? { check: record } : {}) } },
        ...resolved.events.map(event => ({ type: event.type, turn, data: event.data })),
        { type: 'effects.applied', turn, data: { effects: resolved.effects, stage: 'outcome' } },
    ], { at, shadowDir });
    next = commitEvents(root, id, next, [
        { type: 'turn.narrated', turn, data: { turn, narration: `Turn ${turn}: ${choice.text}.`, source: 'template', journal: [] } },
    ], { at, shadowDir });
    return next;
}

export function readLines(file) {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}
