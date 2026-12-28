// The two upgrades an older campaign may take (plan 8.9 and 9.9): 'Add traits,
// perks and weaknesses' and 'Turn on levelling'. Both are one way, both are
// taken between turns, and both are refused, with a plain reason, on Ironcat
// (its rules are fixed at Begin), on an ended or sealed campaign and during a battle.

import { systemOn } from './kamige.js';
import { levelsEnabledData } from './levels-flow.js';
import { archetypeSheet, nearestArchetype, sheetFields } from './persona-sheet.js';
import { ARCHETYPES } from './tables/v1.js';
import { sheetTerms } from './version.js';

export const OPT_IN_KINDS = Object.freeze(['sheet', 'levels']);

/** Why an upgrade cannot be taken now, as { code, message }, or null when it can. */
export function optInRefusal(state, kind, { tierId = state?.tierId } = {}) {
    if (kind === 'sheet' ? state?.sheetPack : state?.levels) return { code: 'already_on', message: kind === 'sheet' ? 'This campaign already has traits, perks and weaknesses.' : 'Levelling is already on for this campaign.' };
    if (state?.status !== 'active') return { code: 'campaign_sealed', message: 'That campaign has ended and is sealed.' };
    if (kind === 'levels' && !systemOn(state, 'levels')) return { code: 'kamige_system_off', message: 'The author turned off levelling for this kamige.' };
    if (tierId === 'ironcat') return { code: 'ironcat_fixed', message: 'Ironcat campaigns keep the rules they began with.' };
    if (state.mode === 'battle') return { code: 'in_battle', message: 'Finish the fight first, then try again.' };
    return null;
}

/**
 * The event an upgrade records. Traits, perks and weaknesses come from the
 * archetype the character is closest to, whose strengths and costs balance, so
 * attributes, training and specialities stay exactly as they are. Levelling
 * starts at level 1 with no marks, and nothing is awarded for what already happened.
 */
export function optInEvent(state, kind) {
    if (kind === 'levels') return { type: 'levels.enabled', turn: state.turn, data: levelsEnabledData({ source: 'opt-in' }) };
    const archetype = ARCHETYPES[state.sheet?.archetype] ? state.sheet.archetype : nearestArchetype(state.sheet.attributes);
    const fields = { ...sheetFields(archetypeSheet(archetype)), specialities: [] };
    return { type: 'sheet.enabled', turn: state.turn, data: { ...sheetTerms(), source: 'opt-in', kind: 'archetype', sheet: fields } };
}

/** Menu upgrades that are still available in this story, with their refusal or null. */
export function optInView(state, { tierId = state?.tierId } = {}) {
    const out = {};
    for (const kind of OPT_IN_KINDS) {
        if (kind === 'levels' && state && !systemOn(state, 'levels')) continue;
        const refusal = optInRefusal(state, kind, { tierId });
        if (refusal?.code !== 'already_on') out[kind] = refusal ? refusal.message : null;
    }
    return out;
}
