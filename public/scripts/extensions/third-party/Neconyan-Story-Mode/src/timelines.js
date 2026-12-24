/**
 * Story timelines on the host's own chat branches. A timeline is a normal .jsonl
 * branch (`chat_metadata.main_chat`, `extra.branches`); Story Studio adds a small
 * `chat_metadata.story_mode.timeline` record and trims the outline and beats to the
 * fork point, so each branch carries only the story it shares with its parent.
 */

import * as api from './api.js';
import { CHAT_KEY, countWords, isManuscriptBlock } from './core.js';
import { confirmPopup } from './archive.js';
import { assertCurrentSource, captureSource, cloneBody, requestStudioState, sourceIsCurrent } from './state-contract.js';
import { h } from './dom.js';
import { newEntryId } from './binder.js';
import { librarianCounts, normaliseLibrarianState } from './librarian.js';

const FORK_LABEL_CHARS = 48;
const BRANCH_SUFFIX = / - Branch #\d+$/;

/** Host modules load on demand, so this file stays importable in tests. */
const hostDeps = {
    createBranch: async (mesId, options) => {
        const host = await import('../../../../bookmarks.js');
        options.assertSource();
        return host.createBranch(mesId, options);
    },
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
    delete source.optedOut;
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
        stableId: String(timeline?.id || ''),
        parentStableId: String(timeline?.parentId || ''),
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
    const stable = new Map([...byId.values()].filter(item => item.stableId).map(item => [item.stableId, item.id]));
    for (const item of byId.values()) {
        if (item.parentStableId && stable.has(item.parentStableId)) item.parentId = stable.get(item.parentStableId);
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

async function fetchChatInfos(context, source, verifyInventory = false) {
    const headers = { ...context.getRequestHeaders?.(), 'Content-Type': 'application/json', 'X-Neconyan-Account': source.handle };
    if (context.groupId != null) {
        const group = (context.groups ?? []).find(item => String(item?.id) === String(context.groupId));
        const infos = await Promise.all((group?.chats ?? []).map(async id => {
            try {
                const response = await fetch('/api/chats/group/info', { method: 'POST', headers, signal: source.signal, body: JSON.stringify({ id, metadata: true }) });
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
        signal: source.signal, body: JSON.stringify({ avatar_url: character.avatar, metadata: true }),
    });
    if (!response.ok) throw new Error('The timeline list could not be read.');
    const data = await response.json();
    const infos = Array.isArray(data) ? data : Object.values(data ?? {});
    if (verifyInventory) {
        assertCurrentSource(source, api.ctx());
        const listing = await fetch('/api/characters/chats', { method: 'POST', headers, signal: source.signal,
            body: JSON.stringify({ avatar_url: character.avatar, simple: true }) });
        if (!listing.ok) throw new Error('The timeline list could not be verified.');
        const files = await listing.json();
        const available = new Set(infos.map(item => timelineSource(item).id));
        if (!Array.isArray(files) || files.some(item => !available.has(timelineSource(item).id))) throw new Error('A timeline needs recovery before renaming.');
    }
    return infos;
}

/** The open chat's timeline family, with live counts for the open chat. */
export async function listTimelines() {
    const context = api.ctx();
    const id = currentChatId(context);
    if (!id) return [];
    if (api.isBlankStory()) return (await import('./blank-timelines.js')).listBranches();
    const source = captureSource(context);
    let infos = [];
    try {
        infos = await fetchChatInfos(context, source);
    } catch (error) {
        console.warn('[Story Studio] Timelines not listed', error);
    }
    if (!sourceIsCurrent(source, api.ctx())) return [];
    const sources = infos.map(timelineSource);
    const live = timelineSource({ file_id: id, chat_metadata: { ...context.chatMetadata } });
    const counts = storyCounts(context.chat);
    const merged = { ...live, ...counts, approximate: false };
    const index = sources.findIndex(source => source.id === id);
    if (index >= 0) sources[index] = { ...sources[index], ...merged, parentId: merged.parentId ?? sources[index].parentId };
    else sources.push(merged);
    return buildTimelineTree(sources, id);
}

function hasContent(value) {
    if (typeof value === 'string') return value.trim() !== '';
    return Boolean(value) && typeof value === 'object' && Object.values(value).some(item => typeof item === 'object' ? hasContent(item) : Boolean(item));
}

/**
 * Whether saved story state holds writing work, not only preferences: the paper,
 * context budget, badge counts and the record a renamed parent stamps on its
 * branches say nothing about the chat being a story.
 */
export function hasStoryWork(state) {
    if (!state || typeof state !== 'object') return false;
    const { outline, beats, summaries, archive, title, timeline, prewriter, promptConfig, wizard } = state;
    return [outline, beats, summaries, archive].some(list => Array.isArray(list) && list.length > 0)
        || [title, timeline?.title, timeline?.createdAt, prewriter?.activeBrief].some(text => typeof text === 'string' && hasContent(text))
        || Number.isInteger(timeline?.forkMesId)
        || [promptConfig?.templates, promptConfig?.roleOverrides, promptConfig?.customBlocks].some(hasContent)
        || [wizard?.checklist, wizard?.answers, wizard?.log, wizard?.opening].some(hasContent);
}

/**
 * Whether 'Continue a story' offers a saved chat. Leaving the mode used to save
 * `enabled: false`, so an unmarked chat with writing work in it still counts;
 * one its writer deliberately stopped treating as a story does not.
 */
export function canContinueStory(state) {
    if (state?.enabled === true) return true;
    return state?.optedOut !== true && hasStoryWork(state);
}

function lastActivity(info) {
    const value = info?.last_mes;
    const time = typeof value === 'number' ? value : Date.parse(String(value ?? ''));
    return Number.isFinite(time) ? time : 0;
}

/** Saved chats of the open character or group that are stories, newest first, without the open chat. */
export async function listStoryChats({ limit = 6 } = {}) {
    const context = api.ctx();
    if (context.groupId == null && context.characters?.[context.characterId]?.avatar == null) return [];
    const source = captureSource(context);
    let infos = [];
    try {
        infos = await fetchChatInfos(context, source);
    } catch (error) {
        console.warn('[Story Mode] stories not listed', error);
        return [];
    }
    if (!sourceIsCurrent(source, api.ctx())) return [];
    const open = currentChatId(context);
    return infos
        .filter(info => canContinueStory(info?.chat_metadata?.[CHAT_KEY]))
        .map(info => ({ ...timelineSource(info), lastActivity: lastActivity(info) }))
        .filter(item => item.id && item.id !== open)
        .sort((a, b) => b.lastActivity - a.lastActivity || a.title.localeCompare(b.title))
        .slice(0, limit);
}

/**
 * Branches the story at passage `mesId` and opens the new timeline. Returns the
 * new chat id, or null when nothing was created.
 */
let unfinishedBranch;

function sameDestination(source, id) {
    const next = captureSource(api.ctx());
    return next.handle === source.handle && next.locator.scope === source.locator.scope && next.locator.groupId === source.locator.groupId
        && next.locator.characterAvatar === source.locator.characterAvatar && next.locator.chatId === id;
}

async function saveTimelineMetadata(context, source, state) {
    assertCurrentSource(source, api.ctx());
    const metadata = context.chatMetadata;
    const previous = metadata[CHAT_KEY];
    metadata[CHAT_KEY] = state;
    try {
        if (await context.saveMetadata({ throwOnError: true }) !== true) throw new Error('The timeline details could not be saved.');
        assertCurrentSource(source, api.ctx());
    } catch (error) {
        if (sourceIsCurrent(source, api.ctx()) && metadata[CHAT_KEY] === state) metadata[CHAT_KEY] = previous;
        throw error;
    }
}

export async function createTimelineBranch(mesId, title = '') {
    if (api.isBlankStory()) return (await import('./blank-timelines.js')).createBranch(mesId);
    const context = api.ctx();
    const source = captureSource(context);
    const message = source.chat?.[mesId];
    if (!message) return null;
    try {
        await api.finishOpenEdit?.();
        assertCurrentSource(source, api.ctx());
        if (source.chat[mesId] !== message) throw new Error('The fork passage changed. Select it again.');
        let branch = unfinishedBranch;
        if (!branch || !sourceIsCurrent(branch.source, context) || branch.message !== message || branch.title !== title) {
            let parent = context.chatMetadata?.[CHAT_KEY] ?? {};
            if (!parent.timeline?.id) {
                parent = { ...parent, timeline: { ...parent.timeline, id: newEntryId('timeline') } };
                await saveTimelineMetadata(context, source, parent);
            }
            const timeline = { id: newEntryId('timeline'), parentId: parent.timeline.id, parentChatId: source.locator.chatId,
                forkMesId: mesId, forkLabel: forkLabelFor(source.chat, mesId), createdAt: new Date().toISOString(), title: String(title).trim() };
            const state = forkStoryState(parent, mesId, timeline, storyCounts(source.chat.slice(0, mesId + 1)));
            const prefix = source.chat.slice(0, mesId + 1);
            const original = JSON.stringify(prefix);
            const assertSource = () => {
                assertCurrentSource(source, api.ctx());
                if (prefix.some((item, index) => item !== source.chat[index]) || JSON.stringify(source.chat.slice(0, mesId + 1)) !== original) {
                    throw new Error('The passages at this fork changed. Select the fork again.');
                }
            };
            const name = await hostDeps.createBranch(mesId, { assertSource, expectedOwner: source.handle, withMetadata: { [CHAT_KEY]: state } });
            assertCurrentSource(source, api.ctx());
            if (!name) return null;
            branch = unfinishedBranch = { source, name, message, state, title, operationId: newEntryId('timeline') };
        }
        if (await context.saveChat({ throwOnError: true }) !== true) throw new Error('The parent chat could not be saved.');
        assertCurrentSource(source, api.ctx());
        const cloned = await requestStudioState('clone', { ...cloneBody(source.locator, branch.name, mesId), operationId: branch.operationId }, { source, getContext: api.ctx });
        const counts = { archived: cloned.archive.length, ...librarianCounts(normaliseLibrarianState(cloned.librarian)) };
        if (context.groupId != null) await context.openGroupChat(context.groupId, branch.name);
        else await context.openCharacterChat(branch.name);
        if (!sameDestination(source, branch.name)) throw new Error('The branch could not be opened.');
        const opened = api.ctx();
        const openedState = opened.chatMetadata?.[CHAT_KEY];
        if (openedState?.timeline?.id !== branch.state.timeline.id) throw new Error('The saved branch details changed. Reopen the branch to review them.');
        const updated = { ...openedState, counts: { ...openedState.counts, ...counts } };
        await saveTimelineMetadata(opened, captureSource(opened), updated);
        if (unfinishedBranch === branch) unfinishedBranch = null;
        return branch.name;
    } catch (error) {
        if (error.branchName && captureSource(api.ctx()).handle === source.handle) api.toast?.('info', `Branch '${error.branchName}' was created. Reopen its parent to check the fork.`);
        else if (sourceIsCurrent(source, api.ctx())) {
            const saved = unfinishedBranch;
            const notice = saved && sourceIsCurrent(saved.source, api.ctx()) ? `Branch '${saved.name}' exists. Retry the same fork to finish. ` : '';
            api.toast?.('error', notice + error.message);
        }
        return null;
    }
}

export async function switchTimeline(id) {
    const context = api.ctx();
    const target = String(id ?? '');
    if (!target || target === currentChatId(context)) return false;
    const source = captureSource(context);
    await api.finishOpenEdit?.();
    if (!sourceIsCurrent(source, api.ctx())) return false;
    if (api.isBlankStory()) return (await import('./blank-timelines.js')).openBranch(target);
    if (context.groupId != null) await context.openGroupChat?.(context.groupId, target);
    else await context.openCharacterChat?.(target);
    return currentChatId() === target;
}

/** Renames a timeline file. Only the open chat can be renamed through the host. */
export async function renameTimeline(id, newName) {
    const context = api.ctx();
    const original = captureSource(context);
    const from = String(id ?? '');
    const to = String(newName ?? '').trim();
    if (!from || !to || from === to) return false;
    if (from !== currentChatId(context)) {
        await switchTimeline(from);
        if (!sameDestination(original, from)) return false;
    }
    const opened = api.ctx();
    const source = captureSource(opened);
    try {
        const infos = await fetchChatInfos(opened, source, true);
        assertCurrentSource(source, api.ctx());
        if (!infos.some(item => timelineSource(item).id === from) || infos.some(item => !item.chat_metadata)) throw new Error('A timeline could not be verified. Refresh before renaming.');
        const sources = infos.map(timelineSource);
        const stableIds = sources.map(item => item.stableId).filter(Boolean);
        if (new Set(stableIds).size !== stableIds.length) throw new Error('The timeline family has duplicate identities. Review it before renaming.');
        const tree = buildTimelineTree(sources, from);
        const target = tree.find(item => item.id === from);
        const id = target.stableId || newEntryId('timeline');
        const children = tree.filter(item => item.parentId === from && item.parentStableId !== id);
        const { loadRoleplayChat } = children.length ? await import('../../../../../script.js') : {};
        const writes = [];
        for (const child of children) {
            assertCurrentSource(source, api.ctx());
            const group = source.locator.scope === 'group';
            const locator = group ? { group, chat: child.id } : { group, chat: child.id, avatar: source.locator.characterAvatar };
            const { records, evidence } = await loadRoleplayChat(locator, { signal: source.signal });
            const meta = records[0]?.chat_metadata;
            const listed = infos.find(info => timelineSource(info).id === child.id);
            if (!evidence.source || !meta || JSON.stringify(meta[CHAT_KEY]?.timeline) !== JSON.stringify(listed.chat_metadata[CHAT_KEY]?.timeline)
                || meta.main_chat !== listed.chat_metadata.main_chat) throw new Error('A timeline changed. Refresh before renaming.');
            const story = meta[CHAT_KEY] ??= {};
            story.timeline = { ...story.timeline, id: child.stableId || newEntryId('timeline'), parentId: id };
            writes.push({ group, child, records, evidence });
        }
        for (const { group, child, records, evidence } of writes) {
            assertCurrentSource(source, api.ctx());
            const response = await fetch(group ? '/api/chats/group/save' : '/api/chats/save', {
                method: 'POST', signal: source.signal,
                headers: { ...opened.getRequestHeaders(), 'X-Neconyan-Account': source.handle },
                body: JSON.stringify({ ...(group ? { id: child.id } : { file_name: child.id, avatar_url: source.locator.characterAvatar }),
                    chat: records, roleplay: { ...evidence, operationKey: newEntryId('timeline') } }),
            });
            if (!response.ok || (await response.json())?.ok !== true) throw new Error('A timeline changed. Refresh before renaming.');
        }
        assertCurrentSource(source, api.ctx());
        const state = opened.chatMetadata[CHAT_KEY] ?? {};
        if (state.timeline?.id !== id) await saveTimelineMetadata(opened, source, { ...state, timeline: { ...state.timeline, id } });
        const { renameGroupOrCharacterChat } = await import('../../../../../script.js');
        assertCurrentSource(source, api.ctx());
        await renameGroupOrCharacterChat({ oldFileName: from, newFileName: to, characterId: opened.characterId, groupId: opened.groupId,
            canCommit: () => sourceIsCurrent(source, api.ctx()), loader: true });
        if (!sameDestination(source, to)) return false;
        const renamed = api.ctx();
        const renamedState = renamed.chatMetadata[CHAT_KEY];
        if (renamedState?.timeline?.id !== id) throw new Error('Reopen the renamed timeline to verify its details.');
        await saveTimelineMetadata(renamed, captureSource(renamed), { ...renamedState, timeline: { ...renamedState.timeline, title: to } });
        return true;
    } catch (error) {
        if (sourceIsCurrent(source, api.ctx()) || sameDestination(source, to)) api.toast?.('error', error.message);
        return false;
    }
}

/** Deletes a timeline file after a confirmation. The open timeline cannot be deleted. */
export async function deleteTimeline(id, { confirm = true } = {}) {
    const context = api.ctx();
    const target = String(id ?? '');
    if (!target || target === currentChatId(context)) return false;
    const source = captureSource(context);
    if (confirm && !await confirmPopup(`Delete the timeline '${target}'? Its passages are deleted with it.`)) return false;
    if (!sourceIsCurrent(source, api.ctx())) return false;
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
    // A blank story's branches are stories with a title, so they use the start page's questions.
    const blank = api.isBlankStory();
    const fork = item.root ? 'Main story' : (item.forkMesId == null ? 'Branch' : `Branches after passage ${item.forkMesId + 1}`);
    const actions = [];
    if (!item.current) actions.push(act('Open', `Open the timeline ${item.title}`, 'sbstory-timeline-open', () => switchTimeline(item.id)));
    actions.push(act('Rename', `Rename the timeline ${item.title}`, 'sbstory-timeline-rename', async () => {
        if (blank) return (await import('./blank-stories.js')).renameStory(item);
        const source = captureSource(api.ctx());
        const name = await askName(item.id);
        if (name && sourceIsCurrent(source, api.ctx())) await renameTimeline(item.id, name);
    }));
    if (!item.current) actions.push(act('Delete', `Delete the timeline ${item.title}`, 'sbstory-timeline-delete', async () => (
        blank ? (await import('./blank-stories.js')).deleteStory(item) : deleteTimeline(item.id)
    )));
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
let restoredPanel = null;

function onTimelineStoryRestored() {
    if (!restoredPanel?.isConnected) {
        restoredPanel = null;
        globalThis.removeEventListener('neconyan:story-restored', onTimelineStoryRestored);
        return;
    }
    if (api.isBlankStory()) void renderTimelines(restoredPanel, { force: true });
}

/** Fills the Timelines view of the binder. */
export async function renderTimelines(panel, { force = false } = {}) {
    if (!panel) return;
    if (restoredPanel !== panel) {
        restoredPanel = panel;
        globalThis.removeEventListener('neconyan:story-restored', onTimelineStoryRestored);
        globalThis.addEventListener('neconyan:story-restored', onTimelineStoryRestored);
    }
    const source = captureSource(api.ctx());
    const id = source.key;
    if (!force && panel.dataset.sbstoryKey === id) return;
    const token = ++renderToken;
    panel.dataset.sbstoryKey = id;
    const list = await listTimelines();
    if (token !== renderToken || !panel.isConnected || !sourceIsCurrent(source, api.ctx())) return;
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
