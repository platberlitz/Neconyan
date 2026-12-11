import { getRequestHeaders } from '../../script.js';
import { formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';
import { getCurrentUserHandle } from '../user.js';

const BASE = '/api/scratchpad';
const unconfirmedSends = new Map();
const MAX_UNCONFIRMED_SENDS = 32;

export class ScratchpadRequestError extends Error {
    constructor(message, { status = 0, code = '', network = false } = {}) {
        super(message);
        this.name = 'ScratchpadRequestError';
        this.status = status;
        this.code = code;
        this.network = network;
    }
}

export function newSubmissionKey() {
    const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `scratchpad:${id}`.replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 120);
}

function headers() {
    return {
        ...getRequestHeaders(),
        'Content-Type': 'application/json',
        'X-Neconyan-Account': getCurrentUserHandle(),
    };
}

async function post(path, body, { signal } = {}) {
    let response;
    try {
        response = await fetch(`${BASE}${path}`, {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify(body ?? {}),
            cache: 'no-store',
            signal,
        });
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        throw new ScratchpadRequestError(uiText('Scratchpad could not reach the server. Check your connection and try again.'), { network: true });
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        throw new ScratchpadRequestError(payload?.message || formatLocaleSlots(uiText('Scratchpad request failed (${0}).'), response.status), {
            status: response.status,
            code: payload?.code || '',
        });
    }
    return payload ?? {};
}

export const readBucket = (source, options) => post('/bucket', { source }, options);
export const readNotebookContext = (source, sessionId) => post('/notes/context', { source, sessionId });
export const readAppEvidence = () => post('/evidence', {});
export const readAdminAppEvidence = () => post('/evidence/admin', {});
export const readLastPrompt = source => post('/last-prompt', { source });
export const readMewmoryContext = (source, sessionId) => post('/mewmory/context', { source, sessionId });
export const readMewmoryRecord = (source, sessionId, recordId) => post('/mewmory/record', { source, sessionId, recordId });
export const correctMewmoryRecord = (source, sessionId, recordId, correction) => post('/mewmory/correct', { source, sessionId, recordId, correction });
export const reviewMewmoryCreation = body => post('/mewmory/create/review', body);
export const saveMewmoryCreation = body => post('/mewmory/create/save', body);
export const undoMewmoryCreation = body => post('/mewmory/create/undo', body);
export const readNotebookProposal = (source, sessionId, messageId, index) => post('/notes/proposal', { source, sessionId, messageId, index });
export const decideNotebookProposal = (source, sessionId, messageId, index, proposalHash, decision) => post('/notes/decide', { source, sessionId, messageId, index, proposalHash, decision });
export const readPrompt = body => post('/prompt', body);
export const readAssistants = () => post('/assistants');
export const saveAssistant = (assistant, expectedRevision, card) => post('/assistants/save', { assistant, expectedRevision, card });
export const deleteAssistant = (id, expectedRevision) => post('/assistants/delete', { id, expectedRevision });
export const readInstructions = () => post('/instructions');
export const updateInstructions = (instructions, expectedRevision) => post('/instructions/update', { instructions, expectedRevision });
export const readQuickPrompts = () => post('/quick-prompts');
export const updateQuickPrompts = (prompts, expectedRevision) => post('/quick-prompts/update', { prompts, expectedRevision });
export const readContextSetups = () => post('/context-setups');
export const updateContextSetups = (setups, expectedRevision) => post('/context-setups/update', { setups, expectedRevision });
export const readWebSearch = () => post('/web-search', {});
export const updateWebSearch = (webSearch, expectedRevision) => post('/web-search/update', { webSearch, expectedRevision });
export const createSession = (source, input) => post('/session/create', { source, ...input });
export const importSession = (source, session) => post('/session/import', { source, session });
export const searchSessions = query => post('/search', { query });
export const branchSession = (source, sessionId, messageId) => post('/session/branch', { source, sessionId, messageId });
export const copySession = (source, list, sessionId) => post('/search/copy', { source, list, sessionId });
export const updateSession = (source, sessionId, changes) => post('/session/update', { source, sessionId, changes });
export const deleteSession = (source, sessionId) => post('/session/delete', { source, sessionId });
export const activateSession = (source, sessionId) => post('/session/activate', { source, sessionId });
export const updateCleanup = (source, cleanup) => post('/cleanup', { source, cleanup });
export const clearSession = (source, sessionId) => post('/session/clear', { source, sessionId });
export const updateMessage = (source, sessionId, messageId, text) => post('/message/update', { source, sessionId, messageId, text });
export const swipeMessage = (source, sessionId, messageId, index) => post('/message/swipe', { source, sessionId, messageId, index });
export const deleteMessage = (source, sessionId, messageId) => post('/message/delete', { source, sessionId, messageId });
export const keepComparedReply = (source, sessionId, messageId) => post('/message/keep-compared', { source, sessionId, messageId });
export const markProposal = (source, sessionId, messageId, index, state) => post('/proposal/mark', { source, sessionId, messageId, index, state });
export const recordSavedChange = (source, entry, { markApplied = true } = {}) => post('/history/record', { source, entry, markApplied });
export const markChangeUndone = (source, entryId) => post('/history/undo', { source, entryId });

function isConfirmedFailure(error) {
    // An unstructured 5xx may be from a proxy after the job was accepted.
    return error.status >= 400 && (error.status < 500 || (error.code?.startsWith?.('SCRATCHPAD_') && error.code !== 'SCRATCHPAD_FAILED'));
}

// A Story Studio manuscript can be 1.5 MiB, so the key carries a short fingerprint of its text instead of a copy.
function manuscriptFingerprint(manuscript) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < manuscript.length; index++) {
        hash ^= manuscript.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `${manuscript.length}:${hash.toString(36)}`;
}

/**
 * Names the reply that a retry may reuse: the same account, session, text and mode,
 * carrying the same Story Studio manuscript.
 */
export function replyRetryKey(body, userHandle = getCurrentUserHandle()) {
    const source = body.source;
    const generalContext = source?.kind === 'general' ? [source.avatar || '', source.contextMode || '', source.personaId || ''] : [];
    const studio = body?.storyStudio === true;
    return JSON.stringify([userHandle, source?.kind, source?.key, generalContext, body?.sessionId,
        body?.regenerate || '', body?.text || '', body?.attachments ?? [], body?.replyTo || '', body?.discuss === true, body?.rehearsal === true,
        studio, ...(studio && body.studioSpeaker ? [body.studioSpeaker, source?.scope] : []), studio && typeof body.manuscript === 'string' ? manuscriptFingerprint(body.manuscript) : '']);
}

/** Retry an uncertain acceptance with its original identity and context. */
export async function sendReply(body) {
    const key = replyRetryKey(body);
    let request = unconfirmedSends.get(key);
    // Fingerprints can collide, so a stored request is reused only when it holds the very same manuscript.
    if (request && request.manuscript !== body.manuscript) request = undefined;
    if (!request) {
        if (unconfirmedSends.size >= MAX_UNCONFIRMED_SENDS) {
            throw new ScratchpadRequestError(uiText('Several replies could not be confirmed. Reload the page and check those sessions before sending more.'));
        }
        request = structuredClone(body);
        unconfirmedSends.set(key, request);
    }
    const forget = () => {
        if (unconfirmedSends.get(key) === request) unconfirmedSends.delete(key);
    };
    try {
        const result = await post('/send', request);
        if (!result?.job?.id || !result?.bucket) {
            throw new ScratchpadRequestError(uiText('Scratchpad could not confirm the reply. Try sending again to check the original request.'), { network: true });
        }
        forget();
        return result;
    } catch (error) {
        if (isConfirmedFailure(error)) forget();
        throw error;
    }
}

export const readImageAvailability = () => post('/images/availability', {});
export const readAvatarReview = (source, sessionId, messageId, index, picture) => post('/images/avatar-review', { source, sessionId, messageId, index, picture });

const unconfirmedImages = new Map();
export async function generateImage(body) {
    const key = JSON.stringify([getCurrentUserHandle(), body.source?.kind, body.source?.key, body.sessionId, body.messageId, body.index]);
    const request = unconfirmedImages.get(key) ?? structuredClone(body);
    if (!unconfirmedImages.has(key) && unconfirmedImages.size >= MAX_UNCONFIRMED_SENDS) throw new ScratchpadRequestError(uiText('Check the earlier image jobs before submitting more images.'));
    unconfirmedImages.set(key, request);
    const forget = () => {
        if (unconfirmedImages.get(key) === request) unconfirmedImages.delete(key);
    };
    try {
        const result = await post('/images/generate', request);
        if (!result?.job?.id || !result?.bucket) throw new ScratchpadRequestError(uiText('The image acceptance could not be confirmed. Retry to check the original request.'), { network: true });
        forget();
        return result;
    } catch (error) {
        if (isConfirmedFailure(error)) forget();
        throw error;
    }
}

export async function cancelReply(jobId) {
    const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ reason: 'Stopped from Scratchpad.' }),
        cache: 'no-store',
    }).catch(() => null);
    return Boolean(response?.ok);
}

/**
 * Follows the live text of one reply. Calls onPreview with { stage, text, reasoning }
 * and onDone with { state, error } once the reply settles. Returns a stop function.
 */
export function watchReply(jobId, { onPreview, onDone } = {}) {
    const controller = new AbortController();
    let finished = false;
    const finish = value => {
        if (finished) return;
        finished = true;
        onDone?.(value);
    };
    (async () => {
        try {
            const response = await fetch(`${BASE}/preview/${encodeURIComponent(jobId)}`, {
                headers: headers(),
                cache: 'no-store',
                signal: controller.signal,
            });
            if (!response.ok || !response.body) {
                finish({ state: 'unknown' });
                return;
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let split;
                while ((split = buffer.indexOf('\n\n')) >= 0) {
                    const frame = buffer.slice(0, split);
                    buffer = buffer.slice(split + 2);
                    const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('');
                    if (!data) continue;
                    let event;
                    try {
                        event = JSON.parse(data);
                    } catch {
                        continue;
                    }
                    if (event.preview) onPreview?.(event.preview);
                    else if (event.stage) onPreview?.(event);
                    if (event.state) finish(event);
                }
            }
            finish({ state: 'unknown' });
        } catch (error) {
            if (error?.name !== 'AbortError') finish({ state: 'unknown' });
        }
    })();
    return () => {
        finished = true;
        controller.abort();
    };
}
