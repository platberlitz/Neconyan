import { applyLevelGained, applyLevelsEnabled, applyMilestone, applyPerkEarned, applyPerkNamed } from '../rules/levels.js';

// Reducer handlers for levelling (plan 9.2). A campaign begun before
// levelling never holds levels.enabled, so it replays exactly as it did; the
// others do nothing without it.

export const LEVEL_HANDLERS = {
    'levels.enabled'(state, data) {
        return applyLevelsEnabled(state, data);
    },
    'milestone.reached'(state, data) {
        return applyMilestone(state, data);
    },
    'level.gained'(state, data) {
        return applyLevelGained(state, data);
    },
    'perk.earned'(state, data) {
        return applyPerkEarned(state, data);
    },
    'perk.named'(state, data) {
        return applyPerkNamed(state, data);
    },
};
