// Genre signature rules. Each one is a named, documented bend of the shared
// rules, chosen by the genre pack's mechanics.signatureRule. Every rule is a
// plain record of optional hooks so the dice stay deterministic:
//   onSeal(choice, sealed, ctx)   edits the five sealed rows before they are shown
//   modifiers(choice, ctx)        extra target modifiers [{source, value}]
//   turnTick(state, ctx)          extra end-of-turn effects
//   onLoss(event, ctx)            extra effects when an ally is lost
//   healthZeroEnding              ending class when Health reaches 0 with no Second Wind
//   scarMaxHealthCost             max Health a Second Wind scar costs
//   momentumStack                 how many Momentum stacks Inspired can hold
//   fatePerSet                    how many fate choices one set may carry
//   restExtraSupplies             extra Supplies each rest costs
//   lootConsumables               loot draws lean towards consumables
//   terms                         the one line shown with the Terms before Begin

const SUCCESS_ROWS = ['criticalSuccess', 'success', 'partial'];
const FAILURE_ROWS = ['failure', 'criticalFailure', 'partial'];
const ALL_ROWS = ['criticalSuccess', 'success', 'partial', 'failure', 'criticalFailure'];
const SOCIAL_SKILLS = Object.freeze(['persuade', 'deceive', 'intimidate']);

export const SIGNATURE_IDS = Object.freeze([
    'none',
    'heroic-surge',
    'grim-toll',
    'forbidden-knowledge',
    'dread-nights',
    'heat',
    'ship-systems',
    'scarcity',
    'leads',
    'high-noon',
    'crew-morale',
    'pressure-gauge',
    'masquerade',
    'momentum-flow',
    'exposure-clock',
    'the-plan',
    'gentle-stakes',
]);

export const PREP_MAX = 3;
export const NIGHT_LENGTH = 4;
export const EXPOSURE_EVERY = 3;
export const CREW_MORALE_LOSS = 3;

/** Marks a signature rule keeps on the state (clocks.extra.marks). */
export function markValue(state, key) {
    return state?.clocks?.extra?.marks?.[key] ?? 0;
}

/** Night turns for dread-nights: turns 5 to 8, 13 to 16 and so on. */
export function isNightTurn(turn) {
    return Math.floor((Math.max(1, turn) - 1) / NIGHT_LENGTH) % 2 === 1;
}

function hiddenFactIds(ctx) {
    const revealed = new Set(ctx.state?.revealedFacts || []);
    return (ctx.world?.sealed?.facts || []).filter(fact => fact.hidden && !revealed.has(fact.id)).map(fact => fact.id);
}

function heroicSurgeSeal(choice, sealed) {
    sealed.criticalSuccess.push({ type: 'resolve', value: 2, source: 'heroic-surge' });
}

function forbiddenKnowledgeSeal(choice, sealed) {
    if (!choice.reward?.includes('info')) {
        return;
    }
    for (const row of SUCCESS_ROWS) {
        sealed[row].push({ type: 'resolve', value: -1, source: 'forbidden-knowledge' });
    }
}

function dreadNightsSeal(choice, sealed, ctx) {
    if (!isNightTurn(ctx.turn)) return;
    for (const row of ALL_ROWS) {
        sealed[row] = sealed[row].map(effect => (effect.type === 'doom' && effect.value > 0
            ? { ...effect, value: effect.value * 2, rule: 'dread-nights' }
            : effect));
    }
}

function heatSeal(choice, sealed) {
    if (!choice.stakes?.includes('exposure')) return;
    for (const row of ['failure', 'criticalFailure']) {
        sealed[row].push({ type: 'doom', value: 1, source: 'heat' });
    }
}

function shipSystemsModifiers(choice, ctx) {
    return (ctx.state?.sheet?.supplies ?? 1) === 0 ? [{ source: 'ship-systems', value: -15 }] : [];
}

// Noir: the case only moves on clues. A step forward that carries no clue
// turns up the next hidden fact; a clue on its own moves the case one step.
function leadsSeal(choice, sealed, ctx) {
    const hasInfo = choice.reward?.includes('info');
    const hasProgress = choice.reward?.includes('progress');
    if (hasProgress && !hasInfo) {
        const next = hiddenFactIds(ctx)[0];
        if (next) {
            for (const row of SUCCESS_ROWS) {
                if (sealed[row].some(effect => effect.type === 'objective')) sealed[row].push({ type: 'fact.reveal', id: next });
            }
        }
    }
    if (hasInfo && !hasProgress) {
        for (const row of SUCCESS_ROWS) sealed[row].push({ type: 'objective', value: 1, source: 'leads' });
    }
}

// Steampunk: every tier already deals one Calamity on a critical failure, so
// a botched tinker draws one more card on top.
function pressureGaugeSeal(choice, sealed, ctx) {
    if (choice.skill !== 'tinker') return;
    sealed.criticalFailure.push({ type: 'calamity', slot: `calamity:${ctx.turn * 10 + 9}`, stakes: [...choice.stakes] });
}

function masqueradeSeal(choice, sealed, ctx) {
    if (!choice.stakes?.includes('exposure') || markValue(ctx.state, 'noticed') > 0) return;
    for (const row of ['failure', 'criticalFailure']) {
        sealed[row].push({ type: 'mark', key: 'noticed', value: 1, max: 1, source: 'masquerade' });
    }
}

function masqueradeModifiers(choice, ctx) {
    return markValue(ctx.state, 'noticed') > 0 && SOCIAL_SKILLS.includes(choice.skill)
        ? [{ source: 'masquerade', value: -10 }]
        : [];
}

function momentumFlowSeal(choice, sealed) {
    sealed.criticalSuccess = sealed.criticalSuccess.map(effect => (effect.type === 'momentum' ? { ...effect, stack: 2 } : effect));
}

function exposureClockTick(state) {
    return state.turn > 0 && state.turn % EXPOSURE_EVERY === 0
        ? [{ type: 'supplies', value: -1, source: 'exposure-clock' }]
        : [];
}

// Heist: successes in Act 1 bank Prep (up to three). In Act 3 each check
// spends one banked Prep for +10, whatever the outcome.
function thePlanSeal(choice, sealed, ctx) {
    const act = ctx.state?.act || 1;
    if (act === 1) {
        for (const row of ['criticalSuccess', 'success']) sealed[row].push({ type: 'mark', key: 'prep', value: 1, max: PREP_MAX, source: 'the-plan' });
        return;
    }
    if (act === 3 && markValue(ctx.state, 'prep') > 0) {
        for (const row of ALL_ROWS) sealed[row].unshift({ type: 'mark', key: 'prep', value: -1, max: PREP_MAX, source: 'the-plan' });
    }
}

function thePlanModifiers(choice, ctx) {
    return (ctx.state?.act || 1) === 3 && markValue(ctx.state, 'prep') > 0 ? [{ source: 'the-plan', value: 10 }] : [];
}

function crewMoraleLoss() {
    return [{ type: 'resolve', value: -CREW_MORALE_LOSS, source: 'crew-morale' }];
}

// Cosy Mystery: harm lands mostly on Resolve. Physical hits are halved and the
// other half becomes a smaller Resolve loss.
function gentleStakesSeal(choice, sealed) {
    for (const row of FAILURE_ROWS) {
        const next = [];
        for (const effect of sealed[row]) {
            if (effect.type === 'health' && effect.value < 0 && effect.source === 'physical') {
                const amount = -effect.value;
                next.push({ ...effect, value: -Math.ceil(amount / 2) });
                next.push({ type: 'resolve', value: -Math.max(1, Math.ceil(amount / 4)), source: 'gentle-stakes' });
            } else {
                next.push(effect);
            }
        }
        sealed[row] = next;
    }
}

const BASE = Object.freeze({
    onSeal: null,
    modifiers: null,
    turnTick: null,
    onLoss: null,
    healthZeroEnding: 'death',
    scarMaxHealthCost: 4,
    momentumStack: 1,
    fatePerSet: 1,
    restExtraSupplies: 0,
    lootConsumables: false,
});

function rule(id, fields) {
    return Object.freeze({ ...BASE, id, ...fields });
}

const SIGNATURES = Object.freeze({
    'none': rule('none', { terms: '' }),
    'heroic-surge': rule('heroic-surge', {
        onSeal: heroicSurgeSeal,
        terms: 'A critical success restores 2 Resolve.',
    }),
    'grim-toll': rule('grim-toll', {
        scarMaxHealthCost: 6,
        terms: 'Every Second Wind leaves a deep Scar: it costs 6 max Health, not 4.',
    }),
    'forbidden-knowledge': rule('forbidden-knowledge', {
        onSeal: forbiddenKnowledgeSeal,
        terms: 'Every secret you learn costs 1 Resolve.',
    }),
    'dread-nights': rule('dread-nights', {
        onSeal: dreadNightsSeal,
        terms: 'Night falls every few turns. While it is dark, Doom gains double.',
    }),
    'heat': rule('heat', {
        onSeal: heatSeal,
        terms: 'Any failure that risks exposure also raises Doom by 1.',
    }),
    'ship-systems': rule('ship-systems', {
        modifiers: shipSystemsModifiers,
        terms: 'Supplies are Ship Power. At 0, every check is one band harder.',
    }),
    'scarcity': rule('scarcity', {
        restExtraSupplies: 1,
        lootConsumables: true,
        terms: 'Resting costs 1 extra Supplies, and loot leans towards things you use up.',
    }),
    'leads': rule('leads', {
        onSeal: leadsSeal,
        terms: 'The case only moves on clues: every step forward turns up one, and every clue moves the case.',
    }),
    'high-noon': rule('high-noon', {
        fatePerSet: 2,
        terms: 'Fate choices may appear twice in one set.',
    }),
    'crew-morale': rule('crew-morale', {
        onLoss: crewMoraleLoss,
        terms: 'Resolve is Crew Morale. Losing an ally costs 3 Morale.',
    }),
    'pressure-gauge': rule('pressure-gauge', {
        onSeal: pressureGaugeSeal,
        terms: 'A critical failure while tinkering always draws an extra Calamity.',
    }),
    'masquerade': rule('masquerade', {
        onSeal: masqueradeSeal,
        modifiers: masqueradeModifiers,
        terms: 'Fail while risking exposure and you are noticed for good: talking your way through gets harder.',
    }),
    'momentum-flow': rule('momentum-flow', {
        onSeal: momentumFlowSeal,
        momentumStack: 2,
        terms: 'Momentum stacks up to two.',
    }),
    'exposure-clock': rule('exposure-clock', {
        turnTick: exposureClockTick,
        terms: 'The wild takes its toll: Supplies drop by 1 every 3 turns.',
    }),
    'the-plan': rule('the-plan', {
        onSeal: thePlanSeal,
        modifiers: thePlanModifiers,
        terms: 'Successes in Act 1 bank up to 3 Prep. In Act 3 each one gives +10, once.',
    }),
    'gentle-stakes': rule('gentle-stakes', {
        onSeal: gentleStakesSeal,
        healthZeroEnding: 'broken',
        terms: 'This story cannot kill you. It can still end for good.',
    }),
});

export function isSignatureImplemented(id) {
    return Object.hasOwn(SIGNATURES, id);
}

export function signatureFor(id = 'none') {
    const key = id ?? 'none';
    if (!SIGNATURE_IDS.includes(key)) {
        throw new RangeError(`Unknown signature rule '${key}'.`);
    }
    if (!isSignatureImplemented(key)) {
        throw new RangeError(`Signature rule '${key}' is not available yet.`);
    }
    return SIGNATURES[key];
}
