// Pinned Boxes & Kitties Art Pack manifest loader and typed lookup indices.
// Kept dependency-free of packs.js and match.js so both modules share one source of truth.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ART_MANIFEST_SHA256 = '4eed6e8b459c221efda435c674cc967aa1d168496fa105dc7b7faaf5b10b6e83';
export const ART_MANIFEST_PATH = fileURLToPath(new URL('./manifest-v1.json', import.meta.url));

const rawManifestBytes = fs.readFileSync(ART_MANIFEST_PATH);
export const ART_MANIFEST_ACTUAL_SHA256 = crypto.createHash('sha256').update(rawManifestBytes).digest('hex');

function parseManifest(bytes) {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (!parsed || parsed.schema !== 'bk.art-manifest/1' || !Array.isArray(parsed.chapters) || !Array.isArray(parsed.assets)) {
        throw new Error('Boxes & Kitties art manifest is invalid.');
    }
    return Object.freeze(parsed);
}

export const ART_MANIFEST = parseManifest(rawManifestBytes);
export const CHAPTER_MAP = new Map(ART_MANIFEST.chapters.map(chapter => [chapter.id, chapter]));
export const ASSET_MAP = new Map(ART_MANIFEST.assets.map(asset => [asset.id, asset]));
export const GENRE_CORE_BG = new Map(
    ART_MANIFEST.assets
        .filter(asset => asset.kind === 'background' && asset.genre && asset.coreFile)
        .map(asset => [asset.genre, asset.coreFile]),
);

export const SCENARIO_COVER_IDS = Object.freeze({
    'the-lantern-below': 'cover-lantern-below',
    'crown-of-thistles': 'cover-crown-of-thistles',
    'the-ninth-bell': 'cover-ninth-bell',
    'neon-wake': 'cover-neon-wake',
    'last-train-to-perdition': 'cover-last-train',
    'the-glass-vault': 'cover-glass-vault',
    'salt-and-thunder': 'cover-salt-and-thunder',
    'ashfall-road': 'cover-ashfall-road',
    'murder-at-wren-cottage': 'cover-wren-cottage',
    'the-quiet-between-stars': 'cover-quiet-between-stars',
    'blackwater-manor': 'cover-blackwater-manor',
    'the-jade-stair': 'cover-jade-stair',
    'kneading-you': 'cover-kneading-you',
    'twelve-for-supper': 'cover-twelve-for-supper',
    'the-pale-blue-envelope': 'cover-the-pale-blue-envelope',
    'noon-at-midnight': 'cover-noon-at-midnight',
    'doors-at-six': 'cover-doors-at-six',
    'the-parcel-for-nobody': 'cover-the-parcel-for-nobody',
});

export const ENDING_PLATE_IDS = Object.freeze({
    triumph: 'ending-triumph',
    victory: 'ending-victory',
    pyrrhic: 'ending-pyrrhic',
    defeat: 'ending-defeat',
    broken: 'ending-broken',
    death: 'ending-death',
    forfeit: 'ending-forfeit',
});

function isApprovedOutfitAsset(asset) {
    if (!asset || typeof asset !== 'object') return false;
    if (asset.subkind !== 'genre-outfit') return false;
    if (asset.kind !== 'gm-sprite' && asset.kind !== 'gm-combat-pose') return false;
    if (!asset.gmId || !asset.genre || !asset.expression) return false;
    if (asset.provenance && asset.provenance.status && asset.provenance.status !== 'approved') return false;
    return true;
}

function buildOutfitIndex(assets) {
    const byFamily = new Map();
    for (const asset of assets ?? []) {
        if (!isApprovedOutfitAsset(asset)) continue;
        const key = `${asset.gmId}::${asset.genre}`;
        let bucket = byFamily.get(key);
        if (!bucket) {
            bucket = {};
            byFamily.set(key, bucket);
        }
        bucket[asset.expression] = asset;
    }
    const frozen = new Map();
    for (const [key, bucket] of byFamily.entries()) {
        frozen.set(key, Object.freeze(bucket));
    }
    return frozen;
}

function buildBaseGmIndex(assets) {
    const byGm = new Map();
    for (const asset of assets ?? []) {
        if (!asset || typeof asset !== 'object') continue;
        if (asset.subkind === 'genre-outfit') continue;
        if (asset.kind !== 'gm-sprite' && asset.kind !== 'gm-combat-pose') continue;
        if (asset.chapter !== 'gm') continue;
        let gmId = asset.gmId || null;
        let expression = asset.expression || null;
        if (!gmId || !expression) {
            const match = /^gm-(beau|bella|mecha-kris)-([a-z-]+)$/.exec(String(asset.id || ''));
            if (!match) continue;
            gmId = match[1];
            expression = match[2];
        }
        let bucket = byGm.get(gmId);
        if (!bucket) {
            bucket = {};
            byGm.set(gmId, bucket);
        }
        bucket[expression] = asset;
    }
    const frozen = new Map();
    for (const [key, bucket] of byGm.entries()) {
        frozen.set(key, Object.freeze(bucket));
    }
    return frozen;
}

export const GM_OUTFIT_INDEX = buildOutfitIndex(ART_MANIFEST.assets);
export const GM_BASE_INDEX = buildBaseGmIndex(ART_MANIFEST.assets);

export function lookupGmOutfitAssets(gmId, genreKey, manifest = ART_MANIFEST) {
    const cleanGm = String(gmId || '').trim().toLowerCase();
    const cleanGenre = String(genreKey || '').trim().toLowerCase();
    if (!cleanGm || !cleanGenre) return null;
    if (!manifest || manifest === ART_MANIFEST) {
        return GM_OUTFIT_INDEX.get(`${cleanGm}::${cleanGenre}`) ?? null;
    }
    const customIndex = buildOutfitIndex(manifest.assets);
    return customIndex.get(`${cleanGm}::${cleanGenre}`) ?? null;
}

export function lookupGmBaseAssets(gmId, manifest = ART_MANIFEST) {
    const cleanGm = String(gmId || '').trim().toLowerCase();
    if (!cleanGm) return null;
    if (!manifest || manifest === ART_MANIFEST) {
        return GM_BASE_INDEX.get(cleanGm) ?? null;
    }
    const customIndex = buildBaseGmIndex(manifest.assets);
    return customIndex.get(cleanGm) ?? null;
}

export function genreChapterIdFor(genreKey, manifest = ART_MANIFEST) {
    const clean = String(genreKey || '').trim().toLowerCase();
    if (!clean) return null;
    const chapterId = `genre-${clean}`;
    if (!manifest || manifest === ART_MANIFEST) {
        return CHAPTER_MAP.has(chapterId) ? chapterId : null;
    }
    return (manifest.chapters ?? []).some(ch => ch?.id === chapterId) ? chapterId : null;
}

/** A bundled story's cover, once the pack that holds it is installed. */
export function scenarioCoverId(scenarioId, installedChapters) {
    const coverId = scenarioId && Object.hasOwn(SCENARIO_COVER_IDS, scenarioId) ? SCENARIO_COVER_IDS[scenarioId] : null;
    return coverId && installedChapters.has(ASSET_MAP.get(coverId)?.chapter) ? coverId : null;
}

/** The address of a picture's own upright drawing, or null when it has only the wide one. */
export function uprightUrlFor(assetId) {
    const upright = ASSET_MAP.get(assetId)?.renditions?.some(item => item.variant === 'phone-portrait' && item.file);
    return upright ? versionedAssetUrl(assetId, 'phone-portrait') : null;
}

export function versionedAssetUrl(assetId, variant = null, artVersion = ART_MANIFEST.artVersion) {
    const params = new URLSearchParams();
    if (variant) params.set('variant', variant);
    params.set('v', artVersion || ART_MANIFEST.artVersion);
    return `/api/boxes-and-kitties/art/asset/${assetId}?${params.toString()}`;
}
