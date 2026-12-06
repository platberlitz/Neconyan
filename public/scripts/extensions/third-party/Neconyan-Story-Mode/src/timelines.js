/**
 * Story timelines on the host's own chat branches. A timeline is a normal .jsonl
 * branch (`chat_metadata.main_chat`, `extra.branches`); Story Studio adds a small
 * `chat_metadata.story_mode.timeline` record and trims the outline and beats to the
 * fork point, so each branch carries only the story it shares with its parent.
 */

import * as api from './api.js';
import { CHAT_KEY, countWords, isManuscriptBlock } from './core.js';
import { confirmPopup, sidecarIdentity, storyStateRequest } from './archive.js';
import { cloneBody, locatorIsComplete } from './state-contract.js';
import { h } from './dom.js';

const FORK_LABEL_CHARS = 48;
const BRANCH_SUFFIX = / - Branch #\d+$/;

/** Host modules load on demand, so this file stays importable in tests. */
const hostDeps = {
    createBranch: async (mesId) => (await import('../../../../bookmarks.js')).createBranch(mesId),
    deleteCharacterChat: async (characterId, name) => (await import('../../../../../script.js')).deleteCharacterChatByName(characterId, name),
    deleteGroupChat: async (groupId, name) => (await import('../../../../group-chats.js')).deleteGroupChatByName(groupId, name),
};

/** Test seam: replaces the host calls timelines use. */
export function setTimelineDeps(overrides = {}) {
    Object.assign(hostDeps, overrides);
}

function node(tag, className, text = '', attrs = {}, children = []) {
    const element = h(tag, className, text, attrs ?? {});
    element.append(...children);
    return element;
}

// ---------------------------------------------------------------- pure helpers

/** Passages and words in a chat, counting compacted prose. */
export function storyCounts(chat, { locale } = {}) {
    let passages = 0;
    let words = 0;
    for (const message of Array.isArray(chat) ? chat : []) {
        if (!isManuscriptBlock(message)) continue;
        passages++;
        words += countWords(String(message.mes ?? ''), locale);
    }
    return { passages, words };
}

/** Short label for the passage a timeline forks from. */
export function forkLabelFor(chat, mesId) {
    const text = String(chat?.[mesId]?.mes ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return `Passage ${mesId + 1}`;
    return text.length > FORK_LABEL_CHARS ? `${text.slice(0, FORK_LABEL_CHARS - 1).trimEnd()}\u2026` : text;
}

/**
 * Story state for a new branch: outline and beats up to the fork, the timeline
 * record and fresh counts. Unknown keys are kept as they are.
 */
export function forkStoryState(storyState, mesId, timeline, counts = null) {
    const source = storyState && typeof storyState === 'object' ? structuredClone(storyState) : {};
    const upTo = item => Number(item?.anchor) <= mesId;
    if (Array.isArray(source.outline)) source.outline = source.outline.filter(upTo);
    if (Array.isArray(source.beats)) source.beats = source.beats.filter(upTo);
    delete source.archive;
    source.timeline = { ...timeline };
    const previous = source.counts && typeof source.counts === 'object' ? source.counts : {};
    source.counts = { ...previous, ...(counts ?? {}), archived: 0 };
    return source;
}

/** Normalises a chat listing entry from `/api/characters/chats` or group info. */
export function timelineSource(info) {
    const id = String(info?.file_id ?? info?.file_name ?? info?.id ?? '').replace(/\.jsonl$/, '');
    const metadata = info?.chat_metadata && typeof info.chat_metadata === 'object' ? info.chat_metadata : {};
    const story = metadata[CHAT_KEY] && typeof metadata[CHAT_KEY] === 'object' ? metadata[CHAT_KEY] : {};
    const timeline = story.timeline && typeof story.timeline === 'object' ? story.timeline : null;
    const counts = story.counts && typeof story.counts === 'object' ? story.counts : {};
    const items = Number(info?.chat_items);
    const tokens = Number(info?.token_estimate);
    const hasWords = Number.isFinite(Number(counts.words));
    return {
        id,
        title: String(timeline?.title || id),
        parentId: String(timeline?.parentChatId || metadata.main_chat || '') || null,
        forkMesId: Number.isInteger(timeline?.forkMesId) ? timeline.forkMesId : null,
        forkLabel: String(timeline?.forkLabel ?? ''),
        createdAt: String(timeline?.createdAt ?? ''),
        passages: Number.isFinite(Number(counts.passages)) ? Number(counts.passages) : (Number.isFinite(items) ? items : 0),
        words: hasWords ? Number(counts.words) : (Number.isFinite(tokens) ? Math.round(tokens * 0.75) : 0),
        approximate: !hasWords,
        isTimeline: Boolean(timeline),
    };
}

/**
 * The family of timelines around `currentId`: its root and every branch below
 * it, depth-first in creation order. Entries without metadata fall back to the
 * host's ' - Branch #N' naming.
 */
export function buildTimelineTree(sources, currentId) {
    const byId = new Map();
    for (const source of Array.isArray(sources) ? sources : []) {
        if (source?.id && !byId.has(source.id)) byId.set(source.id, { ...source });
    }
    for (const item of byId.values()) {
        if (item.parentId && !byId.has(item.parentId)) item.parentId = null;
        if (!item.parentId && BRANCH_SUFFIX.test(item.id)) {
            const guess = item.id.replace(BRANCH_SUFFIX, '');
            if (byId.has(guess) && guess !== item.id) item.parentId = guess;
        }
    }
    const current = byId.get(String(currentId ?? ''));
    if (!current) return [];
    let root = current;
    const seen = new Set([root.id]);
    while (root.parentId && byId.has(root.parentId) && !seen.has(root.parentId)) {
        root = byId.get(root.parentId);
        seen.add(root.id);
    }
    const children = new Map();
    for (const item of byId.values()) {
        if (!item.parentId || item.id === root.id) continue;
        if (!children.has(item.parentId)) children.set(item.parentId, []);
        children.get(item.parentId).push(item);
    }
    for (const list of children.values()) {
        list.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id));
    }
    const out = [];
    const visited = new Set();
    const walk = (item, depth) => {
        if (visited.has(item.id)) return;
        visited.add(item.id);
        out.push({ ...item, depth, current: item.id === current.id, root: depth === 0 });
        for (const child of children.get(item.id) ?? []) walk(child, depth + 1);
    };
    walk(root, 0);
    return out;
}

// ---------------------------------------------------------------- host calls

function currentChatId(context = api.ctx()) {
    return String(context?.getCurrentChatId?.() ?? context?.chatId ?? '');
}

async function fetchChatInfos(context) {
    const headers = context.getRequestHeaders?.() ?? { 'Content-Type': 'application/json' };
    if (context.groupId != null) {
        const group = (context.groups ?? []).find(item => String(item?.id) === String(context.groupId));
        const infos = await Promise.all((group?.chats ?? []).map(async id => {
            try {
                const response = await fetch('/api/chats/group/info', { method: 'POST', headers, body: JSON.stringify({ id }) });
                const info = response.ok ? await response.json() : {};
                return { ...info, file_id: id };
            } catch {
                return { file_id: id };
            }
        }));
        return infos;
    }
    const character = context.characters?.[context.characterId];
    if (!character?.avatar) return [];
    const response = await fetch('/api/characters/chats', {
        method: 'POST',
        headers,
        body: JSON.stringify({ avatar_url: character.avatar, metadata: true }),
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data) ? data : Object.values(data ?? {});
}

/** The open chat's timeline family, with live counts for the open chat. */
export async function listTimelines() {
    const context = api.ctx();
    const id = currentChatId(context);
    if (!id) return [];
    let infos = [];
    try {
        infos = await fetchChatInfos(context);
    } catch (error) {
        console.warn('[Story Studio] Timelines not listed', error);
    }
    const sources = infos.map(timelineSource);
    const live = timelineSource({ file_id: id, chat_metadata: { ...context.chatMetadata } });
    const counts = storyCounts(context.chat);
    const merged = { ...live, ...counts, approximate: false };
    const index = sources.findIndex(source => source.id === id);
    if (index >= 0) sources[index] = { ...sources[index], ...merged, parentId: merged.parentId ?? sources[index].parentId };
    else sources.push(merged);
    return buildTimelineTree(sources, id);
}

/**
 * Branches the story at passage `mesId` and opens the new timeline. Returns the
 * new chat id, or null when nothing was created.
 */
export async function createTimelineBranch(mesId, title = '') {
    await api.finishOpenEdit?.();
    const context = api.ctx();
    const chat = context?.chat;
    if (!Array.isArray(chat) || !chat[mesId]) return null;
    const parentChatId = currentChatId(context);
    const parentIdentity = sidecarIdentity(context, parentChatId);
    const groupId = context.groupId;
    const sourceState = structuredClone(context.chatMetadata?.[CHAT_KEY] ?? {});
    const forkLabel = forkLabelFor(chat, mesId);
    const counts = storyCounts(chat.slice(0, mesId + 1));

    const name = await hostDeps.createBranch(mesId);
    if (!name) return null;
    try {
        await context.saveChat?.();
    } catch (error) {
        console.warn('[Story Studio] Parent chat not saved after branching', error);
    }

    const timeline = {
        title: String(title ?? '').trim() || String(name),
        parentChatId,
        forkMesId: mesId,
        forkLabel,
        createdAt: new Date().toISOString(),
    };
    const state = forkStoryState(sourceState, mesId, timeline, counts);

    if (groupId != null) await context.openGroupChat?.(groupId, name);
    else await context.openCharacterChat?.(name);
    const opened = api.ctx();
    if (currentChatId(opened) !== String(name) || !opened.chatMetadata) return name;
    opened.chatMetadata[CHAT_KEY] = state;
    try {
        await opened.saveMetadata?.();
    } catch (error) {
        console.warn('[Story Studio] Timeline details not saved', error);
    }
    if (locatorIsComplete(parentIdentity)) {
        await storyStateRequest('clone', cloneBody(parentIdentity, sidecarIdentity(opened, name).chatId, mesId));
    }
    return name;
}

export async function switchTimeline(id) {
    const context = api.ctx();
    const target = String(id ?? '');
    if (!target || target === currentChatId(context)) return false;
    await api.finishOpenEdit?.();
    if (context.groupId != null) await context.openGroupChat?.(context.groupId, target);
    else await context.openCharacterChat?.(target);
    return currentChatId() === target;
}

/** Renames a timeline file. Only the open chat can be renamed through the host. */
export async function renameTimeline(id, newName) {
    const context = api.ctx();
    const from = String(id ?? '');
    const to = String(newName ?? '').trim();
    if (!from || !to || from === to) return false;
    if (from !== currentChatId(context)) {
        await switchTimeline(from);
        if (currentChatId() !== from) return false;
    }
    const opened = api.ctx();
    const state = opened.chatMetadata?.[CHAT_KEY];
    if (state?.timeline && typeof state.timeline === 'object') {
        state.timeline.title = to;
        try {
            await opened.saveMetadata?.();
        } catch (error) {
            console.warn('[Story Studio] Timeline title not saved', error);
        }
    }
    await opened.renameChat?.(from, to);
    return currentChatId() === to;
}

/** Deletes a timeline file after a confirmation. The open timeline cannot be deleted. */
export async function deleteTimeline(id, { confirm = true } = {}) {
    const context = api.ctx();
    const target = String(id ?? '');
    if (!target || target === currentChatId(context)) return false;
    if (confirm && !await confirmPopup(`Delete the timeline '${target}'? Its passages are deleted with it.`)) return false;
    if (context.groupId != null) return Boolean(await hostDeps.deleteGroupChat(context.groupId, target));
    return Boolean(await hostDeps.deleteCharacterChat(context.characterId, target));
}

// ---------------------------------------------------------------- binder panel

async function askName(current) {
    const context = api.ctx();
    if (typeof context?.callGenericPopup !== 'function') return globalThis.prompt?.('Timeline name', current) ?? null;
    const value = await context.callGenericPopup('Timeline name', context.POPUP_TYPE?.INPUT ?? 3, current);
    return typeof value === 'string' ? value : null;
}

function wordsText(item) {
    const words = `${item.approximate ? '~' : ''}${item.words} ${item.words === 1 ? 'word' : 'words'}`;
    const passages = `${item.passages} ${item.passages === 1 ? 'passage' : 'passages'}`;
    return [passages, words].join(' \u00b7 ');
}

function rowNode(item, rerender) {
    const act = (label, title, className, run) => h('button', `menu_button sbstory-timeline-action ${className}`, label, {
        type: 'button',
        title,
        'aria-label': title,
        onclick: async () => {
            await run();
            rerender();
        },
    });
    const fork = item.root ? 'Main story' : (item.forkMesId == null ? 'Branch' : `Branches after passage ${item.forkMesId + 1}`);
    const actions = [];
    if (!item.current) actions.push(act('Open', `Open the timeline ${item.title}`, 'sbstory-timeline-open', () => switchTimeline(item.id)));
    actions.push(act('Rename', `Rename the timeline ${item.title}`, 'sbstory-timeline-rename', async () => {
        const name = await askName(item.id);
        if (name) await renameTimeline(item.id, name);
    }));
    if (!item.current) actions.push(act('Delete', `Delete the timeline ${item.title}`, 'sbstory-timeline-delete', () => deleteTimeline(item.id)));
    return node('div', `sbstory-timeline${item.current ? ' sbstory-timeline-current' : ''}`, '', {
        dataset: { sbstoryTimeline: item.id, sbstoryDepth: String(item.depth) },
        style: `--sbstory-timeline-depth: ${item.depth}`,
        'aria-current': item.current ? 'true' : null,
    }, [
        node('div', 'sbstory-timeline-head', '', {}, [
            h('span', 'sbstory-timeline-title', item.title, { 'data-i18n-ignore': true }),
            item.current ? h('span', 'sbstory-timeline-badge', 'Open') : h('span', 'sbstory-timeline-badge sbstory-timeline-badge-empty', ''),
        ]),
        h('p', 'sbstory-timeline-fork', item.forkLabel ? `${fork}: ${item.forkLabel}` : fork, { 'data-i18n-ignore': true }),
        h('p', 'sbstory-timeline-counts', wordsText(item)),
        node('div', 'sbstory-timeline-actions', '', {}, actions),
    ]);
}

let renderToken = 0;

/** Fills the Timelines view of the binder. */
export async function renderTimelines(panel, { force = false } = {}) {
    if (!panel) return;
    const id = currentChatId();
    if (!force && panel.dataset.sbstoryKey === id) return;
    const token = ++renderToken;
    panel.dataset.sbstoryKey = id;
    const list = await listTimelines();
    if (token !== renderToken || !panel.isConnected) return;
    const rerender = () => renderTimelines(panel, { force: true });
    const newButton = h('button', 'menu_button sbstory-chip sbstory-timeline-new', 'Branch from the last passage', {
        type: 'button',
        title: 'Start a new timeline that shares the story so far',
        onclick: async () => {
            const last = (api.ctx()?.chat?.length ?? 0) - 1;
            if (last >= 0) await createTimelineBranch(last);
            rerender();
        },
    });
    panel.replaceChildren(newButton);
    if (list.length <= 1) {
        panel.append(h('p', 'sbstory-empty', 'No other timelines yet. Branch from a passage\'s \u2026 menu to try a different direction.'));
    }
    if (list.length) {
        panel.append(node('div', 'sbstory-timeline-list', '', { role: 'list' }, list.map(item => {
            const row = rowNode(item, rerender);
            row.setAttribute('role', 'listitem');
            return row;
        })));
    }
}
