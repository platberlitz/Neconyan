export const CONVERSATION_TIMELINE_WINDOW_NORMAL = 200;
export const CONVERSATION_TIMELINE_WINDOW_LOW_MEMORY = 25;
export const CONVERSATION_TIMELINE_NEAR_BOTTOM_PX = 150;
export const CONVERSATION_TIMELINE_REATTACH_PX = 24;
export const CONVERSATION_TIMELINE_SCROLL_QUIET_MS = 180;
export const CONVERSATION_TIMELINE_SCROLL_INPUT_WINDOW_MS = 3000;
export const CONVERSATION_TIMELINE_SCROLL_SETTLE_MAX_WAIT_MS = 6000;

/**
 * Tracks the reader's own scrolling on the timeline. A finger on it, or a
 * scroll still running within a few seconds of touch or wheel input
 * (momentum), counts as moving; iOS drops scrollTop writes made then. A
 * reader who scrolls up by hand stays detached from the bottom until they
 * scroll back down to it or ask for the latest messages.
 */
export function createConversationTimelineScrollMotion() {
    let touchActive = false;
    let lastInputAt = 0;
    let lastInputWasTouch = false;
    let lastScrollAt = 0;
    let lastScrollTop = null;
    let programmaticScrollTop = null;
    let detached = false;

    return {
        noteInput(type, { touches = 0, now = Date.now(), pointerType = '' } = {}) {
            lastInputAt = now;
            // On touchscreens, touchstart is immediately followed by a touch pointerdown;
            // keep lastInputWasTouch set so touch momentum is still recognised after touchend.
            lastInputWasTouch = typeof type === 'string' && type.startsWith('touch')
                || type === 'pointerdown' && pointerType === 'touch';
            if (type === 'touchstart') touchActive = true;
            if (type === 'touchend' || type === 'touchcancel') touchActive = touches > 0;
        },
        isTouchActive() {
            return touchActive;
        },
        clearTouch() {
            touchActive = false;
        },
        /** The app's own scrollTop write; its scroll event is not the reader's. */
        noteProgrammaticScroll(scrollTop) {
            programmaticScrollTop = Number(scrollTop);
            lastScrollTop = programmaticScrollTop;
        },
        noteScroll({ scrollTop = 0, scrollHeight = 0, clientHeight = 0, now = Date.now() } = {}) {
            if (programmaticScrollTop !== null && Math.abs(scrollTop - programmaticScrollTop) < 1) {
                programmaticScrollTop = null;
                lastScrollTop = scrollTop;
                return;
            }
            programmaticScrollTop = null;
            const gap = scrollHeight - scrollTop - clientHeight;
            const manual = touchActive || now - lastInputAt < CONVERSATION_TIMELINE_SCROLL_INPUT_WINDOW_MS;
            if (gap <= CONVERSATION_TIMELINE_REATTACH_PX) {
                detached = false;
            } else if (manual && lastScrollTop !== null && scrollTop < lastScrollTop - 0.5) {
                detached = true;
            }
            lastScrollTop = scrollTop;
            lastScrollAt = now;
        },
        /** Reads the position directly: a scroll the reader started may not have fired its event yet. */
        samplePosition(position = {}) {
            if (lastScrollTop !== null && Math.abs((position.scrollTop ?? 0) - lastScrollTop) < 0.5) return;
            this.noteScroll(position);
        },
        isInMotion(now = Date.now()) {
            if (touchActive || now - lastInputAt < CONVERSATION_TIMELINE_SCROLL_QUIET_MS) return true;
            return now - lastInputAt < CONVERSATION_TIMELINE_SCROLL_INPUT_WINDOW_MS
                && now - lastScrollAt < CONVERSATION_TIMELINE_SCROLL_QUIET_MS;
        },
        /** True only while a touch drag or its momentum moves the timeline: iOS drops scrollTop writes then. */
        isTouchScrollInMotion(now = Date.now()) {
            if (touchActive) return true;
            if (!lastInputWasTouch) return false;
            if (now - lastInputAt < CONVERSATION_TIMELINE_SCROLL_QUIET_MS) return true;
            return now - lastInputAt < CONVERSATION_TIMELINE_SCROLL_INPUT_WINDOW_MS
                && now - lastScrollAt < CONVERSATION_TIMELINE_SCROLL_QUIET_MS;
        },
        isDetached() {
            return detached;
        },
        reattach() {
            detached = false;
        },
    };
}

export function buildConversationTimelineWindowIdentity({
    account = '',
    personaId = '',
    avatar = '',
    groupId = '',
    branchId = '',
    channel = 'main',
    query = '',
} = {}) {
    return [
        String(account || ''),
        String(personaId || ''),
        String(avatar || ''),
        String(groupId || ''),
        String(branchId || ''),
        String(channel || 'main').trim() || 'main',
        String(query || '').trim().toLowerCase(),
    ].join('\u001f');
}

export function resolveConversationTimelineWindowSize({
    lowMemoryActive = false,
    windowSize,
} = {}) {
    const numeric = Number(windowSize);
    if (Number.isFinite(numeric) && numeric > 0) {
        return Math.max(1, Math.floor(numeric));
    }
    return lowMemoryActive
        ? CONVERSATION_TIMELINE_WINDOW_LOW_MEMORY
        : CONVERSATION_TIMELINE_WINDOW_NORMAL;
}

export function moveConversationTimelineWindowToLatest(state) {
    if (!state || typeof state !== 'object') {
        return;
    }
    if (state.timelineWindowDescriptor && typeof state.timelineWindowDescriptor === 'object') {
        state.timelineWindowDescriptor = Object.freeze({
            ...state.timelineWindowDescriptor,
            followingLatest: true,
        });
    }
    state.timelineBottomScrollPending = true;
}

export function syncConversationHistoryButtonsForEditState(timeline) {
    if (!timeline || typeof timeline.querySelectorAll !== 'function') {
        return false;
    }
    const disabled = Boolean(timeline.querySelector?.('.sb-conversation-message.is-editing'));
    timeline.querySelectorAll('.sb-conversation-history-button').forEach((button) => {
        button.disabled = disabled;
        button.setAttribute?.('aria-disabled', String(disabled));
    });
    return disabled;
}

function getMessageId(message, index) {
    const rawId = message?.id;
    if (rawId !== undefined && rawId !== null && String(rawId).trim() !== '') {
        return String(rawId);
    }
    return `idx:${index}`;
}

function createWindowDescriptor({
    identityKey,
    followingLatest,
    list,
    startIndex,
    endIndex,
    windowSize,
}) {
    const totalMessages = list.length;
    const safeStart = totalMessages > 0 ? Math.max(0, Math.min(startIndex, totalMessages - 1)) : 0;
    const safeEnd = totalMessages > 0 ? Math.max(safeStart + 1, Math.min(endIndex, totalMessages)) : 0;
    const isAtLatest = totalMessages === 0 || safeEnd >= totalMessages;
    const effectiveFollowingLatest = Boolean(followingLatest || isAtLatest);

    return Object.freeze({
        identityKey: String(identityKey || ''),
        followingLatest: effectiveFollowingLatest,
        startMessageId: totalMessages > 0 ? getMessageId(list[safeStart], safeStart) : null,
        endMessageId: totalMessages > 0 ? getMessageId(list[safeEnd - 1], safeEnd - 1) : null,
        startIndex: safeStart,
        endIndex: safeEnd,
        windowSize,
        totalMessages,
        hasOlder: safeStart > 0,
        hasNewer: safeEnd < totalMessages,
    });
}

export function selectConversationTimelineWindow(
    filteredMessages,
    previousDescriptor = null,
    {
        identityKey = '',
        lowMemoryActive = false,
        windowSize,
        preserveStart = false,
    } = {},
) {
    const list = Array.isArray(filteredMessages) ? filteredMessages : [];
    const total = list.length;
    const cap = resolveConversationTimelineWindowSize({ lowMemoryActive, windowSize });
    const normalizedIdentity = String(identityKey || '');

    if (total === 0) {
        const descriptor = createWindowDescriptor({
            identityKey: normalizedIdentity,
            followingLatest: true,
            list,
            startIndex: 0,
            endIndex: 0,
            windowSize: cap,
        });
        return {
            messages: [],
            descriptor,
        };
    }

    const sameIdentity = Boolean(
        previousDescriptor
        && typeof previousDescriptor === 'object'
        && previousDescriptor.identityKey === normalizedIdentity,
    );

    if (!sameIdentity || previousDescriptor.followingLatest !== false) {
        const endIndex = total;
        let startIndex = Math.max(0, endIndex - cap);
        // A reader away from the bottom keeps the messages above them: sliding the window
        // would remove rows over their place. The window may grow to twice its size meanwhile.
        if (sameIdentity && preserveStart && previousDescriptor.startMessageId !== null && previousDescriptor.startMessageId !== undefined) {
            const keptStart = list.findIndex((item, idx) => getMessageId(item, idx) === previousDescriptor.startMessageId);
            if (keptStart >= 0 && keptStart < startIndex && endIndex - keptStart <= cap * 2) {
                startIndex = keptStart;
            }
        }
        const descriptor = createWindowDescriptor({
            identityKey: normalizedIdentity,
            followingLatest: true,
            list,
            startIndex,
            endIndex,
            windowSize: cap,
        });
        return {
            messages: list.slice(descriptor.startIndex, descriptor.endIndex),
            descriptor,
        };
    }

    const startId = previousDescriptor.startMessageId;
    const endId = previousDescriptor.endMessageId;
    const foundStartIndex = startId !== null && startId !== undefined
        ? list.findIndex((item, idx) => getMessageId(item, idx) === startId)
        : -1;
    const foundEndIndex = endId !== null && endId !== undefined
        ? list.findIndex((item, idx) => getMessageId(item, idx) === endId)
        : -1;

    let startIndex;
    let endIndex;
    if (foundStartIndex >= 0) {
        startIndex = foundStartIndex;
        endIndex = Math.min(total, startIndex + cap);
    } else if (foundEndIndex >= 0) {
        endIndex = Math.min(total, foundEndIndex + 1);
        startIndex = Math.max(0, endIndex - cap);
    } else {
        const fallbackStart = Number.isInteger(previousDescriptor.startIndex)
            ? previousDescriptor.startIndex
            : 0;
        startIndex = Math.max(0, Math.min(fallbackStart, Math.max(0, total - cap)));
        endIndex = Math.min(total, startIndex + cap);
    }

    if (endIndex >= total) {
        endIndex = total;
        startIndex = Math.max(0, total - cap);
    }

    const descriptor = createWindowDescriptor({
        identityKey: normalizedIdentity,
        followingLatest: endIndex >= total,
        list,
        startIndex,
        endIndex,
        windowSize: cap,
    });

    return {
        messages: list.slice(descriptor.startIndex, descriptor.endIndex),
        descriptor,
    };
}

export function pageConversationTimelineWindow(
    filteredMessages,
    currentDescriptor = null,
    direction = 'latest',
    {
        identityKey = currentDescriptor?.identityKey || '',
        lowMemoryActive = false,
        windowSize,
    } = {},
) {
    const list = Array.isArray(filteredMessages) ? filteredMessages : [];
    const total = list.length;
    const cap = resolveConversationTimelineWindowSize({ lowMemoryActive, windowSize });
    const normalizedIdentity = String(identityKey || '');

    if (total === 0 || direction === 'latest') {
        return selectConversationTimelineWindow(list, null, {
            identityKey: normalizedIdentity,
            lowMemoryActive,
            windowSize: cap,
        });
    }

    const settled = selectConversationTimelineWindow(list, currentDescriptor, {
        identityKey: normalizedIdentity,
        lowMemoryActive,
        windowSize: cap,
        preserveStart: true,
    }).descriptor;

    const step = Math.max(1, cap - 1);
    let startIndex = settled.startIndex;
    let endIndex = settled.endIndex;
    let followingLatest = settled.followingLatest;

    if (direction === 'older') {
        startIndex = Math.max(0, settled.startIndex - step);
        endIndex = Math.min(total, startIndex + cap);
        followingLatest = endIndex >= total;
    } else if (direction === 'newer') {
        const anchorIndex = Math.max(0, settled.endIndex - 1);
        if (anchorIndex + cap >= total) {
            endIndex = total;
            startIndex = Math.max(0, total - cap);
            followingLatest = true;
        } else {
            startIndex = anchorIndex;
            endIndex = startIndex + cap;
            followingLatest = false;
        }
    }

    const descriptor = createWindowDescriptor({
        identityKey: normalizedIdentity,
        followingLatest,
        list,
        startIndex,
        endIndex,
        windowSize: cap,
    });

    return {
        messages: list.slice(descriptor.startIndex, descriptor.endIndex),
        descriptor,
    };
}
