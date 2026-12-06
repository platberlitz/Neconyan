import { isKimiK3Model } from '../openai-model-capabilities.js';

export function creatorPrefill(connection = {}, model = '') {
    const partial = isKimiK3Model(model);
    const text = String(partial && connection.partialPrefill ? connection.partialPrefill : connection.prefill || '');
    // Kimi can start inside a reasoning block. Only its visible suffix belongs in the proposal.
    const thinking = partial && text.match(/^\s*<think>([\s\S]*?)(?:<\/think>|$)/i);
    return { text, partial, reply: thinking ? text.slice(thinking[0].length).trimStart() : text };
}

const isBlank = char => char === ' ' || char === '\n' || char === '\r' || char === '\t';

// Drops the code fence some providers put around an echoed reply, with any
// whitespace before it. Returns the reply unchanged when it does not open one.
function withoutFence(text) {
    let start = 0;
    while (start < text.length && isBlank(text[start])) start++;
    if (!text.startsWith('```', start)) return text.trimStart();
    start += 3;
    if (text.slice(start, start + 4).toLowerCase() === 'json') start += 4;
    if (start >= text.length || !isBlank(text[start])) return text;
    while (start < text.length && isBlank(text[start])) start++;
    let end = text.length;
    while (end > start && isBlank(text[end - 1])) end--;
    if (text.slice(end - 3, end) === '```') end -= 3;
    return text.slice(start, end).trimEnd();
}

/**
 * Whether a reply already carries the prefill. Whitespace is ignored on both
 * sides, because a provider may echo the prefill with different spacing.
 * @returns {'echo' | 'partial' | 'continuation'} `partial` means the reply so
 * far is only the start of the prefill, as during a stream.
 */
function compareWithPrefill(reply, prefill) {
    let r = 0;
    let p = 0;
    while (r < reply.length && p < prefill.length) {
        if (isBlank(reply[r])) { r++; continue; }
        if (isBlank(prefill[p])) { p++; continue; }
        if (reply[r] !== prefill[p]) return 'continuation';
        r++;
        p++;
    }
    while (p < prefill.length && isBlank(prefill[p])) p++;
    return r >= reply.length && p < prefill.length ? 'partial' : 'echo';
}

export function joinCreatorPrefill(text, prefill) {
    // Some providers echo the prefix, others return only its continuation.
    if (!text || !prefill) return text;
    if (text.startsWith(prefill) || prefill.startsWith(text)) return text;
    const reply = withoutFence(text);
    return compareWithPrefill(reply, prefill) === 'continuation' ? prefill + text : reply;
}
