/* global globalThis */
import { jest } from '@jest/globals';
import {
    createSetupAdvance,
    findScrollOwner,
    prefersReducedMotion,
} from '../public/scripts/boxes-and-kitties/components/setup-advance.js';

function makeFakeElement(tag = 'div', { id = '', parent = null, overflowY = 'visible', scrollHeight = 400, clientHeight = 600, top = 0, height = 100 } = {}) {
    const listeners = new Map();
    const el = {
        tagName: tag.toUpperCase(),
        id,
        parentElement: parent,
        scrollHeight,
        clientHeight,
        scrollTop: 0,
        isConnected: true,
        style: { overflowY },
        classList: {
            _set: new Set(),
            contains(c) { return this._set.has(c); },
            add(c) { this._set.add(c); },
            remove(c) { this._set.delete(c); },
        },
        calls: [],
        scrollTo(opts) {
            this.calls.push(opts);
            if (typeof opts?.top === 'number') this.scrollTop = opts.top;
        },
        getBoundingClientRect() {
            const parentScroll = this.parentElement?.scrollTop ?? 0;
            return {
                top: top - parentScroll,
                bottom: top - parentScroll + height,
                left: 0,
                right: 360,
                height,
                width: 360,
            };
        },
        addEventListener(type, fn, opts) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
            if (opts?.signal) {
                opts.signal.addEventListener('abort', () => listeners.get(type)?.delete(fn), { once: true });
            }
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatchEvent(ev) {
            for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
        },
    };
    return el;
}

describe('Boxes & Kitties setup auto-scroll (setup-advance.js)', () => {
    let rafQueue;
    let origWindow;
    let origDocument;
    let origMatchMedia;
    let origGetComputedStyle;
    let origRaf;
    let origCancelRaf;
    let reducedMotion;
    let bodyEl;
    let windowScrollCalls;

    beforeEach(() => {
        origWindow = globalThis.window;
        origDocument = globalThis.document;
        origMatchMedia = globalThis.matchMedia;
        origGetComputedStyle = globalThis.getComputedStyle;
        origRaf = globalThis.requestAnimationFrame;
        origCancelRaf = globalThis.cancelAnimationFrame;

        reducedMotion = false;
        rafQueue = [];
        windowScrollCalls = [];
        bodyEl = makeFakeElement('body');

        const matchMedia = (query) => ({ matches: reducedMotion && query.includes('prefers-reduced-motion') });
        globalThis.document = { body: bodyEl, documentElement: makeFakeElement('html') };
        globalThis.matchMedia = matchMedia;
        globalThis.window = {
            matchMedia,
            scrollTo: (opts) => windowScrollCalls.push(opts),
        };
        globalThis.getComputedStyle = (el) => ({ overflowY: el?.style?.overflowY ?? 'visible' });
        globalThis.requestAnimationFrame = jest.fn((cb) => {
            const id = rafQueue.length + 1;
            rafQueue.push({ id, cb, cancelled: false });
            return id;
        });
        globalThis.cancelAnimationFrame = jest.fn((id) => {
            const entry = rafQueue.find((x) => x.id === id);
            if (entry) entry.cancelled = true;
        });
    });

    afterEach(() => {
        globalThis.window = origWindow;
        globalThis.document = origDocument;
        globalThis.matchMedia = origMatchMedia;
        globalThis.getComputedStyle = origGetComputedStyle;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
    });

    function flushRaf() {
        const pending = rafQueue.splice(0, rafQueue.length);
        for (const item of pending) {
            if (!item.cancelled) item.cb(16);
        }
    }

    function makeScene({ scrollHeight = 1400, clientHeight = 600, targetTop = 900 } = {}) {
        const root = makeFakeElement('div', { id: 'bk-root', parent: bodyEl });
        const scroller = makeFakeElement('div', {
            parent: root, overflowY: 'auto', scrollHeight, clientHeight, top: 0, height: clientHeight,
        });
        const target = makeFakeElement('div', { parent: scroller, top: targetTop, height: 120 });
        return { root, scroller, target };
    }

    test('never advances on startup defaults or programmatic updates', () => {
        const { root, scroller, target } = makeScene();
        const advance = createSetupAdvance({ root });

        expect(advance.reveal(target, { key: 'story' })).toBe(false);
        expect(advance.reveal(target, { key: 'story', origin: 'programmatic' })).toBe(false);
        flushRaf();
        expect(scroller.calls).toHaveLength(0);
    });

    test('smoothly advances on first explicit user activation and never hijacks when re-editing', () => {
        const { root, scroller, target } = makeScene();
        const advance = createSetupAdvance({ root });

        expect(advance.reveal(target, { key: 'story', origin: 'activate' })).toBe(true);
        flushRaf();
        expect(scroller.calls).toHaveLength(1);
        expect(scroller.calls[0].behavior).toBe('smooth');
        expect(scroller.calls[0].top).toBeGreaterThan(0);

        // User scrolls back up to edit an already-completed choice: must NOT scroll again
        scroller.scrollTop = 0;
        expect(advance.reveal(target, { key: 'story', origin: 'activate' })).toBe(false);
        flushRaf();
        expect(scroller.calls).toHaveLength(1);
    });

    test('honours prefers-reduced-motion and body.reduced-motion with instant scroll', () => {
        reducedMotion = true;
        expect(prefersReducedMotion()).toBe(true);

        const { root, scroller, target } = makeScene();
        const advance = createSetupAdvance({ root });
        advance.reveal(target, { key: 'gm', origin: 'activate' });
        flushRaf();
        expect(scroller.calls).toHaveLength(1);
        expect(scroller.calls[0].behavior).toBe('auto');

        reducedMotion = false;
        scroller.scrollTop = 0;
        bodyEl.classList.add('reduced-motion');
        expect(prefersReducedMotion()).toBe(true);
        const target2 = makeFakeElement('div', { parent: scroller, top: 1100, height: 120 });
        advance.reveal(target2, { key: 'archetype', origin: 'activate' });
        flushRaf();
        expect(scroller.calls).toHaveLength(2);
        expect(scroller.calls[1].behavior).toBe('auto');
    });

    test('cancels pending scroll immediately on user touch, wheel, or abort (mobile-safe)', () => {
        const { root, scroller, target } = makeScene();
        const controller = new AbortController();
        const advance = createSetupAdvance({ root, signal: controller.signal });

        expect(advance.reveal(target, { key: 'tier', origin: 'activate' })).toBe(true);
        scroller.dispatchEvent({ type: 'touchstart' });
        flushRaf();
        expect(scroller.calls).toHaveLength(0);

        expect(advance.reveal(target, { key: 'length', origin: 'activate' })).toBe(true);
        scroller.dispatchEvent({ type: 'wheel' });
        flushRaf();
        expect(scroller.calls).toHaveLength(0);

        expect(advance.reveal(target, { key: 'intensity', origin: 'activate' })).toBe(true);
        controller.abort();
        flushRaf();
        expect(scroller.calls).toHaveLength(0);
    });

    test('never scrolls window when no container inside #bk-root overflows', () => {
        const { root, target } = makeScene({ scrollHeight: 400, clientHeight: 600, targetTop: 100 });
        expect(findScrollOwner(target, root)).toBeNull();
        const advance = createSetupAdvance({ root });
        expect(advance.reveal(target, { key: 'story', origin: 'activate' })).toBe(false);
        flushRaf();
        expect(windowScrollCalls).toHaveLength(0);
    });
});
