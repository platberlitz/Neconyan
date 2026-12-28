import { HARM } from './tables/v1.js';

// Escalating in-character GM call-out rules for free actions:
// heat tracking, tier-based decay, exploration effects and battle fallout.
// Strictly preserves the owner-locked lethality boundaries:
// - Level 1-2 call-outs keep a 1 HP floor (enemy intents in battle may still finish the player).
// - Level 3 repeated blatant cheese on Ironcat in lethal fight frames has NO safety floor.
// - Cosy Mystery and Romance (the 'gentle-stakes' rule) are ALWAYS strictly non-lethal across all 4 tiers (Resolve/Poise/Footing/clocks only).

export const CALLOUT_HEAT_MAX = 3;

export const CALLOUT_COOL_TURNS = Object.freeze({
    housecat: 3,
    'alley-cat': 3,
    feral: 5,
    ironcat: Infinity,
});

export const CALLOUT_HARM_MULT = Object.freeze({
    housecat: 0.75,
    'alley-cat': 1.0,
    feral: 1.1,
    ironcat: 1.15,
});

export function calloutHeatDelta(severity) {
    return severity === 'blatant' ? 2 : 1;
}

/**
 * Computes the escalation level (1, 2 or 3) from offence severity,
 * heat prior to this turn, and difficulty tier.
 */
export function calloutLevel({ severity = 'major', heatBefore = 0, tierId = 'alley-cat' } = {}) {
    const heat = Math.max(0, Math.min(CALLOUT_HEAT_MAX, Number(heatBefore) || 0));
    let level;
    if (heat >= 2 && (severity === 'blatant' || heat >= 3)) {
        level = 3;
    } else if (severity === 'blatant' || heat >= 1) {
        level = 2;
    } else {
        level = 1;
    }
    if (tierId === 'housecat' && level > 2) {
        level = 2;
    }
    return level;
}

/**
 * Computes updated call-out heat, clean turn count and follow-up free-action penalty.
 * Accepts either (clocksExtra, opts) or a single combined object.
 */
export function nextCalloutState(first = {}, second = null) {
    const opts = second ? { ...first, ...second } : first;
    const tierId = opts.tierId || 'alley-cat';
    const isCallout = Boolean(opts.isCallout ?? opts.triggered);
    const severity = opts.severity || 'major';
    const heatBefore = Math.max(0, Math.min(CALLOUT_HEAT_MAX, Number(opts.heat ?? opts.calloutHeat) || 0));
    const cleanBefore = Math.max(0, Number(opts.cleanTurns ?? opts.calloutCleanTurns) || 0);

    if (isCallout) {
        const level = calloutLevel({ severity, heatBefore, tierId });
        const heat = Math.min(CALLOUT_HEAT_MAX, heatBefore + calloutHeatDelta(severity));
        const penalty = level >= 3 ? -15 : level === 1 ? -10 : 0;
        return {
            heatBefore,
            level,
            heat,
            cleanTurns: 0,
            penalty,
            calloutHeat: heat,
            calloutCleanTurns: 0,
            calloutPenalty: penalty,
        };
    }

    // Clean turn: clears any active one-shot GM scrutiny penalty and cools heat after tier threshold.
    if (heatBefore <= 0) {
        return {
            heatBefore: 0,
            level: 0,
            heat: 0,
            cleanTurns: 0,
            penalty: 0,
            calloutHeat: 0,
            calloutCleanTurns: 0,
            calloutPenalty: 0,
        };
    }

    const coolAfter = CALLOUT_COOL_TURNS[tierId] ?? 3;
    const nextClean = cleanBefore + 1;
    if (Number.isFinite(coolAfter) && nextClean >= coolAfter) {
        const cooled = Math.max(0, heatBefore - 1);
        return {
            heatBefore,
            level: 0,
            heat: cooled,
            cleanTurns: 0,
            penalty: 0,
            calloutHeat: cooled,
            calloutCleanTurns: 0,
            calloutPenalty: 0,
        };
    }

    return {
        heatBefore,
        level: 0,
        heat: heatBefore,
        cleanTurns: nextClean,
        penalty: 0,
        calloutHeat: heatBefore,
        calloutCleanTurns: nextClean,
        calloutPenalty: 0,
    };
}

function scaledAmount(base, tierId) {
    const mult = CALLOUT_HARM_MULT[tierId] ?? 1.0;
    return Math.max(1, Math.floor(base * mult));
}

// Callers pass the genre's signature rule, not the genre: Cosy Mystery and Romance share this one.
const GENTLE_RULE = 'gentle-stakes';

function presentSocialNpcs(state) {
    const ids = Array.isArray(state?.scene?.npcsPresent) ? state.scene.npcsPresent : [];
    const out = [];
    for (const id of ids) {
        const npc = state?.npcs?.[id];
        if (!npc || npc.alive === false) continue;
        if ((npc.disposition ?? 0) <= 0) out.push(id);
    }
    return out;
}

/**
 * Builds deterministic exploration effects (concrete effects.js list) for a GM call-out.
 * Never mutates state.
 */
export function buildExplorationCalloutEffects({ state, tierId = 'alley-cat', signatureId = 'none', level = 1 }) {
    const isCosy = signatureId === GENTLE_RULE;
    const curHealth = state?.sheet?.health?.now ?? 1;
    const curResolve = state?.sheet?.resolve?.now ?? 1;
    const effects = [];

    const baseResolveLoss = level >= 3 ? 4 : level === 2 ? 3 : 2;
    let resolveLoss = scaledAmount(baseResolveLoss, tierId);

    // Cosy Mystery and Housecat keep a 1 Resolve floor on call-out harm so call-outs stay non-lethal.
    if (isCosy || tierId === 'housecat') {
        const maxResolveLoss = Math.max(0, curResolve - 1);
        if (resolveLoss > maxResolveLoss) {
            resolveLoss = maxResolveLoss;
        }
    }

    if (resolveLoss > 0) {
        effects.push({ type: 'resolve', value: -resolveLoss, source: 'callout' });
    }

    // Doom clock advance
    const doomDelta = level >= 3 ? 2 : 1;
    effects.push({ type: 'doom', value: doomDelta, source: 'time' });

    // Health harm on Level 2+ in non-cosy modes, respecting the 1 HP safety floor in exploration.
    if (!isCosy && level >= 2) {
        const baseHealthLoss = level >= 3 ? HARM.medium[0] : HARM.low[0];
        let healthLoss = scaledAmount(baseHealthLoss, tierId);
        const maxHealthLoss = Math.max(0, curHealth - 1);
        if (healthLoss > maxHealthLoss) {
            healthLoss = maxHealthLoss;
        }
        if (healthLoss > 0) {
            effects.push({ type: 'health', value: -healthLoss, source: 'callout' });
        }
    }

    if (level >= 2) {
        const npcIds = presentSocialNpcs(state);
        if (npcIds.length) {
            effects.push({ type: 'npc.disposition', npc: npcIds[0], value: -1, source: 'callout' });
        }
    }

    if (level >= 3) {
        effects.push({ type: 'status.add', id: 'cornered', source: 'callout' });
    } else if (level === 1) {
        effects.push({ type: 'status.add', id: 'marked', source: 'callout' });
    }

    return effects;
}

/**
 * Builds the deterministic battle fallout plan for a GM call-out.
 * - L1-2: always keeps a 1 HP/pool safety floor on the call-out backlash (normal enemy intents still run).
 * - L3 on Ironcat in lethal fight frames (non-cosy): NO safety floor.
 * - Cosy Mystery: ALWAYS strictly non-lethal across all 4 tiers.
 */
export function buildBattleCalloutPlan({ battle = null, frame: explicitFrame = null, tierId = 'alley-cat', signatureId = 'none', level = 1 }) {
    const isCosy = signatureId === GENTLE_RULE;
    const frame = explicitFrame || battle?.frame || 'fight';
    const effectiveLevel = tierId === 'housecat' ? Math.min(2, level) : level;
    const lethalAllowed = !isCosy && frame === 'fight' && tierId === 'ironcat' && effectiveLevel >= 3;
    const safetyFloor = lethalAllowed ? 0 : 1;
    const markOnCounter = tierId === 'feral' || tierId === 'ironcat';

    if (effectiveLevel >= 3) {
        const statuses = markOnCounter ? ['exposed', 'weakened', 'marked'] : ['exposed', 'weakened'];
        return {
            level: 3,
            clearGuard: true,
            guardLoss: 0,
            statuses,
            moraleDelta: -2,
            counterBand: 'solid',
            counterMarks: markOnCounter,
            safetyFloor,
            lethalAllowed,
            nonLethal: isCosy,
            nonLethalPool: isCosy ? 'resolve' : null,
            harmMult: CALLOUT_HARM_MULT[tierId] ?? 1.0,
        };
    }

    if (effectiveLevel === 2) {
        const statuses = markOnCounter ? ['exposed', 'staggered', 'marked'] : ['exposed', 'staggered'];
        return {
            level: 2,
            clearGuard: false,
            guardLoss: 4,
            statuses,
            moraleDelta: -1,
            counterBand: 'light',
            counterMarks: markOnCounter,
            safetyFloor: 1,
            lethalAllowed: false,
            nonLethal: isCosy,
            nonLethalPool: isCosy ? 'resolve' : null,
            harmMult: CALLOUT_HARM_MULT[tierId] ?? 1.0,
        };
    }

    return {
        level: 1,
        clearGuard: false,
        guardLoss: 2,
        statuses: ['lost-tempo', 'exposed'],
        moraleDelta: 0,
        counterBand: null,
        counterMarks: false,
        safetyFloor: 1,
        lethalAllowed: false,
        nonLethal: isCosy,
        nonLethalPool: isCosy ? 'resolve' : null,
        harmMult: CALLOUT_HARM_MULT[tierId] ?? 1.0,
    };
}
