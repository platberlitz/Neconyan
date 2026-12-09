import { autoPerf, normalisePerf, PERF_STORAGE_KEY } from './shared/ui-schema.js';

function storedPerf() {
    try {
        return localStorage.getItem(PERF_STORAGE_KEY) || 'auto';
    } catch {
        return 'auto';
    }
}

function lowMemoryActive() {
    return document.body.classList.contains('low-memory-mode')
        || document.documentElement.dataset.sbLowMemory === 'true';
}

export function resolvePerf() {
    const chosen = storedPerf();
    if (chosen !== 'auto') return normalisePerf(chosen);
    return autoPerf({
        lowMemory: lowMemoryActive(),
        touch: matchMedia('(pointer: coarse)').matches,
        narrow: matchMedia('(max-width: 768px)').matches,
        deviceMemory: Number(navigator.deviceMemory) || 0,
        cores: Number(navigator.hardwareConcurrency) || 0,
    });
}
