import { describe, expect, test } from '@jest/globals';
import {
    clampSidebarWidth,
    hasFreePositions,
    keepDockState,
    resolveSidebar,
    SIDEBAR_ID,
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
