// The last stop for every Boxes & Kitties model request (run-step.js callModel)
// and the one place that turns a failed request into words the player can read.
// Dependency-free so tests, the service and the endpoints can share it.

const MODEL_ROLES = new Set(['assistant', 'model']);
export const CONTINUE_INSTRUCTION = 'Continue with your reply now.';
export const FAILURE_DETAIL_MAX = 180;

/** The user-turn wording that replaces an assistant prefill. */
export function prefillInstruction(prefill) {
    return `Start your reply with exactly this text, then continue it:\n${prefill}`;
}

/**
 * Messages that never end on an assistant (or Gemini 'model') turn. Some
 * providers refuse a trailing assistant message (a prefill), so any trailing
 * assistant text becomes an instruction inside the final user message, and a
 * request that would end on anything else gets a short user continuation.
 * Earlier 'model' turns become 'assistant'. The input is never changed.
 * @param {{role: string, content: any}[]} messages
 * @returns {{role: string, content: any}[]}
 */
export function finalUserMessages(messages) {
    const list = (Array.isArray(messages) ? messages : [])
        .filter(message => message && typeof message === 'object')
        .map(message => (message.role === 'model' ? { ...message, role: 'assistant' } : { ...message }));
    const trailing = [];
    while (list.length && MODEL_ROLES.has(list.at(-1).role)) trailing.unshift(list.pop());
    const prefill = trailing.map(message => (typeof message.content === 'string' ? message.content : '')).join('');
    const note = prefill.trim() ? prefillInstruction(prefill) : CONTINUE_INSTRUCTION;
    const last = list.at(-1);
    if (!trailing.length && last?.role === 'user') return list;
    if (last?.role === 'user' && typeof last.content === 'string') {
        list[list.length - 1] = { ...last, content: `${last.content.trimEnd()}\n\n${note}` };
    } else {
        list.push({ role: 'user', content: note });
    }
    return list;
}

const SECRETS = [
    [/\b(Bearer|Basic|Token)\s+[^\s,;"'<>]+/gi, '$1 [redacted]'],
    [/\b(?:sk|pk|rk|xai|gsk)-[A-Za-z0-9_-]{6,}/gi, '[redacted]'],
    [/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted]'],
    [/\bhf_[A-Za-z0-9]{10,}/g, '[redacted]'],
    [/([?&#](?:key|api[_-]?key|apikey|token|access_token|auth|secret|sig|signature|password)=)[^&\s"'<>]+/gi, '$1[redacted]'],
    [/\b(api[_-]?key|x-api-key|authorization|access[_-]?token|token|secret|password|passwd)\b(\s*["']?\s*[:=]\s*["']?)[^\s,;"'&}<>]+/gi, '$1$2[redacted]'],
    [/(\bhttps?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@'],
    [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{40,}\b/g, '[redacted]'],
];

/** Text with keys, tokens, passwords and signed query values replaced by '[redacted]'. */
export function redactSecrets(value) {
    let text = String(value ?? '');
    for (const [pattern, replacement] of SECRETS) text = text.replace(pattern, replacement);
    return text;
}

/** Provider text made safe to show: no keys, tokens, markup or line breaks, at most `max` characters. */
export function sanitiseFailureText(value, max = FAILURE_DETAIL_MAX) {
    let text = redactSecrets(String(value ?? '')
        .replace(/<[^>]{0,200}>/g, ' ')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim());
    text = text.replace(/[.\s]+$/, '');
    return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text;
}

function statusOf(error) {
    for (const value of [error?.providerStatus, error?.status, error?.body?.status]) {
        const status = Number(value);
        if (Number.isInteger(status) && status >= 400 && status < 600) return status;
    }
    return null;
}

/**
 * One readable line for why a model request failed: the HTTP status and the
 * provider's own words, a timeout, a blocked or empty reply, or a reply that
 * could not be read. Always sanitised and bounded; '' when there is nothing.
 */
export function failureDetail(failure) {
    if (!failure) return '';
    if (typeof failure === 'string') return sanitiseFailureText(failure);
    const kind = failure.kind ?? '';
    if (kind === 'timeout' || failure.code === 'BK_ATTEMPT_TIMEOUT' || failure.name === 'BkAttemptTimeout') {
        const seconds = Math.round(Number(failure.limitMs) / 1000);
        return seconds > 0 ? `no reply within ${seconds} s` : 'no reply before the time limit';
    }
    if (kind === 'outcome') {
        const outcome = failure.outcome ?? {};
        const reason = sanitiseFailureText(outcome.reason ?? '', 60);
        return outcome.status === 'blocked'
            ? `the provider blocked the reply${reason ? ` (${reason})` : ''}`
            : `the provider ended the reply with an error${reason ? ` (${reason})` : ''}`;
    }
    if (kind === 'empty') return failure.reasoning ? 'the reply held only reasoning and no text' : 'the reply had no text';
    if (kind === 'unreadable') {
        const errors = sanitiseFailureText((failure.errors ?? []).slice(0, 3).join(', '), 80);
        return `the reply could not be used${errors ? `: ${errors}` : ''}`;
    }
    if (kind === 'context') {
        const reserve = Number(failure.reservedOutput) > 0 ? ` (${failure.reservedOutput} kept for the reply)` : '';
        return failure.context
            ? `the prompt needs about ${failure.required} tokens${reserve} but the context window is ${failure.context}; raise the context size or pick a larger model`
            : 'the prompt does not fit the context window; raise the context size or pick a larger model';
    }
    if (kind === 'unavailable') return sanitiseFailureText(failure.message || 'the saved connection could not be used');
    const status = statusOf(failure);
    let message = sanitiseFailureText(failure.message ?? failure.error?.message ?? '');
    if (status && message.includes(String(status))) message = message.replace(new RegExp(`^(?:HTTP\\s*)?${status}\\b[:\\s-]*`, 'i'), '');
    return sanitiseFailureText([status ? `HTTP ${status}` : '', message].filter(Boolean).join(': '));
}
