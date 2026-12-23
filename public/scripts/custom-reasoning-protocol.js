// Shared by the browser and the server, so this file stays free of DOM access.
import { CUSTOM_API_FORMATS, normalizeCustomApiFormat } from './custom-api-format.js';

export const CUSTOM_THOUGHT_REQUESTS = Object.freeze({
    AUTO: 'auto',
    OFF: 'off',
    GOOGLE: 'google',
    OPENROUTER: 'openrouter',
    ANTHROPIC: 'anthropic',
});

/** Message fields that carry a provider's own reasoning material back to it. */
export const REASONING_REPLAY_KEYS = Object.freeze(['reasoning_details', 'thinking_blocks', 'reasoning_items', 'extra_content']);

/** Google's documented stand-in for a function call whose signature is not available. */
export const GOOGLE_SIGNATURE_PLACEHOLDER = 'skip_thought_signature_validator';

const MAX_REPLAY_LENGTH = 256 * 1024;
const THOUGHT_OPEN = '<thought>';
const THOUGHT_CLOSE = '</thought>';

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asText = value => typeof value === 'string' ? value : '';

function modelId(model) {
    return String(model ?? '').trim().toLowerCase().replace(/^(?:\[[^\]]*\]\s*)+/, '').split('/').pop();
}

/**
 * @param {unknown} model Model id, with or without a proxy prefix
 * @returns {'google'|'anthropic'|'openai'|null} The model's maker, judged by its name
 */
export function detectCustomModelFamily(model) {
    const id = modelId(model);
    if (/gemini|gemma/.test(id)) return 'google';
    if (/claude/.test(id)) return 'anthropic';
    if (/gpt-oss/.test(id)) return null;
    if (/(?:^|[-_ ])(?:chatgpt-|gpt-|o[134](?:-|$))/.test(id)) return 'openai';
    return null;
}

/**
 * @param {unknown} value Saved or requested setting
 * @returns {string} A known way of asking for thoughts
 */
export function normalizeCustomThoughtRequest(value) {
    const style = String(value ?? '').trim().toLowerCase();
    return Object.values(CUSTOM_THOUGHT_REQUESTS).includes(style) ? style : CUSTOM_THOUGHT_REQUESTS.AUTO;
}

function isGeminiThinkingModel(model) {
    const id = modelId(model);
    return /gemini/.test(id) && !/gemini-(?:1|2\.0)|image|tts|embedding|live|audio/.test(id);
}

/**
 * Fields that ask a Chat Completions endpoint to return the model's thoughts.
 * @param {{model: unknown, style?: unknown, includeReasoning?: boolean}} options Request details
 * @returns {{fields: object, automatic: boolean}} Fields to add, and whether the app chose them itself
 */
export function buildCustomThoughtRequestFields({ model, style, includeReasoning }) {
    const requested = normalizeCustomThoughtRequest(style);
    const automatic = requested === CUSTOM_THOUGHT_REQUESTS.AUTO;
    if (!includeReasoning || requested === CUSTOM_THOUGHT_REQUESTS.OFF) {
        return { fields: {}, automatic };
    }
    if (requested === CUSTOM_THOUGHT_REQUESTS.GOOGLE || (automatic && isGeminiThinkingModel(model))) {
        return { fields: { extra_body: { google: { thinking_config: { include_thoughts: true } } } }, automatic };
    }
    if (requested === CUSTOM_THOUGHT_REQUESTS.OPENROUTER) {
        return { fields: { reasoning: { enabled: true } }, automatic };
    }
    if (requested === CUSTOM_THOUGHT_REQUESTS.ANTHROPIC) {
        return { fields: { thinking: { type: 'adaptive', display: 'summarized' } }, automatic };
    }
    return { fields: {}, automatic };
}

/**
 * Adds the thought request fields without overriding anything the user put in the body.
 * @param {object} body Request body, changed in place
 * @param {object} fields Fields from buildCustomThoughtRequestFields
 * @returns {string[]} Top-level fields that were added or extended
 */
export function mergeCustomThoughtRequestFields(body, fields) {
    const added = [];
    for (const [key, value] of Object.entries(fields)) {
        if (key !== 'extra_body') {
            if (body[key] === undefined) {
                body[key] = value;
                added.push(key);
            }
            continue;
        }
        if (body.extra_body !== undefined && !isObject(body.extra_body)) continue;
        const google = body.extra_body?.google;
        if (google !== undefined && (!isObject(google) || google.thinking_config !== undefined || google.thinkingConfig !== undefined)) continue;
        body.extra_body = { ...body.extra_body, google: { ...google, ...value.google } };
        added.push(key);
    }
    return added;
}

/**
 * Names the API format that returns thoughts when the chosen one does not, going by the model makers' own APIs.
 * @param {{format: unknown, model: unknown, includeReasoning?: boolean}} options Connection details
 * @returns {'responses'|'claude'|null} The format to suggest
 */
export function suggestCustomThoughtFormat({ format, model, includeReasoning }) {
    if (!includeReasoning || normalizeCustomApiFormat(format) !== CUSTOM_API_FORMATS.CHAT) return null;
    const family = detectCustomModelFamily(model);
    if (family === 'anthropic' && !/claude-(?:[12]|instant|3-(?:5|opus|sonnet|haiku))/.test(modelId(model))) return CUSTOM_API_FORMATS.CLAUDE;
    if (family === 'openai' && /(?:^|[-_ ])(?:gpt-(?:[5-9]|\d{2,})|o[134](?:-|$))/.test(modelId(model))) return CUSTOM_API_FORMATS.RESPONSES;
    return null;
}

/** Splits a reply that opens with a <thought> block, also when the tags arrive in pieces. */
export class ThoughtTagSplitter {
    #buffer = '';
    #state = 'start';

    /**
     * @param {string} text New reply text
     * @param {boolean} [final] Whether this is the last piece
     * @returns {{content: string, reasoning: string}} Text that is now certain
     */
    push(text, final = false) {
        this.#buffer += text;
        let content = '';
        let reasoning = '';

        if (this.#state === 'start') {
            const trimmed = this.#buffer.trimStart();
            if (trimmed.startsWith(THOUGHT_OPEN)) {
                this.#state = 'thought';
                this.#buffer = trimmed.slice(THOUGHT_OPEN.length);
            } else if (final || !THOUGHT_OPEN.startsWith(trimmed)) {
                this.#state = 'reply';
            }
        }

        if (this.#state === 'thought') {
            const end = this.#buffer.indexOf(THOUGHT_CLOSE);
            if (end >= 0) {
                reasoning = this.#buffer.slice(0, end);
                this.#buffer = this.#buffer.slice(end + THOUGHT_CLOSE.length);
                this.#state = 'gap';
            } else {
                const held = final ? 0 : partialSuffixLength(this.#buffer, THOUGHT_CLOSE);
                reasoning = this.#buffer.slice(0, this.#buffer.length - held);
                this.#buffer = this.#buffer.slice(this.#buffer.length - held);
            }
        }

        if (this.#state === 'gap') {
            this.#buffer = this.#buffer.trimStart();
            if (this.#buffer) this.#state = 'reply';
        }

        if (this.#state === 'reply') {
            content = this.#buffer;
            this.#buffer = '';
        }

        return { content, reasoning };
    }
}

function partialSuffixLength(text, tag) {
    for (let length = Math.min(text.length, tag.length - 1); length > 0; length--) {
        if (tag.startsWith(text.slice(-length))) return length;
    }
    return 0;
}

function appendFragment(target, key, value) {
    if (typeof value !== 'string' || !value) return;
    target[key] = asText(target[key]) + value;
}

function mergeReasoningDetail(details, detail) {
    if (!isObject(detail)) return;
    const existing = details.findLast(item => item.type === detail.type && item.index === detail.index
        && (item.id == null || detail.id == null || item.id === detail.id));
    if (!existing || (detail.index === undefined && detail.id == null && existing.signature)) {
        details.push({ ...detail });
        return;
    }
    for (const [key, value] of Object.entries(detail)) {
        if (['text', 'summary', 'data', 'signature'].includes(key)) {
            appendFragment(existing, key, value);
        } else if (value !== undefined && value !== null) {
            existing[key] = value;
        }
    }
}

function mergeThinkingBlock(blocks, block) {
    if (!isObject(block)) return;
    const last = blocks.at(-1);
    if (block.type === 'thinking' && last?.type === 'thinking' && !last.signature) {
        appendFragment(last, 'thinking', block.thinking);
        appendFragment(last, 'signature', block.signature);
        return;
    }
    blocks.push({ ...block });
}

/**
 * Drops empty and oversized material, so a chat file never grows without limit.
 * @param {object} replay Collected fields
 * @returns {object|null} Fields worth saving, or null
 */
export function compactReasoningReplay(replay) {
    const result = {};
    for (const key of REASONING_REPLAY_KEYS) {
        const value = replay?.[key];
        if (Array.isArray(value) ? value.length : isObject(value) && Object.keys(value).length) {
            result[key] = value;
        }
    }
    if (!Object.keys(result).length || JSON.stringify(result).length > MAX_REPLAY_LENGTH) return null;
    return result;
}

/**
 * @param {object|null} replay Collected fields
 * @returns {string} The first signature in them, for the reasoning block's own indicator
 */
export function firstReplaySignature(replay) {
    const block = replay?.thinking_blocks?.find(item => item?.signature);
    const detail = replay?.reasoning_details?.find(item => item?.signature || item?.data);
    const item = replay?.reasoning_items?.find(entry => entry?.encrypted_content);
    return asText(block?.signature) || asText(detail?.signature) || asText(detail?.data)
        || asText(item?.encrypted_content) || asText(replay?.extra_content?.google?.thought_signature);
}

/** Collects thoughts, visible text and replay material from a Custom Chat Completions reply. */
export class CustomThoughtReader {
    #splitter;
    #textField = null;
    #replay = { reasoning_details: [], thinking_blocks: [], extra_content: {} };

    /** @param {{model?: unknown, style?: unknown}} [options] Connection details */
    constructor({ model, style } = {}) {
        const requested = normalizeCustomThoughtRequest(style);
        const readsTags = requested === CUSTOM_THOUGHT_REQUESTS.GOOGLE || detectCustomModelFamily(model) === 'google';
        this.#splitter = readsTags ? new ThoughtTagSplitter() : null;
    }

    get replay() {
        return compactReasoningReplay(this.#replay);
    }

    get signature() {
        return firstReplaySignature(this.#replay);
    }

    /**
     * @param {object} part A complete message or one streamed delta
     * @param {boolean} [final] Whether the reply ends here
     * @returns {{content: string, reasoning: string}} Newly arrived text
     */
    push(part, final = false) {
        const message = isObject(part) ? part : {};
        const details = Array.isArray(message.reasoning_details) ? message.reasoning_details : [];
        const blocks = Array.isArray(message.thinking_blocks) ? message.thinking_blocks : [];
        const contentParts = Array.isArray(message.content) ? message.content.filter(isObject) : [];

        details.forEach(detail => mergeReasoningDetail(this.#replay.reasoning_details, detail));
        blocks.forEach(block => mergeThinkingBlock(this.#replay.thinking_blocks, block));
        if (isObject(message.extra_content)) {
            Object.assign(this.#replay.extra_content, message.extra_content);
        }

        // Proxies often repeat the same thoughts in several fields. The first field that carries
        // text is used for the whole reply, so nothing is shown twice.
        const candidates = {
            reasoning_content: asText(message.reasoning_content),
            reasoning: asText(message.reasoning),
            reasoning_details: details.map(detail => asText(detail?.text) || asText(detail?.summary)).join(''),
            thinking_blocks: blocks.map(block => asText(block?.thinking)).join(''),
            thinking: asText(message.thinking),
            content: contentParts.filter(item => ['thinking', 'reasoning'].includes(item.type))
                .map(item => asText(item.thinking) || asText(item.text)).join(''),
        };
        this.#textField ??= Object.keys(candidates).find(key => candidates[key]) ?? null;
        let reasoning = this.#textField ? candidates[this.#textField].replaceAll('<|sep|>', '') : '';

        let content = typeof message.content === 'string'
            ? message.content
            : contentParts.filter(item => !['thinking', 'reasoning'].includes(item.type)).map(item => asText(item.text)).join('');
        if (this.#splitter) {
            const split = this.#splitter.push(content, final);
            content = split.content;
            reasoning += split.reasoning;
        }
        return { content, reasoning };
    }
}

/**
 * Reads a complete Chat Completions reply.
 * @param {object} message Reply message
 * @param {{model?: unknown, style?: unknown}} [options] Connection details
 * @returns {{content: string, reasoning: string, signature: string, replay: object|null}} Parts of the reply
 */
export function readCustomThoughts(message, options = {}) {
    const reader = new CustomThoughtReader(options);
    const { content, reasoning } = reader.push(message, true);
    return { content, reasoning, signature: reader.signature, replay: reader.replay };
}

/**
 * Describes where replay material came from, so it can only go back to the same place.
 * @param {{source: unknown, model: unknown, format?: unknown}} origin Connection that wrote the reply
 * @returns {{source: string, model: string, format: string}} Normalised origin
 */
export function reasoningReplayOrigin({ source, model, format }) {
    return {
        source: String(source ?? ''),
        model: String(model ?? ''),
        format: source === 'custom' ? normalizeCustomApiFormat(format) : '',
    };
}

/**
 * @param {object|null|undefined} replay Collected fields
 * @param {{source: unknown, model: unknown, format?: unknown}} origin Connection that wrote the reply
 * @returns {object|null} Record to save with a message
 */
export function createReasoningReplayRecord(replay, origin) {
    const fields = compactReasoningReplay(replay);
    return fields ? { v: 1, ...reasoningReplayOrigin(origin), fields } : null;
}

/**
 * @param {object|null|undefined} record Saved record
 * @param {{source: unknown, model: unknown, format?: unknown}} target Connection about to be used
 * @returns {object|null} Fields to put back on the message, or null when it came from anywhere else
 */
export function readReasoningReplayRecord(record, target) {
    if (record?.v !== 1 || !isObject(record.fields)) return null;
    const expected = reasoningReplayOrigin(target);
    if (!expected.model || Object.keys(expected).some(key => record[key] !== expected[key])) return null;
    return compactReasoningReplay(record.fields);
}

/**
 * Gives every choice of a complete Custom Chat Completions reply its thoughts in `reasoning_content`
 * and only the visible text in `content`. The original reasoning fields stay for replay.
 * @param {object} data Provider reply, changed in place
 * @param {{model?: unknown, style?: unknown}} [options] Connection details
 * @returns {object} The same reply
 */
export function normalizeCustomReply(data, options = {}) {
    for (const choice of Array.isArray(data?.choices) ? data.choices : []) {
        if (!isObject(choice?.message)) continue;
        const { content, reasoning } = readCustomThoughts(choice.message, options);
        if (!reasoning) continue;
        choice.message.reasoning_content = reasoning;
        const mixed = Array.isArray(choice.message.content) && choice.message.content.some(item => ['thinking', 'reasoning'].includes(item?.type));
        if (mixed || typeof choice.message.content === 'string') choice.message.content = content;
    }
    return data;
}

/** Collects what a provider wants back after a tool call: signed thinking blocks, encrypted reasoning items or reasoning details. */
export class ReasoningReplayCollector {
    #protocol;
    #fields = {};
    #blocks = new Map();

    /**
     * @param {string} protocol Protocol source from resolveChatProtocolSource
     * @param {{source: unknown, model: unknown, format?: unknown, style?: unknown}} connection Connection writing the reply
     */
    constructor(protocol, connection) {
        this.#protocol = protocol;
        this.origin = reasoningReplayOrigin(connection);
        this.reader = protocol === 'custom' ? new CustomThoughtReader(connection) : null;
    }

    get replay() {
        const thinking = [...this.#blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => block);
        // A thinking block without its signature is refused by the provider, so it is not worth keeping.
        const signed = thinking.filter(block => block.type === 'redacted_thinking' || block.signature);
        return compactReasoningReplay({ ...this.reader?.replay, ...this.#fields, ...(signed.length ? { thinking_blocks: signed } : {}) });
    }

    /** @param {object} data One streamed frame or a complete reply */
    push(data) {
        if (this.#protocol === 'openai_responses') {
            const items = (data?.choices?.[0]?.delta ?? data?.choices?.[0]?.message)?.reasoning_items;
            if (Array.isArray(items)) this.#fields.reasoning_items = [...(this.#fields.reasoning_items ?? []), ...items];
        } else if (this.#protocol === 'claude') {
            const isThinking = block => ['thinking', 'redacted_thinking'].includes(block?.type);
            if (Array.isArray(data?.content)) data.content.forEach((block, index) => isThinking(block) && this.#blocks.set(index, { ...block }));
            if (isThinking(data?.content_block)) this.#blocks.set(data.index ?? 0, { ...data.content_block });
            const block = this.#blocks.get(data?.index ?? 0);
            if (block && data?.delta) {
                appendFragment(block, 'thinking', data.delta.thinking);
                appendFragment(block, 'signature', data.delta.signature);
            }
        } else if (this.reader && isObject(data?.choices?.[0]?.message)) {
            this.reader.push(data.choices[0].message, true);
        }
        return this;
    }
}
