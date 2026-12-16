import {
    LOW_MEMORY_MODE_STORAGE_KEY,
    classifyDeviceMemory,
    getLowMemoryState,
    iosMemoryProfile,
    isLowMemoryModeActive,
    subscribeLowMemoryState,
} from '../low-memory-mode.js';
import {
    PERF_LABELS,
    PERF_MODES,
    PERF_STORAGE_KEY,
    autoPerf,
    normalisePerf,
    normalisePerfChoice,
} from './shared/craft.js';

export const PERF_CHANGE_EVENT = 'neconyan:bk:perf-change';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function safeStorage(storage) {
    if (storage) return storage;
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

export function storedPerfChoice(storage) {
    const store = safeStorage(storage);
    if (!store) return 'auto';
    try {
        return normalisePerfChoice(store.getItem(PERF_STORAGE_KEY));
    } catch {
        return 'auto';
    }
}

export function isReducedMotionActive({ doc = globalThis.document, win = globalThis.window } = {}) {
    if (doc?.body?.classList?.contains('reduced-motion')) return true;
    try {
        return Boolean(win?.matchMedia?.(REDUCED_MOTION_QUERY)?.matches);
    } catch {
        return false;
    }
}

function readStoredLowMemoryMode(storage) {
    const store = safeStorage(storage);
    if (!store) return '';
    try {
        const raw = String(store.getItem(LOW_MEMORY_MODE_STORAGE_KEY) || '').trim().toLowerCase();
        return raw === 'on' || raw === 'off' || raw === 'auto' ? raw : '';
    } catch {
        return '';
    }
}

function readNativeMemoryProfile({ win = globalThis.window, nativeMemory = null, iosDevice = null } = {}) {
    if (nativeMemory && typeof nativeMemory === 'object') return nativeMemory;
    const rawIos = iosDevice ?? win?.NeconyanIOS?.device ?? win?.__neconyanDeviceInfo ?? null;
    if (rawIos) {
        const parsed = iosMemoryProfile(rawIos);
        if (parsed) return parsed;
    }
    const androidMem = win?.NeconyanAndroid?.getDeviceMemory?.();
    if (androidMem && typeof androidMem === 'object') return androidMem;
    return null;
}

export function readLowMemorySignals(env = {}) {
    const doc = env.doc ?? globalThis.document;
    const win = env.win ?? globalThis.window;
    const nav = env.nav ?? globalThis.navigator;
    const hostMode = readStoredLowMemoryMode(env.storage);
    const domActive = Boolean(
        doc?.body?.classList?.contains('low-memory-mode')
        || doc?.documentElement?.dataset?.sbLowMemory === 'true',
    );
    let hostState = env.lowMemoryState ?? null;
    if (!hostState) {
        try {
            hostState = getLowMemoryState();
        } catch {
            hostState = null;
        }
    }
    let moduleActive = false;
    try {
        moduleActive = Boolean(hostState ? hostState.active : isLowMemoryModeActive());
    } catch {
        moduleActive = false;
    }
    const deviceMemory = env.deviceMemory !== undefined ? env.deviceMemory : nav?.deviceMemory;
    const nativeMemory = readNativeMemoryProfile({
        win,
        nativeMemory: env.nativeMemory ?? hostState?.nativeMemory ?? null,
        iosDevice: env.iosDevice ?? null,
    });
    const classified = classifyDeviceMemory({ deviceMemory, nativeMemory });

    let lowMemory = false;
    let reason = 'normal';
    if (hostMode === 'on') {
        lowMemory = true;
        reason = 'low-memory-setting';
    } else if (hostMode === 'off') {
        lowMemory = domActive;
        reason = domActive ? 'low-memory-dom' : 'host-off';
    } else if (domActive || moduleActive) {
        lowMemory = true;
        reason = 'low-memory-mode';
    } else if (classified.lowMemory) {
        lowMemory = true;
        reason = classified.reason || 'device-memory';
    }

    return {
        lowMemory,
        reason,
        hostMode: hostMode || hostState?.mode || 'auto',
        classified,
        nativeMemory,
    };
}

export function describePerf(env = {}) {
    const win = env.win ?? globalThis.window;
    const nav = env.nav ?? globalThis.navigator;
    const choice = env.choice !== undefined ? normalisePerfChoice(env.choice) : storedPerfChoice(env.storage);
    const memory = readLowMemorySignals(env);
    const reducedMotion = env.reducedMotion !== undefined ? Boolean(env.reducedMotion) : isReducedMotionActive(env);
    const touch = env.touch !== undefined ? Boolean(env.touch) : Boolean(win?.matchMedia?.('(pointer: coarse)')?.matches);
    const narrow = env.narrow !== undefined ? Boolean(env.narrow) : Boolean(win?.matchMedia?.('(max-width: 768px)')?.matches);
    const deviceMemory = Number(env.deviceMemory ?? nav?.deviceMemory) || 0;
    const cores = Number(env.cores ?? nav?.hardwareConcurrency) || 0;
    const autoResolved = autoPerf({
        lowMemory: memory.lowMemory,
        reducedMotion,
        touch,
        narrow,
        deviceMemory,
        cores,
    });
    const resolved = choice === 'auto' ? autoResolved : (normalisePerf(choice) || autoResolved);
    return {
        choice,
        resolved,
        autoResolved,
        lowMemory: memory.lowMemory,
        lowMemoryReason: memory.reason,
        reducedMotion,
    };
}

export function resolvePerf(env = {}) {
    return describePerf(env).resolved;
}

export function setPerfChoice(choice, { storage, win = globalThis.window } = {}) {
    const next = normalisePerfChoice(choice);
    const store = safeStorage(storage);
    if (store) {
        try {
            if (next === 'auto') store.removeItem(PERF_STORAGE_KEY);
            else store.setItem(PERF_STORAGE_KEY, next);
        } catch {
            // Storage may be unavailable in private browsing.
        }
    }
    const state = describePerf({ storage: store, win, choice: next });
    if (typeof win?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        win.dispatchEvent(new CustomEvent(PERF_CHANGE_EVENT, { detail: state }));
    }
    return state;
}

export function perfSummaryText(state) {
    const label = PERF_LABELS[state.resolved] || 'Balanced';
    if (state.choice === 'auto') {
        if (state.lowMemory) return `Auto (currently ${label}: low-memory mode is active).`;
        if (state.reducedMotion) return state.resolved === 'lite' ? 'Lite is on because Reduce Motion is switched on for this device.' : `Auto (currently ${label}: Reduce Motion is switched on).`;
        return `Auto (currently ${label} for this device).`;
    }
    if (state.resolved === 'lite') return 'Lite: trims ambient effects and off-screen art to save memory.';
    if (state.resolved === 'rich') return 'Rich: full effects and preloaded portraits for smooth switching.';
    return 'Balanced: light shadows and on-demand portrait loading.';
}

export function subscribePerfChanges(listener, { doc = globalThis.document, win = globalThis.window, signal } = {}) {
    if (typeof listener !== 'function') return () => {};
    let lastKey = '';
    const emit = () => {
        const next = describePerf({ doc, win });
        const key = `${next.choice}:${next.resolved}:${next.lowMemory}:${next.reducedMotion}`;
        if (key === lastKey) return;
        lastKey = key;
        listener(next);
    };
    const initial = describePerf({ doc, win });
    lastKey = `${initial.choice}:${initial.resolved}:${initial.lowMemory}:${initial.reducedMotion}`;

    const cleanups = [];
    try {
        const unsubLowMem = subscribeLowMemoryState(() => emit());
        if (typeof unsubLowMem === 'function') cleanups.push(unsubLowMem);
    } catch {
        // Low-memory listener is optional in non-browser harnesses.
    }

    if (typeof win?.addEventListener === 'function') {
        const onCustom = () => emit();
        const onStorage = event => {
            if (!event?.key || event.key === PERF_STORAGE_KEY || event.key === LOW_MEMORY_MODE_STORAGE_KEY) emit();
        };
        win.addEventListener(PERF_CHANGE_EVENT, onCustom);
        win.addEventListener('storage', onStorage);
        cleanups.push(() => {
            win.removeEventListener(PERF_CHANGE_EVENT, onCustom);
            win.removeEventListener('storage', onStorage);
        });
    }

    const media = win?.matchMedia?.(REDUCED_MOTION_QUERY);
    if (media && typeof media.addEventListener === 'function') {
        media.addEventListener('change', emit);
        cleanups.push(() => media.removeEventListener('change', emit));
    }

    if (typeof MutationObserver === 'function' && doc?.body && doc?.documentElement) {
        const observer = new MutationObserver(() => emit());
        observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
        observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-sb-low-memory'] });
        cleanups.push(() => observer.disconnect());
    }

    const stop = () => {
        while (cleanups.length) {
            try {
                cleanups.pop()();
            } catch {
                // Ignore cleanup errors on torn-down documents.
            }
        }
    };
    if (signal) signal.addEventListener('abort', stop, { once: true });
    return stop;
}

export { PERF_LABELS, PERF_MODES };
