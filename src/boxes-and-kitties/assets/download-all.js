// Download all optional assets: one server-wide job that fetches every missing art and audio
// pack in turn. The job survives restarts (it comes back paused), can pause and resume with
// HTTP Range requests, and keeps every pack it already installed when cancelled.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { sharedCacheDir, StoreError } from '../store/paths.js';
import { artPackDownloadSpec, installArtArchive } from '../art/packs.js';
import { audioPackDownloadSpec, installAudioArchive } from '../audio/packs.js';
import { DOWNLOAD_IDLE_TIMEOUT_MS, streamArchiveToFile, sweepStaleFiles } from './archive-stream.js';
import { diskCheck, isOptionalPackInstalled, listOptionalPacks } from './optional.js';

export const JOB_FILE = 'job.json';
export const JOB_SCHEMA = 'bk.download-all/1';
const PROGRESS_PERSIST_MS = 500;
const ACTIVE_STATES = new Set(['running', 'paused']);

/** @type {Map<string, JobHandle>} */
const jobs = new Map();
let idleTimeoutOverride = null;

/**
 * @typedef {object} JobHandle
 * @property {string} dataRoot
 * @property {object|null} snapshot
 * @property {AbortController|null} abort
 * @property {Promise<void>|null} runner
 * @property {Promise<void>} writes
 * @property {number} lastPersist
 * @property {boolean} loaded
 */

function rootKey(dataRoot) {
    if (typeof dataRoot !== 'string' || !dataRoot) throw new StoreError(500, 'no_data_root', 'The data folder is not set.');
    return path.resolve(dataRoot);
}

export function downloadDir(dataRoot = globalThis.DATA_ROOT) {
    return path.join(sharedCacheDir(dataRoot), '.dl');
}

function partPathFor(dataRoot, item) {
    return path.join(downloadDir(dataRoot), `${item.type}-${item.id}.part`);
}

function handleFor(dataRoot) {
    const key = rootKey(dataRoot);
    let handle = jobs.get(key);
    if (!handle) {
        handle = { dataRoot: key, snapshot: null, abort: null, runner: null, writes: Promise.resolve(), ops: Promise.resolve(), loadPromise: null, lastPersist: 0, loaded: false };
        jobs.set(key, handle);
    }
    return handle;
}

function serialise(handle, fn) {
    const run = handle.ops.then(fn, fn);
    handle.ops = run.then(() => {}, () => {});
    return run;
}

function publicSnapshot(snapshot) {
    if (!snapshot) return null;
    const copy = structuredClone(snapshot);
    delete copy.schema;
    return copy;
}

function persist(handle) {
    const snapshot = handle.snapshot;
    handle.lastPersist = Date.now();
    const dir = downloadDir(handle.dataRoot);
    const target = path.join(dir, JOB_FILE);
    const body = snapshot ? JSON.stringify(snapshot, null, 2) + '\n' : null;
    handle.writes = handle.writes.then(async () => {
        await fs.promises.mkdir(dir, { recursive: true });
        if (body === null) {
            await fs.promises.rm(target, { force: true });
            return;
        }
        const temp = path.join(dir, `.tmp-job-${crypto.randomUUID()}`);
        await fs.promises.writeFile(temp, body, 'utf8');
        await fs.promises.rename(temp, target);
    }).catch(error => {
        console.warn('[boxes-and-kitties] Could not save the Download all job state:', error?.message || error);
    });
    return handle.writes;
}

function readStoredJob(dataRoot) {
    try {
        const raw = JSON.parse(fs.readFileSync(path.join(downloadDir(dataRoot), JOB_FILE), 'utf8'));
        if (!raw || raw.schema !== JOB_SCHEMA || !Array.isArray(raw.items)) return null;
        return raw;
    } catch {
        return null;
    }
}

async function ensureLoaded(handle) {
    if (handle.loaded) return handle;
    handle.loadPromise ||= (async () => {
        await sweepStaleFiles(downloadDir(handle.dataRoot)).catch(() => {});
        const stored = readStoredJob(handle.dataRoot);
        if (stored) {
            if (stored.state === 'running') {
                // The server stopped mid-download: come back paused so nothing starts by itself.
                stored.state = 'paused';
                for (const item of stored.items) if (item.state === 'active') item.state = 'waiting';
                stored.current = null;
            }
            handle.snapshot = stored;
            recount(handle.snapshot, handle.dataRoot);
            await persist(handle);
        }
        handle.loaded = true;
    })().catch(error => {
        handle.loadPromise = null;
        throw error;
    });
    await handle.loadPromise;
    return handle;
}

function partBytes(dataRoot, item) {
    try {
        return Math.min(item.bytes, fs.statSync(partPathFor(dataRoot, item)).size);
    } catch {
        return 0;
    }
}

function recount(snapshot, dataRoot) {
    const done = snapshot.items.filter(item => item.state === 'installed' || item.state === 'skipped');
    snapshot.packsTotal = snapshot.items.length;
    snapshot.packsDone = done.length;
    snapshot.packsFailed = snapshot.items.filter(item => item.state === 'failed').length;
    snapshot.bytesTotal = snapshot.items.reduce((sum, item) => sum + item.bytes, 0);
    const doneBytes = done.reduce((sum, item) => sum + item.bytes, 0);
    const partial = snapshot.current ? snapshot.current.bytesDone : snapshot.items
        .filter(item => item.state === 'waiting')
        .reduce((sum, item) => sum + partBytes(dataRoot, item), 0);
    snapshot.bytesDone = Math.min(snapshot.bytesTotal, doneBytes + partial);
}

function errorReason(error) {
    const code = String(error?.code || '');
    if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'not_enough_space') return 'space';
    if (/_checksum_mismatch$|_size_mismatch$|_archive_/.test(code)) return 'checksum';
    if (/_download_failed$|_host_disallowed$|_bad_url$|^SAFE_HTTP|^E(?:CONN|NOTFOUND|AI_AGAIN|TIMEDOUT)/.test(code)) return 'network';
    return 'other';
}

function failureFor(error) {
    return {
        code: String(error?.code || 'download_failed'),
        reason: errorReason(error),
        message: String(error?.message || 'The download failed.').slice(0, 300),
    };
}

function specFor(item) {
    return item.type === 'audio' ? audioPackDownloadSpec(item.id) : artPackDownloadSpec(item.id);
}

async function installItem(item, partPath, dataRoot, chapter) {
    if (item.type === 'audio') return installAudioArchive(chapter, partPath, { dataRoot });
    return installArtArchive(chapter, partPath, { dataRoot });
}

async function runPack(handle, item, signal) {
    const snapshot = handle.snapshot;
    const dataRoot = handle.dataRoot;
    if (isOptionalPackInstalled({ id: item.id, type: item.type }, dataRoot)) {
        item.state = 'skipped';
        return;
    }
    const spec = specFor(item);
    if (!spec) throw new StoreError(404, 'pack_not_found', `Pack "${item.id}" is no longer in the catalogue.`);
    const partPath = partPathFor(dataRoot, item);
    snapshot.current = { id: item.id, type: item.type, title: item.title, bytes: item.bytes, bytesDone: partBytes(dataRoot, item), phase: 'downloading' };
    recount(snapshot, dataRoot);
    await persist(handle);
    await streamArchiveToFile(spec.target, {
        partPath,
        expectedBytes: spec.chapter.bytes,
        expectedSha256: spec.chapter.sha256,
        resume: true,
        signal,
        fetchImpl: spec.fetchImpl,
        lookupAddresses: spec.lookupAddresses,
        userAgent: spec.userAgent,
        idleTimeoutMs: idleTimeoutOverride ?? DOWNLOAD_IDLE_TIMEOUT_MS,
        codePrefix: item.type,
        label: item.type === 'audio' ? 'audio pack' : 'art pack',
        onProgress: bytes => {
            if (!snapshot.current) return;
            snapshot.current.bytesDone = bytes;
            if (bytes >= item.bytes) snapshot.current.phase = 'verifying';
            recount(snapshot, dataRoot);
            if (Date.now() - handle.lastPersist >= PROGRESS_PERSIST_MS) persist(handle);
        },
    });
    if (signal.aborted) throw Object.assign(new StoreError(499, 'download_aborted', 'The download was stopped.'), { aborted: true });
    snapshot.current.phase = 'installing';
    await persist(handle);
    await installItem(item, partPath, dataRoot, spec.chapter);
    await fs.promises.rm(partPath, { force: true }).catch(() => {});
    item.state = 'installed';
    item.installedAt = new Date().toISOString();
}

function startRunner(handle) {
    const controller = new AbortController();
    handle.abort = controller;
    const run = (async () => {
        const snapshot = handle.snapshot;
        for (const item of snapshot.items) {
            if (controller.signal.aborted) break;
            if (item.state !== 'waiting') continue;
            item.state = 'active';
            delete item.error;
            try {
                await runPack(handle, item, controller.signal);
            } catch (error) {
                if (controller.signal.aborted || error?.aborted) {
                    item.state = 'waiting';
                    break;
                }
                item.state = 'failed';
                item.error = failureFor(error);
                if (item.error.reason !== 'network') {
                    await fs.promises.rm(partPathFor(handle.dataRoot, item), { force: true }).catch(() => {});
                }
            } finally {
                snapshot.current = null;
                recount(snapshot, handle.dataRoot);
                await persist(handle);
            }
        }
        if (!controller.signal.aborted && snapshot.state === 'running') {
            snapshot.state = snapshot.items.some(item => item.state === 'failed') ? 'failed' : 'done';
            snapshot.finishedAt = new Date().toISOString();
            recount(snapshot, handle.dataRoot);
            await persist(handle);
        }
    })().catch(error => {
        console.warn('[boxes-and-kitties] Download all stopped unexpectedly:', error?.message || error);
    }).finally(() => {
        if (handle.abort === controller) handle.abort = null;
        if (handle.runner === run) handle.runner = null;
    });
    handle.runner = run;
}

async function stopRunner(handle) {
    handle.abort?.abort();
    await handle.runner?.catch(() => {});
}

async function assertDiskFor(items, dataRoot) {
    const bytes = items.reduce((sum, item) => sum + Math.max(0, item.bytes - partBytes(dataRoot, item)), 0);
    const disk = await diskCheck(bytes, dataRoot);
    if (!disk.enough) {
        const error = new StoreError(507, 'not_enough_space', 'There is not enough free space on this server for these packs.');
        error.disk = disk;
        throw error;
    }
    return disk;
}

/** Current job snapshot, or null when no job has run. */
export async function getDownloadAll({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const handle = await ensureLoaded(handleFor(dataRoot));
    if (handle.snapshot) recount(handle.snapshot, handle.dataRoot);
    return publicSnapshot(handle.snapshot);
}

/**
 * Starts a new job for every available pack that is not installed yet.
 * @param {{ dataRoot?: string, packs?: string[]|null }} [options] packs limits the job to these ids.
 */
export function startDownloadAll({ dataRoot = globalThis.DATA_ROOT, packs = null } = {}) {
    const handle = handleFor(dataRoot);
    return serialise(handle, async () => {
        await ensureLoaded(handle);
        if (handle.snapshot && ACTIVE_STATES.has(handle.snapshot.state)) {
            const error = new StoreError(409, 'job_running', handle.snapshot.state === 'paused'
                ? 'A download is paused. Resume or cancel it first.'
                : 'A download is already running.');
            error.job = publicSnapshot(handle.snapshot);
            throw error;
        }
        const wanted = Array.isArray(packs) && packs.length ? new Set(packs.map(String)) : null;
        const items = listOptionalPacks({ dataRoot: handle.dataRoot })
            .filter(pack => pack.available && !pack.installed && (!wanted || wanted.has(pack.id)))
            .map(pack => ({ id: pack.id, type: pack.type, title: pack.title, bytes: pack.bytes, state: 'waiting' }));
        const disk = await assertDiskFor(items, handle.dataRoot);
        const now = new Date().toISOString();
        handle.snapshot = {
            schema: JOB_SCHEMA,
            id: crypto.randomUUID(),
            state: items.length ? 'running' : 'done',
            startedAt: now,
            finishedAt: items.length ? null : now,
            packsTotal: 0,
            packsDone: 0,
            packsFailed: 0,
            bytesTotal: 0,
            bytesDone: 0,
            disk,
            current: null,
            items,
        };
        recount(handle.snapshot, handle.dataRoot);
        await persist(handle);
        if (items.length) startRunner(handle);
        return publicSnapshot(handle.snapshot);
    });
}

function requireJob(handle, states, code, message) {
    if (!handle.snapshot || !states.includes(handle.snapshot.state)) {
        const error = new StoreError(409, code, message);
        error.job = publicSnapshot(handle.snapshot);
        throw error;
    }
}

export function pauseDownloadAll({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const handle = handleFor(dataRoot);
    return serialise(handle, async () => {
        await ensureLoaded(handle);
        if (handle.snapshot?.state === 'paused') return publicSnapshot(handle.snapshot);
        requireJob(handle, ['running'], 'job_not_running', 'There is no running download to pause.');
        handle.snapshot.state = 'paused';
        await stopRunner(handle);
        for (const item of handle.snapshot.items) if (item.state === 'active') item.state = 'waiting';
        handle.snapshot.current = null;
        recount(handle.snapshot, handle.dataRoot);
        await persist(handle);
        return publicSnapshot(handle.snapshot);
    });
}

export function resumeDownloadAll({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const handle = handleFor(dataRoot);
    return serialise(handle, async () => {
        await ensureLoaded(handle);
        if (handle.snapshot?.state === 'running') return publicSnapshot(handle.snapshot);
        requireJob(handle, ['paused'], 'job_not_paused', 'There is no paused download to resume.');
        const waiting = handle.snapshot.items.filter(item => item.state === 'waiting');
        handle.snapshot.disk = await assertDiskFor(waiting, handle.dataRoot);
        await stopRunner(handle);
        handle.snapshot.state = 'running';
        recount(handle.snapshot, handle.dataRoot);
        await persist(handle);
        startRunner(handle);
        return publicSnapshot(handle.snapshot);
    });
}

export function cancelDownloadAll({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const handle = handleFor(dataRoot);
    return serialise(handle, async () => {
        await ensureLoaded(handle);
        if (handle.snapshot?.state === 'cancelled') return publicSnapshot(handle.snapshot);
        requireJob(handle, ['running', 'paused'], 'job_not_active', 'There is no download to cancel.');
        handle.snapshot.state = 'cancelled';
        await stopRunner(handle);
        for (const item of handle.snapshot.items) {
            if (item.state === 'active' || item.state === 'waiting') item.state = 'cancelled';
            if (item.state !== 'installed') await fs.promises.rm(partPathFor(handle.dataRoot, item), { force: true }).catch(() => {});
        }
        handle.snapshot.current = null;
        handle.snapshot.finishedAt = new Date().toISOString();
        recount(handle.snapshot, handle.dataRoot);
        await persist(handle);
        return publicSnapshot(handle.snapshot);
    });
}

export function retryFailedDownloads({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const handle = handleFor(dataRoot);
    return serialise(handle, async () => {
        await ensureLoaded(handle);
        requireJob(handle, ['failed', 'done', 'cancelled'], 'job_running', 'Wait for the current download to finish first.');
        const failed = handle.snapshot.items.filter(item => item.state === 'failed');
        if (!failed.length) throw new StoreError(409, 'nothing_to_retry', 'No packs failed.');
        handle.snapshot.disk = await assertDiskFor(failed, handle.dataRoot);
        for (const item of failed) {
            item.state = 'waiting';
            delete item.error;
        }
        handle.snapshot.state = 'running';
        handle.snapshot.finishedAt = null;
        recount(handle.snapshot, handle.dataRoot);
        await persist(handle);
        startRunner(handle);
        return publicSnapshot(handle.snapshot);
    });
}

/** Forgets a finished job so the Packs tab stops showing its summary. */
export function dismissDownloadAll({ dataRoot = globalThis.DATA_ROOT } = {}) {
    const handle = handleFor(dataRoot);
    return serialise(handle, async () => {
        await ensureLoaded(handle);
        if (!handle.snapshot) return null;
        requireJob(handle, ['done', 'failed', 'cancelled'], 'job_running', 'Pause or cancel the download first.');
        handle.snapshot = null;
        await persist(handle);
        return null;
    });
}

export const downloadAllTesting = {
    setIdleTimeout(ms) {
        idleTimeoutOverride = Number.isFinite(ms) ? ms : null;
    },
    async waitForIdle(dataRoot = globalThis.DATA_ROOT) {
        const handle = jobs.get(rootKey(dataRoot));
        await handle?.runner;
        await handle?.writes;
    },
    /** Drops in-memory state so the next call reloads job.json, as after a server restart. */
    async forget(dataRoot = globalThis.DATA_ROOT) {
        const handle = jobs.get(rootKey(dataRoot));
        if (!handle) return;
        await stopRunner(handle);
        await handle.writes;
        jobs.delete(handle.dataRoot);
    },
    async reset() {
        for (const handle of jobs.values()) {
            await stopRunner(handle);
            await handle.writes;
        }
        jobs.clear();
        idleTimeoutOverride = null;
    },
};
