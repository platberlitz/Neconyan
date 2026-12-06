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
 * Group chats send `scope: 'group'`; character chats send the character's avatar.
 */
export function stateLocator(context, chatId = undefined) {
    const groupText = idText(context?.groupId);
    const resolvedChat = chatId ?? (typeof context?.getCurrentChatId === 'function' ? context.getCurrentChatId() : context?.chatId);
    if (groupText) {
        return { scope: 'group', chatId: idText(resolvedChat), characterAvatar: null, groupId: groupText };
    }
    const character = context?.characterId !== undefined && context?.characterId !== null
        ? context?.characters?.[context.characterId]
        : null;
    return { scope: 'character', chatId: idText(resolvedChat), characterAvatar: idText(character?.avatar) || null, groupId: null };
}

/** True when the server can accept this locator: a chat id, plus an avatar for character chats. */
export function locatorIsComplete(locator) {
    if (!locator?.chatId) return false;
    return locator.scope === 'group' || Boolean(locator.characterAvatar);
}

/** Body for `/state/save`: the locator plus only the slices that change. */
export function saveBody(locator, patch) {
    return { ...locator, patch };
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
