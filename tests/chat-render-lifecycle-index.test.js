import { describe, expect, test } from '@jest/globals';

import {
    CHAT_SCROLL_ACTION,
    CHAT_SCROLL_INTENT,
    CHAT_SCROLL_STATE,
    CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY,
    CHAT_RENDER_LIFECYCLE_ROUTE,
    CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS,
    CHAT_RENDER_WINDOW_DEFAULT,
    CHAT_RENDER_WINDOW_MAX,
    captureVisibleMessageAnchor,
    createDelegatedResizeObserver,
    createMessageUpdateQueue,
    createFrameWriteScheduler,
    createMobileViewportObserver,
    createStreamWriteBuffer,
    getChatHistoryPageSize,
    getChatRenderWindowStartIndex,
    getNonSystemMessageDepth,
    MOBILE_VIEWPORT_SETTLE_DELAY_MS,
    normalizeChatRenderWindowSize,
    resolveChatBottomScrollAction,
    resolveChatRenderLifecycleRollout,
    resolveChatScrollAction,
    resolveChatScrollStateTransition,
    renderMessagesInBatches,
    restoreVisibleMessageAnchor,
    runSettledFrames,
    settleVisibleMessageAnchor,
    shouldApplyChatBottomScrollAction,
} from '../public/scripts/chat-render-lifecycle/index.js';

describe('chat render lifecycle index seam', () => {
    test('re-exports lifecycle helper modules through one stable seam', () => {
        expect(typeof captureVisibleMessageAnchor).toBe('function');
        expect(typeof restoreVisibleMessageAnchor).toBe('function');
        expect(typeof settleVisibleMessageAnchor).toBe('function');
        expect(typeof createFrameWriteScheduler).toBe('function');
        expect(typeof runSettledFrames).toBe('function');
        expect(typeof resolveChatBottomScrollAction).toBe('function');
        expect(typeof shouldApplyChatBottomScrollAction).toBe('function');
        expect(typeof resolveChatScrollAction).toBe('function');
        expect(typeof resolveChatScrollStateTransition).toBe('function');
        expect(typeof resolveChatRenderLifecycleRollout).toBe('function');
        expect(typeof renderMessagesInBatches).toBe('function');
        expect(typeof normalizeChatRenderWindowSize).toBe('function');
        expect(typeof getChatRenderWindowStartIndex).toBe('function');
        expect(typeof getChatHistoryPageSize).toBe('function');
        expect(typeof getNonSystemMessageDepth).toBe('function');
        expect(typeof createMessageUpdateQueue).toBe('function');
        expect(typeof createStreamWriteBuffer).toBe('function');
        expect(typeof createDelegatedResizeObserver).toBe('function');
        expect(typeof createMobileViewportObserver).toBe('function');
        expect(CHAT_SCROLL_INTENT.TAIL_APPEND).toBe('tail-append');
        expect(CHAT_SCROLL_ACTION.PIN_BOTTOM).toBe('pin-bottom');
        expect(CHAT_SCROLL_STATE.STREAMING_FOLLOW).toBe('streaming-follow');
        expect(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY).toBe('neconyan.chatRenderLifecycle.enabled');
        expect(CHAT_RENDER_WINDOW_DEFAULT).toBe(100);
        expect(CHAT_RENDER_WINDOW_MAX).toBe(200);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE.INITIAL_LOAD).toBe('initial-load');
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.BOTTOM_SCROLL]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.INITIAL_LOAD]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.MEDIA_RESIZE]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.MESSAGE_UPDATE]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.MOBILE_VIEWPORT]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.REDISPLAY_BATCH]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.REPLACE_MESSAGE]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.SHOW_MORE_BATCH]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.STREAM_PROGRESS]).toBe(true);
        expect(CHAT_RENDER_LIFECYCLE_ROUTE_DEFAULTS[CHAT_RENDER_LIFECYCLE_ROUTE.STREAM_START]).toBe(true);
        expect(MOBILE_VIEWPORT_SETTLE_DELAY_MS).toBe(180);
    });
});
