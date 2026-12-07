import { describe, expect, test } from '@jest/globals';

import { createChatReaderChangeQueue, getResizeShiftAboveReader } from '../public/scripts/chat-render-lifecycle/reader-change-queue.js';

describe('resizes above the reader during a scroll', () => {
    test('a block wholly above the chat top moves the chat by its change', () => {
        expect(getResizeShiftAboveReader({ bottom: -100, height: 300 }, 200, 0)).toBe(100);
        expect(getResizeShiftAboveReader({ bottom: -100, height: 150 }, 200, 0)).toBe(-50);
    });

    test('a block above the chat top that grows past it is still compensated', () => {
        // It ended 40px above the top edge and grew by 300px.
        expect(getResizeShiftAboveReader({ bottom: 260, height: 500 }, 200, 0)).toBe(300);
    });

    test('a block the reader can see is left alone', () => {
        expect(getResizeShiftAboveReader({ bottom: 260, height: 300 }, 200, 0)).toBe(0);
        expect(getResizeShiftAboveReader({ bottom: 40, height: 150 }, 200, 0)).toBe(0);
        expect(getResizeShiftAboveReader({ bottom: -10, height: 200.2 }, 200, 0)).toBe(0);
    });
});

function setup() {
    const state = { moving: true, generation: 1, waiting: [], applied: 0 };
    const chat = { scrollTop: 1000 };
    const queue = createChatReaderChangeQueue({
        isTouchScrollInMotion: () => state.moving,
        runWhenTouchScrollStops: callback => state.waiting.push(callback),
        getScrollElement: () => chat,
        getGeneration: () => state.generation,
        onShiftApplied: () => state.applied++,
    });
    const stop = () => {
        state.moving = false;
        state.waiting.splice(0).forEach(callback => callback());
    };
    return { state, chat, queue, stop };
}

describe('held chat reader changes', () => {
    test('a still reader is corrected at once', () => {
        const { state, chat, queue } = setup();
        state.moving = false;
        queue.shift(40);
        expect(chat.scrollTop).toBe(1040);
        expect(state.waiting).toHaveLength(0);
    });

    test('corrections during a touch scroll add up and land once it stops', () => {
        const { state, chat, queue, stop } = setup();
        queue.shift(40);
        queue.shift(-40);
        queue.shift(25);
        expect(chat.scrollTop).toBe(1000);
        expect(state.waiting).toHaveLength(1);
        stop();
        expect(chat.scrollTop).toBe(1025);
        expect(state.applied).toBe(1);
    });

    test('a correction measured under a finger resting still lands at once and replaces held ones', () => {
        const { chat, queue, stop } = setup();
        queue.shift(40);
        queue.shift(-120, { immediate: true });
        expect(chat.scrollTop).toBe(880);
        expect(queue.pendingShift).toBe(0);
        stop();
        expect(chat.scrollTop).toBe(880);
    });

    test('a correction measured under a resting finger that finds the reader in place drops held ones', () => {
        const { chat, queue, stop } = setup();
        queue.shift(40);
        queue.shift(0, { immediate: true });
        stop();
        expect(chat.scrollTop).toBe(1000);
    });

    test('corrections that cancel out still keep one wait queued', () => {
        const { state, chat, queue, stop } = setup();
        queue.shift(40);
        queue.shift(-40);
        queue.shift(30);
        expect(state.waiting).toHaveLength(1);
        stop();
        expect(chat.scrollTop).toBe(1030);
    });

    test('switching chats drops a held correction and a held prune', () => {
        const { chat, queue, stop } = setup();
        let pruned = 0;
        queue.shift(300);
        queue.deferPrune(() => pruned++);
        queue.cancel();
        stop();
        expect(chat.scrollTop).toBe(1000);
        expect(pruned).toBe(0);
        expect(queue.pendingShift).toBe(0);
    });

    test('a new chat generation drops held work even without a cancel', () => {
        const { state, chat, queue, stop } = setup();
        let pruned = 0;
        queue.shift(300);
        queue.deferPrune(() => pruned++);
        state.generation = 2;
        stop();
        expect(chat.scrollTop).toBe(1000);
        expect(pruned).toBe(0);
    });

    test('a held prune runs once after the scroll stops', () => {
        const { queue, stop } = setup();
        let pruned = 0;
        queue.deferPrune(() => pruned++);
        queue.deferPrune(() => pruned++);
        stop();
        expect(pruned).toBe(1);
    });

    test('fractional scrollTop flooring carries its remainder across repeated adjustments', () => {
        let rawScrollTop = 1000;
        const chat = {
            get scrollTop() {
                return rawScrollTop;
            },
            set scrollTop(value) {
                rawScrollTop = Math.max(0, Math.floor(value));
            },
        };
        const programmatic = [];
        const queue = createChatReaderChangeQueue({
            isTouchScrollInMotion: () => false,
            runWhenTouchScrollStops: () => {},
            getScrollElement: () => chat,
            getGeneration: () => 1,
            onProgrammaticScroll: () => programmatic.push(rawScrollTop),
        });

        for (let i = 0; i < 6; i++) {
            queue.shift(10.7);
        }
        // 6 * 10.7 = 64.2 -> WebKit-style flooring lands on 1064 instead of 1060.
        expect(chat.scrollTop).toBe(1064);
        expect(programmatic).toHaveLength(6);
    });

    test('a write the platform drops under a finger is held and lands when the gesture ends', () => {
        const state = { moving: true, dropped: true, waiting: [], applied: 0 };
        let rawScrollTop = 1000;
        const chat = {
            get scrollTop() {
                return rawScrollTop;
            },
            set scrollTop(value) {
                // iOS can ignore scrollTop while a touch gesture owns the scroller.
                if (!state.dropped) rawScrollTop = value;
            },
        };
        const queue = createChatReaderChangeQueue({
            isTouchScrollInMotion: () => state.moving,
            runWhenTouchScrollStops: callback => state.waiting.push(callback),
            getScrollElement: () => chat,
            getGeneration: () => 1,
            onShiftApplied: () => state.applied++,
        });

        queue.shift(576, { immediate: true });
        expect(chat.scrollTop).toBe(1000);
        expect(queue.pendingShift).toBe(576);
        expect(state.waiting).toHaveLength(1);

        state.moving = false;
        state.dropped = false;
        state.waiting.splice(0).forEach(callback => callback());
        expect(chat.scrollTop).toBe(1576);
        expect(queue.pendingShift).toBe(0);
        expect(state.applied).toBe(1);
    });

    test('a dropped write is retried a couple of times, then released', () => {
        const state = { moving: true, waiting: [], applied: 0 };
        let rawScrollTop = 1000;
        const chat = {
            get scrollTop() { return rawScrollTop; },
            set scrollTop(_value) {
                // Never accepts a write, like a gesture that owns the scroller to the end.
            },
        };
        const queue = createChatReaderChangeQueue({
            isTouchScrollInMotion: () => state.moving,
            runWhenTouchScrollStops: callback => state.waiting.push(callback),
            getScrollElement: () => chat,
            getGeneration: () => 1,
            onShiftApplied: () => state.applied++,
        });

        queue.shift(120, { immediate: true });
        state.moving = false;
        for (let drain = 0; drain < 5 && state.waiting.length; drain++) {
            state.waiting.splice(0).forEach(callback => callback());
        }
        expect(state.applied).toBe(1);
        expect(queue.pendingShift).toBe(0);
    });

    test('a write clamped at the chat top counts as applied and is not retried', () => {
        const state = { moving: true, waiting: [], applied: 0 };
        let rawScrollTop = 100;
        const chat = {
            get scrollTop() {
                return rawScrollTop;
            },
            set scrollTop(value) {
                rawScrollTop = Math.max(0, value);
            },
        };
        const queue = createChatReaderChangeQueue({
            isTouchScrollInMotion: () => state.moving,
            runWhenTouchScrollStops: callback => state.waiting.push(callback),
            getScrollElement: () => chat,
            getGeneration: () => 1,
            onShiftApplied: () => state.applied++,
        });

        queue.shift(-5000, { immediate: true });
        expect(chat.scrollTop).toBe(0);
        expect(queue.pendingShift).toBe(0);
        expect(state.waiting).toHaveLength(0);
    });

    test('a write clamped at the chat bottom counts as applied and is not retried', () => {
        const state = { moving: true, waiting: [], applied: 0 };
        let rawScrollTop = 1400;
        const chat = {
            scrollHeight: 2000,
            clientHeight: 600,
            get scrollTop() {
                return rawScrollTop;
            },
            set scrollTop(value) {
                rawScrollTop = Math.max(0, Math.min(1400, value));
            },
        };
        const queue = createChatReaderChangeQueue({
            isTouchScrollInMotion: () => state.moving,
            runWhenTouchScrollStops: callback => state.waiting.push(callback),
            getScrollElement: () => chat,
            getGeneration: () => 1,
            onShiftApplied: () => state.applied++,
        });

        queue.shift(200, { immediate: true });
        expect(chat.scrollTop).toBe(1400);
        expect(queue.pendingShift).toBe(0);
        expect(state.waiting).toHaveLength(0);
    });
});
