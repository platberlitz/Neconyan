import { isKimiK3Model } from '../openai-model-capabilities.js';
import { stripSeededReasoning } from '../extensions/helper-prefill.js';
import { creatorFenceBody } from './code-fence.js';

export function creatorPrefill(connection = {}, model = '') {
    const partial = isKimiK3Model(model);
    const text = String(partial && connection.partialPrefill ? connection.partialPrefill : connection.prefill || '');
    // Seeded reasoning is never part of the reply, whatever the model. An open block has nothing visible yet.
    const reply = stripSeededReasoning(text, text);
    return { text, partial, reply };
}

const isBlank = char => char === ' ' || char === '\n' || char === '\r' || char === '\t';

// A reply that repeats this much of the prefill before going its own way already carries it.
const REPEATED_MIN = 8;

/**
 * Whether a reply already carries the prefill. Whitespace is ignored on both sides, because a
 * provider may echo the prefill with different spacing.
 * @returns {'echo' | 'partial' | 'repeated' | 'continuation'} `partial` means the reply so far is
 * only the start of the prefill, as during a stream; `repeated` that it echoed most of the prefill.
 */
function compareWithPrefill(reply, prefill) {
    let r = 0;
    let p = 0;
    let matched = 0;
    let total = 0;
    for (const char of prefill) if (!isBlank(char)) total++;
    while (r < reply.length && p < prefill.length) {
        if (isBlank(reply[r])) { r++; continue; }
        if (isBlank(prefill[p])) { p++; continue; }
        if (reply[r] !== prefill[p]) return matched >= REPEATED_MIN && matched * 2 >= total ? 'repeated' : 'continuation';
        matched++;
        r++;
        p++;
    }
    while (p < prefill.length && isBlank(prefill[p])) p++;
    return r >= reply.length && p < prefill.length ? 'partial' : 'echo';
}

/**
 * Joins a model reply to the prefill it continues. Some providers echo the prefix, others return
 * only its continuation, and a reply may open with seeded reasoning or a code fence.
 * @param {string} text Text the model returned so far.
 * @param {{ text: string, reply: string }} prefill The prefill from `creatorPrefill`.
 * @returns {string} The complete visible reply, with the prefill once.
 */
export function joinCreatorPrefill(text, prefill) {
    const reply = stripSeededReasoning(text, prefill?.text);
    if (!reply || !prefill?.reply) return reply;
    let compared = compareWithPrefill(reply, prefill.reply);
    if (compared !== 'continuation') return reply;
    // A fence around the whole reply goes with its closing fence, whatever the model wrote before it.
    const fenced = creatorFenceBody(reply);
    if (fenced !== null) {
        const before = reply.slice(0, reply.indexOf('```'));
        compared = compareWithPrefill(fenced, prefill.reply);
        const leads = !before.trim() || compareWithPrefill(before, prefill.reply) !== 'continuation';
        if (compared !== 'continuation' || leads) return fenced;
    }
    return prefill.reply + reply;
}
