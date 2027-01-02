import { afterEach, describe, expect, test } from '@jest/globals';
import {
    clampDockWidth,
    clampFloat,
    clampSidebarWidth,
    dockOnSide,
    dockStorage,
    dockWindows,
    hasFreePositions,
    isDockLayoutArranged,
    keepDockState,
    layoutDocks,
    moveDivider,
    registerDockWindow,
    resolveSidebar,
    SIDEBAR_ID,
    sideWindowGivesWay,
    updateDockEntry,
} from '../public/scripts/window-docks.js';

const savedLayout = { floatingPrompt: { top: 10, left: 20, width: 300, height: 400 } };

describe('sidebar side and width', () => {
    test('an untouched or older saved layout keeps the sidebar on the left at 244px', () => {
        for (const state of [undefined, {}, savedLayout]) {
            expect(resolveSidebar(state, 1280)).toEqual({ side: 'left', width: 244 });
        }
    });

    test('uses the saved side and width', () => {
        expect(resolveSidebar({ [SIDEBAR_ID]: { dock: 'right', size: 330 } }, 1280)).toEqual({ side: 'right', width: 330 });
    });

    test('never leaves the chat narrower than 360px', () => {
        expect(clampSidebarWidth(420, 1280)).toBe(420);
        expect(clampSidebarWidth(900, 1280)).toBe(420);
        expect(clampSidebarWidth(420, 769)).toBe(409);
        expect(clampSidebarWidth(50, 1280)).toBe(200);
    });
});

describe('saved entries', () => {
    test('docked windows are separate from free positions', () => {
        const state = updateDockEntry(savedLayout, SIDEBAR_ID, { dock: 'right' });
        expect(state.floatingPrompt).toEqual(savedLayout.floatingPrompt);
        expect(keepDockState(state)).toEqual({ [SIDEBAR_ID]: { dock: 'right' } });
        expect(hasFreePositions(state)).toBe(true);
        expect(hasFreePositions(keepDockState(state))).toBe(false);
    });

    test('a change keeps the other settings, and resetting forgets the window', () => {
        const wide = updateDockEntry({}, SIDEBAR_ID, { dock: 'left', size: 300 });
        const moved = updateDockEntry(wide, SIDEBAR_ID, { dock: 'right' });
        expect(moved[SIDEBAR_ID]).toEqual({ dock: 'right', size: 300 });
        expect(updateDockEntry(moved, SIDEBAR_ID, { size: undefined })[SIDEBAR_ID]).toEqual({ dock: 'right' });
        expect(updateDockEntry(moved, SIDEBAR_ID, null)).toEqual({});
        expect(wide[SIDEBAR_ID].dock).toBe('left');
    });
});

describe('docked window places', () => {
    const area = { viewportWidth: 1280, sidebarWidth: 244, areaHeight: 850 };
    const pad = { id: 'pad', side: 'right', size: 420 };
    const notes = { id: 'notes', side: 'right', size: 440 };

    test('a single window takes its own width and the full height', () => {
        const { boxes, sides } = layoutDocks({ ...area, windows: [{ ...pad, side: 'left' }] });
        expect(boxes.pad).toEqual({ side: 'left', mode: 'open', inset: 0, y: 0, width: 420, height: 850 });
        expect([sides.left.total, sides.right.total]).toEqual([420, 0]);
    });

    test('two windows on one side are stacked at the wider width, in their saved order', () => {
        const { boxes, sides } = layoutDocks({ ...area, windows: [{ ...pad, order: 2 }, { ...notes, order: 1 }] });
        expect(sides.right).toMatchObject({ total: 440, ids: ['notes', 'pad'], tabs: false });
        expect(boxes.notes).toMatchObject({ y: 0, height: 421 });
        expect(boxes.pad).toMatchObject({ y: 429, height: 421, width: 440 });
    });

    test('the divider share is kept but neither window drops under 240px', () => {
        const { boxes } = layoutDocks({ ...area, windows: [{ ...pad, share: 0.95 }, { ...notes, share: 0.05 }] });
        expect(boxes.notes.height).toBe(240);
        expect(boxes.pad.height + boxes.notes.height + 8).toBe(850);
    });

    test('too little height turns the pair into tabs with the last used window in front', () => {
        const { boxes, sides } = layoutDocks({ ...area, areaHeight: 480, windows: [pad, notes], recency: ['pad', 'notes'] });
        expect(sides.right).toMatchObject({ tabs: true, active: 'notes' });
        expect([boxes.pad.mode, boxes.notes.mode]).toEqual(['hidden', 'open']);
        expect(boxes.notes).toMatchObject({ y: 40, height: 440 });
    });

    test('windows on both sides shrink before the chat falls under 360px', () => {
        const { sides, autoCollapsed } = layoutDocks({ ...area, viewportWidth: 1320, windows: [{ ...pad, side: 'left' }, notes] });
        expect(autoCollapsed).toEqual([]);
        expect(1320 - 244 - sides.left.total - sides.right.total).toBeGreaterThanOrEqual(359);
        expect(Math.min(sides.left.width, sides.right.width)).toBeGreaterThanOrEqual(320);
    });

    test('a narrow browser collapses the side used longest ago', () => {
        const { boxes, autoCollapsed } = layoutDocks({
            ...area, viewportWidth: 1100, windows: [{ ...pad, side: 'left' }, notes], recency: ['pad', 'notes'],
        });
        expect(autoCollapsed).toEqual(['pad']);
        expect(boxes.pad).toMatchObject({ mode: 'strip', width: 44 });
        expect(boxes.notes.mode).toBe('open');
    });

    test('a collapsed window leaves a strip outside the open one and beside a pinned panel', () => {
        const { boxes, sides } = layoutDocks({ ...area, viewportWidth: 1600, pinnedWidth: 400, windows: [{ ...pad, collapsed: true }, notes] });
        expect(boxes.pad).toMatchObject({ mode: 'strip', inset: 400, width: 44 });
        expect(boxes.notes).toMatchObject({ inset: 444, width: 440 });
        expect(sides.right.total).toBe(884);
    });

    test('resizing and floating stay within the browser window', () => {
        expect(clampDockWidth(2000, { viewportWidth: 1280, sidebarWidth: 244 })).toBe(676);
        expect(clampDockWidth(100, { viewportWidth: 1280, sidebarWidth: 244 })).toBe(320);
        expect(clampFloat({ left: 2000, top: -50, width: 420, height: 2000 }, { viewportWidth: 1280, viewportHeight: 900 }))
            .toEqual({ left: 852, top: 8, width: 420, height: 884 });
    });
});

describe('sharing the screen', () => {
    const original = { ...dockStorage };
    afterEach(() => {
        Object.assign(dockStorage, original);
        dockWindows.clear();
    });

    test('side windows replace each other until one of them has been placed', () => {
        let state = savedLayout;
        dockStorage.read = () => state;
        let notesBeside = true;
        registerDockWindow({ id: 'pad', isBeside: () => true });
        registerDockWindow({ id: 'notes', isBeside: () => notesBeside });
        expect(isDockLayoutArranged()).toBe(false);
        expect(sideWindowGivesWay('notes', 'pad')).toBe(true);

        state = updateDockEntry(state, SIDEBAR_ID, { dock: 'right' });
        expect(isDockLayoutArranged()).toBe(false);

        state = updateDockEntry(state, 'pad', { dock: 'left' });
        expect(sideWindowGivesWay('notes', 'pad')).toBe(false);
        notesBeside = false;
        expect(sideWindowGivesWay('notes', 'pad')).toBe(true);
    });
});

describe('sharing a side', () => {
    test('the divider keeps both windows tall enough and leaves the others alone', () => {
        expect(moveDivider([400, 400], 0, 60)).toEqual([460, 340]);
        expect(moveDivider([400, 400], 0, 999)).toEqual([560, 240]);
        expect(moveDivider([400, 400, 300], 0, -999)).toEqual([240, 560, 300]);
    });

    test('a dropped window goes above or below the ones already there', () => {
        const state = { notes: { dock: 'right', size: 440, share: 500 }, pad: { dock: 'float', left: 40, collapsed: true } };
        const below = dockOnSide(state, 'pad', 'right', ['notes']);
        expect(below.notes).toEqual({ dock: 'right', size: 440, order: 0 });
        expect(below.pad).toEqual({ dock: 'right', left: 40, order: 1 });
        const above = dockOnSide(state, 'pad', 'right', ['notes'], { first: true });
        expect([above.pad.order, above.notes.order]).toEqual([0, 1]);
    });
});
