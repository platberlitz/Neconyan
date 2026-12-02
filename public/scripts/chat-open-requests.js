// The chat the user asked for last wins. Every chat open (and anything else that closes or changes the open chat)
// claims a request before its first wait; an open whose request is no longer the latest stops before touching the
// chat, and a newer open does not take an older open's failure as a reason to give up.
let latestChatOpenRequest = 0;
let latestChatOpenTarget = null;

/**
 * Claims the next chat open request.
 * @param {{ group: string, chat?: string }|null} [target] The group chat being opened, if it is one
 * @returns {{ isLatest: () => boolean }} `isLatest()` turns false once a newer open or close claims one.
 */
export function claimChatOpenRequest(target = null) {
    const request = ++latestChatOpenRequest;
    latestChatOpenTarget = target;
    return { isLatest: () => request === latestChatOpenRequest };
}

/**
 * Ends the latest open when it is for a group, or a chat of it, that no longer exists. Opens of anything else go on.
 * @param {string} groupId The group that vanished, or whose chat did
 * @param {string} [missingChatId] The chat that vanished; empty when the whole group did
 */
export function endChatOpensFor(groupId, missingChatId = '') {
    const target = latestChatOpenTarget;
    if (!target || target.group !== groupId) return;
    if (missingChatId && target.chat && target.chat !== missingChatId) return;
    claimChatOpenRequest();
}
