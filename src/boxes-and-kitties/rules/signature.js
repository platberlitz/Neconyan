// Genre signature rules. Each one is a named function set so a genre can bend
// the rules in one documented way. Phase 1 ships 'none', 'forbidden-knowledge'
// and 'gentle-stakes'; the rest of the closed list arrives with their genres.

const SUCCESS_ROWS = ['criticalSuccess', 'success', 'partial'];
const FAILURE_ROWS = ['failure', 'criticalFailure', 'partial'];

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

function forbiddenKnowledgeSeal(choice, sealed) {
    if (!choice.reward?.includes('info')) {
        return;
    }
    for (const row of SUCCESS_ROWS) {
        sealed[row].push({ type: 'resolve', value: -1, source: 'forbidden-knowledge' });
    }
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

const SIGNATURES = Object.freeze({
    'none': Object.freeze({
        id: 'none',
        onSeal: null,
        healthZeroEnding: 'death',
        terms: '',
    }),
    'forbidden-knowledge': Object.freeze({
        id: 'forbidden-knowledge',
        onSeal: forbiddenKnowledgeSeal,
        healthZeroEnding: 'death',
        terms: 'Every secret you learn costs 1 Resolve.',
    }),
    'gentle-stakes': Object.freeze({
        id: 'gentle-stakes',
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
