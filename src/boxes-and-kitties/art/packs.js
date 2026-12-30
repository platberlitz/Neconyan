// Downloadable Art Packs for Boxes & Kitties (platberlitz/neconyan-bk-art).
//
// Manifest v1.0.0 is bundled on disk (src/boxes-and-kitties/art/manifest-v1.json).
// Downloaded chapters live in shared DATA_ROOT/_cache/boxes-and-kitties/art-packs/<version>/<chapter>/
// so every account shares one cache and account reset/backup/import never touch it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalNpcName } from '../../../public/scripts/boxes-and-kitties/shared/display-names.js';

import {
    ALLOWED_DOWNLOAD_HOSTS,
    ARCHIVE_MAX_BYTES,
    extractVerifiedZip,
    installVerifiedArchive,
    isAllowedPackHost,
    isSafeEntryName,
    parseTestBaseUrl,
    streamArchiveToFile,
} from '../assets/archive-stream.js';
import { isPackReceiptMatch, scanOtherInstalledVersions } from '../assets/version-guard.js';
import { FEATURE_FOLDER, sharedCacheDir, StoreError } from '../store/paths.js';
import {
    ART_MANIFEST,
    ART_MANIFEST_ACTUAL_SHA256,
    ART_MANIFEST_SHA256,
    ASSET_MAP,
    CHAPTER_MAP,
    ENDING_PLATE_IDS,
    GENRE_CORE_BG,
    GM_BASE_INDEX,
    GM_OUTFIT_INDEX,
    SCENARIO_COVER_IDS,
    genreChapterIdFor,
    lookupGmBaseAssets,
    lookupGmOutfitAssets,
} from './manifest.js';
import {
    buildWardrobeSnapshot,
    houseGmGenrePreviews,
    listSavedGmOutfits,
    resolveGmAppearance,
} from './gm-appearance.js';
import { hasRealActorArt, matchCampaignArt, matchScenarioArt } from './match.js';
import { isBundledGm } from './store.js';

export {
    ART_MANIFEST,
    ART_MANIFEST_ACTUAL_SHA256,
    ART_MANIFEST_SHA256,
    ASSET_MAP,
    CHAPTER_MAP,
    ENDING_PLATE_IDS,
    GENRE_CORE_BG,
    GM_BASE_INDEX,
    GM_OUTFIT_INDEX,
    SCENARIO_COVER_IDS,
    buildWardrobeSnapshot,
    genreChapterIdFor,
    houseGmGenrePreviews,
    listSavedGmOutfits,
    lookupGmBaseAssets,
    lookupGmOutfitAssets,
    resolveGmAppearance,
};

export { ALLOWED_DOWNLOAD_HOSTS, ARCHIVE_MAX_BYTES };

export const CHAPTER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,60}$/;
export const ASSET_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const SAFE_WEBP_NAME = /^[a-z0-9][a-z0-9-]*\.webp$/;
export const DOWNLOAD_TIMEOUT_MS = 60_000;
export const PACK_RECEIPT_FILE = '.pack.json';
export const PACK_RECEIPT_SCHEMA = 'bk.art-pack-receipt/1';

export const CORE_IMG_DIR = fileURLToPath(new URL('../../../public/img/boxes-and-kitties/core/', import.meta.url));
export const HOME_CHAR_IMG_DIR = fileURLToPath(new URL('../../../default/content/home-characters/', import.meta.url));

// One distinct bundled Home face per GM expression, used until the gm pack ships Mecha-Kris art.
const MECHA_KRIS_HOME_FACES = Object.freeze({
    neutral: 'neutral.webp',
    pleased: 'approval.webp',
    smug: 'amusement.webp',
    flustered: 'embarrassment.webp',
    worried: 'nervousness.webp',
    shocked: 'surprise.webp',
    wince: 'disgust.webp',
    grim: 'disapproval.webp',
    laughing: 'joy.webp',
    thinking: 'curiosity.webp',
    proud: 'pride.webp',
    mourning: 'grief.webp',
    'combat-ready': 'anger.webp',
    'combat-struck': 'fear.webp',
});

const CORE_GM_FACE = Object.freeze({
    neutral: 'neutral',
    pleased: 'pleased',
    smug: 'pleased',
    flustered: 'worried',
    worried: 'worried',
    shocked: 'worried',
    wince: 'worried',
    grim: 'grim',
    laughing: 'pleased',
    thinking: 'neutral',
    proud: 'pleased',
    mourning: 'grim',
    'combat-ready': 'pleased',
    'combat-struck': 'worried',
});

const inflightDownloads = new Map();
let testDownloadOverride = null;
let testChapterOverrides = null;
let cachedEnvChaptersPath = null;
let cachedEnvChapters = null;

function envChapterOverrides() {
    if (!parseTestBaseUrl(process.env.NECONYAN_BK_ART_TEST_BASE_URL)) {
        return null;
    }
    const raw = process.env.NECONYAN_BK_ART_TEST_CHAPTERS_JSON;
    if (!raw || typeof raw !== 'string') return null;
    if (cachedEnvChaptersPath === raw && cachedEnvChapters) {
        return cachedEnvChapters;
    }
    try {
        const text = raw.trim().startsWith('{') ? raw : fs.readFileSync(raw, 'utf8');
        const parsed = JSON.parse(text);
        cachedEnvChaptersPath = raw;
        cachedEnvChapters = parsed && typeof parsed === 'object' ? parsed : null;
        return cachedEnvChapters;
    } catch {
        return null;
    }
}

export function chapterSpecFor(chapterId) {
    const base = CHAPTER_MAP.get(chapterId);
    if (!base) return null;
    const override = testChapterOverrides?.[chapterId] ?? envChapterOverrides()?.[chapterId] ?? null;
    if (!override || typeof override !== 'object') return base;
    return {
        ...base,
        ...override,
        id: base.id,
        title: base.title,
    };
}

function genreFromChapterId(chapterId) {
    return chapterId.startsWith('genre-') ? chapterId.slice('genre-'.length) : null;
}

export function isAllowedArtHost(hostname) {
    return isAllowedPackHost(hostname);
}

function resolveDownloadTarget(chapter, options = {}) {
    const override = testDownloadOverride || {};
    const envBase = parseTestBaseUrl(process.env.NECONYAN_BK_ART_TEST_BASE_URL);
    const explicitBase = options.baseUrl ?? override.baseUrl ?? (envBase ? envBase.href : null);
    const allowLocalhost = Boolean(options.allowLocalhost ?? override.allowLocalhost ?? (envBase && !options.baseUrl && !override.baseUrl));

    if (!explicitBase) {
        return {
            url: chapter.url,
            allowLocalhost: false,
            allowedHost: null,
        };
    }

    let targetUrl;
    try {
        const base = explicitBase.endsWith('/') ? explicitBase : `${explicitBase}/`;
        targetUrl = new URL(chapter.archive, base);
    } catch {
        throw new StoreError(400, 'art_bad_url', 'Art pack download URL is invalid.');
    }

    const host = targetUrl.hostname.toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost';
    if (!isAllowedArtHost(host) && !(allowLocalhost && isLoopback)) {
        throw new StoreError(403, 'art_host_disallowed', `Download host "${host}" is not allowed for Boxes & Kitties art packs.`);
    }

    return {
        url: targetUrl.href,
        allowLocalhost: allowLocalhost && isLoopback,
        allowedHost: allowLocalhost && isLoopback ? host : null,
    };
}

export function artPacksRoot(dataRoot = globalThis.DATA_ROOT) {
    return path.join(sharedCacheDir(dataRoot), 'art-packs', ART_MANIFEST.artVersion);
}

export function chapterDir(chapterId, dataRoot = globalThis.DATA_ROOT) {
    if (!CHAPTER_ID_PATTERN.test(String(chapterId || '')) || !CHAPTER_MAP.has(chapterId)) {
        throw new StoreError(404, 'art_pack_not_found', `Art pack "${chapterId}" does not exist.`);
    }
    return path.join(artPacksRoot(dataRoot), chapterId);
}

function readReceipt(dir) {
    try {
        const raw = fs.readFileSync(path.join(dir, PACK_RECEIPT_FILE), 'utf8');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

const chapterAvailabilityCache = new Map();

function availabilityCacheKey(chapterId, dataRoot) {
    return `${path.resolve(String(dataRoot || ''))}::${ART_MANIFEST.artVersion}::${chapterId}`;
}

export function invalidateChapterCache(dataRoot = null, chapterId = null) {
    if (!dataRoot && !chapterId) {
        chapterAvailabilityCache.clear();
        return;
    }
    const resolvedRoot = dataRoot ? `${path.resolve(String(dataRoot))}::${ART_MANIFEST.artVersion}::` : null;
    if (resolvedRoot && chapterId) {
        chapterAvailabilityCache.delete(`${resolvedRoot}${chapterId}`);
        return;
    }
    for (const key of chapterAvailabilityCache.keys()) {
        if (resolvedRoot && !key.startsWith(resolvedRoot)) continue;
        if (chapterId && !key.endsWith(`::${chapterId}`)) continue;
        chapterAvailabilityCache.delete(key);
    }
}

export function isChapterInstalled(chapterId, dataRoot = globalThis.DATA_ROOT) {
    const chapter = chapterSpecFor(chapterId);
    if (!chapter || !dataRoot) return false;
    let dir;
    try {
        dir = chapterDir(chapterId, dataRoot);
    } catch {
        return false;
    }
    const key = availabilityCacheKey(chapterId, dataRoot);
    let dirStat;
    try {
        dirStat = fs.statSync(dir);
        if (!dirStat.isDirectory()) {
            chapterAvailabilityCache.delete(key);
            return false;
        }
    } catch {
        chapterAvailabilityCache.delete(key);
        return false;
    }

    let receiptMtimeMs = null;
    try {
        const receiptStat = fs.statSync(path.join(dir, PACK_RECEIPT_FILE));
        if (receiptStat.isFile()) receiptMtimeMs = receiptStat.mtimeMs;
    } catch {
        receiptMtimeMs = null;
    }

    const cached = chapterAvailabilityCache.get(key);
    if (cached
        && cached.dirMtimeMs === dirStat.mtimeMs
        && cached.receiptMtimeMs === receiptMtimeMs
        && cached.fileCount === chapter.files.length) {
        return true;
    }

    if (receiptMtimeMs !== null) {
        const receipt = readReceipt(dir);
        if (receipt) {
            const match = isPackReceiptMatch(receipt, {
                version: ART_MANIFEST.artVersion,
                sha256: chapter.sha256,
                releaseTag: ART_MANIFEST.releaseTag,
                catalogueRevision: ART_MANIFEST.catalogue?.revision ?? null,
            });
            if (!match.ok) {
                chapterAvailabilityCache.delete(key);
                return false;
            }
        }
    }

    for (const file of chapter.files) {
        const full = path.join(dir, file.file);
        try {
            const stat = fs.statSync(full);
            if (!stat.isFile() || stat.size !== file.bytes) {
                chapterAvailabilityCache.delete(key);
                return false;
            }
        } catch {
            chapterAvailabilityCache.delete(key);
            return false;
        }
    }

    chapterAvailabilityCache.set(key, {
        dirMtimeMs: dirStat.mtimeMs,
        receiptMtimeMs,
        fileCount: chapter.files.length,
    });
    return true;
}

export function installedChaptersSet(dataRoot = globalThis.DATA_ROOT) {
    const installed = new Set();
    if (!dataRoot) return installed;
    const rootDir = artPacksRoot(dataRoot);
    let entries;
    try {
        entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
        return installed;
    }
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.tmp-') || entry.name.startsWith('.')) continue;
        if (!CHAPTER_MAP.has(entry.name)) continue;
        if (isChapterInstalled(entry.name, dataRoot)) {
            installed.add(entry.name);
        }
    }
    return installed;
}

const isStoryChapter = id => String(id).startsWith('story-');

function packSummary(chapter, dataRoot) {
    const effective = chapterSpecFor(chapter.id) || chapter;
    const installed = isChapterInstalled(effective.id, dataRoot);
    const receipt = installed ? readReceipt(chapterDir(effective.id, dataRoot)) : null;
    return {
        id: effective.id,
        title: effective.title,
        genre: genreFromChapterId(effective.id),
        archive: effective.archive,
        bytes: effective.bytes,
        // How many pictures a story holds would hint at moments nobody has reached yet.
        ...(isStoryChapter(effective.id) ? {} : { assetCount: effective.assetCount, fileCount: effective.fileCount }),
        installed,
        installedAt: receipt?.installedAt || null,
        installedBytes: installed ? effective.bytes : 0,
    };
}

export function listOtherInstalledArtVersions(dataRoot = globalThis.DATA_ROOT) {
    if (!dataRoot) return [];
    const parentDir = path.join(sharedCacheDir(dataRoot), 'art-packs');
    return scanOtherInstalledVersions(parentDir, ART_MANIFEST.artVersion, CHAPTER_MAP);
}

export function listArtPacks({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const packs = ART_MANIFEST.chapters.map(chapter => packSummary(chapter, dataRoot));
    const installedCount = packs.filter(pack => pack.installed).length;
    const installedBytes = packs.reduce((sum, pack) => sum + pack.installedBytes, 0);
    const totalBytes = packs.reduce((sum, pack) => sum + pack.bytes, 0);
    const otherInstalledVersions = listOtherInstalledArtVersions(dataRoot);
    return {
        version: ART_MANIFEST.artVersion,
        releaseTag: ART_MANIFEST.releaseTag,
        repository: ART_MANIFEST.repository,
        totalChapters: packs.length,
        installedCount,
        installedBytes,
        totalBytes,
        packs,
        ...(otherInstalledVersions.length ? { otherInstalledVersions } : {}),
    };
}

export function validateZipEntryName(name) {
    return isSafeEntryName(name, SAFE_WEBP_NAME);
}

function artReceipt(chapter) {
    return {
        schema: PACK_RECEIPT_SCHEMA,
        version: ART_MANIFEST.artVersion,
        releaseTag: ART_MANIFEST.releaseTag,
        catalogueRevision: ART_MANIFEST.catalogue?.revision ?? null,
        manifestSha256: ART_MANIFEST_ACTUAL_SHA256,
        chapter: chapter.id,
        installedAt: new Date().toISOString(),
        bytes: chapter.bytes,
        ...(chapter.sha256 ? { sha256: chapter.sha256 } : {}),
        fileCount: chapter.fileCount,
    };
}

export async function extractVerifiedArchive(source, chapter, stageDir) {
    await extractVerifiedZip(source, { files: chapter.files, namePattern: SAFE_WEBP_NAME, codePrefix: 'art', label: 'art pack' }, stageDir);
    await fs.promises.writeFile(path.join(stageDir, PACK_RECEIPT_FILE), JSON.stringify(artReceipt(chapter), null, 2) + '\n', 'utf8');
}

/** Download target and verification spec for one art chapter, shared with Download all. */
export function artPackDownloadSpec(chapterId, options = {}) {
    const chapter = chapterSpecFor(chapterId);
    if (!chapter) return null;
    return {
        chapter,
        target: resolveDownloadTarget(chapter, options),
        fetchImpl: options.fetchImpl ?? testDownloadOverride?.fetchImpl ?? null,
        lookupAddresses: options.lookupAddresses ?? testDownloadOverride?.lookupAddresses ?? null,
        userAgent: `Neconyan-BoxesAndKitties/${ART_MANIFEST.artVersion}`,
    };
}

/** Installs an already downloaded and hash-checked archive file for one art chapter. */
export async function installArtArchive(chapter, archivePath, { dataRoot = globalThis.DATA_ROOT } = {}) {
    await installVerifiedArchive(archivePath, {
        rootDir: artPacksRoot(dataRoot),
        packId: chapter.id,
        files: chapter.files,
        namePattern: SAFE_WEBP_NAME,
        codePrefix: 'art',
        label: 'art pack',
        receipt: artReceipt(chapter),
    });
    invalidateChapterCache(dataRoot, chapter.id);
    return packSummary(chapter, dataRoot);
}

async function runChapterDownload(chapter, options = {}) {
    const dataRoot = options.dataRoot ?? globalThis.DATA_ROOT;
    const spec = artPackDownloadSpec(chapter.id, options);
    const rootDir = artPacksRoot(dataRoot);
    const partPath = path.join(rootDir, `.tmp-${chapter.id}-${crypto.randomUUID()}.part`);
    try {
        await streamArchiveToFile(spec.target, {
            partPath,
            expectedBytes: chapter.bytes,
            expectedSha256: chapter.sha256,
            signal: options.signal,
            fetchImpl: spec.fetchImpl,
            lookupAddresses: spec.lookupAddresses,
            userAgent: spec.userAgent,
            idleTimeoutMs: options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS,
            codePrefix: 'art',
            label: 'art pack',
        });
        await installArtArchive(chapter, partPath, { dataRoot });
    } finally {
        await fs.promises.rm(partPath, { force: true }).catch(() => {});
    }
    return {
        ok: true,
        pack: packSummary(chapter, dataRoot),
    };
}

const downloadKey = (dataRoot, chapterId) => `${path.resolve(String(dataRoot || ''))}::${ART_MANIFEST.artVersion}::${chapterId}`;

export async function downloadChapter(chapterId, options = {}) {
    if (!CHAPTER_ID_PATTERN.test(String(chapterId || '')) || !CHAPTER_MAP.has(chapterId)) {
        throw new StoreError(404, 'art_pack_not_found', `Art pack "${chapterId}" does not exist.`);
    }
    const chapter = chapterSpecFor(chapterId);
    const dataRoot = options.dataRoot ?? globalThis.DATA_ROOT;
    const key = downloadKey(dataRoot, chapter.id);
    const existing = inflightDownloads.get(key);
    if (existing) {
        return existing;
    }
    const task = runChapterDownload(chapter, options).finally(() => {
        if (inflightDownloads.get(key) === task) {
            inflightDownloads.delete(key);
        }
    });
    inflightDownloads.set(key, task);
    return task;
}

export async function removeChapter(chapterId, { dataRoot = globalThis.DATA_ROOT } = {}) {
    const dir = chapterDir(chapterId, dataRoot);
    // A download already under way publishes first, so it can never undo this removal afterwards.
    await inflightDownloads.get(downloadKey(dataRoot, chapterId))?.catch(() => {});
    const existed = fs.existsSync(dir);
    if (existed) {
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
    invalidateChapterCache(dataRoot, chapterId);
    return {
        ok: true,
        chapter: chapterId,
        removed: existed,
    };
}

export function resolveArtDataRoot(accountRoot = null) {
    if (typeof globalThis.DATA_ROOT === 'string' && globalThis.DATA_ROOT) {
        return globalThis.DATA_ROOT;
    }
    if (typeof accountRoot === 'string' && accountRoot) {
        const resolved = path.resolve(accountRoot);
        if (path.basename(resolved) === FEATURE_FOLDER) {
            return path.dirname(path.dirname(resolved));
        }
        return path.dirname(resolved);
    }
    return null;
}

const GM_EXPRESSION_LIST = Object.freeze([
    'neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked',
    'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning',
]);
const EXPRESSION_SUFFIX_SET = new Set(GM_EXPRESSION_LIST);

function stripSlotExpression(slot) {
    if (typeof slot !== 'string') return '';
    const idx = slot.lastIndexOf(':');
    if (idx <= 0) return slot;
    const tail = slot.slice(idx + 1);
    return EXPRESSION_SUFFIX_SET.has(tail) ? slot.slice(0, idx) : slot;
}

function findActorForSlot(group, actorId, state, world) {
    if (!actorId) return null;
    if (group === 'party') {
        const members = state?.party?.members;
        if (members && typeof members === 'object' && members[actorId]) return members[actorId];
    }
    if (group === 'enemy') {
        const foes = Array.isArray(state?.battle?.foes) ? state.battle.foes : [];
        const foe = foes.find(entry => entry?.id === actorId);
        if (foe) return foe;
        const actors = Array.isArray(state?.battle?.actors) ? state.battle.actors : [];
        const battleActor = actors.find(entry => entry?.id === actorId);
        if (battleActor) return battleActor;
    }
    const castObj = state?.cast;
    if (castObj && typeof castObj === 'object' && !Array.isArray(castObj) && castObj[actorId]) {
        return castObj[actorId];
    }
    const worldCast = Array.isArray(world?.sealed?.cast) ? world.sealed.cast : [];
    const found = worldCast.find(entry => entry?.id === actorId);
    const person = state?.register?.people?.[actorId];
    if (found) return person ? { ...found, name: canonicalNpcName(person.name, found.name, actorId) } : found;
    return person ? { ...person, name: canonicalNpcName(person.name, actorId) } : null;
}

/**
 * Reports whether an art slot is already covered by bundled artwork (such as a
 * House GM or a cast member with a real shipped portrait) or by an installed
 * downloaded art pack when `useArtPacks` is enabled.
 */
export function isSlotCoveredByArtPacks({
    slot,
    campaign,
    state,
    world = null,
    dataRoot = globalThis.DATA_ROOT,
    precomputedArt = null,
} = {}) {
    if (typeof slot !== 'string' || !slot) return false;
    const useArtPacks = state?.table?.useArtPacks !== false;
    if (slot.startsWith('gm:')) {
        if (!useArtPacks) return false;
        const gm = campaign?.frozen?.gm;
        if (!isBundledGm(gm)) return false;
        return Boolean(houseGmArtSprites(gm?.id, { dataRoot, useArtPacks }));
    }
    if (slot.startsWith('pc:')) {
        return false;
    }

    if (slot === 'scene' || slot.startsWith('location:')) {
        if (!useArtPacks) return false;
        const targetLoc = slot.startsWith('location:') ? slot.slice('location:'.length) : (state?.scene?.location || '');
        const matchesCurrentLoc = !targetLoc || targetLoc === (state?.scene?.location || '');
        const effectiveState = matchesCurrentLoc
            ? state
            : { ...state, scene: { ...(state?.scene ?? {}), location: targetLoc } };
        const resolved = (matchesCurrentLoc && precomputedArt)
            ? precomputedArt
            : campaignArt(campaign, effectiveState, { dataRoot, useArtPacks, world });
        return Boolean(resolved?.sceneBgInstalled);
    }

    const colon = slot.indexOf(':');
    if (colon <= 0) return false;
    const group = slot.slice(0, colon);
    if (group !== 'cast' && group !== 'party' && group !== 'enemy') return false;

    const baseSlot = stripSlotExpression(slot);
    const actorId = baseSlot.slice(group.length + 1);
    const actor = findActorForSlot(group, actorId, state, world);
    if (hasRealActorArt(actor)) return true;

    if (!useArtPacks) return false;
    const disclosed = new Set([
        ...(Array.isArray(state?.met) ? state.met : []),
        ...(Array.isArray(state?.scene?.npcsPresent) ? state.scene.npcsPresent : []),
    ]);
    const needsDisclose = group === 'cast' && actor && actorId && !disclosed.has(actorId);
    const resolved = (!needsDisclose && precomputedArt)
        ? precomputedArt
        : campaignArt(
            campaign,
            needsDisclose ? { ...state, met: [...(Array.isArray(state?.met) ? state.met : []), actorId] } : state,
            { dataRoot, useArtPacks, world },
        );
    const sprites = resolved?.actorSprites && typeof resolved.actorSprites === 'object' ? resolved.actorSprites : {};
    if (sprites[slot] || sprites[baseSlot] || (actorId && sprites[actorId])) return true;
    if (group === 'party' && actorId && sprites[`cast:${actorId}`]) return true;
    if (group === 'cast' && actorId && sprites[`party:${actorId}`]) return true;
    return false;
}

function assetUrl(assetId, variant = null) {
    const params = new URLSearchParams();
    if (variant) params.set('variant', variant);
    params.set('v', ART_MANIFEST.artVersion);
    return `/api/boxes-and-kitties/art/asset/${assetId}?${params.toString()}`;
}

export function houseGmArtSprites(gmId, { dataRoot = globalThis.DATA_ROOT, useArtPacks = true } = {}) {
    if (useArtPacks === false) return null;
    if (gmId !== 'beau' && gmId !== 'bella' && gmId !== 'mecha-kris') return null;
    if (!dataRoot || !isChapterInstalled('gm', dataRoot)) return null;
    if (gmId === 'mecha-kris') {
        const probe = path.join(artPacksRoot(dataRoot), 'gm', 'gm-mecha-kris-neutral.webp');
        if (!fs.existsSync(probe)) return null;
    }
    return Object.fromEntries(
        GM_EXPRESSION_LIST.map(expression => [expression, `api/boxes-and-kitties/art/asset/gm-${gmId}-${expression}`]),
    );
}

export function scenarioArt(scenario, { dataRoot = globalThis.DATA_ROOT, useArtPacks = true } = {}) {
    const installedChapters = dataRoot ? installedChaptersSet(dataRoot) : new Set();
    return matchScenarioArt({ scenario, installedChapters, useArtPacks: useArtPacks !== false });
}

export function endingPlateArt(endingClass, { dataRoot = globalThis.DATA_ROOT, useArtPacks = true } = {}) {
    if (useArtPacks === false) {
        return {
            coversInstalled: false,
            plateUrl: null,
        };
    }
    const coversInstalled = Boolean(dataRoot && isChapterInstalled('covers', dataRoot));
    const endingId = ENDING_PLATE_IDS[String(endingClass || '')] || null;
    return {
        coversInstalled,
        plateUrl: coversInstalled && endingId ? assetUrl(endingId) : null,
    };
}

export function hallArt({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const coversInstalled = Boolean(dataRoot && isChapterInstalled('covers', dataRoot));
    return {
        coversInstalled,
        heroUrl: coversInstalled ? assetUrl('keyart-table') : null,
        heroPhoneUrl: coversInstalled ? assetUrl('keyart-table', 'phone') : null,
        recordsBannerUrl: coversInstalled ? assetUrl('banner-hall-of-records') : null,
        emptyCampaignsUrl: coversInstalled ? assetUrl('empty-no-campaigns') : null,
    };
}

export function campaignArt(campaign, state, {
    dataRoot = globalThis.DATA_ROOT,
    useArtPacks = true,
    world = null,
    assetsManifest = [],
    gmAppearance = null,
    artPicks = null,
} = {}) {
    const effectiveUseArtPacks = useArtPacks !== false && state?.table?.useArtPacks !== false;
    const installedChapters = dataRoot ? installedChaptersSet(dataRoot) : new Set();
    return matchCampaignArt({
        campaign,
        state,
        world,
        installedChapters,
        useArtPacks: effectiveUseArtPacks,
        assetsManifest,
        gmAppearance,
        artPicks,
    });
}

/**
 * A pack file counts only when it is a regular file of the size the chapter
 * inventory expects, so a truncated picture never beats a healthy fallback.
 * A mismatch also drops the chapter's cached availability.
 */
function intactPackFile(packsDir, chapterId, file, dataRoot) {
    const full = path.join(packsDir, chapterId, file);
    const expected = chapterSpecFor(chapterId)?.files?.find(item => item.file === file)?.bytes;
    let stat = null;
    try {
        stat = fs.statSync(full);
    } catch { /* missing */ }
    if (stat?.isFile() && (expected === undefined || stat.size === expected)) return full;
    if (stat || expected !== undefined) invalidateChapterCache(dataRoot, chapterId);
    return null;
}

export function resolveArtAsset(assetId, { variant = 'full', dataRoot = globalThis.DATA_ROOT, storyPicture = false } = {}) {
    const cleanId = String(assetId || '');
    if (!ASSET_ID_PATTERN.test(cleanId)) {
        return { error: 'unknown_asset' };
    }

    const packsDir = dataRoot ? artPacksRoot(dataRoot) : null;
    const asset = ASSET_MAP.get(cleanId);
    // A story picture is handed out only by the routes that check the save first.
    if (asset?.kind === 'story-cg' && !storyPicture) return { error: 'unknown_asset' };

    // Typed manifest assets run BEFORE base Mecha-Kris/Beau/Bella fallbacks so
    // genre-outfit IDs (gm-<gmId>-<genre>-<expr>) are never intercepted or
    // silently swapped for classic base portraits when their chapter is absent.
    if (asset) {
        const wantPhone = variant === 'phone' || variant === 'phone-portrait';
        if (packsDir && wantPhone && Array.isArray(asset.renditions)) {
            const phone = asset.renditions.find(item => item.variant === 'phone-portrait' && item.file);
            if (phone) {
                const phoneChapter = phone.chapter || asset.chapter;
                if (phoneChapter && CHAPTER_MAP.has(phoneChapter)) {
                    const candidate = intactPackFile(packsDir, phoneChapter, phone.file, dataRoot);
                    if (candidate) {
                        return {
                            filePath: candidate,
                            source: 'pack-phone',
                            contentType: 'image/webp',
                            fileName: phone.file,
                            asset,
                        };
                    }
                }
            }
        }

        if (packsDir && asset.file && asset.chapter && CHAPTER_MAP.has(asset.chapter)) {
            const candidate = intactPackFile(packsDir, asset.chapter, asset.file, dataRoot);
            if (candidate) {
                return {
                    filePath: candidate,
                    source: 'pack',
                    contentType: 'image/webp',
                    fileName: asset.file,
                    asset,
                };
            }
        }

        // Strict family lock: an uninstalled genre outfit NEVER falls back to classic core art.
        if (asset.subkind === 'genre-outfit') {
            return {
                error: 'art_not_installed',
                chapter: asset.chapter || null,
                asset,
            };
        }

        if (asset.coreFile && SAFE_WEBP_NAME.test(asset.coreFile)) {
            const corePath = path.join(CORE_IMG_DIR, asset.coreFile);
            if (fs.existsSync(corePath)) {
                return {
                    filePath: corePath,
                    source: 'core',
                    contentType: 'image/webp',
                    fileName: asset.coreFile,
                    asset,
                };
            }
        }

        // Graceful fallback to bundled core art ONLY for canonical base Beau/Bella sprites,
        // and to Home-character faces for canonical base Mecha-Kris sprites.
        if (asset.kind === 'gm-sprite' || asset.kind === 'gm-combat-pose') {
            const match = /^gm-(beau|bella)-([a-z-]+)$/.exec(asset.id);
            if (match && Object.hasOwn(CORE_GM_FACE, match[2])) {
                const coreFace = CORE_GM_FACE[match[2]];
                const fallbackName = `gm-${match[1]}-${coreFace}.webp`;
                const fallbackPath = path.join(CORE_IMG_DIR, fallbackName);
                if (fs.existsSync(fallbackPath)) {
                    return {
                        filePath: fallbackPath,
                        source: 'core-fallback',
                        contentType: 'image/webp',
                        fileName: fallbackName,
                        asset,
                    };
                }
            }
            const mechaMatch = /^gm-mecha-kris-([a-z-]+)$/.exec(asset.id);
            if (mechaMatch && Object.hasOwn(CORE_GM_FACE, mechaMatch[1])) {
                const expr = mechaMatch[1];
                const coreFace = CORE_GM_FACE[expr];
                const homeFile = MECHA_KRIS_HOME_FACES[expr] || MECHA_KRIS_HOME_FACES[coreFace];
                const homePath = path.join(HOME_CHAR_IMG_DIR, 'mecha-kris', 'expressions', homeFile);
                if (fs.existsSync(homePath)) {
                    return {
                        filePath: homePath,
                        source: 'home-character',
                        contentType: 'image/webp',
                        fileName: homeFile,
                        asset,
                    };
                }
            }
        }

        if (asset.kind === 'background' && asset.genre) {
            const coreBg = GENRE_CORE_BG.get(asset.genre);
            if (coreBg && SAFE_WEBP_NAME.test(coreBg)) {
                const fallbackPath = path.join(CORE_IMG_DIR, coreBg);
                if (fs.existsSync(fallbackPath)) {
                    return {
                        filePath: fallbackPath,
                        source: 'core-fallback',
                        contentType: 'image/webp',
                        fileName: coreBg,
                        asset,
                    };
                }
            }
        }

        return {
            error: 'art_not_installed',
            chapter: asset.chapter || null,
            asset,
        };
    }

    // Canonical base Mecha-Kris Home expressions (narrowed strictly to base expression slots).
    const mechaMatch = /^gm-mecha-kris-([a-z-]+)$/.exec(cleanId);
    if (mechaMatch && Object.hasOwn(CORE_GM_FACE, mechaMatch[1])) {
        const expr = mechaMatch[1];
        const coreFace = CORE_GM_FACE[expr];
        if (packsDir) {
            const packFile = `gm-mecha-kris-${expr}.webp`;
            const candidate = intactPackFile(packsDir, 'gm', packFile, dataRoot);
            if (candidate) {
                return {
                    filePath: candidate,
                    source: 'pack',
                    contentType: 'image/webp',
                    fileName: packFile,
                    asset: { id: cleanId, kind: 'gm-sprite', chapter: 'gm', file: packFile },
                };
            }
        }
        const homeFile = MECHA_KRIS_HOME_FACES[expr] || MECHA_KRIS_HOME_FACES[coreFace];
        const homePath = path.join(HOME_CHAR_IMG_DIR, 'mecha-kris', 'expressions', homeFile);
        if (fs.existsSync(homePath)) {
            return {
                filePath: homePath,
                source: 'home-character',
                contentType: 'image/webp',
                fileName: homeFile,
                asset: { id: cleanId, kind: 'gm-sprite', chapter: 'gm', file: homeFile },
            };
        }
        return { error: 'missing_asset' };
    }

    return { error: 'unknown_asset' };
}

export const artTesting = Object.freeze({
    setDownloadOverride(override) {
        testDownloadOverride = override ? { ...override } : null;
    },
    setChapterOverrides(overrides) {
        testChapterOverrides = overrides ? { ...overrides } : null;
        chapterAvailabilityCache.clear();
    },
    reset() {
        testDownloadOverride = null;
        testChapterOverrides = null;
        cachedEnvChaptersPath = null;
        cachedEnvChapters = null;
        inflightDownloads.clear();
        chapterAvailabilityCache.clear();
    },
});
