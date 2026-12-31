// The account's art switches: one reader and strict normaliser for the server,
// so old saves, malformed values and campaign copies cannot opt into spend.

import { readJson } from './files.js';
import { settingsPath } from './paths.js';

export const BK_AUTO_ART_MAX = 4;

export function normaliseAutoArtSettings(input, fallback = null) {
    const base = fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {};
    const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const rawLimit = src.limit !== undefined ? src.limit : base.limit;
    const parsedLimit = Number.isInteger(rawLimit) ? rawLimit : BK_AUTO_ART_MAX;
    const limit = Math.max(1, Math.min(BK_AUTO_ART_MAX, parsedLimit));
    return {
        backgrounds: src.backgrounds !== undefined ? src.backgrounds === true : base.backgrounds === true,
        sprites: src.sprites !== undefined ? src.sprites === true : base.sprites === true,
        limit,
    };
}

export function readAccountArtSettings(root) {
    let values = null;
    try {
        values = readJson(settingsPath(root), 'bk.settings/1', { optional: true })?.values ?? null;
    } catch {
        values = null;
    }
    return {
        useArtPacks: typeof values?.useArtPacks === 'boolean' ? values.useArtPacks : true,
        openingArt: values?.openingArt === true,
        autoArt: normaliseAutoArtSettings(values?.autoArt),
    };
}
