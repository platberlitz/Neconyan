import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { jest } from '@jest/globals';

const scriptSource = readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');

function extractSlice(startMarker, endMarker) {
    const start = scriptSource.indexOf(startMarker);
    const end = scriptSource.indexOf(endMarker, start);
    if (start === -1 || end === -1) {
        throw new Error(`Could not slice between "${startMarker}" and "${endMarker}"`);
    }
    return scriptSource.slice(start, end);
}

function createScrollMotionHarness({ timersAdvanceClock = false } = {}) {
    let now = 10_000;
    const motionSlice = extractSlice(
        'const CHAT_SCROLL_SETTLE_QUIET_MS = 180;',
        'const chatReaderChangeQueue = createChatReaderChangeQueue(',
    ).replaceAll('export function ', 'function ');

    const listenersSlice = extractSlice(
        'const markChatScrollInput = (event) => {',
        '[\'touchstart\'',
    );

    const hideAndClearSlice = extractSlice(
        'const clearChatScrollTouch = (event) => {',
        'document.addEventListener(\'wheel\', routeShellWheelToChat',
    );

    const scrollHandlerSlice = `${extractSlice(
        'const chatScrollHandler = function () {',
        'refreshObservedChatMessageResizeViewportStates();',
    )}\n    };`;

    const windowListeners = new Map();
    const documentListeners = new Map();
    const documentStub = {
        hidden: false,
        addEventListener(type, fn) {
            if (!documentListeners.has(type)) documentListeners.set(type, []);
            documentListeners.get(type).push(fn);
        },
    };
    const windowStub = {
        addEventListener(type, fn) {
            if (!windowListeners.has(type)) windowListeners.set(type, []);
            windowListeners.get(type).push(fn);
        },
    };

    const sandbox = {
        Date: { now: () => now },
        setTimeout: (fn, ms = 0) => {
            if (timersAdvanceClock) now += ms;
            fn();
            return 0;
        },
        window: windowStub,
        document: documentStub,
        chatScrollVersion: 0,
        clearChatLoadBottomLock: jest.fn(),
        refreshObservedChatMessageResizeViewportStates: jest.fn(),
        console,
    };

    vm.runInNewContext([
        motionSlice,
        listenersSlice,
        hideAndClearSlice,
        scrollHandlerSlice,
        'globalThis.__api = { isChatScrollInMotion, isChatTouchScrollInMotion, isChatScrollMoving, runWhenChatScrollSettles, noteProgrammaticChatScroll, markChatScrollInput, chatScrollHandler };',
    ].join('\n'), sandbox);

    return {
        api: sandbox.__api,
        advance(ms) { now += ms; },
        now: () => now,
        emitWindow(type, event = {}) {
            for (const fn of windowListeners.get(type) || []) fn(event);
        },
        emitDocument(type, event = {}) {
            for (const fn of documentListeners.get(type) || []) fn(event);
        },
        setHidden(hidden) { documentStub.hidden = hidden; },
    };
}

function createChromeReleaseHarness() {
    const slice = extractSlice(
        'export function activateSendButtons(',
        'export function setRoleplayJobControls(',
    ).replaceAll('export function ', 'function ');

    let scrollInMotion = false;
    const settleWaiters = [];
    const body = { dataset: {} };
    const showSwipeButtons = jest.fn();
    const hideSwipeButtons = jest.fn();
    const hideStopButton = jest.fn();
    const showStopButton = jest.fn();
    const changeChatChromeForReader = jest.fn(fn => fn());

    const sandbox = {
        document: { body },
        chatChromeReleaseToken: 0,
        activeRoleplayJob: null,
        is_send_press: true,
        is_group_generating: false,
        chatSendStartRevision: 0,
        syncRoleplayBackgroundControls: () => false,
        resolveGenerationUiLockState: ({ isGenerating, markBodyGenerating = true }) => ({
            isSendPress: isGenerating,
            bodyGeneratingValue: isGenerating && markBodyGenerating ? 'true' : null,
            shouldShowStopButton: isGenerating,
            shouldHideSwipeButtons: isGenerating,
        }),
        hideStopButton,
        showStopButton,
        showSwipeButtons,
        hideSwipeButtons,
        changeChatChromeForReader,
        isChatScrollInMotion: () => scrollInMotion,
        runWhenChatScrollSettles: fn => settleWaiters.push(fn),
        isMobile: () => false,
        console,
    };

    vm.runInNewContext([
        slice,
        'globalThis.__api = { activateSendButtons, deactivateSendButtons };',
    ].join('\n'), sandbox);

    return {
        api: sandbox.__api,
        body,
        sandbox,
        settleWaiters,
        showSwipeButtons,
        hideStopButton,
        changeChatChromeForReader,
        setScrollInMotion(value) { scrollInMotion = value; },
    };
}

describe('chat scroll motion tracking and deferred chrome release', () => {
    test('programmatic scroll writes do not latch isChatScrollInMotion true while genuine momentum past 3s stays detected', () => {
        const h = createScrollMotionHarness();

        // A genuine touch fling coasts past 3000ms as real user scroll events keep arriving.
        h.api.markChatScrollInput({ type: 'touchstart', touches: [{}] });
        h.advance(50);
        h.api.markChatScrollInput({ type: 'touchend', touches: [] });
        for (let elapsed = 0; elapsed < 3600; elapsed += 100) {
            h.advance(100);
            h.api.chatScrollHandler();
            expect(h.api.isChatScrollInMotion()).toBe(true);
            expect(h.api.isChatTouchScrollInMotion()).toBe(true);
        }

        // Once momentum scroll events stop for 180ms, motion settles.
        h.advance(200);
        expect(h.api.isChatScrollInMotion()).toBe(false);
        expect(h.api.isChatTouchScrollInMotion()).toBe(false);

        // Now a brief wheel/touch followed by continuous programmatic autoscroll during streaming
        // must NOT latch motion true forever.
        h.api.markChatScrollInput({ type: 'wheel' });
        expect(h.api.isChatScrollInMotion()).toBe(true);
        for (let i = 0; i < 10; i++) {
            h.advance(50);
            h.api.noteProgrammaticChatScroll();
            h.api.chatScrollHandler();
        }
        // After the 180ms quiet window following the single wheel event, programmatic scroll
        // events must not keep extending motion.
        expect(h.api.isChatScrollInMotion()).toBe(false);
    });

    test('visibilitychange (hidden) and pagehide reset chatScrollTouchActive so backgrounding mid-touch never sticks', () => {
        const h = createScrollMotionHarness();

        h.api.markChatScrollInput({ type: 'touchstart', touches: [{}] });
        expect(h.api.isChatScrollInMotion()).toBe(true);
        expect(h.api.isChatTouchScrollInMotion()).toBe(true);

        h.setHidden(true);
        h.emitDocument('visibilitychange');
        h.advance(200);
        expect(h.api.isChatScrollInMotion()).toBe(false);
        expect(h.api.isChatTouchScrollInMotion()).toBe(false);

        h.setHidden(false);
        h.api.markChatScrollInput({ type: 'touchstart', touches: [{}] });
        expect(h.api.isChatScrollInMotion()).toBe(true);

        h.emitWindow('pagehide');
        h.advance(200);
        expect(h.api.isChatScrollInMotion()).toBe(false);
        expect(h.api.isChatTouchScrollInMotion()).toBe(false);
    });

    test('touchend on a detached touched node still clears chatScrollTouchActive', () => {
        const h = createScrollMotionHarness();
        const targetListeners = new Map();
        const detachedPreview = {
            addEventListener(type, fn) {
                if (!targetListeners.has(type)) targetListeners.set(type, new Set());
                targetListeners.get(type).add(fn);
            },
            removeEventListener(type, fn) {
                targetListeners.get(type)?.delete(fn);
            },
            dispatch(type, event = {}) {
                for (const fn of [...(targetListeners.get(type) || [])]) fn(event);
            },
        };

        h.api.markChatScrollInput({ type: 'touchstart', touches: [{}], target: detachedPreview });
        expect(h.api.isChatScrollInMotion()).toBe(true);
        expect(h.api.isChatTouchScrollInMotion()).toBe(true);

        // Preview removed from DOM before lift: touchend fires only on the detached node, not on #chat or window.
        detachedPreview.dispatch('touchend', { type: 'touchend', touches: [] });
        h.advance(200);
        expect(h.api.isChatScrollInMotion()).toBe(false);
        expect(h.api.isChatTouchScrollInMotion()).toBe(false);
        expect(targetListeners.get('touchend')?.size ?? 0).toBe(0);
    });

    test('a finger resting still on the chat counts as touching but not as moving it', () => {
        const h = createScrollMotionHarness({ timersAdvanceClock: true });

        h.api.markChatScrollInput({ type: 'touchstart', touches: [{}] });
        expect(h.api.isChatScrollMoving()).toBe(true);
        h.advance(200);
        expect(h.api.isChatScrollInMotion()).toBe(true);
        expect(h.api.isChatTouchScrollInMotion()).toBe(true);
        expect(h.api.isChatScrollMoving()).toBe(false);

        // Dragging with the finger down moves the chat until the scroll events stop.
        h.api.markChatScrollInput({ type: 'touchmove', touches: [{}] });
        h.api.chatScrollHandler();
        expect(h.api.isChatScrollMoving()).toBe(true);
        h.advance(200);
        expect(h.api.isChatScrollMoving()).toBe(false);

        // The resting finger alone settles at once for a caller that only waits for movement.
        const settled = jest.fn();
        h.api.runWhenChatScrollSettles(settled, { isMoving: h.api.isChatScrollMoving });
        expect(settled).toHaveBeenCalledTimes(1);
    });

    test('settle waits that share a deadline stop together, so a second wait adds no time', () => {
        const h = createScrollMotionHarness({ timersAdvanceClock: true });
        const startedAt = h.now();
        const options = { isMoving: () => true, deadline: startedAt + 1000 };
        const settledAt = [];

        h.api.runWhenChatScrollSettles(() => settledAt.push(h.now()), options);
        h.api.runWhenChatScrollSettles(() => settledAt.push(h.now()), options);

        expect(settledAt).toHaveLength(2);
        expect(settledAt[0] - startedAt).toBeGreaterThanOrEqual(1000);
        expect(settledAt[0] - startedAt).toBeLessThan(1000 + 180);
        expect(settledAt[1]).toBe(settledAt[0]);
    });

    test('activateSendButtons clears body.dataset.generating immediately while holding last-row chrome via data-gen-hold during scroll', () => {
        const h = createChromeReleaseHarness();
        h.body.dataset.generating = 'true';
        h.setScrollInMotion(true);

        h.api.activateSendButtons({ emitGenerationEnded: false });

        // App-wide busy state (read by Story Mode hostGenerating/isBusy, Send lock, etc.) clears immediately.
        expect(h.body.dataset.generating).toBeUndefined();
        expect(h.sandbox.is_send_press).toBe(false);
        expect(h.hideStopButton).toHaveBeenCalledTimes(1);

        // Last-row chrome stays held until scroll settles.
        expect(h.body.dataset.genHold).toBe('true');
        expect(h.showSwipeButtons).not.toHaveBeenCalled();
        expect(h.settleWaiters).toHaveLength(1);

        h.setScrollInMotion(false);
        h.settleWaiters.shift()();

        expect(h.body.dataset.genHold).toBeUndefined();
        expect(h.showSwipeButtons).toHaveBeenCalledTimes(1);
    });

    test('starting a new generation cancels a pending deferred chrome release token', () => {
        const h = createChromeReleaseHarness();
        h.body.dataset.generating = 'true';
        h.setScrollInMotion(true);

        h.api.activateSendButtons({ emitGenerationEnded: false });
        expect(h.body.dataset.genHold).toBe('true');
        expect(h.settleWaiters).toHaveLength(1);

        // A new generation begins before scrolling settles.
        h.api.deactivateSendButtons();
        expect(h.body.dataset.generating).toBe('true');
        expect(h.body.dataset.genHold).toBeUndefined();

        // The stale settle callback from the earlier finish must be ignored.
        h.setScrollInMotion(false);
        h.settleWaiters.shift()();
        expect(h.body.dataset.generating).toBe('true');
        expect(h.showSwipeButtons).not.toHaveBeenCalled();
    });
});
