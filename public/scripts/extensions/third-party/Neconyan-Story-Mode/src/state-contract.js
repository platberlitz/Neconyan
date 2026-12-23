/**
 * Request shapes for the Story Studio sidecar routes in `src/endpoints/story-studio.js`.
 * Every client (archive, timelines, Librarian, Character Chat) builds its bodies here,
 * so they all match `normalizeStoryStudioLocator` on the server.
 */

export const STATE_ROOT = '/api/story-studio/state';
export const STATE_GET_URL = `${STATE_ROOT}/get`;
export const STATE_SAVE_URL = `${STATE_ROOT}/save`;
export const STATE_CLONE_URL = `${STATE_ROOT}/clone`;

function idText(value) {
    if (value === undefined || value === null) return '';
    return String(value).trim();
}

/**
 * The sidecar locator for a chat: `{ scope, chatId, characterAvatar, groupId }`.
 * Group chats send `scope: 'group'`, blank stories `scope: 'standalone'`; character chats send the character's avatar.
 */
export function stateLocator(context, chatId = undefined) {
    const groupText = idText(context?.groupId);
    const resolvedChat = chatId ?? (typeof context?.getCurrentChatId === 'function' ? context.getCurrentChatId() : context?.chatId);
    if (groupText) {
        return { scope: 'group', chatId: idText(resolvedChat), characterAvatar: null, groupId: groupText };
    }
    if (context?.standaloneStory) {
        return { scope: 'standalone', chatId: idText(resolvedChat), characterAvatar: null, groupId: null };
    }
    const character = context?.characterId !== undefined && context?.characterId !== null
        ? context?.characters?.[context.characterId]
        : null;
    return { scope: 'character', chatId: idText(resolvedChat), characterAvatar: idText(character?.avatar) || null, groupId: null };
}

/** True when the server can accept this locator: a chat id, plus an avatar for character chats. */
export function locatorIsComplete(locator) {
    if (!locator?.chatId) return false;
    return locator.scope === 'group' || locator.scope === 'standalone' || Boolean(locator.characterAvatar);
}

/** Body for `/state/save`: the locator plus only the slices that change. */
export function saveBody(locator, patch, expectedRevisions) {
    return { ...locator, patch, expectedRevisions };
}

/**
 * Body for `/state/clone`. Branches stay with the same character or group, so one
 * scope serves both ends. `maxMesId` trims archive, Librarian and Character Chat
 * entries that sit after the fork.
 */
export function cloneBody(from, toChatId, maxMesId = undefined) {
    const body = {
        scope: from.scope,
        characterAvatar: from.characterAvatar,
        groupId: from.groupId,
        fromChatId: from.chatId,
        toChatId: idText(toChatId),
    };
    if (Number.isInteger(maxMesId)) body.maxMesId = maxMesId;
    return body;
}

let epoch = 0;
let controller = new AbortController();

export function invalidateSource() {
    const previous = controller;
    epoch++;
    controller = new AbortController();
    previous.abort();
}

function owner(context) {
    return idText(context?.getCurrentUserHandle?.() ?? context?.currentUserHandle);
}

export function captureSource(context) {
    const locator = stateLocator(context);
    const handle = owner(context);
    const key = JSON.stringify([epoch, handle, locator]);
    return { handle, locator, chat: context?.chat, epoch, key, signal: controller.signal };
}

export function sourceIsCurrent(source, context) {
    return Boolean(source && !source.signal.aborted && source.epoch === epoch && source.chat === context?.chat
        && source.handle === owner(context) && source.key === captureSource(context).key);
}

export function assertCurrentSource(source, context) {
    if (!sourceIsCurrent(source, context)) throw new Error('The open story changed. Reopen it to retry.');
}

export function validArchive(list) {
    return Array.isArray(list) && list.length <= 200
        && list.every(entry => entry && typeof entry.id === 'string' && entry.id.trim() && typeof entry.text === 'string')
        && new Set(list.map(entry => entry.id)).size === list.length;
}

const slices = ['archive', 'librarian', 'characterChats'];

/** Ideas are checked only when the server sends them, so a story still opens beside a server from before Ideas. */
function validIdeas(state) {
    if (state.ideas === undefined) return true;
    return state.ideas?.version === 1 && Array.isArray(state.ideas.items)
        && state.ideas.items.every(item => typeof item?.id === 'string' && item.id)
        && typeof state.revisions?.ideas === 'string' && Boolean(state.revisions.ideas);
}

function validState(state, chatId) {
    const chats = state?.characterChats;
    return state?.version === 1 && state.chatId === chatId && validArchive(state.archive)
        && state.librarian && typeof state.librarian === 'object' && !Array.isArray(state.librarian)
        && chats?.version === 1 && Array.isArray(chats.threads) && chats.threads.length <= 20
        && new Set(chats.threads.map(thread => thread?.id)).size === chats.threads.length
        && chats.threads.every(thread => typeof thread?.id === 'string' && thread.id && Array.isArray(thread.messages) && thread.messages.length <= 80
            && thread.messages.every(message => message && typeof message === 'object' && !Array.isArray(message)))
        && (chats.threads.length ? chats.threads.some(thread => thread.id === chats.activeId) : !chats.activeId)
        && slices.every(slice => typeof state.revisions?.[slice] === 'string' && state.revisions[slice])
        && validIdeas(state);
}

export async function requestStudioState(action, body, {
    source, getContext = () => globalThis.SillyTavern?.getContext(), headers, fetchImpl = globalThis.fetch, signal,
} = {}) {
    const context = getContext();
    assertCurrentSource(source, context);
    if (!source.handle || !locatorIsComplete(source.locator)) throw new Error('Open a signed-in story to access its saved data.');
    const requestHeaders = new Headers(headers ?? context?.getRequestHeaders?.());
    requestHeaders.set('Content-Type', 'application/json');
    requestHeaders.set('x-neconyan-account', source.handle);
    const response = await fetchImpl(`${STATE_ROOT}/${action}`, {
        method: 'POST', headers: Object.fromEntries(requestHeaders), body: JSON.stringify(body), signal: signal ?? source.signal,
    });
    assertCurrentSource(source, getContext());
    if (!response.ok) {
        const error = new Error(response.status === 409 ? 'Saved data or account changed. Refresh the story and retry.' : 'The story data could not be accessed. Refresh and retry.');
        error.status = response.status;
        throw error;
    }
    const data = await response.json();
    assertCurrentSource(source, getContext());
    if (data?.ok !== true || !validState(data.state, action === 'clone' ? body.toChatId : source.locator.chatId)) {
        throw new Error('The Meownuscript server returned invalid saved data.');
    }
    if (action === 'save' && Object.keys(body.patch).some(key => data.state.revisions[key] === body.expectedRevisions?.[key])) {
        throw new Error('The Meownuscript server did not confirm the new revision.');
    }
    return data.state;
}

export function fetchStudioState(options) {
    return requestStudioState('get', options.source.locator, options);
}

export function saveStudioState(patch, options) {
    return requestStudioState('save', saveBody(options.source.locator, patch, options.expectedRevisions), options);
}
