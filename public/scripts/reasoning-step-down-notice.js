// Tells the person when background work stepped a saved Reasoning Effort down to a level the
// Custom endpoint reports for the model. Kept free of static imports so the job poller and the
// request helpers can load it without pulling in the interface.

export const REASONING_STEP_DOWN_HEADER = 'X-Neconyan-Reasoning-Step-Down';
export const REASONING_STEP_DOWN_REQUEST_FIELD = 'reasoning_effort_step_down';

const LEVELS = ['none', 'min', 'low', 'medium', 'high', 'xhigh', 'max'];
// The same names and translation keys the Reasoning Effort menu uses.
const LABELS = {
    none: ['None', 'openai_reasoning_effort_none'],
    min: ['Minimum', 'openai_reasoning_effort_minimum'],
    low: ['Low', 'openai_reasoning_effort_low'],
    medium: ['Medium', 'openai_reasoning_effort_medium'],
    high: ['High', 'openai_reasoning_effort_high'],
    xhigh: ['Extra High', 'openai_reasoning_effort_xhigh'],
    max: ['Maximum', 'openai_reasoning_effort_maximum'],
};
const shown = new Set();

function level(value) {
    const text = String(value ?? '').trim().toLowerCase();
    const canonical = text === 'minimal' ? 'min' : text;
    return LEVELS.includes(canonical) ? canonical : null;
}

/**
 * @param {unknown} fact
 * @returns {{ model: string, requested: string, sent: string } | null}
 */
export function normaliseReasoningStepDown(fact) {
    if (!fact || typeof fact !== 'object') return null;
    const model = String(fact.model ?? '').trim();
    const requested = level(fact.requested);
    const sent = level(fact.sent);
    if (!model || !requested || !sent || requested === sent) return null;
    return { model, requested, sent };
}

/**
 * @param {{ headers?: { get?: (name: string) => string | null } } | null | undefined} response
 */
export function readReasoningStepDownHeader(response) {
    try {
        const value = response?.headers?.get?.(REASONING_STEP_DOWN_HEADER);
        return value ? normaliseReasoningStepDown(JSON.parse(decodeURIComponent(value))) : null;
    } catch {
        return null;
    }
}

/**
 * Shows the step-down toast once per model, saved level and level used in this page session.
 * @param {unknown} fact
 * @returns {Promise<boolean>} Whether a toast was shown.
 */
export async function noticeReasoningStepDown(fact) {
    const stepDown = normaliseReasoningStepDown(fact);
    if (!stepDown) return false;
    const key = `${stepDown.model}\n${stepDown.requested}\n${stepDown.sent}`;
    const toastr = globalThis.toastr;
    if (shown.has(key) || typeof toastr?.info !== 'function') return false;
    shown.add(key);
    let t = (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), '');
    let translate = text => text;
    try {
        ({ t, translate } = await import('./i18n.js'));
    } catch {
        // English stays readable when the translations cannot load.
    }
    const model = stepDown.model;
    const saved = translate(...LABELS[stepDown.requested]);
    const used = translate(...LABELS[stepDown.sent]);
    toastr.info(t`Reasoning Effort ${saved} is not available for ${model}, so background work used ${used} instead.`, undefined, { timeOut: 8000 });
    return true;
}

/**
 * @param {unknown} facts
 */
export function noticeReasoningStepDowns(facts) {
    if (!Array.isArray(facts)) return;
    for (const fact of facts) void noticeReasoningStepDown(fact);
}

export function resetReasoningStepDownNotices() {
    shown.clear();
}
