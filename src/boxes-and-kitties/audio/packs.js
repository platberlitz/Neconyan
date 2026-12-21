// Boxes & Kitties audio: bundled core loops and SFX, optional audio packs in the shared
// cache, the runtime track catalogue and the credits list.
//
// Core files ship in public/audio/boxes-and-kitties/core/ and are served through the API
// (frontend builds hash static .mp3 names, so the API path is the stable one).
// Optional chapters install to DATA_ROOT/_cache/boxes-and-kitties/audio-packs/<version>/<chapter>/.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
    installVerifiedArchive,
    parseTestBaseUrl,
    resolvePackTarget,
    streamArchiveToFile,
} from '../assets/archive-stream.js';
import { isPackReceiptMatch, scanOtherInstalledVersions } from '../assets/version-guard.js';
import { sharedCacheDir, StoreError } from '../store/paths.js';
import {
    AUDIO_ASSET_MAP,
    AUDIO_CHAPTER_MAP,
    AUDIO_CORE_DIR,
    AUDIO_KINDS,
    AUDIO_MANIFEST,
    AUDIO_MANIFEST_ACTUAL_SHA256,
    CORE_AUDIO_ASSETS,
    SAFE_MP3_NAME,
    audioAssetsForChapter,
    isAudioPackEntryContent,
    isAudioPackEntryName,
    licenceInfo,
} from './manifest.js';

export const AUDIO_CHAPTER_PATTERN = /^audio-[a-z0-9][a-z0-9-]{0,56}$/;
export const AUDIO_RECEIPT_SCHEMA = 'bk.audio-pack-receipt/1';
const RECEIPT_FILE = '.pack.json';
const SHA256_HEX = /^[a-f0-9]{64}$/;
const API_BASE = '/api/boxes-and-kitties/audio';

let testDownloadOverride = null;
let testChapterOverrides = null;
let testCoreDir = null;
let cachedEnvRaw = null;
let cachedEnvChapters = null;
const inflightDownloads = new Map();
const installCache = new Map();

function envChapterOverrides() {
    if (!parseTestBaseUrl(process.env.NECONYAN_BK_AUDIO_TEST_BASE_URL)) return null;
    const raw = process.env.NECONYAN_BK_AUDIO_TEST_CHAPTERS_JSON;
    if (!raw || typeof raw !== 'string') return null;
    if (cachedEnvRaw === raw) return cachedEnvChapters;
    try {
        const text = raw.trim().startsWith('{') ? raw : fs.readFileSync(raw, 'utf8');
        const parsed = JSON.parse(text);
        cachedEnvRaw = raw;
        cachedEnvChapters = parsed && typeof parsed === 'object' ? parsed : null;
        return cachedEnvChapters;
    } catch {
        return null;
    }
}

function chapterOverride(chapterId) {
    const override = testChapterOverrides?.[chapterId] ?? envChapterOverrides()?.[chapterId] ?? null;
    return override && typeof override === 'object' ? override : null;
}

/** The chapter as the manifest pins it, with test fixture overrides merged in. */
export function audioChapterSpec(chapterId) {
    const base = AUDIO_CHAPTER_MAP.get(chapterId);
    if (!base) return null;
    const override = chapterOverride(chapterId);
    if (!override) return base;
    const merged = { ...base, ...override, id: base.id, title: base.title };
    delete merged.assets;
    return merged;
}

/** Track metadata, with any per-track fixture override (titles, credits) applied. */
export function audioAssetSpec(asset) {
    const override = chapterOverride(asset.chapter)?.assets?.[asset.id];
    if (!override || typeof override !== 'object') return asset;
    return {
        ...asset,
        ...override,
        id: asset.id,
        kind: asset.kind,
        file: asset.file,
        provenance: { ...asset.provenance, ...(override.provenance ?? {}) },
    };
}

/** A chapter can be downloaded only once its archive size and hashes are published. */
export function isAudioChapterAvailable(chapter) {
    if (!chapter) return false;
    if (!Number.isInteger(chapter.bytes) || chapter.bytes <= 0 || !SHA256_HEX.test(String(chapter.sha256 || ''))) return false;
    return Array.isArray(chapter.files) && chapter.files.length > 0
        && chapter.files.every(file => Number.isInteger(file.bytes) && file.bytes > 0 && SHA256_HEX.test(String(file.sha256 || '')));
}

export function audioPacksRoot(dataRoot = globalThis.DATA_ROOT) {
    return path.join(sharedCacheDir(dataRoot), 'audio-packs', AUDIO_MANIFEST.audioVersion);
}

export function audioChapterDir(chapterId, dataRoot = globalThis.DATA_ROOT) {
    if (!AUDIO_CHAPTER_PATTERN.test(String(chapterId || '')) || !AUDIO_CHAPTER_MAP.has(chapterId)) {
        throw new StoreError(404, 'audio_pack_not_found', `Audio pack "${chapterId}" does not exist.`);
    }
    return path.join(audioPacksRoot(dataRoot), chapterId);
}

function readReceipt(dir) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, RECEIPT_FILE), 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function cacheKey(chapterId, dataRoot) {
    return `${path.resolve(String(dataRoot || ''))}::${AUDIO_MANIFEST.audioVersion}::${chapterId}`;
}

export function invalidateAudioChapterCache(dataRoot = null, chapterId = null) {
    if (!dataRoot || !chapterId) {
        installCache.clear();
        return;
    }
    installCache.delete(cacheKey(chapterId, dataRoot));
}

export function isAudioChapterInstalled(chapterId, dataRoot = globalThis.DATA_ROOT) {
    const chapter = audioChapterSpec(chapterId);
    if (!chapter || !dataRoot || !isAudioChapterAvailable(chapter)) return false;
    const dir = audioChapterDir(chapterId, dataRoot);
    const key = cacheKey(chapterId, dataRoot);
    let receiptStat;
    try {
        receiptStat = fs.statSync(path.join(dir, RECEIPT_FILE));
    } catch {
        installCache.delete(key);
        return false;
    }
    const cached = installCache.get(key);
    if (cached && cached.receiptMtimeMs === receiptStat.mtimeMs && cached.sha256 === chapter.sha256) return true;
    const receipt = readReceipt(dir);
    const match = isPackReceiptMatch(receipt, {
        version: AUDIO_MANIFEST.audioVersion,
        sha256: chapter.sha256,
        releaseTag: AUDIO_MANIFEST.releaseTag,
    }, { requireSha256: true });
    if (!match.ok) {
        installCache.delete(key);
        return false;
    }
    for (const file of chapter.files) {
        try {
            const stat = fs.statSync(path.join(dir, file.file));
            if (!stat.isFile() || stat.size !== file.bytes) {
                installCache.delete(key);
                return false;
            }
        } catch {
            installCache.delete(key);
            return false;
        }
    }
    installCache.set(key, { receiptMtimeMs: receiptStat.mtimeMs, sha256: chapter.sha256 });
    return true;
}

function audioPackSummary(chapter, dataRoot) {
    const spec = audioChapterSpec(chapter.id) || chapter;
    const available = isAudioChapterAvailable(spec);
    const installed = available && isAudioChapterInstalled(spec.id, dataRoot);
    const receipt = installed ? readReceipt(audioChapterDir(spec.id, dataRoot)) : null;
    return {
        id: spec.id,
        type: 'audio',
        title: spec.title,
        archive: spec.archive,
        bytes: available ? spec.bytes : 0,
        assetCount: spec.assetCount,
        fileCount: spec.fileCount,
        available,
        installed,
        installedAt: receipt?.installedAt || null,
        installedBytes: installed ? spec.bytes : 0,
    };
}

export function listOtherInstalledAudioVersions(dataRoot = globalThis.DATA_ROOT) {
    if (!dataRoot) return [];
    const parentDir = path.join(sharedCacheDir(dataRoot), 'audio-packs');
    return scanOtherInstalledVersions(parentDir, AUDIO_MANIFEST.audioVersion, AUDIO_CHAPTER_MAP);
}

export function listAudioPacks({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const packs = AUDIO_MANIFEST.chapters.map(chapter => audioPackSummary(chapter, dataRoot));
    const otherInstalledVersions = listOtherInstalledAudioVersions(dataRoot);
    return {
        version: AUDIO_MANIFEST.audioVersion,
        releaseTag: AUDIO_MANIFEST.releaseTag,
        repository: AUDIO_MANIFEST.repository,
        totalChapters: packs.length,
        installedCount: packs.filter(pack => pack.installed).length,
        installedBytes: packs.reduce((sum, pack) => sum + pack.installedBytes, 0),
        totalBytes: packs.reduce((sum, pack) => sum + pack.bytes, 0),
        packs,
        ...(otherInstalledVersions.length ? { otherInstalledVersions } : {}),
    };
}

function audioReceipt(chapter) {
    return {
        schema: AUDIO_RECEIPT_SCHEMA,
        version: AUDIO_MANIFEST.audioVersion,
        releaseTag: AUDIO_MANIFEST.releaseTag,
        manifestSha256: AUDIO_MANIFEST_ACTUAL_SHA256,
        chapter: chapter.id,
        installedAt: new Date().toISOString(),
        bytes: chapter.bytes,
        sha256: chapter.sha256,
        fileCount: chapter.files.length,
    };
}

function resolveTarget(chapter, options = {}) {
    const override = testDownloadOverride || {};
    const envBase = parseTestBaseUrl(process.env.NECONYAN_BK_AUDIO_TEST_BASE_URL);
    const baseUrl = options.baseUrl ?? override.baseUrl ?? (envBase ? envBase.href : null);
    const allowLocalhost = Boolean(options.allowLocalhost ?? override.allowLocalhost ?? (envBase && !options.baseUrl && !override.baseUrl));
    return resolvePackTarget(chapter, { baseUrl, allowLocalhost, codePrefix: 'audio', label: 'audio pack' });
}

/** Download target and verification spec for one audio chapter, shared with Download all. */
export function audioPackDownloadSpec(chapterId, options = {}) {
    const chapter = audioChapterSpec(chapterId);
    if (!chapter) return null;
    return {
        chapter,
        target: resolveTarget(chapter, options),
        fetchImpl: options.fetchImpl ?? testDownloadOverride?.fetchImpl ?? null,
        lookupAddresses: options.lookupAddresses ?? testDownloadOverride?.lookupAddresses ?? null,
        userAgent: `Neconyan-BoxesAndKitties/audio-${AUDIO_MANIFEST.audioVersion}`,
    };
}

/** Installs an already downloaded, hash-checked archive file for one audio chapter. */
export async function installAudioArchive(chapter, archivePath, { dataRoot = globalThis.DATA_ROOT } = {}) {
    await installVerifiedArchive(archivePath, {
        rootDir: audioPacksRoot(dataRoot),
        packId: chapter.id,
        files: chapter.files,
        namePattern: isAudioPackEntryName,
        contentCheck: isAudioPackEntryContent,
        codePrefix: 'audio',
        label: 'audio pack',
        receipt: audioReceipt(chapter),
    });
    invalidateAudioChapterCache(dataRoot, chapter.id);
    return audioPackSummary(chapter, dataRoot);
}

function assertChapter(chapterId) {
    if (!AUDIO_CHAPTER_PATTERN.test(String(chapterId || '')) || !AUDIO_CHAPTER_MAP.has(chapterId)) {
        throw new StoreError(404, 'audio_pack_not_found', `Audio pack "${chapterId}" does not exist.`);
    }
}

const downloadKey = (dataRoot, chapterId) => cacheKey(chapterId, dataRoot);

export async function downloadAudioChapter(chapterId, options = {}) {
    assertChapter(chapterId);
    const chapter = audioChapterSpec(chapterId);
    if (!isAudioChapterAvailable(chapter)) {
        throw new StoreError(409, 'audio_pack_unavailable', 'This audio pack has not been published yet.');
    }
    const dataRoot = options.dataRoot ?? globalThis.DATA_ROOT;
    const key = downloadKey(dataRoot, chapterId);
    const existing = inflightDownloads.get(key);
    if (existing) return existing;
    const task = (async () => {
        const spec = audioPackDownloadSpec(chapterId, options);
        const partPath = path.join(audioPacksRoot(dataRoot), `.tmp-${chapterId}-${crypto.randomUUID()}.part`);
        try {
            await streamArchiveToFile(spec.target, {
                partPath,
                expectedBytes: chapter.bytes,
                expectedSha256: chapter.sha256,
                signal: options.signal,
                fetchImpl: spec.fetchImpl,
                lookupAddresses: spec.lookupAddresses,
                userAgent: spec.userAgent,
                idleTimeoutMs: options.timeoutMs,
                codePrefix: 'audio',
                label: 'audio pack',
            });
            const pack = await installAudioArchive(chapter, partPath, { dataRoot });
            return { ok: true, pack };
        } finally {
            await fs.promises.rm(partPath, { force: true }).catch(() => {});
        }
    })().finally(() => {
        if (inflightDownloads.get(key) === task) inflightDownloads.delete(key);
    });
    inflightDownloads.set(key, task);
    return task;
}

export async function removeAudioChapter(chapterId, { dataRoot = globalThis.DATA_ROOT } = {}) {
    const dir = audioChapterDir(chapterId, dataRoot);
    await inflightDownloads.get(downloadKey(dataRoot, chapterId))?.catch(() => {});
    const existed = fs.existsSync(dir);
    if (existed) await fs.promises.rm(dir, { recursive: true, force: true });
    invalidateAudioChapterCache(dataRoot, chapterId);
    return { ok: true, chapter: chapterId, removed: existed };
}

function coreDir() {
    return testCoreDir ?? AUDIO_CORE_DIR;
}

function safeFileName(file) {
    return typeof file === 'string' && SAFE_MP3_NAME.test(file) && !file.includes('..');
}

/** Absolute path of one bundled core file, or null when it is unknown or not on disk. */
export function resolveCoreAudioFile(kind, file) {
    if (!AUDIO_KINDS.includes(kind) || !safeFileName(file)) return null;
    const asset = CORE_AUDIO_ASSETS.find(entry => entry.kind === kind && entry.file === file);
    if (!asset) return null;
    const root = path.resolve(coreDir());
    for (const candidate of [path.join(root, kind, file), path.join(root, file)]) {
        if (!candidate.startsWith(root + path.sep)) continue;
        try {
            if (fs.statSync(candidate).isFile()) return candidate;
        } catch {
            // try the next layout
        }
    }
    return null;
}

/** Absolute path of one file from an installed audio chapter, or null. */
export function resolvePackAudioFile(chapterId, kind, file, { dataRoot = globalThis.DATA_ROOT } = {}) {
    if (!AUDIO_CHAPTER_PATTERN.test(String(chapterId || '')) || !AUDIO_KINDS.includes(kind) || !safeFileName(file)) return null;
    const asset = audioAssetsForChapter(chapterId).find(entry => entry.kind === kind && entry.file === file);
    if (!asset || !dataRoot || !isAudioChapterInstalled(chapterId, dataRoot)) return null;
    const dir = path.resolve(audioChapterDir(chapterId, dataRoot));
    const full = path.join(dir, file);
    if (path.dirname(full) !== dir) return null;
    return fs.existsSync(full) ? full : null;
}

function trackUrl(asset) {
    return asset.chapter === 'core'
        ? `${API_BASE}/core/${asset.kind}/${asset.file}`
        : `${API_BASE}/pack/${asset.chapter}/${asset.kind}/${asset.file}`;
}

function creditFor(asset) {
    const provenance = asset.provenance ?? {};
    const licence = licenceInfo(provenance.licence ?? asset.licence);
    return {
        author: provenance.author ?? asset.author ?? null,
        source: provenance.source ?? asset.source ?? null,
        sourceUrl: provenance.sourceUrl ?? asset.sourceUrl ?? null,
        changes: asset.changesMade ?? provenance.edits ?? null,
        licence: licence.id,
        licenceTitle: licence.title,
        licenceUrl: licence.url,
        attributionRequired: licence.attribution,
    };
}

function installedAudioAssets(dataRoot) {
    const installedChapters = new Set(
        AUDIO_MANIFEST.chapters.filter(chapter => isAudioChapterInstalled(chapter.id, dataRoot)).map(chapter => chapter.id),
    );
    return AUDIO_MANIFEST.assets
        .filter(asset => (asset.chapter === 'core'
            ? Boolean(resolveCoreAudioFile(asset.kind, asset.file))
            : installedChapters.has(asset.chapter)))
        .map(audioAssetSpec);
}

/** Every playable track: bundled core files present on disk plus installed chapters. */
export function audioCatalogue({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const tracks = installedAudioAssets(dataRoot).map(asset => ({
        id: asset.id,
        kind: asset.kind,
        chapter: asset.chapter,
        title: asset.title,
        url: trackUrl(asset),
        ...(asset.kind === 'music'
            ? { mood: asset.mood, moods: asset.moods ?? [asset.mood], family: asset.family, loop: asset.loop ?? null }
            : { cue: asset.cue, variant: asset.variant ?? 1 }),
        gainDb: Number.isFinite(asset.gainDb) ? asset.gainDb : 0,
        credit: creditFor(asset),
    }));
    return {
        version: AUDIO_MANIFEST.audioVersion,
        moods: AUDIO_MANIFEST.moods,
        genreFamilies: AUDIO_MANIFEST.genreFamilies,
        coreTotal: CORE_AUDIO_ASSETS.length,
        coreInstalled: tracks.filter(track => track.chapter === 'core').length,
        tracks,
    };
}

/** Attribution for every installed track, CC0 and CC BY 4.0 alike. */
export function audioCredits({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const chapterTitle = id => (id === 'core' ? 'Bundled sounds' : AUDIO_CHAPTER_MAP.get(id)?.title ?? id);
    const tracks = installedAudioAssets(dataRoot).map(asset => ({
        id: asset.id,
        kind: asset.kind,
        title: asset.title,
        chapter: asset.chapter,
        chapterTitle: chapterTitle(asset.chapter),
        ...creditFor(asset),
    }));
    const licences = Object.keys(AUDIO_MANIFEST.licences ?? {}).map(id => ({
        ...licenceInfo(id),
        count: tracks.filter(track => track.licence === id).length,
    }));
    return { version: AUDIO_MANIFEST.audioVersion, licences, tracks };
}

export function audioAssetById(id) {
    const asset = AUDIO_ASSET_MAP.get(id);
    return asset ? audioAssetSpec(asset) : null;
}

export const audioTesting = {
    setDownloadOverride(value) {
        testDownloadOverride = value && typeof value === 'object' ? { ...value } : null;
    },
    setChapterOverrides(value) {
        testChapterOverrides = value && typeof value === 'object' ? { ...value } : null;
        installCache.clear();
    },
    setCoreDir(dir) {
        testCoreDir = dir || null;
    },
    reset() {
        testDownloadOverride = null;
        testChapterOverrides = null;
        testCoreDir = null;
        cachedEnvRaw = null;
        cachedEnvChapters = null;
        inflightDownloads.clear();
        installCache.clear();
    },
};
