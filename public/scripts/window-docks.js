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

/** Filled in by power-user.js (`read`, `write`) and window-docks-ui.js (`sync`). */
export const dockStorage = {
    read: () => ({}),
    write: () => {},
    sync: () => {},
};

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
