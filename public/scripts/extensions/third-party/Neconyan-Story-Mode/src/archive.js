/**
 * Passage Archive. Taking a passage out of the story keeps its text, its versions
 * and enough about its neighbours to put it back in the right place later. The
 * archive lives in the Story Studio sidecar (`/api/story-studio/state/*`), never in
 * account storage or message extras; when the sidecar cannot save, nothing is removed.
 */

import { escapeHtml } from '../../../../scratchpad/escape-html.js';
import * as api from './api.js';
import { CHAT_KEY, countWords, isManuscriptBlock, textRevision } from './core.js';
import { h } from './dom.js';
import { newEntryId } from './binder.js';
import { assertCurrentSource, captureSource, fetchStudioState, saveStudioState, sourceIsCurrent, stateLocator, validArchive } from './state-contract.js';

export const ARCHIVE_RESTORE_MODES = Object.freeze(['original', 'end']);
const PREVIEW_CHARS = 160;

function node(tag, className, text = '', attrs = {}, children = []) {
    const element = h(tag, className, text, attrs ?? {});
    element.append(...children);
    return element;
}

// ---------------------------------------------------------------- pure helpers

/** Short id built from the clock and Math.random, since older WebViews lack a UUID helper. */
export function newArchiveId() {
    return `arc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Revision of the text next to a passage, or '' at the edge of the chat. */
function neighbourRevision(chat, index) {
    const message = Array.isArray(chat) ? chat[index] : null;
    return message ? textRevision(String(message.mes ?? '')) : '';
}

/** Title of the chapter a passage sits under, from the outline. */
export function chapterTitleAt(outline, mesId) {
    let best = null;
    for (const entry of Array.isArray(outline) ? outline : []) {
        if (entry?.kind !== 'chapter' || !(Number(entry.anchor) <= mesId)) continue;
        if (!best || Number(entry.anchor) >= Number(best.anchor)) best = entry;
    }
    return best ? String(best.title ?? '') : '';
}

/**
 * Builds the archive record for chat[mesId]. Prose is kept once: `text` and
 * `swipes` carry it, `message` keeps everything else the host needs to put it back.
 */
export function makeArchiveEntry(chat, mesId, { reason = '', chapterTitle = '', id = newArchiveId(), at = new Date().toISOString() } = {}) {
    const message = Array.isArray(chat) ? chat[mesId] : null;
    if (!message) return null;
    const rest = structuredClone(message);
    delete rest.mes;
    delete rest.swipes;
    const swipes = Array.isArray(message.swipes) ? message.swipes.map(text => String(text ?? '')) : [];
    return {
        id,
        archivedAt: at,
        reason: String(reason ?? '').trim(),
        originalIndex: mesId,
        chapterTitle: String(chapterTitle ?? ''),
        beforeAnchorRev: neighbourRevision(chat, mesId - 1),
        afterAnchorRev: neighbourRevision(chat, mesId + 1),
        text: String(message.mes ?? ''),
        swipes,
        swipeId: Number.isInteger(message.swipe_id) ? message.swipe_id : 0,
        message: rest,
    };
}

/** Rebuilds a host chat message from an archive record. */
export function restoredMessage(entry) {
    const message = structuredClone(entry?.message ?? {});
    message.mes = String(entry?.text ?? '');
    if (Array.isArray(entry?.swipes) && entry.swipes.length) {
        message.swipes = entry.swipes.slice();
        const swipeId = Number(entry.swipeId);
        message.swipe_id = Number.isInteger(swipeId) && swipeId >= 0 && swipeId < message.swipes.length ? swipeId : 0;
        message.swipes[message.swipe_id] = message.mes;
    } else {
        delete message.swipes;
        delete message.swipe_id;
        delete message.swipe_info;
    }
    return message;
}

/**
 * Where a restored passage goes. 'end' appends; 'original' looks for the passage
 * that used to sit before it, then the one after it, and falls back to the old index.
 */
export function findRestoreIndex(chat, entry, mode = 'original') {
    const list = Array.isArray(chat) ? chat : [];
    if (mode === 'end') return list.length;
    const revisions = list.map(message => textRevision(String(message?.mes ?? '')));
    if (entry?.beforeAnchorRev) {
        const before = revisions.indexOf(entry.beforeAnchorRev);
        if (before >= 0) return before + 1;
    }
    if (entry?.afterAnchorRev) {
        const after = revisions.indexOf(entry.afterAnchorRev);
        if (after >= 0) return after;
    }
    const index = Number(entry?.originalIndex);
    if (!Number.isInteger(index) || index < 0) return list.length;
    return Math.min(index, list.length);
}

export function normalizeArchive(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(entry => entry && typeof entry === 'object' && typeof entry.id === 'string' && typeof entry.text === 'string');
}

export function archivePreview(entry) {
    const text = String(entry?.text ?? '').replace(/\s+/g, ' ').trim();
    return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1).trimEnd()}\u2026` : text;
}

// ---------------------------------------------------------------- sidecar

/** Which chat the sidecar state belongs to, in the server's locator shape. */
export function sidecarIdentity(context = api.ctx(), chatId = undefined) {
    return stateLocator(context, chatId);
}

const current = source => sourceIsCurrent(source, api.ctx());
let cache;
let pendingRead;
let operation;
const unfinished = new WeakMap();

function remember(source, state) {
    assertCurrentSource(source, api.ctx());
    cache = { source, state };
    return state;
}

export async function readArchiveState(source, force = false) {
    assertCurrentSource(source, api.ctx());
    if (pendingRead && current(pendingRead.source)) return pendingRead.promise;
    if (!force && cache && current(cache.source)) return cache.state;
    const read = { source };
    read.promise = fetchStudioState({ source, getContext: api.ctx }).then(state => {
        if (pendingRead !== read) throw new Error('The archive was refreshed.');
        return remember(source, state);
    }).catch(error => {
        if (pendingRead === read) cache = undefined;
        throw error;
    }).finally(() => {
        if (pendingRead === read) pendingRead = undefined;
    });
    pendingRead = read;
    return read.promise;
}

export async function loadArchive({ force = false, source = captureSource(api.ctx()) } = {}) {
    return (await readArchiveState(source, force)).archive;
}

export function cachedArchive() {
    return cache && current(cache.source) ? cache.state.archive : [];
}

export function archiveAvailable() {
    return Boolean(cache && current(cache.source));
}

export async function replaceArchive(source, state, archive) {
    if (!validArchive(archive)) throw new Error('Check for duplicate passages or a full archive. The archive holds 200 passages.');
    const saved = await saveStudioState({ archive }, { source, getContext: api.ctx, expectedRevisions: state.revisions });
    if (JSON.stringify(saved.archive) !== JSON.stringify(archive)) throw new Error('The server did not confirm the archive update.');
    return remember(source, saved);
}

export async function setArchivedCount(source, count) {
    assertCurrentSource(source, api.ctx());
    const context = api.ctx();
    const metadata = context.chatMetadata;
    if (!metadata) return;
    const state = metadata[CHAT_KEY] ??= {};
    const counts = state.counts ??= {};
    if (counts.archived === count) return;
    counts.archived = count;
    if (await context.saveMetadata?.({ throwOnError: true }) !== true) throw new Error('The archive count could not be saved.');
}

function startOperation() {
    if ((operation && current(operation)) || api.isBusy?.()) return null;
    operation = captureSource(api.ctx());
    return operation;
}

function recoveryNotice(source, error) {
    if (current(source)) api.toast?.('error', error?.message || 'Refresh the archive and retry.');
}

/** A lost acknowledgement can be retried only with the original message reference and entry ID. */
export async function archivePassage(mesId, reason = '') {
    const source = startOperation();
    if (!source) return null;
    try {
        const context = api.ctx();
        const message = source.chat?.[mesId];
        if (!isManuscriptBlock(message)) return null;
        if (await api.finishOpenEdit?.() === false) throw new Error('Finish the open edit before changing the story.');
        assertCurrentSource(source, api.ctx());
        if (source.chat[mesId] !== message) throw new Error('The passage moved. Select it again.');
        const snapshot = JSON.stringify(message);
        const unchanged = () => current(source) && source.chat[mesId] === message && JSON.stringify(message) === snapshot;
        let state = await readArchiveState(source, true);
        if (!unchanged()) throw new Error('The passage changed. Review it before archiving.');
        let attempt = unfinished.get(message);
        if (attempt && (!current(attempt.source) || attempt.snapshot !== snapshot || attempt.entry.originalIndex !== mesId)) attempt = null;
        if (!attempt) {
            if (state.archive.some(entry => entry.pendingDeletion && entry.text === message.mes)) {
                throw new Error('A recovery copy already exists. Review it in the archive before removing this passage.');
            }
            const entry = makeArchiveEntry(source.chat, mesId, { reason, chapterTitle: chapterTitleAt(api.getStoryMeta?.()?.outline, mesId) });
            entry.pendingDeletion = true;
            attempt = { entry, source, snapshot };
            unfinished.set(message, attempt);
        }
        const { entry } = attempt;
        const stored = state.archive.find(item => item.id === entry.id);
        if (stored && JSON.stringify(stored) !== JSON.stringify(entry)) throw new Error('The archive copy changed. Review it before removing this passage.');
        if (!stored) state = await replaceArchive(source, state, [...state.archive, entry]);
        if (!unchanged()) throw new Error('The archive copy is saved. The passage changed before deletion.');
        const deleted = await context.deleteMessage?.(mesId, undefined, false, { confirmSaved: true, isCurrent: unchanged });
        assertCurrentSource(source, api.ctx());
        if (deleted !== true) throw new Error('The archive holds a recovery copy. Refresh the story to check whether the passage was removed.');
        const complete = { ...entry };
        delete complete.pendingDeletion;
        state = await replaceArchive(source, state, state.archive.map(item => item.id === entry.id ? complete : item));
        unfinished.delete(message);
        await setArchivedCount(source, state.archive.length);
        return complete;
    } catch (error) {
        recoveryNotice(source, error);
        return null;
    } finally {
        if (operation === source) operation = null;
    }
}

function matchesArchivedCopy(live, entry, context) {
    const expected = restoredMessage(entry);
    const actual = structuredClone(live);
    expected.name ||= (expected.is_user ? context.name1 : context.name2) || 'Narrator';
    expected.extra = { ...expected.extra, storyStudioArchiveId: entry.id };
    const copiedMarker = live.swipe_info?.[live.swipe_id]?.extra?.storyStudioArchiveId === entry.id;
    if (!expected.swipes && Array.isArray(live.swipes) && !expected.is_user && !expected.extra.isSmallSys) {
        // Opening the swipe counter materializes one version of a sparse host message.
        expected.swipes = [expected.mes];
        expected.swipe_id = 0;
        expected.swipe_info = [{
            send_date: expected.send_date,
            gen_started: expected.gen_started,
            gen_finished: expected.gen_finished,
            extra: copiedMarker ? { ...expected.extra } : {},
        }];
    } else if (copiedMarker && expected.swipe_info?.[expected.swipe_id]) {
        const active = expected.swipe_info[expected.swipe_id];
        active.extra = { ...active.extra, storyStudioArchiveId: entry.id };
    }
    // Restore assigns a fresh host identity when the archived one is missing or already in use.
    delete expected.mewmory_id;
    delete actual.mewmory_id;
    const sorted = (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
    return JSON.stringify(actual, sorted) === JSON.stringify(expected, sorted);
}

export async function restoreArchivedPassage(archiveId, mode = 'original') {
    const source = startOperation();
    if (!source) return -1;
    try {
        const context = api.ctx();
        if (await api.finishOpenEdit?.() === false) throw new Error('Finish the open edit before changing the story.');
        assertCurrentSource(source, api.ctx());
        const state = await readArchiveState(source, true);
        assertCurrentSource(source, api.ctx());
        const entry = state.archive.find(item => item.id === archiveId);
        const chat = source.chat;
        if (!entry || !Array.isArray(chat)) return -1;
        const marked = chat.filter(item => item.extra?.storyStudioArchiveId === archiveId);
        if (marked.length > 1) throw new Error('This passage has multiple restored copies. Review them before discarding the archive.');
        if (entry.pendingDeletion && !marked.length && chat.some(item => item.mes === entry.text)) {
            throw new Error('A matching passage is still in this story. Check it before restoring the recovery copy.');
        }
        if (marked.length && !matchesArchivedCopy(marked[0], entry, context)) {
            throw new Error('The restored passage differs from the archived original. Both copies have been kept.');
        }
        let message = marked[0];
        let index = chat.indexOf(message);
        if (!message) {
            index = findRestoreIndex(chat, entry, ARCHIVE_RESTORE_MODES.includes(mode) ? mode : 'original');
            message = restoredMessage(entry);
            // Older bundles may carry only prose. A listable host message also needs a speaker.
            if (!message.name) message.name = (message.is_user ? context.name1 : context.name2) || 'Narrator';
            if (!/^[a-zA-Z0-9-]{1,80}$/.test(message.mewmory_id || '') || chat.some(item => item.mewmory_id === message.mewmory_id)) {
                message.mewmory_id = newEntryId('restore');
            }
            message.extra = { ...message.extra, storyStudioArchiveId: archiveId };
            chat.splice(index, 0, message);
        }
        const snapshot = JSON.stringify(message);
        const unchanged = () => current(source) && chat[index] === message && JSON.stringify(message) === snapshot;
        try {
            if (await context.saveChat?.({ throwOnError: true }) !== true) throw new Error('The restore was not confirmed. The passage is still in the archive.');
        } catch (error) {
            if (!marked.length && unchanged()) chat.splice(index, 1);
            throw error;
        }
        if (!unchanged()) throw new Error('The restored passage changed. Its recovery copy remains in the archive.');
        const saved = await replaceArchive(source, state, state.archive.filter(item => item.id !== archiveId));
        await setArchivedCount(source, saved.archive.length);
        assertCurrentSource(source, api.ctx());
        await context.reloadCurrentChat?.();
        return index;
    } catch (error) {
        recoveryNotice(source, error);
        return -1;
    } finally {
        if (operation === source) operation = null;
    }
}

export async function discardArchivedPassage(archiveId, source = captureSource(api.ctx())) {
    try {
        const state = await readArchiveState(source, true);
        const archive = state.archive.filter(item => item.id !== archiveId);
        if (archive.length === state.archive.length) return false;
        await replaceArchive(source, state, archive);
        await setArchivedCount(source, archive.length);
        return true;
    } catch (error) {
        recoveryNotice(source, error);
        return false;
    }
}

// ---------------------------------------------------------------- binder panel

function entryNode(entry, { onChange, source }) {
    const words = countWords(entry.text);
    const meta = [entry.pendingDeletion ? 'Recovery copy' : '', entry.chapterTitle, `${words} ${words === 1 ? 'word' : 'words'}`, entry.reason].filter(Boolean).join(' \u00b7 ');
    const act = (label, title, className, run) => h('button', `menu_button sbstory-archive-action ${className}`, label, {
        type: 'button',
        title,
        'aria-label': title,
        onclick: async () => {
            if (!current(source)) return;
            await run();
            if (current(source)) onChange?.();
        },
    });
    return node('div', 'sbstory-archive-entry', '', { dataset: { sbstoryArchive: entry.id } }, [
        h('p', 'sbstory-archive-text', archivePreview(entry), { 'data-i18n-ignore': true }),
        h('p', 'sbstory-archive-meta', meta, { 'data-i18n-ignore': true }),
        node('div', 'sbstory-archive-actions', '', {}, [
            act('Restore', 'Put this passage back where it was', 'sbstory-archive-restore', () => restoreArchivedPassage(entry.id, 'original')),
            act('Restore at end', 'Put this passage back at the end of the story', 'sbstory-archive-restore-end', () => restoreArchivedPassage(entry.id, 'end')),
            act('Discard', 'Remove this passage from the archive for good', 'sbstory-archive-discard', async () => {
                const confirmed = await confirmPopup('Remove this passage from the archive for good?');
                if (confirmed && current(source)) await discardArchivedPassage(entry.id, source);
            }),
        ]),
    ]);
}

/** Asks with plain text: names in the text show as written. */
export async function confirmPopup(text) {
    const context = api.ctx();
    if (typeof context?.callGenericPopup !== 'function') return globalThis.confirm?.(text) ?? false;
    const result = await context.callGenericPopup(escapeHtml(text), context.POPUP_TYPE?.CONFIRM ?? 2);
    return Boolean(result) && result !== (context.POPUP_RESULT?.NEGATIVE ?? 0);
}

/** Fills the Archive view of the binder. */
export async function renderArchive(panel, { onChange } = {}) {
    if (!panel) return;
    const source = captureSource(api.ctx());
    let state;
    let failure;
    try {
        state = await readArchiveState(source);
    } catch (error) {
        failure = error;
        if (!current(source) || !panel.isConnected) return;
    }
    if (!current(source) || !panel.isConnected) return;
    const list = state?.archive ?? [];
    const signature = JSON.stringify([source.key, state?.revisions.archive]);
    if (panel.dataset.sbstoryKey === signature) return;
    panel.dataset.sbstoryKey = signature;
    const rerender = () => {
        delete panel.dataset.sbstoryKey;
        onChange?.();
    };
    panel.replaceChildren();
    if (!state) {
        const retry = h('button', 'menu_button sbstory-archive-action', 'Refresh', { type: 'button',
            onclick: () => { if (current(source)) void renderArchive(panel, { onChange }); } });
        panel.append(h('p', 'sbstory-empty', failure?.message || 'The archive needs the Meownuscript server. Passages stay in the story until it is available.'), retry);
        return;
    }
    if (!list.length) {
        panel.append(h('p', 'sbstory-empty', 'No archived passages. Archive a passage from its \u2026 menu to keep it out of the story.'));
        return;
    }
    panel.append(...list.slice().reverse().map(entry => entryNode(entry, { onChange: rerender, source })));
}

export function resetArchiveCache() {
    cache = undefined;
    pendingRead = undefined;
}
