// How a kamige is read on this device.
const KEY = 'neconyan-bk-kamige-reading';

/** Characters shown each second; 0 shows the whole line at once. */
export const SPEEDS = Object.freeze([
    { id: 'instant', label: 'Instant', rate: 0 },
    { id: 'slow', label: 'Slow', rate: 25 },
    { id: 'normal', label: 'Normal', rate: 50 },
    { id: 'fast', label: 'Fast', rate: 100 },
].map(Object.freeze));

export function readingPrefs(storage = globalThis.localStorage) {
    let saved = null;
    try {
        saved = JSON.parse(storage.getItem(KEY));
    } catch {
        // Blocked storage or a damaged entry reads as the defaults.
    }
    return {
        speed: SPEEDS.some(speed => speed.id === saved?.speed) ? saved.speed : 'normal',
        auto: saved?.auto === true,
    };
}

export function saveReadingPrefs(change, storage = globalThis.localStorage) {
    const next = { ...readingPrefs(storage), ...change };
    try {
        storage.setItem(KEY, JSON.stringify(next));
    } catch {
        // The choice still holds until the page closes.
    }
    return next;
}
