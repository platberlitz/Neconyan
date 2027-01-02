/**
 * Rules for windows docked to the left or right side. No DOM and no imports, so core
 * modules can use this file without joining an import cycle.
 *
 * A docked window is an entry in `power_user.movingUIState` with a `dock` value. Entries
 * without one are free positions saved by MovingUI and keep their original meaning.
 */
export const SIDEBAR_ID = 'neconyan-workspace-rail';
export const SIDEBAR_WIDTH = 244;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 420;
export const CHAT_MIN_WIDTH = 360;
export const RESIZE_STEP = 32;

/** Side windows: Scratchpad, Notebooks, Companions. */
export const DOCK_MIN_WIDTH = 320;
export const DOCK_MIN_HEIGHT = 240;
export const DOCK_STRIP_WIDTH = 44;
export const DOCK_DIVIDER = 8;
export const DOCK_TAB_BAR = 40;

/** Filled in by power-user.js (`read`, `write`, `canFloat`, `reset`) and window-docks-ui.js (the rest). */
export const dockStorage = {
    read: () => ({}),
    write: () => {},
    canFloat: () => false,
    /** Forgets every saved place and returns a function that puts them back. */
    reset: async () => () => {},
    sync: () => {},
    openMenu: () => {},
};

/**
 * Windows that can share a side, by id. Each has `title()`, `icon`, `normalWidth`, `defaultSide()`,
 * `getElement()`, `getWidth()`, `setWidth(width)`, `isOpen()`, `isBeside()`, `showBeside()`,
 * `open()` and `close()`.
 */
export const dockWindows = new Map();

export function registerDockWindow(definition) {
    dockWindows.set(definition.id, definition);
    dockStorage.sync();
}

/** True once the user has placed a side window. Until then the windows keep their original places. */
export function isDockLayoutArranged() {
    const state = dockStorage.read();
    return [...dockWindows.keys()].some(id => isDockEntry(state?.[id]));
}

/**
 * Whether an open side window closes to make room for the one being opened. In an arranged
 * layout a docked window stays, even under a window that opens at full size.
 */
export function sideWindowGivesWay(id) {
    return !isDockLayoutArranged() || !dockWindows.get(id)?.isBeside();
}

const isDockEntry = entry => Boolean(entry && typeof entry === 'object' && entry.dock);

/** The docked windows alone. They adapt to any browser size, so a size change keeps them. */
export function keepDockState(state) {
    return Object.fromEntries(Object.entries(state ?? {}).filter(([, entry]) => isDockEntry(entry)));
}

export function hasFreePositions(state) {
    return Object.values(state ?? {}).some(entry => !isDockEntry(entry));
}

/** Returns a new state with one window changed. A `null` patch forgets the window. */
export function updateDockEntry(state, id, patch) {
    const next = { ...state };
    if (patch === null) {
        delete next[id];
        return next;
    }
    const entry = { ...(isDockEntry(next[id]) ? next[id] : {}), ...patch };
    for (const key of Object.keys(entry)) {
        if (entry[key] === undefined) delete entry[key];
    }
    next[id] = entry;
    return next;
}

export function clampSidebarWidth(width, viewportWidth) {
    const maximum = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, viewportWidth - CHAT_MIN_WIDTH));
    const value = Number.isFinite(width) ? width : SIDEBAR_WIDTH;
    return Math.round(Math.min(maximum, Math.max(SIDEBAR_MIN_WIDTH, value)));
}

export function resolveSidebar(state, viewportWidth) {
    const entry = state?.[SIDEBAR_ID];
    return {
        side: entry?.dock === 'right' ? 'right' : 'left',
        width: clampSidebarWidth(entry?.size, viewportWidth),
    };
}

function stackHeights(windows, areaHeight) {
    const usable = areaHeight - DOCK_DIVIDER * (windows.length - 1);
    const spare = usable - DOCK_MIN_HEIGHT * windows.length;
    if (spare < 0) return null;
    const shares = windows.map(({ share }) => (share > 0 ? share : 1 / windows.length));
    const total = shares.reduce((sum, share) => sum + share, 0);
    const extra = shares.map(share => Math.max(0, usable * share / total - DOCK_MIN_HEIGHT));
    const extraTotal = extra.reduce((sum, value) => sum + value, 0);
    return extra.map(value => DOCK_MIN_HEIGHT + (extraTotal ? spare * value / extraTotal : spare / windows.length));
}

/**
 * Places the docked windows. `recency` lists ids from the least to the most recently used.
 * Boxes are measured from the sidebar's edge and the top of the chat area.
 */
export function layoutDocks({ viewportWidth, sidebarWidth = 0, pinnedWidth = 0, areaHeight, windows, recency = [] }) {
    const entries = windows
        .map((entry, index) => ({ ...entry, index, collapsed: Boolean(entry.collapsed) }))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.index - b.index);
    const on = side => entries.filter(entry => entry.side === side);
    const openOn = side => on(side).filter(entry => !entry.collapsed);
    const latest = list => list.reduce((best, entry) => (recency.indexOf(entry.id) > recency.indexOf(best.id) ? entry : best));
    const stripWidth = side => (on(side).some(entry => entry.collapsed) ? DOCK_STRIP_WIDTH : 0);
    const available = viewportWidth - sidebarWidth - pinnedWidth - CHAT_MIN_WIDTH;
    const autoCollapsed = [];

    if (openOn('left').length && openOn('right').length
        && DOCK_MIN_WIDTH * 2 + stripWidth('left') + stripWidth('right') > available) {
        const keep = latest(entries.filter(entry => !entry.collapsed)).side;
        for (const entry of openOn(keep === 'left' ? 'right' : 'left')) {
            entry.collapsed = true;
            autoCollapsed.push(entry.id);
        }
    }

    const widths = Object.fromEntries(['left', 'right'].map(side => [side,
        openOn(side).length ? Math.max(DOCK_MIN_WIDTH, ...openOn(side).map(entry => entry.size || DOCK_MIN_WIDTH)) : 0]));
    const over = widths.left + widths.right + stripWidth('left') + stripWidth('right') - available;
    const shrinkable = ['left', 'right'].reduce((sum, side) => sum + Math.max(0, widths[side] - DOCK_MIN_WIDTH), 0);
    if (over > 0 && shrinkable > 0) {
        for (const side of ['left', 'right']) {
            widths[side] -= Math.max(0, widths[side] - DOCK_MIN_WIDTH) * Math.min(1, over / shrinkable);
        }
    }

    const boxes = {};
    const sides = {};
    for (const side of ['left', 'right']) {
        const edge = side === 'right' ? pinnedWidth : 0;
        const strip = stripWidth(side);
        const width = Math.round(widths[side]);
        const inset = edge + strip;
        const closed = on(side).filter(entry => entry.collapsed);
        closed.forEach((entry, index) => {
            boxes[entry.id] = { side, mode: 'strip', inset: edge, y: areaHeight * index / closed.length, width: strip, height: areaHeight / closed.length };
        });
        const open = openOn(side);
        const heights = open.length > 1 ? stackHeights(open, areaHeight) : [areaHeight];
        const active = open.length ? latest(open).id : null;
        let y = 0;
        open.forEach((entry, index) => {
            if (!heights) {
                boxes[entry.id] = { side, mode: entry.id === active ? 'open' : 'hidden', inset, y: DOCK_TAB_BAR, width, height: areaHeight - DOCK_TAB_BAR };
                return;
            }
            boxes[entry.id] = { side, mode: 'open', inset, y, width, height: heights[index] };
            y += heights[index] + DOCK_DIVIDER;
        });
        sides[side] = { total: edge + strip + width, inset, width, ids: open.map(entry => entry.id), tabs: !heights, active };
    }
    return { boxes, sides, autoCollapsed };
}

/** Moves the line between two stacked windows, keeping both tall enough to use. */
export function moveDivider(heights, index, travelled) {
    const both = heights[index] + heights[index + 1];
    const upper = Math.min(both - DOCK_MIN_HEIGHT, Math.max(DOCK_MIN_HEIGHT, heights[index] + travelled));
    return heights.with(index, upper).with(index + 1, both - upper);
}

/** Puts a window on a side, above or below the windows already there. */
export function dockOnSide(state, id, side, others, { first = false } = {}) {
    const ids = others.filter(other => other !== id);
    if (first) ids.unshift(id);
    else ids.push(id);
    return ids.reduce((next, key, order) => updateDockEntry(next, key, {
        dock: side,
        order,
        share: undefined,
        ...(key === id ? { collapsed: undefined } : {}),
    }), state);
}

/** The widest a side may become while the chat keeps its minimum. */
export function clampDockWidth(width, { viewportWidth, sidebarWidth = 0, taken = 0 }) {
    const maximum = Math.max(DOCK_MIN_WIDTH, viewportWidth - sidebarWidth - taken - CHAT_MIN_WIDTH);
    return Math.round(Math.min(maximum, Math.max(DOCK_MIN_WIDTH, width)));
}

/** Keeps a floating window on screen. */
export function clampFloat({ left, top, width, height }, { viewportWidth, viewportHeight }) {
    const w = Math.round(Math.min(viewportWidth - 16, Math.max(DOCK_MIN_WIDTH, width)));
    const h = Math.round(Math.min(viewportHeight - 16, Math.max(DOCK_MIN_HEIGHT, height)));
    return {
        left: Math.round(Math.min(viewportWidth - w - 8, Math.max(8, left))),
        top: Math.round(Math.min(viewportHeight - h - 8, Math.max(8, top))),
        width: w,
        height: h,
    };
}
