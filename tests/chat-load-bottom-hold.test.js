import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';

const scriptSource = readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');

function extractFunction(name) {
    const start = scriptSource.indexOf(`\nfunction ${name}(`);
    const end = scriptSource.indexOf('\n}\n', start);
    if (start === -1 || end === -1) throw new Error(`Could not find ${name}`);
    return scriptSource.slice(start, end + 3);
}

function createHarness() {
    let now = 10_000;
    let inMotion = false;
    const timers = new Map();
    const measure = jest.fn(() => ({ height: 100 }));
    const chat = { scrollHeight: 5000, clientHeight: 800, scrollTop: 1000 };
    const context = {
        Date: { now: () => now },
        setTimeout: (fn, ms) => {
            const id = timers.size + 1;
            timers.set(id, { fn, at: now + ms });
            return id;
        },
        clearTimeout: id => timers.delete(id),
        cancelAnimationFrame: jest.fn(),
        requestAnimationFrame: jest.fn(),
        CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS: [0, 2400],
        CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS: 250,
        CHAT_SCROLL_BOTTOM_THRESHOLD_PX: 5,
        chatLoadBottomLockUntil: 0,
        chatLoadBottomLockExpiryTimer: 0,
        chatLoadBottomPinFrame: 0,
        chatLastBottomPinScrollTop: 0,
        chatScrollVersion: 0,
        chatChromeChangeDepth: 0,
        scrollLock: false,
        scrollLockImmunityUntil: 0,
        power_user: { auto_scroll_chat_to_bottom: true },
        chatElement: [chat],
        chatMessageResizeStates: new Map([[{ isConnected: true, getBoundingClientRect: measure }, {}]]),
        isChatScrollInMotion: () => inMotion,
        captureVisibleChatMessageAnchor: jest.fn(() => ({ messageId: '3' })),
        restoreVisibleChatMessageAnchor: jest.fn(),
        shiftChatForChangeAboveReader: jest.fn(),
        syncChatBlockHeightsAboveViewport: jest.fn(),
        markReaderPreservingResizeBlock: jest.fn(),
        refreshObservedChatMessageResizeViewportStates: jest.fn(),
        scrollChatElementToBottom: jest.fn(() => {
            chat.scrollTop = chat.scrollHeight - chat.clientHeight;
            context.chatLastBottomPinScrollTop = chat.scrollTop;
        }),
    };
    vm.runInNewContext([
        ...['isChatScrolledNearBottom', 'isChatLoadBottomLockActive', 'isChatHeldAtBottomByLoad', 'clearChatLoadBottomLock',
            'pinChatLoadToBottom', 'beginChatLoadBottomLock', 'captureChatMessageResizeViewportState', 'changeChatChromeForReader',
        ].map(extractFunction),
        'globalThis.api = { clearChatLoadBottomLock, beginChatLoadBottomLock, captureChatMessageResizeViewportState, changeChatChromeForReader };',
    ].join('\n'), context);
    return {
        ...context.api,
        context,
        chat,
        measure,
        advance(ms) {
            now += ms;
            for (const [id, timer] of [...timers]) {
                if (timer.at > now) continue;
                timers.delete(id);
                timer.fn();
            }
        },
        setInMotion(value) { inMotion = value; },
    };
}

describe('a chat load that keeps the chat at its end', () => {
    test('changes message controls without measuring any row, and stays at the end', () => {
        const h = createHarness();
        h.beginChatLoadBottomLock();

        const result = h.changeChatChromeForReader(() => {
            h.chat.scrollHeight += 600;
            return 'changed';
        });

        expect(result).toBe('changed');
        expect(h.chat.scrollTop).toBe(h.chat.scrollHeight - h.chat.clientHeight);
        expect(h.measure).not.toHaveBeenCalled();
        expect(h.context.captureVisibleChatMessageAnchor).not.toHaveBeenCalled();
        expect(h.captureChatMessageResizeViewportState()).toEqual({ anchor: null, isNearBottom: true });
        expect(h.context.captureVisibleChatMessageAnchor).not.toHaveBeenCalled();
    });

    test('hands over to the reader as soon as they scroll', () => {
        const h = createHarness();
        h.beginChatLoadBottomLock();
        h.clearChatLoadBottomLock();
        h.chat.scrollTop = 1000;
        h.context.scrollChatElementToBottom.mockClear();

        expect(h.context.refreshObservedChatMessageResizeViewportStates).toHaveBeenCalledTimes(1);
        expect(h.captureChatMessageResizeViewportState()).toEqual({ anchor: { messageId: '3' }, isNearBottom: false });
        h.changeChatChromeForReader(() => {});
        expect(h.context.restoreVisibleChatMessageAnchor).toHaveBeenCalledWith({ messageId: '3' });
        expect(h.context.scrollChatElementToBottom).not.toHaveBeenCalled();

        // The expiry of the load that was left behind has nothing more to do.
        h.advance(3000);
        expect(h.context.refreshObservedChatMessageResizeViewportStates).toHaveBeenCalledTimes(1);
    });

    test('lets a key press or a dragged scrollbar win before its scroll event arrives', () => {
        const h = createHarness();
        h.beginChatLoadBottomLock();
        h.chat.scrollTop = 1000;
        h.context.scrollChatElementToBottom.mockClear();

        h.changeChatChromeForReader(() => {});
        expect(h.context.restoreVisibleChatMessageAnchor).toHaveBeenCalledWith({ messageId: '3' });
        expect(h.context.scrollChatElementToBottom).not.toHaveBeenCalled();
        expect(h.chat.scrollTop).toBe(1000);
    });

    test.each([
        ['a finger is moving the chat', h => h.setInMotion(true)],
        ['the reader turned automatic scrolling off', h => { h.context.power_user.auto_scroll_chat_to_bottom = false; }],
    ])('still keeps the reader\'s line when %s', (_, arrange) => {
        const h = createHarness();
        h.beginChatLoadBottomLock();
        h.chat.scrollTop = 1000;
        arrange(h);

        h.changeChatChromeForReader(() => {});
        expect(h.context.restoreVisibleChatMessageAnchor).toHaveBeenCalledWith({ messageId: '3' });
    });

    test('gives the watched rows the real reading place once when the load is over', () => {
        const h = createHarness();
        h.beginChatLoadBottomLock();
        h.beginChatLoadBottomLock();
        expect(h.context.refreshObservedChatMessageResizeViewportStates).not.toHaveBeenCalled();
        h.advance(2650);
        expect(h.context.refreshObservedChatMessageResizeViewportStates).toHaveBeenCalledTimes(1);
    });
});
