import path from 'node:path';

import { TEXTGEN_TYPES } from '../constants.js';
import { readJson, writeJson } from '../mewmory/store.js';
import { createModelMatcher } from './model-match.js';
import { listedPrices } from './prices.js';

const LIST_URL = 'https://openrouter.ai/api/v1/models';
const DAY = 24 * 60 * 60 * 1000;
const RETRY = 10 * 60 * 1000;
const TIMEOUT = 5000;
const SIZE_LIMIT = 32 * 1024 * 1024;

// These run on someone's own machine, where a token costs nothing to send.
const LOCAL = new Set([
    TEXTGEN_TYPES.OOBA, TEXTGEN_TYPES.VLLM, TEXTGEN_TYPES.APHRODITE, TEXTGEN_TYPES.TABBY, TEXTGEN_TYPES.KOBOLDCPP,
    TEXTGEN_TYPES.LLAMACPP, TEXTGEN_TYPES.OLLAMA, TEXTGEN_TYPES.GENERIC,
]);

const listPath = directories => path.join(directories.root, 'usage', 'reference-prices.json');
const pending = new Map();
const failed = new Map();

function readList(directories) {
    try {
        const saved = readJson(listPath(directories), null);
        const prices = saved?.prices;
        return prices && typeof prices === 'object' && !Array.isArray(prices) ? { at: Number(saved.at) || 0, prices } : null;
    } catch (error) {
        console.warn('[Usage] The public price list could not be read:', error.message);
        return null;
    }
}

async function download(directories, fetchList) {
    const response = await fetchList(LIST_URL, { signal: AbortSignal.timeout(TIMEOUT) });
    if (!response.ok) throw new Error(`the list answered ${response.status}`);
    const text = await response.text();
    if (text.length > SIZE_LIMIT) throw new Error('the list is too large');
    const prices = listedPrices('openrouter', JSON.parse(text)?.data);
    if (!prices) throw new Error('the list has no prices');
    const saved = { at: Date.now(), prices };
    writeJson(listPath(directories), saved);
    return saved;
}

/** One download at a time for each account, and a pause after a failed one. */
function refresh(directories, fetchList) {
    const key = directories.root;
    if (Date.now() - (failed.get(key) ?? -Infinity) < RETRY) return Promise.resolve(null);
    if (!pending.has(key)) {
        pending.set(key, download(directories, fetchList).then(saved => {
            failed.delete(key);
            return saved;
        }, error => {
            failed.set(key, Date.now());
            console.warn('[Usage] The public price list could not be downloaded:', error.message);
            return null;
        }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
}

/**
 * Adds a public API price for every counted model whose own provider lists none. Never throws.
 *
 * The list is OpenRouter's public one. The request carries no key, account or model name, and is made at most once a day,
 * only when a counted model needs it.
 * @param {{ root: string }} directories Account folders
 * @param {{ provider: string, model: string, counted: number, costed: number }[]} rows Saved usage
 * @param {Record<string, Record<string, { input: number, output: number }>>} prices Prices the providers listed themselves
 * @param {typeof fetch} fetchList
 */
export async function withReferencePrices(directories, rows, prices, fetchList = fetch) {
    // A provider with its own list has already said which of its models have a price.
    const missing = rows.filter(row => row.model && row.counted > row.costed && !prices[row.provider] && !LOCAL.has(row.provider));
    if (!missing.length) return prices;
    try {
        let list = readList(directories);
        // An old list still gives an estimate now; the new one is there next time.
        if (!list) list = await refresh(directories, fetchList);
        else if (Date.now() - list.at > DAY) void refresh(directories, fetchList);
        if (!list) return prices;
        const match = createModelMatcher(list.prices);
        const found = {};
        for (const { provider, model } of missing) {
            const price = found[provider]?.[model] ?? match(model);
            if (price) (found[provider] ??= {})[model] = price;
        }
        return { ...prices, ...found };
    } catch (error) {
        console.warn('[Usage] Public prices could not be used:', error.message);
        return prices;
    }
}
