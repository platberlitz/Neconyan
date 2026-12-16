// Downloadable Art Packs for Boxes & Kitties (platberlitz/neconyan-bk-art).
//
// Manifest v1.1.0 is bundled on disk (src/boxes-and-kitties/art/manifest-v1.json).
// Downloaded chapters live in shared DATA_ROOT/_cache/boxes-and-kitties/art-packs/<version>/<chapter>/
// so every account shares one cache and account reset/backup/import never touch it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yauzl from 'yauzl';

import { safeFetchFollowRedirects } from '../../safe-http.js';
import { sharedCacheDir, StoreError } from '../store/paths.js';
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
import { matchCampaignArt, matchScenarioArt } from './match.js';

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

export const ALLOWED_DOWNLOAD_HOSTS = Object.freeze([
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
]);

export const CHAPTER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,60}$/;
export const ASSET_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const SAFE_WEBP_NAME = /^[a-z0-9][a-z0-9-]*\.webp$/;
export const ARCHIVE_MAX_BYTES = 16 * 1024 * 1024;
export const DOWNLOAD_TIMEOUT_MS = 60_000;
export const PACK_RECEIPT_FILE = '.pack.json';
export const PACK_RECEIPT_SCHEMA = 'bk.art-pack-receipt/1';

export const CORE_IMG_DIR = fileURLToPath(new URL('../../../public/img/boxes-and-kitties/core/', import.meta.url));
export const HOME_CHAR_IMG_DIR = fileURLToPath(new URL('../../../default/content/home-characters/', import.meta.url));

const MECHA_KRIS_HOME_FACES = Object.freeze({
    neutral: 'neutral.webp',
    pleased: 'approval.webp',
    worried: 'nervousness.webp',
    grim: 'disapproval.webp',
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

function sha256Hex(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

function genreFromChapterId(chapterId) {
    return chapterId.startsWith('genre-') ? chapterId.slice('genre-'.length) : null;
}

export function isAllowedArtHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return ALLOWED_DOWNLOAD_HOSTS.includes(host);
}

function parseTestBaseUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') return null;
    return parsed;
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
        if (receipt && receipt.version && receipt.version !== ART_MANIFEST.artVersion) {
            chapterAvailabilityCache.delete(key);
            return false;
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
        assetCount: effective.assetCount,
        fileCount: effective.fileCount,
        installed,
        installedAt: receipt?.installedAt || null,
        installedBytes: installed ? effective.bytes : 0,
    };
}

export function listArtPacks({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const packs = ART_MANIFEST.chapters.map(chapter => packSummary(chapter, dataRoot));
    const installedCount = packs.filter(pack => pack.installed).length;
    const installedBytes = packs.reduce((sum, pack) => sum + pack.installedBytes, 0);
    const totalBytes = packs.reduce((sum, pack) => sum + pack.bytes, 0);
    return {
        version: ART_MANIFEST.artVersion,
        releaseTag: ART_MANIFEST.releaseTag,
        repository: ART_MANIFEST.repository,
        totalChapters: packs.length,
        installedCount,
        installedBytes,
        totalBytes,
        packs,
    };
}

function readZipEntryBuffer(zipfile, entry, maxBytes) {
    return new Promise((resolve, reject) => {
        zipfile.openReadStream(entry, (openError, stream) => {
            if (openError) {
                reject(openError);
                return;
            }
            const chunks = [];
            let total = 0;
            let settled = false;
            const fail = (error) => {
                if (settled) return;
                settled = true;
                stream.destroy();
                reject(error);
            };
            stream.on('data', (chunk) => {
                total += chunk.length;
                if (total > maxBytes) {
                    fail(new StoreError(422, 'art_archive_unsafe', `Entry "${entry.fileName}" exceeds declared size.`));
                    return;
                }
                chunks.push(chunk);
            });
            stream.on('error', fail);
            stream.on('end', () => {
                if (settled) return;
                settled = true;
                resolve(Buffer.concat(chunks, total));
            });
        });
    });
}

export function validateZipEntryName(name) {
    if (typeof name !== 'string' || !name) return false;
    if (name.includes('\0') || name.includes('/') || name.includes('\\') || name.includes('..')) return false;
    if (path.isAbsolute(name)) return false;
    return SAFE_WEBP_NAME.test(name);
}

export async function extractVerifiedArchive(buffer, chapter, stageDir) {
    const expected = new Map(chapter.files.map(file => [file.file, file]));
    const seen = new Set();

    await fs.promises.mkdir(stageDir, { recursive: true });

    await new Promise((resolve, reject) => {
        yauzl.fromBuffer(buffer, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (openErr, zipfile) => {
            if (openErr || !zipfile) {
                reject(new StoreError(422, 'art_archive_invalid', openErr?.message || 'Art pack archive could not be opened.'));
                return;
            }
            let settled = false;
            const fail = (error) => {
                if (settled) return;
                settled = true;
                try {
                    zipfile.close();
                } catch {
                    // ignore close errors
                }
                reject(error);
            };

            zipfile.on('error', (error) => {
                const msg = String(error?.message || 'Art pack archive error.');
                const code = /relative path|absolute path|path/i.test(msg) ? 'art_archive_unsafe' : 'art_archive_invalid';
                fail(new StoreError(422, code, msg));
            });

            zipfile.on('entry', (entry) => {
                if (settled) return;
                const fileName = entry.fileName;
                if (fileName.endsWith('/')) {
                    fail(new StoreError(422, 'art_archive_unsafe', `Directory entry "${fileName}" is not allowed in art packs.`));
                    return;
                }
                if (!validateZipEntryName(fileName)) {
                    fail(new StoreError(422, 'art_archive_unsafe', `Unsafe file name "${fileName}" rejected.`));
                    return;
                }
                const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
                if (unixMode === 0o120000) {
                    fail(new StoreError(422, 'art_archive_unsafe', `Symbolic link "${fileName}" rejected.`));
                    return;
                }
                const spec = expected.get(fileName);
                if (!spec) {
                    fail(new StoreError(422, 'art_archive_unsafe', `Unexpected file "${fileName}" is not in the pinned manifest.`));
                    return;
                }
                if (seen.has(fileName)) {
                    fail(new StoreError(422, 'art_archive_unsafe', `Duplicate entry "${fileName}" rejected.`));
                    return;
                }

                readZipEntryBuffer(zipfile, entry, spec.bytes)
                    .then(async (content) => {
                        if (content.length !== spec.bytes) {
                            throw new StoreError(422, 'art_checksum_mismatch', `File "${fileName}" size does not match the manifest.`);
                        }
                        const digest = sha256Hex(content);
                        if (digest !== spec.sha256) {
                            throw new StoreError(422, 'art_checksum_mismatch', `File "${fileName}" checksum does not match the manifest.`);
                        }
                        const dest = path.join(stageDir, fileName);
                        if (path.dirname(dest) !== stageDir) {
                            throw new StoreError(422, 'art_archive_unsafe', `Resolved path for "${fileName}" escaped staging folder.`);
                        }
                        await fs.promises.writeFile(dest, content);
                        seen.add(fileName);
                        zipfile.readEntry();
                    })
                    .catch(fail);
            });

            zipfile.on('end', () => {
                if (settled) return;
                if (seen.size !== expected.size) {
                    fail(new StoreError(422, 'art_archive_incomplete', `Art pack is missing ${expected.size - seen.size} expected file(s).`));
                    return;
                }
                settled = true;
                resolve();
            });

            zipfile.readEntry();
        });
    });

    const receipt = {
        schema: PACK_RECEIPT_SCHEMA,
        version: ART_MANIFEST.artVersion,
        chapter: chapter.id,
        installedAt: new Date().toISOString(),
        bytes: chapter.bytes,
        fileCount: chapter.fileCount,
    };
    await fs.promises.writeFile(path.join(stageDir, PACK_RECEIPT_FILE), JSON.stringify(receipt, null, 2) + '\n', 'utf8');
}

async function swapDirectoryAtomic(stageDir, finalDir) {
    const parent = path.dirname(finalDir);
    const backupDir = path.join(parent, `.old-${path.basename(finalDir)}-${crypto.randomUUID()}`);
    let movedExisting = false;
    try {
        if (fs.existsSync(finalDir)) {
            await fs.promises.rename(finalDir, backupDir);
            movedExisting = true;
        }
        await fs.promises.rename(stageDir, finalDir);
        if (movedExisting) {
            await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => {});
        }
    } catch (error) {
        if (movedExisting && !fs.existsSync(finalDir) && fs.existsSync(backupDir)) {
            await fs.promises.rename(backupDir, finalDir).catch(() => {});
        }
        throw error;
    }
}

async function runChapterDownload(chapter, options = {}) {
    const dataRoot = options.dataRoot ?? globalThis.DATA_ROOT;
    const target = resolveDownloadTarget(chapter, options);
    const maxBytes = Math.min(ARCHIVE_MAX_BYTES, Math.max(chapter.bytes, 1));
    const fetchImpl = options.fetchImpl ?? testDownloadOverride?.fetchImpl;

    let response;
    let buffer;
    try {
        response = await safeFetchFollowRedirects(target.url, {
            method: 'GET',
            headers: {
                Accept: 'application/octet-stream, application/zip',
                'User-Agent': `Neconyan-BoxesAndKitties/${ART_MANIFEST.artVersion}`,
            },
            maxRedirects: 5,
            maxBytes,
            timeoutMs: options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS,
            signal: options.signal,
            allowPrivate: target.allowLocalhost,
            disallowIpLiterals: !target.allowLocalhost,
            standardPortsOnly: !target.allowLocalhost,
            isAllowedHost: (hostname) => {
                if (isAllowedArtHost(hostname)) return true;
                return Boolean(target.allowedHost && String(hostname || '').toLowerCase() === target.allowedHost);
            },
            lookupAddresses: options.lookupAddresses ?? testDownloadOverride?.lookupAddresses,
            ...(fetchImpl ? { fetchImpl } : {}),
        });

        if (response.status < 200 || response.status >= 300) {
            throw new StoreError(502, 'art_download_failed', `Art pack server responded with HTTP ${response.status}.`);
        }

        const raw = await response.arrayBuffer();
        buffer = Buffer.from(raw);
    } catch (error) {
        if (error instanceof StoreError) throw error;
        const message = String(error?.message || 'Art pack download failed.');
        if (/not allowed|private|loopback|hostname|IP literal|standard port|http or https/i.test(message)) {
            throw new StoreError(403, 'art_host_disallowed', message);
        }
        if (error?.code === 'SAFE_HTTP_TOO_LARGE' || /exceeds (?:maximum size|byte limit)/i.test(message)) {
            throw new StoreError(422, 'art_size_mismatch', message);
        }
        throw new StoreError(502, 'art_download_failed', message);
    }

    if (buffer.length !== chapter.bytes) {
        throw new StoreError(422, 'art_size_mismatch', `Downloaded archive size (${buffer.length} B) does not match manifest (${chapter.bytes} B).`);
    }
    const digest = sha256Hex(buffer);
    if (digest !== chapter.sha256) {
        throw new StoreError(422, 'art_checksum_mismatch', 'Downloaded art pack failed SHA-256 verification.');
    }

    const rootDir = artPacksRoot(dataRoot);
    const finalDir = path.join(rootDir, chapter.id);
    const stageDir = path.join(rootDir, `.tmp-${chapter.id}-${crypto.randomUUID()}`);
    await fs.promises.mkdir(rootDir, { recursive: true });
    try {
        await extractVerifiedArchive(buffer, chapter, stageDir);
        await swapDirectoryAtomic(stageDir, finalDir);
    } catch (error) {
        await fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => {});
        throw error;
    }
    invalidateChapterCache(dataRoot, chapter.id);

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
        return path.dirname(path.resolve(accountRoot));
    }
    return null;
}

const GM_EXPRESSION_LIST = Object.freeze([
    'neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked',
    'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning',
]);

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

export function resolveArtAsset(assetId, { variant = 'full', dataRoot = globalThis.DATA_ROOT } = {}) {
    const cleanId = String(assetId || '');
    if (!ASSET_ID_PATTERN.test(cleanId)) {
        return { error: 'unknown_asset' };
    }

    const packsDir = dataRoot ? artPacksRoot(dataRoot) : null;
    const asset = ASSET_MAP.get(cleanId);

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

        // Graceful fallback to bundled core art ONLY for canonical base Beau/Bella sprites.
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
        const homeFile = MECHA_KRIS_HOME_FACES[coreFace];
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
