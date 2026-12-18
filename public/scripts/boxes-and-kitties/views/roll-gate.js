/* Plays the grand roll before the roll strip and the story show. Loaded with the first offered choices. */

let ready = null;
let handle = null;

export function motionAllowed(root) {
    if (typeof document !== 'undefined' && (document.hidden || document.body?.classList.contains('reduced-motion'))) return false;
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    const data = root?.dataset || {};
    return data.bkDice === 'grand-roll' && data.bkMotion !== 'off' && data.bkPerf !== 'lite';
}

function load(ensureStyles) {
    return (ready ??= Promise.all([
        import('../components/dice-theatre.js'),
        ensureStyles?.(),
        globalThis.document?.fonts?.ready,
    ]).then(([theatre]) => theatre).catch(error => {
        ready = null;
        throw error;
    }));
}

export function prefetchRoll(ensureStyles) {
    load(ensureStyles).catch(() => {});
}

/**
 * Resolves true once a roll played, false when none could (no check, motion off, already rolling or `stop()`).
 * When `done()` says the story already landed, the dice cut straight to their final frame.
 */
export async function playRoll(root, ruling, { ensureStyles, compact = false, names, kittyless, cue, onStart, stop, done } = {}) {
    if (!ruling?.check || handle || !motionAllowed(root)) return false;
    const theatre = await load(ensureStyles);
    const landed = Boolean(done?.());
    if (handle || stop?.() || (landed && compact)) return false;
    onStart?.();
    const own = handle = theatre.playGrandRoll({ host: root, ruling, names, kittyless, compact, cue });
    if (landed) own.settle();
    try {
        await own.done;
    } finally {
        if (handle === own) handle = null;
    }
    return true;
}

export const settleRoll = () => handle?.settle();
export const cancelRoll = () => handle?.close();
