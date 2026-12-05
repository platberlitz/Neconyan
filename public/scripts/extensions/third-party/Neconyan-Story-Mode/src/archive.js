/**
 * Passage Archive. Taking a passage out of the story keeps its text, its versions
 * and enough about its neighbours to put it back in the right place later. The
 * archive lives in the Story Studio sidecar (`/api/story-studio/state/*`), never in
 * account storage or message extras; when the sidecar cannot save, nothing is removed.
 */

import * as api from './api.js';
import { CHAT_KEY, countWords, isManuscriptBlock, textRevision } from './core.js';
import { h } from './dom.js';

export const ARCHIVE_RESTORE_MODES = Object.freeze(['original', 'end']);
const STATE_ROOT = '/api/story-studio/state';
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

/** Which chat the sidecar state belongs to. */
export function sidecarIdentity(context = api.ctx(), chatId = undefined) {
    const groupId = context?.groupId ?? null;
    const character = groupId == null ? context?.characters?.[context?.characterId] : null;
    return {
        chatId: String(chatId ?? context?.getCurrentChatId?.() ?? context?.chatId ?? ''),
        avatar: character?.avatar ?? null,
        groupId: groupId == null ? null : String(groupId),
    };
}

/**
 * POSTs to the Story Studio state endpoints. A missing route (404) or a network
 * failure resolves `{ ok: false }` instead of throwing.
 */
export async function storyStateRequest(action, body) {
    const context = api.ctx();
    try {
        const response = await fetch(`${STATE_ROOT}/${action}`, {
            method: 'POST',
            headers: context?.getRequestHeaders?.() ?? { 'Content-Type': 'application/json' },
            body: JSON.stringify(body ?? {}),
        });
        let data = null;
        try {
            data = await response.json();
        } catch {
            data = null;
        }
        return { ok: response.ok, status: response.status, data };
    } catch (error) {
        console.warn('[Story Studio] State request failed', action, error);
        return { ok: false, status: 0, data: null };
    }
}

let cache = { chatId: null, list: [], available: true };

function readArchiveList(data) {
    return normalizeArchive(data?.state?.archive ?? data?.archive ?? []);
}

/** Archived passages for the open chat. Cached per chat; `force` refetches. */
export async function loadArchive({ force = false } = {}) {
    const identity = sidecarIdentity();
    if (!identity.chatId) return [];
    if (!force && cache.chatId === identity.chatId) return cache.list;
    const result = await storyStateRequest('get', identity);
    if (sidecarIdentity().chatId !== identity.chatId) return [];
    cache = { chatId: identity.chatId, list: result.ok ? readArchiveList(result.data) : [], available: result.ok || result.status !== 404 };
    return cache.list;
}

export function cachedArchive() {
    return cache.chatId === sidecarIdentity().chatId ? cache.list : [];
}

export function archiveAvailable() {
    return cache.available;
}

async function saveArchive(identity, list) {
    const result = await storyStateRequest('save', { ...identity, patch: { archive: list } });
    if (result.ok && sidecarIdentity().chatId === identity.chatId) {
        cache = { chatId: identity.chatId, list, available: true };
    }
    if (result.status === 404) cache.available = false;
    return result.ok;
}

async function setArchivedCount(count) {
    const metadata = api.ctx()?.chatMetadata;
    if (!metadata) return;
    const state = metadata[CHAT_KEY] && typeof metadata[CHAT_KEY] === 'object' ? metadata[CHAT_KEY] : (metadata[CHAT_KEY] = {});
    const counts = state.counts && typeof state.counts === 'object' ? state.counts : (state.counts = {});
    if (counts.archived === count) return;
    counts.archived = count;
    try {
        await api.ctx().saveMetadata?.();
    } catch (error) {
        console.warn('[Story Studio] Archive count not saved', error);
    }
}

let busy = false;

/**
 * Takes chat[mesId] out of the story into the archive. The archive is saved
 * first; when that fails the passage stays where it is.
 */
export async function archivePassage(mesId, reason = '') {
    if (busy || api.isBusy?.()) return null;
    busy = true;
    try {
        await api.finishOpenEdit?.();
        const context = api.ctx();
        const chat = context?.chat;
        const message = chat?.[mesId];
        if (!message || !isManuscriptBlock(message)) return null;
        const identity = sidecarIdentity(context);
        const meta = api.getStoryMeta?.() ?? {};
        const entry = makeArchiveEntry(chat, mesId, { reason, chapterTitle: chapterTitleAt(meta.outline, mesId) });
        const list = [...await loadArchive({ force: true }), entry];
        if (!await saveArchive(identity, list)) {
            api.toast?.('error', 'The archive could not be saved, so the passage stays in the story.');
            return null;
        }
        await context.deleteMessage?.(mesId);
        const after = api.ctx();
        if (after.chat?.includes(message)) {
            await saveArchive(identity, list.filter(item => item.id !== entry.id));
            api.toast?.('error', 'The passage could not be taken out of the story.');
            return null;
        }
        await after.saveChat?.();
        await setArchivedCount(list.length);
        return entry;
    } finally {
        busy = false;
    }
}

/** Puts an archived passage back, at its old place or at the end of the story. */
export async function restoreArchivedPassage(archiveId, mode = 'original') {
    if (busy || api.isBusy?.()) return -1;
    busy = true;
    try {
        await api.finishOpenEdit?.();
        const context = api.ctx();
        const identity = sidecarIdentity(context);
        const list = await loadArchive({ force: true });
        const entry = list.find(item => item.id === archiveId);
        if (!entry || !Array.isArray(context?.chat)) return -1;
        const index = findRestoreIndex(context.chat, entry, ARCHIVE_RESTORE_MODES.includes(mode) ? mode : 'original');
        context.chat.splice(index, 0, restoredMessage(entry));
        try {
            await context.saveChat?.();
        } catch (error) {
            context.chat.splice(index, 1);
            console.error('[Story Studio] Restore not saved', error);
            api.toast?.('error', 'The passage could not be put back.');
            return -1;
        }
        const rest = list.filter(item => item.id !== archiveId);
        await saveArchive(identity, rest);
        await setArchivedCount(rest.length);
        await context.reloadCurrentChat?.();
        return index;
    } finally {
        busy = false;
    }
}

/** Removes an archived passage for good. */
export async function discardArchivedPassage(archiveId) {
    const identity = sidecarIdentity();
    const list = await loadArchive({ force: true });
    const rest = list.filter(item => item.id !== archiveId);
    if (rest.length === list.length) return false;
    const saved = await saveArchive(identity, rest);
    if (saved) await setArchivedCount(rest.length);
    return saved;
}

// ---------------------------------------------------------------- binder panel

function entryNode(entry, { onChange }) {
    const words = countWords(entry.text);
    const meta = [entry.chapterTitle, `${words} ${words === 1 ? 'word' : 'words'}`, entry.reason].filter(Boolean).join(' \u00b7 ');
    const act = (label, title, className, run) => h('button', `menu_button sbstory-archive-action ${className}`, label, {
        type: 'button',
        title,
        'aria-label': title,
        onclick: async () => {
            await run();
            onChange?.();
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
                if (confirmed) await discardArchivedPassage(entry.id);
            }),
        ]),
    ]);
}

export async function confirmPopup(text) {
    const context = api.ctx();
    if (typeof context?.callGenericPopup !== 'function') return globalThis.confirm?.(text) ?? false;
    const result = await context.callGenericPopup(text, context.POPUP_TYPE?.CONFIRM ?? 2);
    return Boolean(result) && result !== (context.POPUP_RESULT?.NEGATIVE ?? 0);
}

/** Fills the Archive view of the binder. */
export async function renderArchive(panel, { onChange } = {}) {
    if (!panel) return;
    const list = await loadArchive();
    if (!panel.isConnected) return;
    const signature = `${cache.chatId}|${cache.available}|${list.map(entry => entry.id).join(',')}`;
    if (panel.dataset.sbstoryKey === signature) return;
    panel.dataset.sbstoryKey = signature;
    const rerender = () => {
        delete panel.dataset.sbstoryKey;
        onChange?.();
    };
    panel.replaceChildren();
    if (!cache.available) {
        panel.append(h('p', 'sbstory-empty', 'The archive needs the Story Studio server. Passages stay in the story until it is available.'));
        return;
    }
    if (!list.length) {
        panel.append(h('p', 'sbstory-empty', 'No archived passages. Archive a passage from its \u2026 menu to keep it out of the story.'));
        return;
    }
    panel.append(...list.slice().reverse().map(entry => entryNode(entry, { onChange: rerender })));
}

export function resetArchiveCache() {
    cache = { chatId: null, list: [], available: true };
}
