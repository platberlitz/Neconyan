// The chat the user asked for last wins. Every chat open (and chat close) claims a request before its first
// wait; an open whose request is no longer the latest stops before touching the chat, and a newer open does
// not take an older open's failure as a reason to give up.
let latestChatOpenRequest = 0;

/**
 * Claims the next chat open request.
 * @returns {{ isLatest: () => boolean }} `isLatest()` turns false once a newer open or close claims one.
 */
export function claimChatOpenRequest() {
    const request = ++latestChatOpenRequest;
    return { isLatest: () => request === latestChatOpenRequest };
}
