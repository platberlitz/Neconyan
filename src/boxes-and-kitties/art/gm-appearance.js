// Outfit-first GM appearance projection for Boxes & Kitties.
//
// Always elects one outfit family BEFORE resolving any expression slot, and
// performs single-pass expression fallback strictly inside the elected family
// so clothing never swaps mid-scene or mid-battle.

import {
    GM_COMBAT_EXPRESSIONS,
    GM_EXPRESSION_FALLBACK_ORDER,
    GM_EXPRESSION_SLOTS,
    GM_NORMAL_EXPRESSIONS,
    HOUSE_GM_BASE_WEARING,
    housePackFor,
    isClassicAliasOutfit,
    isHouseGmIdentity,
    normaliseGmExpression,
    wardrobeEntryFor,
} from '../content/gm-packs.js';
import {
    ART_MANIFEST,
    genreChapterIdFor,
    lookupGmBaseAssets,
    lookupGmOutfitAssets,
    versionedAssetUrl,
} from './manifest.js';

const CORE_FOUR_EXPRESSIONS = Object.freeze(['neutral', 'pleased', 'worried', 'grim']);
const DIRECT_GM_SLOT_PATTERN = /^gm:([a-z][a-z-]{0,23})$/;

function normaliseFocus(focus, fallback = { x: 50, y: 20 }) {
    const rawX = Number(focus?.x);
    const rawY = Number(focus?.y);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return { ...fallback, framing: 'standing' };
    const isFraction = rawX >= 0 && rawX <= 1 && rawY >= 0 && rawY <= 1;
    const x = Math.max(0, Math.min(100, Math.round(isFraction ? rawX * 100 : rawX)));
    const y = Math.max(0, Math.min(100, Math.round(isFraction ? rawY * 100 : rawY)));
    return { x, y, framing: 'standing' };
}

function buildFamilySlots(rawUrls, { rawAssetIds = null, rawFocus = null, artVersion = ART_MANIFEST.artVersion } = {}) {
    const slots = {};
    const slotAssetIds = {};
    const slotFocus = {};
    const substitutions = {};

    for (const slot of GM_EXPRESSION_SLOTS) {
        if (rawUrls[slot]) {
            slots[slot] = rawUrls[slot];
            if (rawAssetIds?.[slot]) slotAssetIds[slot] = rawAssetIds[slot];
            if (rawFocus?.[slot]) slotFocus[slot] = rawFocus[slot];
            continue;
        }
        const order = GM_EXPRESSION_FALLBACK_ORDER[slot] ?? ['neutral'];
        for (const candidate of order) {
            if (rawUrls[candidate]) {
                slots[slot] = rawUrls[candidate];
                if (rawAssetIds?.[candidate]) slotAssetIds[slot] = rawAssetIds[candidate];
                if (rawFocus?.[candidate]) slotFocus[slot] = rawFocus[candidate];
                substitutions[slot] = candidate;
                break;
            }
        }
    }

    const normalSprites = {};
    for (const expr of GM_NORMAL_EXPRESSIONS) {
        if (slots[expr]) normalSprites[expr] = slots[expr];
    }

    const readyId = slotAssetIds['combat-ready'] || null;
    const struckId = slotAssetIds['combat-struck'] || null;
    const combatSprites = {
        ready: slots['combat-ready'] || null,
        struck: slots['combat-struck'] || null,
        readyVersioned: readyId ? versionedAssetUrl(readyId, null, artVersion) : (slots['combat-ready'] || null),
        struckVersioned: struckId ? versionedAssetUrl(struckId, null, artVersion) : (slots['combat-struck'] || null),
        readyAssetId: readyId,
        struckAssetId: struckId,
        readyFocus: slotFocus['combat-ready'] ? normaliseFocus(slotFocus['combat-ready']) : { x: 50, y: 20, framing: 'standing' },
        struckFocus: slotFocus['combat-struck'] ? normaliseFocus(slotFocus['combat-struck']) : { x: 50, y: 20, framing: 'standing' },
    };

    return { slots, normalSprites, combatSprites, substitutions };
}

function manifestEntries(assetsManifest) {
    if (Array.isArray(assetsManifest)) return assetsManifest;
    if (assetsManifest && Array.isArray(assetsManifest.assets)) return assetsManifest.assets;
    // Campaign manifests (bk-assets/1) store entries in an `items` map keyed by id.
    if (assetsManifest?.items && typeof assetsManifest.items === 'object') {
        return Object.entries(assetsManifest.items).map(([id, entry]) => ({ id, ...entry }));
    }
    return [];
}

export function listSavedGmOutfits({ assetsManifest = [], gmIdentity = null, genreKey = null, campaignId = null } = {}) {
    const entries = manifestEntries(assetsManifest);
    if (!entries.length) return [];
    const wantGm = gmIdentity ? String(gmIdentity).trim().toLowerCase() : null;
    const wantGenre = genreKey ? String(genreKey).trim().toLowerCase() : null;
    const groups = new Map();

    for (const entry of entries) {
        if (!entry || entry.deleted || !entry.id) continue;
        const meta = entry.outfitGroup;
        if (!meta || typeof meta !== 'object') continue;
        const groupId = String(meta.groupId || '').trim();
        const entryGm = String(meta.gmId || '').trim().toLowerCase();
        const entryGenre = String(meta.genre || '').trim().toLowerCase();
        const expr = normaliseGmExpression(meta.expression || 'neutral');
        if (!groupId || !entryGm || !entryGenre) continue;
        if (wantGm && entryGm !== wantGm) continue;
        if (wantGenre && entryGenre !== wantGenre) continue;

        let bucket = groups.get(groupId);
        if (!bucket) {
            bucket = {
                groupId,
                gmId: entryGm,
                genre: entryGenre,
                wearing: typeof meta.wearing === 'string' && meta.wearing.trim() ? meta.wearing.trim() : null,
                label: typeof meta.label === 'string' && meta.label.trim() ? meta.label.trim() : null,
                revision: Number.isFinite(Number(meta.revision)) ? Number(meta.revision) : 1,
                createdAt: String(meta.createdAt || entry.createdAt || ''),
                rawUrls: {},
                assetIds: {},
            };
            groups.set(groupId, bucket);
        }
        const url = campaignId
            ? `api/boxes-and-kitties/campaigns/${encodeURIComponent(campaignId)}/assets/${encodeURIComponent(entry.id)}`
            : `assets/${encodeURIComponent(entry.id)}`;
        bucket.rawUrls[expr] = url;
        bucket.assetIds[expr] = entry.id;
        if (typeof meta.wearing === 'string' && meta.wearing.trim() && !bucket.wearing) {
            bucket.wearing = meta.wearing.trim();
        }
        if (entry.createdAt && (!bucket.createdAt || entry.createdAt > bucket.createdAt)) {
            bucket.createdAt = entry.createdAt;
        }
    }

    const valid = [];
    for (const group of groups.values()) {
        if (!group.rawUrls.neutral) continue;
        valid.push({
            groupId: group.groupId,
            gmId: group.gmId,
            genre: group.genre,
            wearing: group.wearing,
            label: group.label,
            revision: group.revision,
            createdAt: group.createdAt,
            neutral: group.rawUrls.neutral,
            rawUrls: group.rawUrls,
            assetIds: group.assetIds,
            count: Object.keys(group.rawUrls).length,
        });
    }
    valid.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.groupId.localeCompare(a.groupId));
    return valid;
}

export function hasManualGmAssignments(stateAssets = null, assetsManifest = []) {
    if (!stateAssets || typeof stateAssets !== 'object') return false;
    const groupedAssetIds = new Set();
    for (const entry of manifestEntries(assetsManifest)) {
        if (entry && !entry.deleted && entry.outfitGroup?.groupId && entry.id) {
            groupedAssetIds.add(entry.id);
        }
    }
    for (const [slot, binding] of Object.entries(stateAssets)) {
        if (!DIRECT_GM_SLOT_PATTERN.test(slot)) continue;
        if (!binding) continue;
        const assetId = typeof binding === 'string' ? binding : (binding.assetId || binding.url);
        if (!assetId) continue;
        if (!groupedAssetIds.has(assetId)) return true;
    }
    return false;
}

function buildBaseFamily({ gm, houseId, installedChapters, useArtPacks, manifest }) {
    const artVersion = manifest?.artVersion || ART_MANIFEST.artVersion;
    if (houseId) {
        const gmInstalled = Boolean(useArtPacks && installedChapters instanceof Set && installedChapters.has('gm'));
        if (gmInstalled) {
            const packAssets = lookupGmBaseAssets(houseId, manifest);
            if (packAssets?.neutral) {
                const rawUrls = {};
                const rawAssetIds = {};
                const rawFocus = {};
                for (const [expr, asset] of Object.entries(packAssets)) {
                    rawUrls[expr] = `api/boxes-and-kitties/art/asset/${asset.id}`;
                    rawAssetIds[expr] = asset.id;
                    if (asset.focus) rawFocus[expr] = asset.focus;
                }
                const built = buildFamilySlots(rawUrls, { rawAssetIds, rawFocus, artVersion });
                return {
                    source: 'pack-base',
                    familyKey: `base-pack:${houseId}`,
                    revision: `pack:${artVersion}`,
                    ...built,
                };
            }
        }

        if (houseId === 'mecha-kris') {
            const bundled = housePackFor('mecha-kris');
            const rawUrls = { ...(bundled?.sprites ?? {}) };
            for (const expr of GM_COMBAT_EXPRESSIONS) {
                rawUrls[expr] ??= `api/boxes-and-kitties/art/asset/gm-mecha-kris-${expr}`;
            }
            if (!rawUrls.neutral && gm?.sprites?.neutral) {
                rawUrls.neutral = gm.sprites.neutral;
            }
            const built = buildFamilySlots(rawUrls, { artVersion });
            return {
                source: 'core-base',
                familyKey: 'base-home:mecha-kris',
                revision: 'home:mecha-kris',
                ...built,
            };
        }

        // Beau and Bella bundled 4-face core sprites.
        const rawUrls = {};
        for (const expr of CORE_FOUR_EXPRESSIONS) {
            rawUrls[expr] = `img/boxes-and-kitties/core/gm-${houseId}-${expr}.webp`;
        }
        const built = buildFamilySlots(rawUrls, { artVersion });
        return {
            source: 'core-base',
            familyKey: `base-core:${houseId}`,
            revision: `core:${houseId}`,
            ...built,
        };
    }

    // Custom GM base sprites/portrait.
    const rawUrls = {};
    if (gm?.sprites && typeof gm.sprites === 'object') {
        for (const [expr, url] of Object.entries(gm.sprites)) {
            if (typeof url === 'string' && url.trim()) {
                rawUrls[normaliseGmExpression(expr)] = url.trim();
            }
        }
    }
    if (!rawUrls.neutral && typeof gm?.portrait === 'string' && gm.portrait.trim()) {
        rawUrls.neutral = gm.portrait.trim();
    }
    const built = buildFamilySlots(rawUrls, { artVersion });
    return {
        source: 'custom-base',
        familyKey: `base-custom:${gm?.id || 'custom'}`,
        revision: `custom:${gm?.packHash || gm?.id || 'base'}`,
        ...built,
    };
}

export function resolveGmAppearance({
    gm = null,
    genreKey = null,
    table = null,
    assets = null,
    assetsManifest = [],
    campaignId = null,
    installedChapters = new Set(),
    useArtPacks = true,
    manifest = ART_MANIFEST,
} = {}) {
    const cleanGenre = typeof genreKey === 'string' && genreKey.trim() ? genreKey.trim().toLowerCase() : null;
    const isHouse = isHouseGmIdentity(gm);
    const houseId = isHouse ? String(gm.id).trim().toLowerCase() : null;
    const gmIdentity = houseId || (typeof gm?.id === 'string' && gm.id.trim() ? gm.id.trim().toLowerCase() : 'custom');
    const matchEnabled = table?.matchGmOutfitToGenre !== false;
    const effectiveUseArtPacks = useArtPacks !== false && table?.useArtPacks !== false;
    const choice = table?.gmOutfitChoice && typeof table.gmOutfitChoice === 'object' ? table.gmOutfitChoice : null;
    const artVersion = manifest?.artVersion || ART_MANIFEST.artVersion;

    const genreChapter = cleanGenre ? genreChapterIdFor(cleanGenre, manifest) : null;
    const chapterInstalled = Boolean(genreChapter && installedChapters instanceof Set && installedChapters.has(genreChapter));
    const classicAlias = Boolean(houseId && cleanGenre && isClassicAliasOutfit(houseId, cleanGenre));
    const savedOutfits = cleanGenre
        ? listSavedGmOutfits({ assetsManifest, gmIdentity, genreKey: cleanGenre, campaignId })
        : [];
    const hasManualGm = hasManualGmAssignments(assets, assetsManifest);
    // Whether this genre has a downloadable house outfit at all, independent of the source shown now.
    const packOutfit = houseId && genreChapter && !classicAlias && effectiveUseArtPacks && lookupGmOutfitAssets(houseId, cleanGenre, manifest)?.neutral
        ? (chapterInstalled ? 'ready' : 'download')
        : '';

    // 1. Campaign-local saved outfit (explicitly selected, or latest valid saved outfit for custom GM when matching is on).
    const selectedSaved = (() => {
        if (!matchEnabled) return null;
        if (choice?.source === 'saved' && choice.groupId) {
            return savedOutfits.find(item => item.groupId === choice.groupId) ?? null;
        }
        if (!choice && !houseId && !hasManualGm && savedOutfits.length > 0) {
            return savedOutfits[0];
        }
        return null;
    })();

    if (selectedSaved) {
        const built = buildFamilySlots(selectedSaved.rawUrls, { artVersion });
        const fallbackWardrobe = houseId ? wardrobeEntryFor(houseId, cleanGenre) : null;
        const wearing = selectedSaved.wearing || fallbackWardrobe?.wearing || null;
        const revision = `saved:${selectedSaved.groupId}:${selectedSaved.count}`;
        return {
            gmIdentity,
            packOutfit,
            isHouseGm: isHouse,
            genreKey: cleanGenre,
            familyKey: `saved:${selectedSaved.groupId}`,
            appearanceKey: `saved:${gmIdentity}:${cleanGenre || 'any'}:${selectedSaved.groupId}`,
            revision,
            source: 'saved',
            status: 'saved-outfit',
            chapter: genreChapter,
            chapterInstalled,
            needsChapterDownload: false,
            matchEnabled,
            useArtPacks: effectiveUseArtPacks,
            groupId: selectedSaved.groupId,
            overrideManualGm: true,
            hasManualGm,
            savedOutfitsCount: savedOutfits.length,
            confirmed: Boolean(wearing),
            wearing,
            neutral: built.slots.neutral || null,
            ...built,
        };
    }

    // 2. Manual mode: existing ungrouped gm:* assignments stay ahead of automatic matching unless managed choice selected.
    const stayManual = choice?.source === 'manual'
        || (hasManualGm && (!choice || !matchEnabled));
    if (stayManual) {
        const base = buildBaseFamily({ gm, houseId, installedChapters, useArtPacks: effectiveUseArtPacks, manifest });
        return {
            gmIdentity,
            packOutfit,
            isHouseGm: isHouse,
            genreKey: cleanGenre,
            familyKey: `manual:${gmIdentity}`,
            appearanceKey: `manual:${gmIdentity}:${base.revision}`,
            revision: `manual:${base.revision}`,
            source: 'manual',
            status: 'manual',
            chapter: genreChapter,
            chapterInstalled,
            needsChapterDownload: false,
            matchEnabled,
            useArtPacks: effectiveUseArtPacks,
            groupId: null,
            overrideManualGm: false,
            hasManualGm,
            savedOutfitsCount: savedOutfits.length,
            confirmed: false,
            wearing: null,
            neutral: base.slots.neutral || null,
            slots: base.slots,
            normalSprites: base.normalSprites,
            combatSprites: base.combatSprites,
            substitutions: base.substitutions,
        };
    }

    // 3. Installed genre chapter outfit for House GMs (no dependency on the `gm` chapter!).
    if (houseId && matchEnabled && !classicAlias && effectiveUseArtPacks && chapterInstalled && choice?.source !== 'base') {
        const packAssets = lookupGmOutfitAssets(houseId, cleanGenre, manifest);
        if (packAssets?.neutral) {
            const rawUrls = {};
            const rawAssetIds = {};
            const rawFocus = {};
            for (const [expr, asset] of Object.entries(packAssets)) {
                rawUrls[expr] = `api/boxes-and-kitties/art/asset/${asset.id}`;
                rawAssetIds[expr] = asset.id;
                if (asset.focus) rawFocus[expr] = asset.focus;
            }
            const built = buildFamilySlots(rawUrls, { rawAssetIds, rawFocus, artVersion });
            const wardrobe = wardrobeEntryFor(houseId, cleanGenre);
            const revision = `genre:${artVersion}:${houseId}:${cleanGenre}`;
            return {
                gmIdentity,
                packOutfit,
                isHouseGm: true,
                genreKey: cleanGenre,
                familyKey: `pack:${houseId}:${cleanGenre}`,
                appearanceKey: `pack:${houseId}:${cleanGenre}:${artVersion}`,
                revision,
                source: 'pack-genre',
                status: 'genre-outfit',
                chapter: genreChapter,
                chapterInstalled: true,
                needsChapterDownload: false,
                matchEnabled: true,
                useArtPacks: true,
                groupId: null,
                overrideManualGm: true,
                hasManualGm,
                savedOutfitsCount: savedOutfits.length,
                confirmed: true,
                wearing: wardrobe?.wearing ?? null,
                neutral: built.slots.neutral || null,
                ...built,
            };
        }
    }

    // 4. Base family (classic House dress, classic alias, uninstalled genre fallback, or custom GM base).
    const base = buildBaseFamily({ gm, houseId, installedChapters, useArtPacks: effectiveUseArtPacks, manifest });
    let status = 'custom-base';
    let confirmed = false;
    let wearing = null;
    let needsChapterDownload = false;

    if (houseId) {
        if (classicAlias && matchEnabled) {
            status = 'classic-alias';
            confirmed = true;
            wearing = HOUSE_GM_BASE_WEARING[houseId] ?? null;
        } else if (!matchEnabled || choice?.source === 'base') {
            status = 'classic-off';
            confirmed = true;
            wearing = HOUSE_GM_BASE_WEARING[houseId] ?? null;
        } else if (!effectiveUseArtPacks) {
            status = 'packs-off';
            confirmed = false;
            wearing = null;
            needsChapterDownload = false;
        } else if (genreChapter && !chapterInstalled) {
            status = 'needs-chapter';
            confirmed = false;
            wearing = null;
            needsChapterDownload = true;
        } else {
            status = 'classic-fallback';
            confirmed = false;
            wearing = null;
        }
    } else {
        status = matchEnabled ? 'custom-base' : 'custom-off';
        confirmed = false;
        wearing = null;
    }

    return {
        gmIdentity,
        packOutfit,
        isHouseGm: isHouse,
        genreKey: cleanGenre,
        familyKey: base.familyKey,
        appearanceKey: `${base.familyKey}:${status}:${base.revision}`,
        revision: `${base.revision}:${status}`,
        source: base.source,
        status,
        chapter: genreChapter,
        chapterInstalled,
        needsChapterDownload,
        matchEnabled,
        useArtPacks: effectiveUseArtPacks,
        groupId: null,
        overrideManualGm: Boolean(choice?.source === 'base'),
        hasManualGm,
        savedOutfitsCount: savedOutfits.length,
        confirmed,
        wearing,
        neutral: base.slots.neutral || null,
        slots: base.slots,
        normalSprites: base.normalSprites,
        combatSprites: base.combatSprites,
        substitutions: base.substitutions,
    };
}

export function buildWardrobeSnapshot(appearance) {
    if (!appearance || typeof appearance !== 'object') return null;
    return Object.freeze({
        gmIdentity: appearance.gmIdentity ?? null,
        genreKey: appearance.genreKey ?? null,
        appearanceKey: appearance.appearanceKey ?? null,
        revision: appearance.revision ?? null,
        status: appearance.status ?? null,
        wearing: appearance.confirmed && appearance.wearing ? appearance.wearing : null,
        confirmed: Boolean(appearance.confirmed && appearance.wearing),
    });
}

export function houseGmGenrePreviews(gmId, { installedChapters = new Set(), useArtPacks = true, manifest = ART_MANIFEST } = {}) {
    if (!useArtPacks || !(installedChapters instanceof Set)) return {};
    const cleanId = String(gmId || '').trim().toLowerCase();
    const out = {};
    for (const chapter of installedChapters) {
        if (!String(chapter).startsWith('genre-')) continue;
        const genre = String(chapter).slice('genre-'.length);
        const pack = lookupGmOutfitAssets(cleanId, genre, manifest);
        if (pack?.neutral) {
            out[genre] = {
                url: `api/boxes-and-kitties/art/asset/${pack.neutral.id}`,
                chapter: String(chapter),
            };
        }
    }
    return out;
}
