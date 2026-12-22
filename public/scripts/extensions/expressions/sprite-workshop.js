export const CORE_EXPRESSIONS = Object.freeze(['neutral', 'joy', 'sadness', 'anger', 'surprise', 'embarrassment']);
export const SPRITE_BATCH_SCOPES = Object.freeze(['core', 'all']);
export const SPRITE_POLL_MIN = 1500;
export const SPRITE_POLL_MAX = 15000;

const LIVE_STATUSES = new Set(['queued', 'running', 'saving']);

/** @param {{status?: string}} job */
export function isLiveSpriteJob(job) {
    return LIVE_STATUSES.has(job?.status);
}

export function getSpriteBatchScope(value) {
    return SPRITE_BATCH_SCOPES.includes(value) ? value : 'core';
}

function fileStem(fileName) {
    return String(fileName || '').replace(/\.[^/.]+$/, '');
}

function newestJob(jobs) {
    return jobs.reduce((newest, job) => !newest || (job.createdAt ?? 0) >= (newest.createdAt ?? 0) ? job : newest, null);
}

/**
 * The state of one tile: a live or failed draw wins over the picture behind it.
 * @param {{label: string, fileName?: string, missing?: boolean}} item
 * @param {object[]} jobs
 * @returns {'ready'|'missing'|'queued'|'paused'|'drawing'|'saving'|'failed'}
 */
export function tileState(item, jobs = []) {
    const stem = item.missing ? item.label : fileStem(item.fileName) || item.label;
    const matching = jobs.filter(job => (job.spriteName || job.label) === stem);
    const live = newestJob(matching.filter(isLiveSpriteJob));
    if (live) {
        if (live.status === 'running') return 'drawing';
        if (live.status === 'saving') return 'saving';
        return live.paused ? 'paused' : 'queued';
    }
    if (newestJob(matching)?.status === 'failed') return 'failed';
    return item.missing ? 'missing' : 'ready';
}

/**
 * Labels with no picture and no live draw, limited to the chosen batch size.
 * @param {string[]} labels
 * @param {{label: string, files?: object[]}[]} sprites
 * @param {object[]} jobs
 * @param {string} scope
 */
export function missingInScope(labels, sprites = [], jobs = [], scope = 'core') {
    const ready = new Set(sprites.filter(sprite => sprite.files?.length).map(sprite => sprite.label));
    const live = new Set(jobs.filter(isLiveSpriteJob).map(job => job.label));
    const wanted = getSpriteBatchScope(scope) === 'core' ? CORE_EXPRESSIONS.filter(label => labels.includes(label)) : labels;
    return [...new Set(wanted)].filter(label => !ready.has(label) && !live.has(label));
}

/** Totals for the queue card; only groups with live or failed work count towards them. */
export function queueSummary(jobs = []) {
    const failed = jobs.filter(job => job.status === 'failed');
    const live = jobs.filter(isLiveSpriteJob);
    const groups = new Set([...live, ...failed].map(job => job.groupId));
    const counted = jobs.filter(job => groups.has(job.groupId) && !['cancelled', 'superseded'].includes(job.status));
    const waiting = live.filter(job => job.status === 'queued');
    return {
        visible: live.length > 0 || failed.length > 0,
        total: counted.length,
        done: counted.filter(job => job.status === 'done').length,
        live: live.length,
        failed: failed.length,
        paused: live.length > 0 && waiting.length === live.length && waiting.every(job => job.paused),
        canPause: waiting.some(job => !job.paused),
        canResume: waiting.some(job => job.paused),
        error: failed.find(job => job.error)?.error || '',
    };
}

/** Polls quickly while pictures change, then slows down. */
export function nextPollDelay(previous, changed) {
    if (changed || !Number.isFinite(previous)) return SPRITE_POLL_MIN;
    return Math.min(SPRITE_POLL_MAX, Math.max(SPRITE_POLL_MIN, Math.round(previous * 1.5)));
}
