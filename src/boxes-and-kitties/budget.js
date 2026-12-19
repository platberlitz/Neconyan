// Shared token budget arithmetic for Boxes & Kitties model calls. Kept free of
// imports so prompt builders and the step runner can both use it.

/** Every Boxes & Kitties request reserves at least this many output tokens. */
export const BK_OUTPUT_FLOOR = 16384;

/** Fixed request overhead added on top of the estimated prompt. */
export const PROMPT_OVERHEAD_TOKENS = 64;

/** Safety margin applied to the four-characters-per-token estimate. */
export const PROMPT_ESTIMATE_MARGIN = 1.1;

/**
 * Input budget used when the connection does not report its context window.
 * The request is still sent whole; the compiler only trims optional context
 * (lore, older turns, guests) above this size.
 */
export const UNKNOWN_CONTEXT_INPUT_BUDGET = 32768;

function positive(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
}

/** Output tokens a request keeps free: the floor or the connection's higher limit. */
export function reservedOutputTokens(limits) {
    return Math.max(BK_OUTPUT_FLOOR, positive(limits?.configured) ?? 0);
}

/**
 * Prompt tokens that fit the connection's context window once the output
 * reserve and overhead are kept free. Unknown context windows get
 * UNKNOWN_CONTEXT_INPUT_BUDGET; a window too small for the reserve returns 0.
 */
export function promptRoomFor(limits) {
    const context = positive(limits?.context);
    if (!context) return UNKNOWN_CONTEXT_INPUT_BUDGET;
    const room = (context - PROMPT_OVERHEAD_TOKENS - reservedOutputTokens(limits)) / PROMPT_ESTIMATE_MARGIN;
    return Math.max(0, Math.floor(room));
}

/** Attached lorebooks a campaign or Surprise Me draft can read. */
export const MAX_ATTACHED_BOOKS = 32;

/**
 * Lore tokens a scene may gather before the compiler fits the prompt: the
 * whole prompt room, never below the old fixed floor. The compiler then drops
 * the lowest-scored entries first and reports what it left out.
 */
export function loreBudgetFor(limits, floor = 900) {
    return Math.max(floor, promptRoomFor(limits));
}

/**
 * Lore digest for steps that place lore inside their fixed task text (power
 * drafting): a quarter of the prompt room, so the persona and task keep room.
 */
export function loreDigestBudgetFor(limits, floor = 300) {
    return Math.max(floor, Math.floor(promptRoomFor(limits) / 4));
}
