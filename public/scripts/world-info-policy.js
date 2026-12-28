import { getTokenizerModel } from './chat-prompt-tokens.js';

// Neconyan: shared slots for external policies that can veto World Info
// keyword activation per entry. Pawthfinder registers a policy when it is
// initialised and clears it on teardown; natural activation passes its own
// policy per scan. Policies compose: an entry's keywords are suppressed when
// any policy suppresses them, so one never overwrites another. With no policy
// registered, keyword activation behaves exactly as upstream. Kept
// free of core imports so the browser scan, the server scan and the extension
// can all import it without mock churn.

let keywordActivationPolicy = null;
let retrievedEntryPolicy = null;

export function setKeywordActivationPolicy(policy) {
    keywordActivationPolicy = typeof policy === 'function' ? policy : null;
}

export function getKeywordActivationPolicy() {
    return keywordActivationPolicy;
}

/**
 * Combines keyword policies into one. Missing policies are skipped.
 * @param {...(((entry: object) => boolean)|null|undefined)} policies
 * @returns {(entry: object) => boolean}
 */
export function composeKeywordActivationPolicies(...policies) {
    const active = policies.filter(policy => typeof policy === 'function');
    return entry => active.some(policy => policy(entry) === true);
}

/**
 * @param {object} entry
 * @param {((entry: object) => boolean)|null} [scanPolicy] Policy for the current scan only.
 * @returns {boolean}
 */
export function isKeywordActivationSuppressed(entry, scanPolicy = null) {
    return composeKeywordActivationPolicies(keywordActivationPolicy, scanPolicy)(entry);
}

/**
 * Pawthfinder reports which entries its retrieval already brings into this reply, so natural
 * activation spends its slots on something else instead of repeating them.
 * @param {((entry: object) => boolean)|null} policy
 */
export function setRetrievedEntryPolicy(policy) {
    retrievedEntryPolicy = typeof policy === 'function' ? policy : null;
}

/**
 * @param {object} entry
 * @returns {boolean} Whether another retrieval already brings this entry into the reply.
 */
export function isEntryRetrievedElsewhere(entry) {
    return typeof retrievedEntryPolicy === 'function' && retrievedEntryPolicy(entry) === true;
}

// Neconyan: a lorebook scan used to ask the server for the size of the whole
// accepted text again after every entry. While an upper limit on that size stays
// under the budget the entry fits for certain and needs no count. Once the limit
// reaches the budget the text is counted exactly, as before.
//
// Two limits are known to hold, depending on the tokeniser that does the count:
// - 'bytes': a token covers at least one byte of the normalised text, so the text
//   never has more tokens than bytes. Nothing is known about how added text
//   changes earlier tokens, so an exact count is not used as a new start.
// - 'pieces': the text is also cut into pieces (words, numbers, runs of symbols
//   or spaces) before any token is made, and tokens never cross a piece. After a
//   line break, added text can only change the piece at the very end, which lies
//   inside the closing run without letters or digits. The new total is therefore
//   at most the last exact count, plus the bytes of that run, plus the bytes
//   added. Special tokens hold no spaces, so none can form across a line break.
// Any other tokeniser is asked every time.
// Kept apart from the scan so its tests can import it on its own.

// The fixed wrapper a count adds around the text: its role and message markers.
const WRAPPER_ALLOWANCE = 64;
const PIECE_TOKENISERS = new Set(['claude', 'llama3', 'o1', 'gpt-4o', 'gpt-4', 'gpt-4-32k', 'gpt-3.5-turbo', 'gpt-3.5-turbo-0301']);
const BYTE_TOKENISERS = new Set(['llama', 'mistral', 'yi', 'gemma', 'jamba']);
const encoder = new TextEncoder();

/**
 * Tells which limit holds for the tokeniser that counts a chat model's text.
 * @param {string} model Model name sent with a count
 * @returns {'pieces'|'bytes'|''} An empty string when no limit is known
 */
export function getTokenBoundKind(model) {
    const name = String(model ?? '');
    // These change meaning in the address of a count, so the server may read another name.
    if (!name || /[&#+%]/.test(name)) return '';
    const tokeniser = getTokenizerModel(name);
    if (PIECE_TOKENISERS.has(tokeniser)) return 'pieces';
    return BYTE_TOKENISERS.has(tokeniser) ? 'bytes' : '';
}

// Some tokenisers normalise the text first, which can make it longer.
function byteLimit(text) {
    return Math.max(...[text, text.normalize('NFC'), text.normalize('NFKC')].map(form => encoder.encode(form).length));
}

function getClosingRun(text) {
    let start = text.length;
    while (start > 0) {
        const isPair = /[\uDC00-\uDFFF]/.test(text[start - 1]) && /[\uD800-\uDBFF]/.test(text[start - 2] ?? '');
        const next = start - (isPair ? 2 : 1);
        if (/[\p{L}\p{N}]/u.test(text.slice(next, start))) break;
        start = next;
    }
    return text.slice(start);
}

/**
 * Checks growing text against a token budget with as few exact counts as possible.
 * @param {object} options
 * @param {(text: string) => Promise<number>} options.countTokens Exact token count of a text.
 * @param {number} options.budget The text must stay under this many tokens.
 * @param {'pieces'|'bytes'|''} [options.boundKind] Limit known for the tokeniser; empty counts every time.
 */
export function createWorldInfoTokenBudget({ countTokens, budget, boundKind = '' }) {
    let content = '';
    let limit = boundKind ? WRAPPER_ALLOWANCE : Infinity;

    return {
        get content() {
            return content;
        },
        /**
         * Adds the text unless that would reach the budget.
         * @param {string} text
         * @param {{ ignoreBudget?: boolean }} [options]
         * @returns {Promise<boolean>} Whether the text was added.
         */
        async add(text, { ignoreBudget = false } = {}) {
            const nextContent = content + text;
            // Pieces are only known to stay apart at a line break.
            const joinsCleanly = boundKind !== 'pieces' || !content || content.endsWith('\n');
            let nextLimit = joinsCleanly ? limit + byteLimit(text) : Infinity;

            if (!ignoreBudget && !(nextLimit < budget)) {
                const tokens = await countTokens(nextContent);
                if (tokens >= budget) return false;
                if (boundKind === 'pieces') {
                    nextLimit = tokens + byteLimit(getClosingRun(nextContent)) + WRAPPER_ALLOWANCE;
                }
            }

            content = nextContent;
            limit = nextLimit;
            return true;
        },
    };
}
