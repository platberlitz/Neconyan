import { StringDecoder } from 'node:string_decoder';

/** Longest single event, or whole unstreamed reply, that is read for its token counts. */
const MAX_TEXT = 8 * 1024 * 1024;
const USAGE_HINT = /"(?:usage|usageMetadata|eval_count|prompt_eval_count|tokens_predicted|tokens_evaluated)"/;

function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function firstCount(...values) {
    return values.find(value => Number.isSafeInteger(value) && value >= 0) ?? null;
}

/** Finds the usage fields in one reply or stream event, wherever the provider puts them. */
function usageFields(payload) {
    if (!isObject(payload)) return null;
    const nested = [payload.usage, payload.message?.usage, payload.response?.usage, payload.usageMetadata, payload.x_groq?.usage].find(isObject);
    if (nested) return nested;
    const { prompt_eval_count, eval_count, tokens_evaluated, tokens_predicted } = payload;
    const local = Object.fromEntries(Object.entries({ prompt_eval_count, eval_count, tokens_evaluated, tokens_predicted })
        .filter(([, value]) => firstCount(value) !== null));
    return Object.keys(local).length ? local : null;
}

/**
 * Turns a provider's usage fields into one shape. A figure the provider did not send stays null, never zero.
 * @param {object|null} raw Usage fields, as the provider names them
 * @returns {{ input: number|null, output: number|null, cached: number|null, reasoning: number|null, cost: number|null }|null}
 */
export function normaliseUsage(raw) {
    if (!isObject(raw)) return null;
    const cacheRead = firstCount(raw.cache_read_input_tokens);
    const cacheWrite = firstCount(raw.cache_creation_input_tokens);
    let input = firstCount(raw.prompt_tokens, raw.promptTokenCount, raw.prompt_eval_count, raw.tokens_evaluated);
    if (input === null) {
        input = firstCount(raw.input_tokens);
        // Claude leaves cached tokens out of input_tokens.
        if (input !== null) input += (cacheRead ?? 0) + (cacheWrite ?? 0);
    }
    let output = firstCount(raw.completion_tokens, raw.output_tokens, raw.eval_count, raw.tokens_predicted);
    const thoughts = firstCount(raw.thoughtsTokenCount);
    if (output === null) {
        const candidates = firstCount(raw.candidatesTokenCount);
        // Gemini counts thinking apart from the reply text.
        if (candidates !== null || thoughts !== null) output = (candidates ?? 0) + (thoughts ?? 0);
    }
    const cost = typeof raw.cost === 'number' && Number.isFinite(raw.cost) && raw.cost >= 0 ? raw.cost : null;
    if (input === null && output === null && cost === null) return null;
    return {
        input,
        output,
        cached: firstCount(raw.prompt_tokens_details?.cached_tokens, raw.input_tokens_details?.cached_tokens, raw.cachedContentTokenCount, cacheRead),
        reasoning: firstCount(raw.completion_tokens_details?.reasoning_tokens, raw.output_tokens_details?.reasoning_tokens, thoughts),
        cost,
    };
}

/** Reads token counts from a reply as it passes, streamed or whole. It keeps no reply text once finished. */
export function createUsageReader() {
    const decoder = new StringDecoder('utf8');
    let fields = null;
    let pending = '';
    let skippingLine = false;
    let whole = '';
    let sawEvent = false;
    let failed = false;

    const object = payload => {
        if (payload?.error) failed = true;
        const found = usageFields(payload);
        if (!found) return;
        // Claude sends the prompt count first and the reply count last, so later events add to earlier ones.
        fields = { ...fields, ...Object.fromEntries(Object.entries(found).filter(([, value]) => value !== null && value !== undefined)) };
    };

    const parse = text => {
        if (!USAGE_HINT.test(text) && !/^\{\s*"error"/.test(text)) return;
        try {
            object(JSON.parse(text));
        } catch {
            // Not a complete JSON reply; there is nothing to count in it.
        }
    };

    const readLine = line => {
        if (!line.startsWith('data:')) return;
        sawEvent = true;
        whole = '';
        parse(line.slice(5).trim());
    };

    const pushText = text => {
        if (!sawEvent && whole !== null) {
            whole = whole.length + text.length > MAX_TEXT ? null : whole + text;
        }
        pending += text;
        const lines = pending.split('\n');
        pending = lines.pop();
        for (const line of lines) {
            if (!skippingLine) readLine(line);
            skippingLine = false;
        }
        if (pending.length > MAX_TEXT) {
            pending = '';
            skippingLine = true;
        }
    };

    return {
        object,
        /** @param {Buffer|Uint8Array|string} chunk */
        push(chunk) {
            pushText(typeof chunk === 'string' ? chunk : decoder.write(Buffer.from(chunk)));
        },
        /** True once a stream event has arrived; keep-alive comments do not count. */
        get started() {
            return sawEvent;
        },
        /** True when the reply carried an error. */
        get failed() {
            return failed;
        },
        finish() {
            pushText(decoder.end());
            if (!skippingLine) readLine(pending);
            if (!sawEvent && whole) parse(whole);
            pending = '';
            whole = '';
            return normaliseUsage(fields);
        },
    };
}
