import { describe, expect, it } from '@jest/globals';
import {
    MESSAGE_MENU_CLAMPED_CLASS,
    MESSAGE_MENU_EDGE_INSET_PX,
    MESSAGE_MENU_MAX_HEIGHT_PROPERTY,
    resetMessageMenuViewport,
    resolveMessageMenuFit,
    resolveMessageMenuRevealScroll,
    revealMessageMenu,
} from '../public/scripts/neconyan-message-menu-viewport.js';

const revealScroll = (parts) => resolveMessageMenuRevealScroll({ inset: 8, ...parts });

describe('message menu viewport fit', () => {
    it('leaves a menu that fits the chat area unlimited', () => {
        expect(resolveMessageMenuFit({ menuHeight: 254, viewportHeight: 700 })).toEqual({ clamped: false, maxHeight: null });
        expect(resolveMessageMenuFit({ menuHeight: 684, viewportHeight: 700 })).toEqual({ clamped: false, maxHeight: null });
    });

    it('limits a menu taller than the chat area to the area minus an inset at each edge', () => {
        expect(resolveMessageMenuFit({ menuHeight: 682, viewportHeight: 601 })).toEqual({ clamped: true, maxHeight: 585 });
        expect(resolveMessageMenuFit({ menuHeight: 400, viewportHeight: 300 })).toEqual({ clamped: true, maxHeight: 284 });
    });

    it('never reports a negative height limit', () => {
        expect(resolveMessageMenuFit({ menuHeight: 50, viewportHeight: 10 })).toEqual({ clamped: true, maxHeight: 0 });
    });

    it('ignores measurements that are not numbers', () => {
        expect(resolveMessageMenuFit({ menuHeight: NaN, viewportHeight: 601 })).toEqual({ clamped: false, maxHeight: null });
    });
});

describe('message menu reveal scroll', () => {
    const frame = { viewportTop: 42, viewportBottom: 643, maxScrollTop: 264 };

    it('keeps the chat still when the menu is already inside the chat area', () => {
        expect(revealScroll({ ...frame, scrollTop: 120, menuTop: 200, menuBottom: 450 })).toBe(120);
    });

    it('scrolls down just enough to lift a menu that ends under the composer', () => {
        expect(revealScroll({ ...frame, scrollTop: 100, menuTop: 500, menuBottom: 700 })).toBe(165);
    });

    it('scrolls up just enough to drop a menu that starts under the top bar', () => {
        expect(revealScroll({ ...frame, scrollTop: 300, menuTop: -127, menuBottom: 300 })).toBe(123);
    });

    it('stops at the end of the content when the chat cannot scroll further', () => {
        expect(revealScroll({ ...frame, scrollTop: 200, menuTop: 400, menuBottom: 1100 })).toBe(264);
    });

    it('never scrolls above the start of the content', () => {
        expect(revealScroll({ ...frame, scrollTop: 0, menuTop: 30, menuBottom: 200 })).toBe(0);
    });
});

describe('revealMessageMenu', () => {
    // A chat scroller 601px tall starting at y 42, scrolled 100px into 865px of content.
    const makeScroller = () => ({ isConnected: true, scrollTop: 100, clientHeight: 601, clientTop: 0, scrollHeight: 865,
        getBoundingClientRect: () => ({ top: 42 }) });
    const makeMenu = (top, bottom) => {
        const classes = new Set();
        const properties = new Map();
        return { isConnected: true,
            getBoundingClientRect: () => ({ top, bottom, height: bottom - top }),
            get classList() { return { contains: name => classes.has(name), add: name => classes.add(name), remove: name => classes.delete(name) }; },
            style: { setProperty: (name, value) => properties.set(name, value), removeProperty: (name) => properties.delete(name),
                getPropertyValue: (name) => properties.get(name) ?? '' } };
    };

    it('scrolls the chat the smallest amount that shows the whole menu', () => {
        const scroller = makeScroller();
        const menu = makeMenu(500, 700);
        const scrolls = [];
        expect(revealMessageMenu(menu, scroller, { onScroll: value => scrolls.push(value) })).toEqual({ clamped: false, scrolled: true, scrollTop: 165 });
        expect(scrolls).toEqual([165]);
        expect(scroller.scrollTop).toBe(165);
        expect(menu.classList.contains(MESSAGE_MENU_CLAMPED_CLASS)).toBe(false);
        expect(menu.style.getPropertyValue(MESSAGE_MENU_MAX_HEIGHT_PROPERTY)).toBe('');
    });

    it('leaves the chat still when the menu is already inside the chat area', () => {
        const menu = makeMenu(200, 450);
        expect(revealMessageMenu(menu, makeScroller())).toEqual({ clamped: false, scrolled: false, scrollTop: 100 });
    });

    it('limits a menu taller than the chat area and scrolls to the end of the content', () => {
        const menu = makeMenu(500, 1200);
        expect(revealMessageMenu(menu, makeScroller())).toEqual({ clamped: true, scrolled: true, scrollTop: 264 });
        expect(menu.classList.contains(MESSAGE_MENU_CLAMPED_CLASS)).toBe(true);
        expect(menu.style.getPropertyValue(MESSAGE_MENU_MAX_HEIGHT_PROPERTY)).toBe(`${601 - MESSAGE_MENU_EDGE_INSET_PX * 2}px`);

        resetMessageMenuViewport(menu);
        expect(menu.classList.contains(MESSAGE_MENU_CLAMPED_CLASS)).toBe(false);
        expect(menu.style.getPropertyValue(MESSAGE_MENU_MAX_HEIGHT_PROPERTY)).toBe('');
    });

    it('leaves a detached menu alone', () => {
        expect(revealMessageMenu({ isConnected: false }, makeScroller())).toEqual({ clamped: false, scrolled: false, scrollTop: 0 });
        expect(() => resetMessageMenuViewport(undefined)).not.toThrow();
    });
});
