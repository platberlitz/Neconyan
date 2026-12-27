/**
 * Finds the public model behind a name that a proxy has dressed up, such as `proxy/gemini-3.5-flash` or `gpt-6-sol-myproxy`.
 *
 * A wrong price is worse than none, so a leftover word that tells models apart elsewhere in the list (`mini`, `pro`, a version
 * number) means the model isn't listed, and no price is given.
 */

// Words that name a mode, a release stage or a billing plan rather than another model.
const HARMLESS = new Set([
    'preview', 'latest', 'exp', 'experimental', 'beta', 'stable', 'free', 'paid', 'tee', 'batch', 'online', 'nitro', 'thinking',
    'nothinking', 'reasoning', 'think', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
]);

const words = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Dates, build numbers and context sizes. Shorter numbers are versions, which do change the model. */
const isStamp = word => /^\d{4,}$/.test(word) || /^\d+[km]$/.test(word);
const isHarmless = word => HARMLESS.has(word) || isStamp(word);

function trimmed(name) {
    const kept = [...name];
    while (kept.length > 1 && isHarmless(kept.at(-1))) kept.pop();
    return kept;
}

/**
 * @param {Record<string, { input: number, output: number }>} prices Public prices by model ID, written `vendor/model`
 * @returns {(name: string) => ({ input: number, output: number, as: string } | null)}
 */
export function createModelMatcher(prices) {
    const listed = new Map();
    const shortened = new Map();
    const telling = new Set();
    for (const [id, price] of Object.entries(prices)) {
        // `~vendor/model-latest` follows whichever model is newest, and `model:batch` is another way to pay for one listed already.
        if (id.startsWith('~') || id.includes(':') || !(price.input > 0 || price.output > 0)) continue;
        const name = words(id.slice(id.lastIndexOf('/') + 1));
        if (!name.length) continue;
        const entry = { input: price.input, output: price.output, as: id };
        if (!listed.has(name.join(' '))) listed.set(name.join(' '), entry);
        const short = trimmed(name).join(' ');
        if (!shortened.has(short)) shortened.set(short, entry);
        for (const word of name) if (!isHarmless(word)) telling.add(word);
    }
    const known = name => listed.get(name) ?? shortened.get(name);

    function matchPart(name) {
        for (let length = name.length; length > 0; length--) {
            for (let start = 0; start + length <= name.length; start++) {
                const entry = known(name.slice(start, start + length).join(' '));
                if (!entry) continue;
                const rest = [...name.slice(0, start), ...name.slice(start + length)];
                const another = rest.some(word => !isHarmless(word) && (telling.has(word) || /^v?\d/.test(word)));
                return another ? null : { entry, length };
            }
        }
        return null;
    }

    return name => {
        let best = null;
        // Everything between slashes or colons stands on its own: a routing prefix, a vendor, the model, a plan.
        for (const part of String(name ?? '').split(/[/:]/)) {
            const match = matchPart(words(part).slice(0, 24));
            if (match && (!best || match.length > best.length)) best = match;
        }
        return best?.entry ?? null;
    };
}
