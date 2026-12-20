import fs from 'node:fs';
import path from 'node:path';

import { readJson, writeFileAtomic, writeJsonAtomic } from '../store/files.js';
import { StoreError, assertInside, audioPreviewsDir, newId } from '../store/paths.js';
import { addAudioToLibrary } from './library.js';
import { AudioProviderError, DESCRIPTION_MAX, audioProvider } from './providers.js';
import { AUDIO_FORMATS, assertAudioKind, checkAudioBody, cleanAudioName } from './validate.js';

// One AI audio job per account. The result waits as a preview for a day; Keep
// copies it into the Library. Jobs live in memory, previews on disk.
export const AUDIO_JOB_SCHEMA = 'bk-audio-preview/1';
export const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
export const POLL_LIMIT_MS = 6 * 60 * 1000;
const JOB_ID = /^job-[a-z2-7]{12}$/;
const ACTIVE = new Set(['queued', 'running']);
const EXTENSIONS = new Set(Object.values(AUDIO_FORMATS).map(format => format.ext));
const MIMES = new Map(Object.values(AUDIO_FORMATS).map(format => [format.ext, format.mime]));

const jobs = new Map();
const generations = new Map();
const timing = { pollMs: 2000, pollLimitMs: POLL_LIMIT_MS };

function accountGeneration(root) {
    return generations.get(root) ?? 0;
}

function accountJobs(root) {
    if (!jobs.has(root)) jobs.set(root, new Map());
    return jobs.get(root);
}

function assertJobId(id) {
    if (!JOB_ID.test(String(id))) throw new StoreError(404, 'not_found', 'That audio job has finished or was cleared.');
    return id;
}

function previewPath(root, id, ext) {
    assertJobId(id);
    if (!EXTENSIONS.has(ext)) throw new StoreError(404, 'not_found', 'That preview has expired.');
    const dir = audioPreviewsDir(root);
    return assertInside(dir, path.join(dir, `${id}.${ext}`));
}

function metaPath(root, id) {
    assertJobId(id);
    const dir = audioPreviewsDir(root);
    return assertInside(dir, path.join(dir, `${id}.json`));
}

function publicJob(job) {
    const out = {
        id: job.id,
        state: job.state,
        kind: job.kind,
        provider: job.provider,
        providerLabel: job.providerLabel,
        description: job.description,
        seconds: job.seconds,
        loop: job.loop,
        created: job.created,
        updated: job.updated,
    };
    if (Number.isFinite(job.progress)) out.progress = job.progress;
    if (job.error) out.error = job.error;
    if (job.state === 'ready') {
        out.previewUrl = `/api/boxes-and-kitties/audio/jobs/${job.id}/preview`;
        out.mime = MIMES.get(job.ext);
        out.bytes = job.bytes;
    }
    return out;
}

function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(new AudioProviderError('cancelled', 'Stopped.', 499));
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new AudioProviderError('cancelled', 'Stopped.', 499));
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

function friendlyFailure(job, error) {
    const tail = job.kind === 'music' ? 'Your current music is unchanged.' : 'Your current sound effects are unchanged.';
    if (error instanceof AudioProviderError || error instanceof StoreError) {
        const text = String(error.message || '').replace(/[.\s]+$/, '');
        return `${text}. ${tail}`;
    }
    return `${job.providerLabel} did not answer. ${tail}`;
}

async function runJob(root, job, adapter, { key, options }) {
    const signal = job.controller.signal;
    try {
        job.state = 'running';
        job.updated = new Date().toISOString();
        let result = await adapter.start({
            kind: job.kind, prompt: job.description, seconds: job.seconds, loop: job.loop, signal, key, options,
        });
        const started = Date.now();
        let fails = 0;
        while (!result.done) {
            if (result.failed) throw new AudioProviderError('provider_failed', result.reason || `${adapter.label} could not make it.`);
            if (typeof adapter.poll !== 'function' || !result.remoteId) {
                throw new AudioProviderError('provider_bad_reply', `${adapter.label} sent a reply this app cannot read.`);
            }
            if (Date.now() - started > timing.pollLimitMs) {
                throw new AudioProviderError('provider_slow', `${adapter.label} took too long.`);
            }
            if (Number.isFinite(result.progress)) job.progress = result.progress;
            await sleep(Math.min(15000, timing.pollMs * 2 ** Math.min(fails, 3)), signal);
            const remoteId = result.remoteId;
            try {
                result = await adapter.poll({ remoteId, signal, key, options });
                if (!result.done && !result.failed && !result.remoteId) result = { ...result, remoteId };
                fails = 0;
            } catch (error) {
                if (signal.aborted || !(error instanceof AudioProviderError) || error.code !== 'provider_unreachable' || ++fails > 3) throw error;
                result = { done: false, remoteId };
            }
        }
        const checked = checkAudioBody(result.audio, { kind: job.kind, contentType: result.mime });
        if (signal.aborted || accountGeneration(root) !== job.generation) throw new AudioProviderError('cancelled', 'Stopped.', 499);
        writeFileAtomic(previewPath(root, job.id, checked.ext), checked.bytes);
        if (signal.aborted || accountGeneration(root) !== job.generation) {
            try { fs.rmSync(previewPath(root, job.id, checked.ext), { force: true }); } catch { /* best effort */ }
            throw new AudioProviderError('cancelled', 'Stopped.', 499);
        }
        job.ext = checked.ext;
        job.bytes = checked.bytes.length;
        job.state = 'ready';
        job.progress = 1;
        job.updated = new Date().toISOString();
        writeJsonAtomic(metaPath(root, job.id), { schema: AUDIO_JOB_SCHEMA, ...publicJob(job), ext: job.ext });
    } catch (error) {
        if (signal.aborted || error?.code === 'cancelled') {
            job.state = 'cancelled';
            job.error = '';
        } else {
            job.state = 'failed';
            job.error = friendlyFailure(job, error);
        }
        job.updated = new Date().toISOString();
    } finally {
        job.controller = null;
        job.done?.();
    }
}

/** Start one AI audio job. `secret` is the provider key read on the server. */
export function startAudioJob(root, { provider, kind, description, seconds, loop = false, key = '', options = {} }) {
    const adapter = audioProvider(provider);
    if (!adapter) throw new StoreError(404, 'not_found', 'That audio service is not available.');
    assertAudioKind(kind);
    if (!adapter.kinds.includes(kind)) {
        throw new StoreError(400, 'wrong_kind', kind === 'music'
            ? `${adapter.label} cannot make music.`
            : `${adapter.label} cannot make sound effects.`);
    }
    const text = String(description ?? '').replace(/\s+/g, ' ').trim();
    if (!text) throw new StoreError(400, 'bad_description', 'Describe the sound first.');
    if (text.length > Math.min(DESCRIPTION_MAX, adapter.limits.promptMax)) {
        throw new StoreError(400, 'bad_description', `Keep the description under ${adapter.limits.promptMax} characters.`);
    }
    if (!key && !adapter.needsUrl) {
        throw new StoreError(400, 'no_key', `Add your ${adapter.label} key first.`);
    }
    const list = accountJobs(root);
    for (const job of list.values()) {
        if (ACTIVE.has(job.state)) throw new StoreError(409, 'audio_job_busy', 'One sound is already being made. Wait for it or stop it.');
    }
    const value = Number(seconds);
    const now = new Date().toISOString();
    const job = {
        id: `job-${newId().slice(0, 12)}`,
        state: 'queued',
        kind,
        provider: adapter.id,
        providerLabel: adapter.label,
        description: text,
        seconds: Math.min(adapter.limits.maxSeconds, Math.max(adapter.limits.minSeconds, Number.isFinite(value) ? value : 30)),
        loop: loop === true,
        created: now,
        updated: now,
        generation: accountGeneration(root),
        controller: new AbortController(),
    };
    job.finished = new Promise(resolve => { job.done = resolve; });
    list.set(job.id, job);
    queueMicrotask(() => runJob(root, job, adapter, { key, options }));
    return publicJob(job);
}

function readPreviewMeta(root, id) {
    try {
        const data = readJson(metaPath(root, id), AUDIO_JOB_SCHEMA, { optional: true });
        if (!data || !EXTENSIONS.has(data.ext)) return null;
        return {
            id,
            state: 'ready',
            kind: data.kind === 'music' ? 'music' : 'sfx',
            provider: String(data.provider || ''),
            providerLabel: String(data.providerLabel || ''),
            description: String(data.description || ''),
            seconds: Number(data.seconds) || 0,
            loop: data.loop === true,
            created: String(data.created || ''),
            updated: String(data.updated || ''),
            ext: data.ext,
            bytes: Number(data.bytes) || 0,
            progress: 1,
        };
    } catch {
        return null;
    }
}

/** Remove previews older than a day, then list this account's jobs. */
export function listAudioJobs(root, now = Date.now()) {
    sweepAudioPreviews(root, now);
    const list = accountJobs(root);
    const dir = audioPreviewsDir(root);
    let names = [];
    try {
        names = fs.readdirSync(dir);
    } catch {
        names = [];
    }
    for (const job of [...list.values()]) {
        if (job.state === 'ready' && !names.includes(`${job.id}.json`)) list.delete(job.id);
    }
    for (const name of names) {
        const match = /^(job-[a-z2-7]{12})\.json$/.exec(name);
        if (!match || list.has(match[1])) continue;
        const job = readPreviewMeta(root, match[1]);
        if (job) list.set(job.id, job);
    }
    return [...list.values()]
        .sort((a, b) => String(b.created).localeCompare(String(a.created)))
        .map(publicJob);
}

export function sweepAudioPreviews(root, now = Date.now()) {
    const dir = audioPreviewsDir(root);
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return 0;
    }
    let removed = 0;
    for (const entry of entries) {
        if (!entry.isFile()) continue;
        const file = path.join(dir, entry.name);
        try {
            if (now - fs.statSync(file).mtimeMs > PREVIEW_TTL_MS) {
                fs.rmSync(file, { force: true });
                removed++;
                const match = /^(job-[a-z2-7]{12})\./.exec(entry.name);
                const job = match ? accountJobs(root).get(match[1]) : null;
                if (job && !ACTIVE.has(job.state)) accountJobs(root).delete(job.id);
            }
        } catch {
            // Another sweep removed it first.
        }
    }
    return removed;
}

function findJob(root, id) {
    assertJobId(id);
    const job = accountJobs(root).get(id) ?? readPreviewMeta(root, id);
    if (!job) throw new StoreError(404, 'not_found', 'That audio job has finished or was cleared.');
    accountJobs(root).set(id, job);
    return job;
}

export function cancelAudioJob(root, id) {
    const job = findJob(root, id);
    if (ACTIVE.has(job.state)) {
        job.controller?.abort();
        job.state = 'cancelled';
        job.updated = new Date().toISOString();
    }
    return publicJob(job);
}

export function discardAudioJob(root, id) {
    const job = findJob(root, id);
    job.controller?.abort();
    if (job.ext) fs.rmSync(previewPath(root, job.id, job.ext), { force: true });
    fs.rmSync(metaPath(root, job.id), { force: true });
    accountJobs(root).delete(job.id);
    return { removed: job.id };
}

export function audioPreviewFile(root, id) {
    const job = findJob(root, id);
    if (job.state !== 'ready' || !job.ext) throw new StoreError(404, 'not_found', 'That preview has expired.');
    const file = previewPath(root, job.id, job.ext);
    if (!fs.existsSync(file)) throw new StoreError(404, 'not_found', 'That preview has expired.');
    return { file, mime: MIMES.get(job.ext) };
}

/** Copy a ready preview into the Library and clear the job. */
export async function keepAudioJob(root, id, { name } = {}) {
    const job = findJob(root, id);
    const { file } = audioPreviewFile(root, id);
    const entry = await addAudioToLibrary(root, fs.readFileSync(file), {
        kind: job.kind,
        name: cleanAudioName(name, cleanAudioName(job.description).slice(0, 40)),
        source: 'ai',
        provider: job.provider,
        description: job.description,
        loop: job.loop,
        durationMs: Math.round(job.seconds * 1000),
    });
    discardAudioJob(root, id);
    return entry;
}

/**
 * Abort active AI audio jobs and clear all in-memory job records (including
 * failed/cancelled entries) for one account without affecting other accounts.
 */
export function cancelAccountAudioJobs(root) {
    if (!root) return { cancelled: 0, cleared: 0, settled: [] };
    generations.set(root, accountGeneration(root) + 1);
    const list = jobs.get(root);
    if (!list) return { cancelled: 0, cleared: 0, settled: [] };
    let cancelled = 0;
    const settled = [];
    for (const job of list.values()) {
        if (ACTIVE.has(job.state)) {
            cancelled += 1;
            job.controller?.abort();
            job.state = 'cancelled';
            job.updated = new Date().toISOString();
        }
        if (job.finished) settled.push(job.finished);
    }
    const cleared = list.size;
    jobs.delete(root);
    return { cancelled, cleared, settled };
}

/** Test hooks: faster polling, and a way to await a job. */
export const audioJobTesting = {
    setTiming(next = {}) {
        timing.pollMs = Number(next.pollMs) || 2000;
        timing.pollLimitMs = Number(next.pollLimitMs) || POLL_LIMIT_MS;
    },
    async settle(root, id) {
        await accountJobs(root).get(id)?.finished;
    },
    reset() {
        for (const list of jobs.values()) for (const job of list.values()) job.controller?.abort();
        jobs.clear();
    },
};
