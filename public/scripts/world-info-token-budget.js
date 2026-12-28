// Neconyan: a lorebook scan used to ask the server for the size of the whole
// accepted text again after every entry. A token covers at least one byte of
// text, so while the last exact count plus the bytes added since still fits
// the budget, the entry fits too and no count is needed. Once that upper limit
// reaches the budget the text is counted exactly, as before.
// Kept dependency-free so the scan and its tests can import it on its own.

// Covers the message wrapper of a first count and the few tokens at the join
// that can split differently when text is added.
const JOIN_ALLOWANCE = 64;
const encoder = new TextEncoder();

// Some tokenisers normalise the text first, which can make it longer.
function byteLimit(text) {
    return Math.max(...[text, text.normalize('NFC'), text.normalize('NFKC')].map(form => encoder.encode(form).length));
}

/**
 * Checks growing text against a token budget with as few exact counts as possible.
 * @param {object} options
 * @param {(text: string) => Promise<number>} options.countTokens Exact token count of a text.
 * @param {number} options.budget The text must stay under this many tokens.
 * @param {boolean} options.canEstimate False counts every time, for tokenisers whose limits are unknown.
 */
export function createWorldInfoTokenBudget({ countTokens, budget, canEstimate }) {
    let content = '';
    let limit = JOIN_ALLOWANCE;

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
            let nextLimit = canEstimate ? limit + byteLimit(text) : Infinity;

            if (!ignoreBudget && !(nextLimit < budget)) {
                const tokens = await countTokens(nextContent);
                if (tokens >= budget) return false;
                // A long run of spaces or symbols at the end can join up with what follows.
                const openEnd = nextContent.match(/[^\p{L}\p{N}]*$/u)[0];
                nextLimit = tokens + byteLimit(openEnd) + JOIN_ALLOWANCE;
            }

            content = nextContent;
            limit = nextLimit;
            return true;
        },
    };
}
