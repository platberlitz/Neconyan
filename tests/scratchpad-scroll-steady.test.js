import { describe, expect, test } from '@jest/globals';
import {
    captureScrollAnchor,
    isScrollInMotion,
    restoreScrollAnchor,
    SCROLL_INPUT_WINDOW_MS,
    SCROLL_QUIET_MS,
    setOwnScrollTop,
    trackScrollMotion,
} from '../public/scripts/scratchpad/scroll-steady.js';

/** A scroller with fixed-height rows, laid out from its scrollTop the way a browser would. */
function fakeList(heights, { viewTop = 100 } = {}) {
    const listeners = new Map();
    const list = {
        scrollTop: 0,
        children: [],
        addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
        dispatch(type, init = {}) { for (const listener of listeners.get(type) ?? []) listener({ type, ...init }); },
        getBoundingClientRect: () => ({ top: viewTop, bottom: viewTop + 400 }),
    };
    list.setHeights = next => {
        list.children = next.map((height, index) => {
            const row = { dataset: { messageId: `m${index}` }, height };
            row.getBoundingClientRect = () => {
                const before = list.children.slice(0, list.children.indexOf(row)).reduce((sum, item) => sum + item.height, 0);
                const top = viewTop + before - list.scrollTop;
                return { top, bottom: top + row.height };
            };
            return row;
        });
    };
    list.setHeights(heights);
    return list;
}

describe('Scratchpad scroll motion', () => {
    test('a finger on the list counts as moving until it lifts', () => {
        let time = 0;
        const list = fakeList([100]);
        const tracker = trackScrollMotion(list, { now: () => time });
        expect(tracker.inMotion()).toBe(false);
        list.dispatch('touchstart', { touches: [{}] });
        time = 10_000;
        expect(tracker.inMotion()).toBe(true);
        expect(isScrollInMotion(list)).toBe(true);
        list.dispatch('touchend', { touches: [] });
        expect(tracker.inMotion()).toBe(false);
    });

    test('momentum after a flick counts as moving until the scroll events stop', () => {
        let time = 1000;
        const list = fakeList([100]);
        const tracker = trackScrollMotion(list, { now: () => time });
        list.dispatch('wheel');
        list.scrollTop = 40;
        list.dispatch('scroll');
        expect(tracker.inMotion()).toBe(true);
        time += SCROLL_QUIET_MS + 1;
        expect(tracker.inMotion()).toBe(false);
        // Scroll events long after the last input are not the reader's momentum.
        time += SCROLL_INPUT_WINDOW_MS;
        list.scrollTop = 80;
        list.dispatch('scroll');
        expect(tracker.inMotion()).toBe(false);
    });

    test('the scroll event from our own pin does not count as the reader moving', () => {
        let time = 1000;
        const list = fakeList([100]);
        const tracker = trackScrollMotion(list, { now: () => time });
        list.dispatch('wheel');
        time += SCROLL_QUIET_MS + 1;
        setOwnScrollTop(list, 500);
        list.dispatch('scroll');
        expect(tracker.inMotion()).toBe(false);
        list.scrollTop = 470;
        list.dispatch('scroll');
        expect(tracker.inMotion()).toBe(true);
    });
});

describe('Scratchpad scroll anchor', () => {
    test('keeps the first visible message in place when rows above it change height', () => {
        const list = fakeList([200, 200, 200, 200, 200]);
        list.scrollTop = 450;
        const anchor = captureScrollAnchor(list);
        expect(anchor).toEqual({ id: 'm2', offset: -50 });
        list.setHeights([120, 200, 200, 200, 200]);
        expect(restoreScrollAnchor(list, anchor)).toBe(true);
        expect(list.scrollTop).toBe(370);
        expect(list.children[2].getBoundingClientRect().top - 100).toBe(-50);
    });

    test('leaves the offset alone when nothing above moved, and reports a missing message', () => {
        const list = fakeList([200, 200, 200]);
        list.scrollTop = 250;
        const anchor = captureScrollAnchor(list);
        list.scrollTop = 250;
        expect(restoreScrollAnchor(list, anchor)).toBe(true);
        expect(list.scrollTop).toBe(250);
        list.children = list.children.filter(row => row.dataset.messageId !== anchor.id);
        expect(restoreScrollAnchor(list, anchor)).toBe(false);
        expect(captureScrollAnchor(fakeList([]))).toBeNull();
    });
});
