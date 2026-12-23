/**
 * Story Studio pane layout for this device: which panes are open, their desktop widths, the
 * Inspector tab, Zen and whether the ordinary chat tools show. It lives in localStorage only, so a phone and a desktop keep their own
 * layout and nothing here reaches the account settings.
 */
export const LAYOUT_KEY = 'sbstory-studio-layout';

export const WIDTH_BOUNDS = Object.freeze({
    binder: Object.freeze({ min: 180, max: 440 }),
    inspector: Object.freeze({ min: 232, max: 600 }),
});

export const LAYOUT_TABS = Object.freeze(['codex', 'ideas', 'workshop', 'librarian', 'prompts']);

const PANE_STATES = new Set(['open', 'closed']);

export function clampWidth(side, value) {
    const bounds = WIDTH_BOUNDS[side];
    const number = Number(value);
    if (!bounds || !Number.isFinite(number) || number <= 0) return null;
    return Math.round(Math.min(bounds.max, Math.max(bounds.min, number)));
}

/** Every key is present; anything unknown or out of range falls back to 'follow the layout'. */
export function normalizeLayout(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        binder: PANE_STATES.has(source.binder) ? source.binder : null,
        inspector: PANE_STATES.has(source.inspector) ? source.inspector : null,
        binderWidth: clampWidth('binder', source.binderWidth),
        inspectorWidth: clampWidth('inspector', source.inspectorWidth),
        tab: LAYOUT_TABS.includes(source.tab) ? source.tab : null,
        zen: typeof source.zen === 'boolean' ? source.zen : null,
        chatTools: typeof source.chatTools === 'boolean' ? source.chatTools : null,
    };
}

function storageOf(storage) {
    if (storage) return storage;
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

export function readLayout(storage) {
    const store = storageOf(storage);
    try {
        const text = store?.getItem(LAYOUT_KEY);
        return normalizeLayout(text ? JSON.parse(text) : null);
    } catch {
        return normalizeLayout(null);
    }
}

/** Merges a patch into the stored layout; a full or blocked storage keeps the layout for this visit only. */
export function writeLayout(patch, storage) {
    const store = storageOf(storage);
    const next = normalizeLayout({ ...readLayout(store), ...(patch && typeof patch === 'object' ? patch : {}) });
    try {
        store?.setItem(LAYOUT_KEY, JSON.stringify(next));
    } catch {
        return next;
    }
    return next;
}
