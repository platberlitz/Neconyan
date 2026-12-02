// The chat the user asked for last wins. Every chat open (and anything else that closes or changes the open chat)
// claims a request before its first wait; an open whose request is no longer the latest stops before touching the
// chat, and a newer open does not take an older open's failure as a reason to give up.
let latestChatOpenRequest = 0;
let endedChatOpenRequest = 0;
let latestChatOpenTarget = null;

/**
 * Claims the next chat open request.
 * @param {{ group: string, chat?: string }|null} [target] The group chat being opened, if it is one
 * @returns {{ isLatest: () => boolean }} `isLatest()` turns false once a newer open or close claims one, or once
 * the open is ended because what it opens no longer exists.
 */
export function claimChatOpenRequest(target = null) {
    const request = ++latestChatOpenRequest;
    latestChatOpenTarget = target;
    return { isLatest: () => request === latestChatOpenRequest && request !== endedChatOpenRequest };
}

/**
 * Marks a moment without claiming anything, so work can tell afterwards whether a chat open or close was asked for
 * since. Taken right after starting an open, it tells that open's own claim from newer ones, even when the open
 * claimed nothing because its chat was already on screen.
 * @returns {{ claimedSince: () => boolean }} `claimedSince()` turns true once anything claims a request.
 */
export function markChatOpenRequests() {
    const before = latestChatOpenRequest;
    return { claimedSince: () => latestChatOpenRequest > before };
}

const renamedCharacters = new Map();

/**
 * Records a character's new avatar after a rename, so a chat list drawn before the rename still finds it.
 * @param {string} oldAvatar Avatar before the rename
 * @param {string} newAvatar Avatar after the rename
 */
export function noteRenamedCharacter(oldAvatar, newAvatar) {
    if (oldAvatar && newAvatar && oldAvatar !== newAvatar) {
        renamedCharacters.set(oldAvatar, newAvatar);
    }
}

/**
 * Forgets the renames that lead to a deleted character, so a chat list drawn before them never reaches another
 * character that later takes the same file name.
 * @param {string} avatar Avatar of the deleted character
 */
export function forgetRenamedCharacter(avatar) {
    const gone = new Set([avatar]);
    let forgot = true;
    while (forgot) {
        forgot = false;
        for (const [from, to] of renamedCharacters) {
            if (gone.has(to)) {
                renamedCharacters.delete(from);
                gone.add(from);
                forgot = true;
            }
        }
    }
}

/**
 * Follows a character's renames to its current avatar. An avatar still in the character list is kept as it is, since
 * a new character can take the file name a renamed one left behind.
 * @param {string} avatar Avatar a chat list was drawn for
 * @param {(avatar: string) => boolean} isListed Whether a character with that avatar exists now
 * @returns {string} The avatar the character has now
 */
export function followRenamedCharacter(avatar, isListed) {
    const seen = new Set();
    while (!isListed(avatar) && renamedCharacters.has(avatar) && !seen.has(avatar)) {
        seen.add(avatar);
        avatar = renamedCharacters.get(avatar);
    }
    return avatar;
}

/**
 * Ends the latest open when it is for a group, or a chat of it, that no longer exists. Opens of anything else go on.
 * Nothing newer was asked for, so this claims no request: whoever started that open still sees it fail.
 * @param {string} groupId The group that vanished, or whose chat did
 * @param {string} [missingChatId] The chat that vanished; empty when the whole group did
 */
export function endChatOpensFor(groupId, missingChatId = '') {
    const target = latestChatOpenTarget;
    if (!target || target.group !== groupId) return;
    if (missingChatId && target.chat && target.chat !== missingChatId) return;
    endedChatOpenRequest = latestChatOpenRequest;
}
