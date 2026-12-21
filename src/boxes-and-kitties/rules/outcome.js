// One authoritative 1d100 rule (P0-03): the companion dice module decides
// the bands; the tier only widens the critical ranges.

import {
    OUTCOMES,
    formatRollLine,
    getSkillCheckOutcome,
} from '../../../public/scripts/extensions/in-chat-agents/companion/dice.js';

export { OUTCOMES };

export const OUTCOME_KEYS = {
    [OUTCOMES.CRITICAL_SUCCESS]: 'criticalSuccess',
    [OUTCOMES.SUCCESS]: 'success',
    [OUTCOMES.PARTIAL_SUCCESS]: 'partial',
    [OUTCOMES.FAILURE]: 'failure',
    [OUTCOMES.CRITICAL_FAILURE]: 'criticalFailure',
};

export const SEALED_KEYS = ['criticalSuccess', 'success', 'partial', 'failure', 'criticalFailure'];

/**
 * @param {number} roll 1 to 100
 * @param {number} target 5 to 95
 * @param {{critFailFrom: number, critSuccessTo: number}} tier
 * @returns {string} one of OUTCOMES
 */
export function bkOutcome(roll, target, tier) {
    if (!Number.isInteger(roll) || roll < 1 || roll > 100) throw new RangeError('Roll must be 1 to 100');
    if (roll >= tier.critFailFrom) return OUTCOMES.CRITICAL_FAILURE;
    if (roll <= tier.critSuccessTo) return OUTCOMES.CRITICAL_SUCCESS;
    return getSkillCheckOutcome(roll, target);
}

export function outcomeKey(outcome) {
    const key = OUTCOME_KEYS[outcome];
    if (!key) throw new RangeError(`Unknown outcome: ${outcome}`);
    return key;
}

export function isSuccessOutcome(outcome) {
    return outcome === OUTCOMES.CRITICAL_SUCCESS || outcome === OUTCOMES.SUCCESS || outcome === OUTCOMES.PARTIAL_SUCCESS;
}

/**
 * Chance of at least a partial success, as a whole percentage, for the card.
 */
export function successChance(target, tier) {
    let count = 0;
    for (let roll = 1; roll <= 100; roll++) {
        if (isSuccessOutcome(bkOutcome(roll, target, tier))) count++;
    }
    return count;
}

export function formatRuling({ action, skillLabel, roll, target, outcome }) {
    return formatRollLine({ check: 'skill', action, skill: skillLabel, total: roll, target, outcome });
}
