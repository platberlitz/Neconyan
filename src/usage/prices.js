import path from 'node:path';

import { withChatFileLocks } from '../chat-file-lock.js';
import { readJson, writeJson } from '../mewmory/store.js';

const MILLION = 1_000_000;

// Providers whose model lists carry prices. The same field names hold different units.
const PRICE_READERS = new Map([
    ['openrouter', model => [perMillion(model.pricing?.prompt), perMillion(model.pricing?.completion)]],
    ['chutes', model => [model.pricing?.input, model.pricing?.output]],
    ['electronhub', model => [model.pricing?.input, model.pricing?.output]],
    // A model covered by the subscription is not billed per token, so it gets no price.
    ['nanogpt', model => model.subscription?.included === true ? [] : [model.pricing?.prompt, model.pricing?.completion]],
]);

function perMillion(value) {
    const price = dollars(value);
    return price === null ? null : price * MILLION;
}

function dollars(value) {
    if (value === null || value === undefined || value === '') return null;
    const price = Number(value);
    // OpenRouter lists -1 for routers whose price depends on the model they pick.
    return Number.isFinite(price) && price >= 0 ? price : null;
}

const pricesPath = directories => path.join(directories.root, 'usage', 'prices.json');

/**
 * Reads the prices out of a provider's model list, in dollars per million tokens.
 * @param {string} provider Chat completion source
 * @param {unknown} models The provider's model list
 * @returns {Record<string, { input: number, output: number }> | null} Null when the provider lists no prices
 */
export function listedPrices(provider, models) {
    const read = PRICE_READERS.get(provider);
    if (!read || !Array.isArray(models)) return null;
    const prices = Object.create(null);
    for (const model of models) {
        if (typeof model?.id !== 'string' || !model.id) continue;
        const [input, output] = read(model).map(dollars);
        if (typeof input === 'number' && typeof output === 'number') prices[model.id] = { input, output };
    }
    return Object.keys(prices).length ? prices : null;
}

/**
 * Keeps the prices from a model list, replacing that provider's earlier ones. Never throws.
 * @param {{ root?: string } | undefined} directories Account folders
 * @param {string} provider Chat completion source
 * @param {unknown} models The provider's model list
 */
export async function savePrices(directories, provider, models) {
    try {
        const prices = listedPrices(provider, models);
        if (!prices || !directories?.root) return;
        const filename = pricesPath(directories);
        await withChatFileLocks([filename], () => {
            const saved = readPrices(directories);
            if (JSON.stringify(saved[provider]) === JSON.stringify(prices)) return;
            writeJson(filename, { providers: { ...saved, [provider]: prices } });
        });
    } catch (error) {
        console.warn('[Usage] Model prices could not be saved:', error.message);
    }
}

/**
 * @param {{ root: string }} directories Account folders
 * @returns {Record<string, Record<string, { input: number, output: number }>>} Prices by provider, then model
 */
export function readPrices(directories) {
    try {
        const { providers } = readJson(pricesPath(directories), {}) ?? {};
        return providers && typeof providers === 'object' && !Array.isArray(providers) ? providers : {};
    } catch (error) {
        console.warn('[Usage] Model prices could not be read:', error.message);
        return {};
    }
}
