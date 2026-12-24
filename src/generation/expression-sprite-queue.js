import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import sanitize from 'sanitize-filename';

import { acceptJob, dismissJob, setJobState } from '../jobs/store.js';
import { decodeServerImage, encodeServerImage } from '../media-codecs.js';
import { initialiseRoleplayAccount, roleplayAccountBase, roleplayAccountStamp } from '../roleplay-store.js';
import { cleanSpriteImage, hasMeaningfulAlpha } from '../boxes-and-kitties/art/sprite-cleanup.js';
import { cleanSpriteBitmap, clearBackdropGlow, hasRepeatedFigure, spriteBackdropColour } from '../../public/scripts/extensions/expressions/sprite-pixels.js';
import {
    EXPRESSION_ART_CUES_LIMIT,
    EXPRESSION_SPRITE_BACKGROUNDS,
    EXPRESSION_SPRITE_POSES,
    buildExpressionSpriteEditPrompt,
    buildExpressionSpritePrompt,
    getExpressionSpriteEditNegative,
    getExpressionSpriteNegative,
    usesStandardSpritePrompt,
} from '../../public/scripts/extensions/expressions/sprite-prompts.js';
import { detectImageFormat } from '../../public/scripts/extensions/quick-image-gen/lib/image-metadata.js';
import { assertQuickImageGenConfigured } from './quick-image-gen-config.js';
import { supportsQuickImageEditing } from './quick-image-gen-edit.js';
import { generateQuickImageGenJobImage } from './quick-image-gen-job.js';
import { captureBoundQuickImageReferenceSources } from './quick-image-gen-reference.js';
import { readQuickImageGenSettings } from './quick-image-gen.js';
import { processSpriteModel } from './sprite-models.js';
import { publicErrorMessage, readSpriteFile, saveSpriteFiles, spriteFileStates, spriteFolderParts } from './sprite-storage.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

const PENDING = new Set(['queued', 'running', 'saving']);
const BASE_READY = new Set(['done', 'superseded']);
const ACTIONS = new Set(['pause', 'resume', 'cancel', 'retry']);
const MAX_LABELS = 64;
const MAX_FAILED = 200;
const FINISHED_MS = 60_000;
/** Large enough that the shared cutout never shrinks a picture the provider drew. */
const MAX_SPRITE_SIDE = 4096;

export const SPRITE_QUEUE_BASE_MISSING = uiText('The base picture did not finish, so this expression was not drawn. Retry to draw the base first.');
export const SPRITE_QUEUE_KEY_LEFT = uiText('The backdrop behind that sprite could not be removed cleanly, so it was not saved. Your current picture stays. Try again.');
export const SPRITE_QUEUE_REPEATED = uiText('The provider drew the same figure more than once, so the picture was not saved. Your current picture stays. Try again, or upload a picture with one figure.');
export const SPRITE_QUEUE_BASE_REPEATED = uiText('The base picture shows the same figure more than once, so nothing was drawn from it. Redraw the base, or upload one with a single figure.');
export const SPRITE_QUEUE_SUPERSEDED = uiText('A newer picture was saved while this one was being drawn, so the newer one was kept.');

const shortId = prefix => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const refuse = (message, { status = 400, code = 'SPRITE_DRAW_INVALID' } = {}) => {
    throw Object.assign(new Error(message), { status, code });
};

function record(value, field, allowed) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) refuse(`The ${field} is invalid.`);
    const unknown = Object.keys(value).find(key => !allowed.includes(key));
    if (unknown) refuse(`The ${field} has an unknown field: ${unknown.slice(0, 80)}.`);
    return value;
}

function text(value, field, limit) {
    if (value === undefined) return '';
    if (typeof value !== 'string' || value.length > limit) refuse(`The ${field} must be text of at most ${limit} characters.`);
    return value;
}

function choice(value, field, choices, fallback) {
    if (value === undefined) return fallback;
    if (!choices.includes(value)) refuse(`The ${field} is not one of the available choices.`);
    return value;
}

function flag(value, field, fallback = false) {
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') refuse(`The ${field} must be true or false.`);
    return value;
}

function folderName(name) {
    const parts = typeof name === 'string' ? spriteFolderParts(name) : null;
    if (!parts) refuse('The sprite folder name is invalid.');
    return parts.join('/');
}

function label(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 80) refuse(uiText('Each expression needs a name of 1 to 80 characters.'));
    return value;
}

function spriteStem(value) {
    if (typeof value !== 'string' || !value || value.length > 120 || value !== sanitize(value)) refuse('The sprite name is invalid.');
    return value;
}

function parseRequest(body) {
    record(body, 'request', ['name', 'labels', 'targets', 'context', 'options', 'cues', 'globalCues', 'replace', 'usePixaiReference']);
    const folder = folderName(body.name);
    if (!Array.isArray(body.labels) || !body.labels.length || body.labels.length > MAX_LABELS) refuse(formatLocaleSlots(uiText('Choose between 1 and ${0} expressions.'), MAX_LABELS));
    const labels = [...new Set(body.labels.map(label))];
    if (body.targets !== undefined && (!Array.isArray(body.targets) || body.targets.length > MAX_LABELS)) refuse('The selected pictures are invalid.');
    const targets = (body.targets ?? []).map(target => {
        record(target, 'selected picture', ['label', 'spriteName']);
        if (!labels.includes(target.label)) refuse('A selected picture does not belong to the chosen expressions.');
        return { label: target.label, spriteName: spriteStem(target.spriteName) };
    });
    const items = new Map();
    for (const name of labels) {
        const own = targets.filter(target => target.label === name);
        for (const item of own.length ? own : [{ label: name, spriteName: spriteStem(name) }]) items.set(item.spriteName, item);
    }
    if (items.size > MAX_LABELS) refuse(formatLocaleSlots(uiText('Choose between 1 and ${0} pictures.'), MAX_LABELS));

    const context = record(body.context ?? {}, 'character context', ['characterName', 'characterCard']);
    const options = record(body.options ?? {}, 'sprite options',
        ['framing', 'background', 'pose', 'promptTemplate', 'removeBackground', 'matting', 'upscale']);
    return {
        folder,
        items: [...items.values()],
        prompt: {
            characterName: text(context.characterName, 'character name', 120),
            characterCard: text(context.characterCard, 'character details', 2400),
            framing: choice(options.framing, 'sprite framing', ['bust', 'full_body'], 'bust'),
            background: choice(options.background, 'sprite background', EXPRESSION_SPRITE_BACKGROUNDS, 'green'),
            pose: choice(options.pose, 'pose', EXPRESSION_SPRITE_POSES, 'steady'),
            promptTemplate: text(options.promptTemplate, 'sprite prompt', 8000),
            cues: text(body.cues, 'art cues', EXPRESSION_ART_CUES_LIMIT),
            globalCues: text(body.globalCues, 'art cues for everyone', EXPRESSION_ART_CUES_LIMIT),
        },
        finish: {
            removeBackground: flag(options.removeBackground, 'background removal choice', true),
            matting: flag(options.matting, 'cutout choice'),
            upscale: choice(options.upscale, 'enlargement', [0, 2, 4], 0),
        },
        replace: flag(body.replace, 'replace choice'),
        usePixaiReference: flag(body.usePixaiReference, 'PixAI reference choice'),
    };
}

function usesReference(settings, usePixaiReference) {
    return supportsQuickImageEditing(settings) && (settings.provider !== 'pixai' || usePixaiReference);
}

function quickImageGenState(settings) {
    let available = true;
    let reason = '';
    try { assertQuickImageGenConfigured(settings); } catch (error) {
        available = false;
        reason = error.message;
    }
    return { available, reason, provider: String(settings.provider ?? ''), edit: available && supportsQuickImageEditing(settings), pixai: settings.provider === 'pixai' };
}

/** One saved provider request per picture, so a paid call is recorded before it is sent. */
async function runQuickImageGen({ directories, owner, settings, prompt, negative, editReference, textOnly, signal, fetchImpl }) {
    const { job } = acceptJob(directories, {
        owner, type: 'expression-sprite-qig', submissionKey: shortId('expression-sprite'), intent: { kind: 'expression-sprite' },
        label: 'Character Expressions sprite', automatic: true, mutating: false,
    });
    let finished = false;
    try {
        setJobState(directories, job.id, 'running');
        const image = await generateQuickImageGenJobImage({ directories, owner, job, signal }, {
            effectId: `expression-sprite-${job.id}`, prompt, negative,
            ...(editReference ? { editReference } : textOnly ? { textOnly: true }
                : { referenceSources: captureBoundQuickImageReferenceSources(directories, settings) }),
            ...(fetchImpl ? { fetch: fetchImpl } : {}),
        });
        finished = true;
        return Buffer.from(image.base64, 'base64');
    } finally {
        try {
            setJobState(directories, job.id, finished ? 'completed' : signal.aborted ? 'cancelled' : 'failed');
            dismissJob(directories, job.id);
        } catch (error) { console.warn('A finished sprite request could not be tidied away.', error); }
    }
}

async function finishSprite(bytes, { background, pose, promptTemplate }, { removeBackground, matting, upscale }, { processModel, signal }) {
    const keyed = background !== 'white';
    const centre = pose !== 'lively';
    const check = () => signal.throwIfAborted();
    let bitmap;
    if (keyed && !matting) {
        const cleaned = await cleanSpriteImage(bytes, {
            removeBackground: true, trimPadding: false, centre, maxWidth: MAX_SPRITE_SIDE, maxHeight: MAX_SPRITE_SIDE,
        });
        if (cleaned.keyLeft) refuse(SPRITE_QUEUE_KEY_LEFT, { status: 502, code: 'SPRITE_BACKDROP_LEFT' });
        const { data, width, height } = cleaned.image.bitmap;
        bitmap = { data: new Uint8ClampedArray(data), width, height };
        if (!cleaned.cutoutApplied && !hasMeaningfulAlpha(bitmap)) {
            cleanSpriteBitmap(bitmap, { removeBackground: true, flatKey: background, centre, check });
            if (!hasMeaningfulAlpha(bitmap)) refuse(SPRITE_QUEUE_KEY_LEFT, { status: 502, code: 'SPRITE_BACKDROP_LEFT' });
        } else if (cleaned.cutoutApplied) {
            clearBackdropGlow(bitmap, spriteBackdropColour(await decodeServerImage(bytes)), background, check);
        }
    } else {
        bitmap = await decodeServerImage(bytes);
        const mask = matting ? (await processModel('matting', bitmap, { signal })).data : undefined;
        cleanSpriteBitmap(bitmap, { mask, removeBackground: removeBackground || keyed, keyOnly: !removeBackground, centre, check });
    }
    check();
    // A custom prompt may ask for twins on purpose, so only the standard prompt is held to one figure.
    if (usesStandardSpritePrompt(promptTemplate) && hasRepeatedFigure(bitmap)) {
        refuse(SPRITE_QUEUE_REPEATED, { status: 502, code: 'SPRITE_FIGURE_REPEATED' });
    }
    if (upscale) bitmap = await processModel('upscale', { ...bitmap, scale: upscale }, { signal });
    check();
    return Buffer.from(await encodeServerImage(bitmap, 'png'));
}

export function createExpressionSpriteQueue({ runImage = runQuickImageGen, readSettings = readQuickImageGenSettings,
    processModel = processSpriteModel, fetchImpl, now = Date.now } = {}) {
    const queues = new Map();

    function queueFor(directories) {
        if (!queues.has(directories.root)) queues.set(directories.root, { jobs: [], draining: null });
        return queues.get(directories.root);
    }

    function tidy(queue) {
        const oldest = now() - FINISHED_MS;
        // A failure stays until it is retried, cancelled or drawn again, so its reason can still be read later.
        const failed = queue.jobs.filter(job => job.status === 'failed').slice(-MAX_FAILED);
        queue.jobs = queue.jobs.filter(job => PENDING.has(job.status) || failed.includes(job)
            || job.status !== 'failed' && job.finishedAt > oldest);
    }

    const publicJob = job => ({
        jobId: job.jobId, groupId: job.groupId, label: job.label, spriteName: job.spriteName, status: job.status, paused: job.paused,
        error: job.error, isBase: job.isBase, baseJobId: job.base?.jobId ?? null, replace: job.replace, createdAt: job.createdAt,
    });

    function settle(job, status, error = null) {
        Object.assign(job, { status, error, finishedAt: now() });
    }

    const fileState = (job, states = spriteFileStates(job.directories, job.folder)) => {
        const file = states.find(item => item.stem === job.spriteName);
        return file ? `${file.filename}:${file.size}:${file.mtimeMs}` : null;
    };

    /** A missing face must still be missing; a redraw must still replace the picture it was asked about. */
    const overtaken = job => fileState(job) !== job.before;

    function referenceFile(directories, folder, spriteName = null) {
        const states = spriteFileStates(directories, folder);
        return spriteName ? states.find(item => item.stem === spriteName)
            : states.find(item => item.stem === 'neutral') ?? states.find(item => item.label === 'neutral');
    }

    async function editReferenceFor(job, settings) {
        if (job.label === 'neutral' || !usesReference(settings, job.usePixaiReference)) return null;
        const file = referenceFile(job.directories, job.folder, job.base?.spriteName);
        const bytes = file && readSpriteFile(job.directories, job.folder, file.filename);
        const format = bytes && detectImageFormat(bytes);
        if (!format) return null;
        if (usesStandardSpritePrompt(job.prompt.promptTemplate)) {
            const bitmap = await decodeServerImage(bytes).catch(() => null);
            if (bitmap && hasRepeatedFigure(bitmap)) refuse(SPRITE_QUEUE_BASE_REPEATED, { status: 409, code: 'SPRITE_FIGURE_REPEATED' });
        }
        return `data:${format.mime};base64,${bytes.toString('base64')}`;
    }

    async function draw(job) {
        const settings = readSettings(job.directories);
        const { background, pose } = job.prompt;
        const { signal } = job.controller;
        const request = editReference => {
            const negative = editReference ? getExpressionSpriteEditNegative(background, pose) : getExpressionSpriteNegative(background, pose);
            return runImage({
                directories: job.directories, owner: job.owner, settings, signal, fetchImpl,
                prompt: editReference ? buildExpressionSpriteEditPrompt(job.label, job.prompt) : buildExpressionSpritePrompt(job.label, job.prompt),
                negative: [settings.negativePrompt, negative].filter(Boolean).join(', '),
                editReference: editReference ?? undefined,
                // PixAI's reference mode drops LoRAs, the negative prompt and the size, so it is only used when asked for.
                textOnly: !editReference && settings.provider === 'pixai' && !job.usePixaiReference,
            });
        };
        const reference = await editReferenceFor(job, settings);
        signal.throwIfAborted();
        const bytes = await request(reference);
        signal.throwIfAborted();
        job.status = 'saving';
        const finished = await finishSprite(bytes, job.prompt, job.finish, { processModel, signal });
        if (overtaken(job)) return settle(job, 'superseded', SPRITE_QUEUE_SUPERSEDED);
        const count = saveSpriteFiles(job.directories, job.folder, [{ filename: `${job.spriteName}.png`, bytes: finished }],
            { overwrite: job.replace, account: job.account });
        settle(job, count ? 'done' : 'superseded', count ? null : SPRITE_QUEUE_SUPERSEDED);
    }

    async function drain(queue) {
        for (;;) {
            const job = queue.jobs.find(item => item.status === 'queued' && !item.paused && !PENDING.has(item.base?.status));
            if (!job) return;
            if (job.base && !BASE_READY.has(job.base.status)) {
                settle(job, 'failed', SPRITE_QUEUE_BASE_MISSING);
                continue;
            }
            job.status = 'running';
            try {
                // Checked before paying: an upload may have arrived while this face waited its turn.
                if (overtaken(job)) settle(job, 'superseded', SPRITE_QUEUE_SUPERSEDED);
                else await draw(job);
            } catch (error) {
                if (job.controller.signal.aborted) settle(job, 'cancelled');
                else settle(job, 'failed', publicErrorMessage(error) || uiText('The picture could not be drawn. Try again.'));
            }
        }
    }

    function start(queue) {
        queue.draining ??= drain(queue).finally(() => { queue.draining = null; });
    }

    function enqueue(directories, owner, body) {
        const { folder, items, prompt, finish, replace, usePixaiReference } = parseRequest(body);
        const settings = readSettings(directories);
        const { available, reason } = quickImageGenState(settings);
        if (!available) refuse(formatLocaleSlots(uiText('Quick Image Gen is not ready: ${0} Set it up, then draw again.'), reason), { status: 409, code: 'QIG_NOT_READY' });
        if (!roleplayAccountBase(directories)) initialiseRoleplayAccount({ owner, directories });
        const account = roleplayAccountStamp(roleplayAccountBase(directories));

        const queue = queueFor(directories);
        tidy(queue);
        const states = spriteFileStates(directories, folder);
        const rank = item => item.label !== 'neutral' ? 2 : item.spriteName === 'neutral' ? 0 : 1;
        const groupId = shortId('expr');
        const jobs = [];
        let base = null;
        for (const item of [...items].sort((a, b) => rank(a) - rank(b))) {
            const isNeutral = item.label === 'neutral';
            const live = queue.jobs.find(job => job.folder === folder && job.spriteName === item.spriteName && PENDING.has(job.status));
            if (live) {
                if (isNeutral) base ??= live;
                continue;
            }
            const job = {
                ...item, jobId: shortId('exprjob'), groupId, folder, directories, owner: roleplayAccountBase(directories).owner, account,
                status: 'queued', paused: false, error: null, isBase: isNeutral && !base, base: isNeutral ? null : base, replace, usePixaiReference,
                prompt, finish, createdAt: new Date(now()).toISOString(), finishedAt: 0, controller: new AbortController(),
            };
            job.before = replace ? fileState(job, states) : null;
            if (isNeutral) base ??= job;
            jobs.push(job);
        }
        const drawn = new Set(jobs.map(job => job.spriteName));
        queue.jobs = queue.jobs.filter(job => job.folder !== folder || !drawn.has(job.spriteName) || job.status !== 'failed').concat(jobs);
        const hasReference = usesReference(settings, usePixaiReference) && Boolean(base || referenceFile(directories, folder));
        start(queue);
        return { groupId, jobs: jobs.map(publicJob), requests: jobs.length, reference: hasReference ? 'base' : 'description' };
    }

    function control(directories, body) {
        const { name, groupId, action } = record(body, 'request', ['name', 'groupId', 'action']);
        const folder = folderName(name);
        if (!ACTIONS.has(action)) refuse('Choose pause, resume, cancel or retry.');
        if (groupId !== undefined && typeof groupId !== 'string') refuse('The batch is invalid.');
        const queue = queueFor(directories);
        const group = queue.jobs.filter(job => job.folder === folder && (groupId === undefined || job.groupId === groupId));
        if (action === 'retry') {
            const failed = group.filter(job => job.status === 'failed');
            // A cancelled or failed base is drawn again before the faces that wait for it.
            const bases = failed.map(job => job.base).filter(base => base && !PENDING.has(base.status) && !BASE_READY.has(base.status));
            const again = [...new Set([...bases, ...failed])];
            const states = again.length ? spriteFileStates(directories, folder) : [];
            for (const job of again) {
                Object.assign(job, { status: 'queued', paused: false, error: null, finishedAt: 0, controller: new AbortController() });
                job.before = job.replace ? fileState(job, states) : null;
            }
            queue.jobs = [...queue.jobs.filter(job => !again.includes(job)), ...again];
        }
        for (const job of group) {
            if (action === 'pause' && job.status === 'queued') job.paused = true;
            if (action === 'resume') job.paused = false;
            if (action === 'cancel' && (PENDING.has(job.status) || job.status === 'failed')) {
                job.controller.abort();
                settle(job, 'cancelled');
            }
        }
        start(queue);
        return list(directories, folder);
    }

    function list(directories, name) {
        const folder = folderName(name);
        const queue = queueFor(directories);
        tidy(queue);
        const jobs = queue.jobs.filter(job => job.folder === folder);
        return { jobs: jobs.map(publicJob), pending: jobs.filter(job => PENDING.has(job.status)).length, qig: quickImageGenState(readSettings(directories)) };
    }

    return { enqueue, control, list, idle: async directories => { await queueFor(directories).draining; } };
}

export const expressionSpriteQueue = createExpressionSpriteQueue();
