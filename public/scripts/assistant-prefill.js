/**
 * Neconyan: assistant prefills a model cannot accept.
 *
 * An assistant prefill is text the model is asked to continue: Start Reply With, the Claude
 * assistant prefill field, Kimi partial prefills and Prompt Manager prefill entries placed after
 * the chat history. It is not the last saved reply of a group chat or a Continue, which is
 * history and always stays in the request.
 *
 * The server and the browser share this file, so it must stay free of imports and DOM access.
 */

/** Property on an outgoing message that marks it as a prefill rather than history. Never reaches a provider. */
export const PREFILL_MESSAGE_FLAG = 'prefill';
/** Response field and message metadata that say the prefill was skipped. */
export const PREFILL_SKIPPED_FIELD = 'assistant_prefill_skipped';
/** Server-sent event name that carries the skip notice inside a streamed reply. */
export const PREFILL_SKIPPED_EVENT = 'neconyan_assistant_prefill_skipped';

/** Upstream statuses a prefill rejection arrives with. Authentication, quota and server faults use others. */
const REJECTION_STATUSES = new Set([400, 422]);

// A verdict always says that the request ends wrongly or that the feature is refused.
const REJECTION_PATTERNS = [
    // Anthropic: a prefill sent as an ordinary final assistant message, with and without thinking.
    // Anthropic quotes the role and block types in backticks: 'a final `assistant` message'.
    /final\s+`?assistant`?\s+(?:content|message)/i,
    /(?:expected|found)[^.\n]{0,60}\bthinking\b[^.\n]{0,60}\bblock/i,
    /expected\s+`?(?:redacted_)?thinking`?[^.\n]{0,60}\bfound\s+`?text`?/i,
    // The feature is named together with a refusal. Naming it alone is not a verdict: an invalid
    // key or a context overflow can mention the prefill too.
    /pre-?fill[^.\n]{0,60}(?:not support|unsupport|not allow|not accept|not available|not permit|not enabl|disabl|cannot|can't|refus|reject|invalid)/i,
    /(?:not support|unsupport|not allow|not accept|not permit|refus\w*|reject\w*)[^.\n]{0,60}pre-?fill/i,
    // OpenAI-compatible providers and Mistral: the request ends with an assistant message.
    /assistant[^.\n]{0,60}(?:not supported|unsupported|not allowed)[^.\n]{0,40}(?:last|final|trailing|end of)/i,
    /assistant[^.\n]{0,60}(?:cannot|can't|must not)[^.\n]{0,20}be (?:the |a )?(?:last|final)/i,
    /assistant (?:message )?with (?:an? )?prefix/i,
    /roles? (?:must|should) (?:strictly )?alternate/i,
    /expected last role/i,
    /(?:must|needs? to|has to|should|ensure(?:s|d)? that)[^.\n]{0,40}(?:end|ending|finish)[^.\n]{0,30}(?:user|input)/i,
    /(?:last|final) message[^.\n]{0,40}(?:user|input)/i,
];

// Faults that mention the prefill by accident. They never retry without it.
const EXCLUSION_PATTERN = /api[ _-]?key|authenticat|unauthori[sz]ed|forbidden|permission|quota|rate[ _-]?limit|too many requests|billing|credit|context[ _-]?(?:length|window|size)|token (?:limit|budget)|maximum context|safety|content[ _-]?policy|content_filter|overloaded/i;

/**
 * @param {unknown} message Outgoing chat message
 * @returns {boolean} Whether the message is a marked assistant prefill
 */
export function isAssistantPrefillMessage(message) {
    return Boolean(message) && typeof message === 'object'
        && message.role === 'assistant' && message[PREFILL_MESSAGE_FLAG] === true && !message.tool_calls;
}

/**
 * Marks an outgoing assistant message as a prefill. Marked messages are removed when the model
 * cannot accept a prefill and are sent as ordinary assistant messages otherwise.
 * @param {object} message Outgoing chat message
 * @returns {object} The same message
 */
export function markAssistantPrefill(message) {
    if (message && typeof message === 'object') message[PREFILL_MESSAGE_FLAG] = true;
    return message;
}

/**
 * Removes the prefill marker from every message so no provider receives it.
 * @param {object[]} messages Outgoing chat messages
 */
export function removeAssistantPrefillFlags(messages) {
    if (!Array.isArray(messages)) return;
    for (const message of messages) {
        if (message && typeof message === 'object') delete message[PREFILL_MESSAGE_FLAG];
    }
}

/**
 * Whether a prompt is an assistant prefill rather than saved history. An assistant message is a
 * prefill when it comes after the chat history with no user or system message after it. Start Reply
 * With and the Claude assistant prefill field (the `bias` message) sit there by default; moved
 * before the history or before a later user message, they are ordinary context and stay. A
 * continued reply (`continuePrefill`) and dialogue examples keep their place: they are history.
 * @param {{ identifier?: string, role?: string, tool_calls?: unknown }} prompt Collection message
 * @param {boolean} afterHistory Whether the message comes after the whole chat history
 * @param {boolean} trailing Whether nothing but assistant messages follow it
 * @returns {boolean}
 */
export function isPrefillPrompt(prompt, afterHistory, trailing) {
    if (prompt?.role !== 'assistant' || prompt.tool_calls) return false;
    const identifier = String(prompt.identifier ?? '');
    if (/^(?:chatHistory-|continuePrefill$|dialogueExamples|toolCall-)/.test(identifier)) return false;
    return Boolean(afterHistory && trailing);
}

/**
 * Describes the prefills a request sends to the model, without touching it. A structured prefill
 * is not one: the model is asked to write the prefill itself, as JSON, and the request leaves
 * without the assistant prefill.
 * @param {any} body Chat completion request body
 * @returns {{ prefillMessages: object[], fieldPrefill: string, structured: boolean, hasPrefill: boolean }}
 */
export function planAssistantPrefill(body) {
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const prefillMessages = messages.filter(isAssistantPrefillMessage);
    const fieldPrefill = typeof body?.assistant_prefill === 'string' && body.assistant_prefill.trim() ? body.assistant_prefill : '';
    const structured = Boolean(body?.structured_prefill?.enabled);
    return { prefillMessages, fieldPrefill, structured, hasPrefill: prefillMessages.length > 0 || Boolean(fieldPrefill) };
}

/**
 * Removes every prefill from a request body: marked messages and the Claude prefill field. Saved
 * chat history is left alone. A structured prefill stays: the model writes it itself, so the
 * request carries no assistant prefill to refuse.
 * @param {any} body Chat completion request body (changed in place)
 * @returns {number} How many prefill messages were removed
 */
export function removeAssistantPrefill(body) {
    if (!body || typeof body !== 'object') return 0;
    delete body.assistant_prefill;
    if (!Array.isArray(body.messages)) return 0;
    const kept = body.messages.filter(message => !isAssistantPrefillMessage(message));
    const removed = body.messages.length - kept.length;
    body.messages = kept;
    removeAssistantPrefillFlags(kept);
    return removed;
}

/**
 * Models that are known to reject an assistant prefill. Router ids carry a vendor prefix
 * (`anthropic/claude-opus-4.6`), so the family name is matched at the start of the id or after a
 * slash. A dated or fine-tuned id of the same family (`claude-opus-4-6-20260201`) counts too; a
 * name that merely contains the family (`my-claude-opus-4-6-tool`) does not.
 * @param {string} model Model id
 * @returns {boolean}
 */
export function isKnownNoPrefillModel(model) {
    const id = String(model ?? '').toLowerCase();
    return /(?:^|\/)claude-(?:opus-4[.-][678]|sonnet-4[.-]6|fable|sonnet-5|opus-5)\b/.test(id)
        || /(?:^|\/)gemini-(?:3\.[67]-flash|3\.5-flash-lite)\b/.test(id);
}

/**
 * Whether an upstream error says the model cannot accept the assistant prefill. Only provider
 * rejection statuses qualify: an authentication, quota, safety or context-length failure never
 * retries, even when its text mentions the prefill by accident.
 * @param {number} status Upstream HTTP status
 * @param {string} text Upstream response body
 * @returns {boolean}
 */
export function isAssistantPrefillRejection(status, bodyText) {
    if (!REJECTION_STATUSES.has(Number(status))) return false;
    const text = String(bodyText ?? '');
    if (!text.trim()) return false;
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    // Some routers echo the rejected request inside the error; its text is the caller's, not the verdict.
    const messages = [];
    const collect = (value, depth) => {
        if (depth > 4 || value == null) return;
        if (typeof value === 'string') { messages.push(value); return; }
        if (typeof value !== 'object') return;
        for (const [key, item] of Object.entries(value)) {
            if (key === 'request' || key === 'headers' || key === 'messages' || key === 'body') continue;
            collect(item, depth + 1);
        }
    };
    collect(parsed, 0);
    // The whole body is the message only when the provider answered with something other than JSON.
    if (!messages.length && parsed === null) messages.push(text);
    return messages.some(message => !EXCLUSION_PATTERN.test(message) && REJECTION_PATTERNS.some(pattern => pattern.test(message)));
}

/**
 * The server-sent event frame that tells the browser a streamed reply was generated without the prefill.
 * @returns {string}
 */
export function assistantPrefillSkippedFrame() {
    return `event: ${PREFILL_SKIPPED_EVENT}\ndata: ${JSON.stringify({ [PREFILL_SKIPPED_FIELD]: true })}\n\n`;
}

/**
 * Whether a reply body is a model's answer rather than an error or a status message. These are the
 * non-streamed shapes a chat completion handler sends: OpenAI `choices`, Gemini `candidates` and
 * `responseContent`, Claude `content` blocks, Responses API `output` and `output_text`, and Cohere's
 * `message` object.
 * @param {any} payload Reply body
 * @returns {boolean}
 */
function isCompletionPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.error) return false;
    if (['choices', 'candidates', 'content', 'output'].some(key => Array.isArray(payload[key]))) return true;
    if (typeof payload.output_text === 'string' || typeof payload.text === 'string') return true;
    if (payload.responseContent && typeof payload.responseContent === 'object') return true;
    const message = payload.message;
    return Boolean(message) && typeof message === 'object' && ('content' in message || 'tool_plan' in message);
}

/**
 * Adds the skip notice to a non-streamed reply. Error bodies, including ones sent with status 200,
 * are passed through unchanged, so the notice never appears without a reply.
 * @param {any} payload Reply body
 * @returns {any} The reply with the notice, or the payload itself when it is not a reply
 */
export function withAssistantPrefillSkipped(payload) {
    if (!isCompletionPayload(payload)) return payload;
    return { ...payload, [PREFILL_SKIPPED_FIELD]: true };
}

/**
 * Raised by the fetch probe when the provider rejects the prefill. The handler's own error
 * handling must not answer the client for this error: the request is sent again without the prefill.
 */
export class AssistantPrefillRejectedError extends Error {
    constructor(detail) {
        super('The model rejected the assistant prefill.');
        this.name = 'AssistantPrefillRejectedError';
        this.code = 'ASSISTANT_PREFILL_REJECTED';
        this.detail = String(detail ?? '').slice(0, 500);
    }
}

function rebuildResponse(response, text) {
    const headers = new Headers(response.headers);
    for (const name of ['content-length', 'content-encoding', 'transfer-encoding']) headers.delete(name);
    return new Response(text, { status: response.status, statusText: response.statusText, headers });
}

/**
 * Wraps the upstream fetch of one provider request. When the provider rejects the prefill, the
 * wrapper records the rejection and throws instead of returning the error, before any byte of
 * the failed attempt reaches the response.
 * @param {Function} fetchImpl The fetch the handler would have used
 * @returns {{ fetch: Function, rejected: () => boolean }}
 */
export function createAssistantPrefillProbe(fetchImpl) {
    let rejected = false;
    // Shared by the fetch wrapper and by handlers with their own transport, which hand their
    // reply to `probe.fetch.inspect` instead of calling it as a fetch.
    const inspect = async (response) => {
        if (response.ok || !REJECTION_STATUSES.has(Number(response.status))) return response;
        const text = await response.text().catch(() => '');
        if (!isAssistantPrefillRejection(response.status, text)) return rebuildResponse(response, text);
        rejected = true;
        throw new AssistantPrefillRejectedError(text);
    };
    const probe = async (url, init) => inspect(await fetchImpl(url, init));
    probe.assistantPrefillProbe = true;
    probe.upstreamFetch = fetchImpl;
    probe.inspect = inspect;
    return { fetch: probe, rejected: () => rejected };
}

/** Whether a fetch function is the prefill probe, so a handler can still choose its own transport underneath it. */
export function isAssistantPrefillProbe(fetchImpl) {
    return typeof fetchImpl === 'function' && fetchImpl.assistantPrefillProbe === true;
}

/**
 * The fetch underneath the probe. A nested request with a prefill of its own, such as the starter
 * model of a structured prefill, uses it so its errors are never taken for the main model's verdict.
 * @param {Function} fetchImpl The probe's fetch or any other fetch
 * @returns {Function} The fetch to call
 */
export function withoutAssistantPrefillProbe(fetchImpl) {
    return isAssistantPrefillProbe(fetchImpl) && typeof fetchImpl.upstreamFetch === 'function' ? fetchImpl.upstreamFetch : fetchImpl;
}

/**
 * Checks a reply that a handler received through its own transport, the way the probe checks a
 * fetch reply. A prefill rejection is recorded and raised; anything else is returned as it was.
 * @param {Function} probeFetch The probe's fetch (checked with isAssistantPrefillProbe) or any other fetch
 * @param {any} transportReply Reply with `ok`, `status`, `statusText` and `text()`
 * @returns {Promise<any>} The reply, or a rebuilt one whose error body can be read again
 */
export async function inspectAssistantPrefillTransport(probeFetch, transportReply) {
    return isAssistantPrefillProbe(probeFetch) ? probeFetch.inspect(transportReply) : transportReply;
}

/**
 * Whether a provider reply was generated without the assistant prefill. Callers that join a
 * prefill back onto a reply must not do so when this is true.
 * @param {any} response Provider reply body or assembled stream
 * @returns {boolean}
 */
export function assistantPrefillWasSkipped(response) {
    return Boolean(response?.[PREFILL_SKIPPED_FIELD] || response?.choices?.[0]?.[PREFILL_SKIPPED_FIELD]);
}

const RESPONSE_WRITES = new Set(['write', 'end', 'send', 'json', 'status', 'writeHead', 'setHeader', 'appendHeader', 'removeHeader', 'flushHeaders']);

/**
 * Lets a handler write to its response as usual, but ignores every write made after the probe
 * rejected the prefill. The failed attempt's error handling then cannot answer the client, and
 * the request is sent again on the untouched response.
 * @param {object} response Express response or capturing response
 * @param {{ rejected: () => boolean }} probe The probe created for this attempt
 * @returns {object} The guarded response
 */
export function guardResponseForPrefillRetry(response, probe) {
    if (!response || typeof response !== 'object') return response;
    const guard = new Proxy(response, {
        get(target, property) {
            const value = Reflect.get(target, property, target);
            if (typeof value !== 'function') return value;
            if (RESPONSE_WRITES.has(property)) {
                return (...args) => {
                    if (probe.rejected()) return property === 'write' || property === 'end' ? true : guard;
                    return value.apply(target, args);
                };
            }
            return value.bind(target);
        },
        set(target, property, value) {
            return Reflect.set(target, property, value, target);
        },
    });
    return guard;
}
