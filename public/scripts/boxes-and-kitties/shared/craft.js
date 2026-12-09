export const VIEWS = Object.freeze(['hall', 'setup', 'table', 'ending', 'chronicle', 'studio']);
export const PERF_LEVELS = Object.freeze(['lite', 'balanced', 'full']);
export const PERF_STORAGE_KEY = 'neconyan:boxes-and-kitties:perf:v1';
export const UI_DEVICE_STORAGE_KEY = 'neconyan:boxes-and-kitties:ui-device:v1';

const FOLIO_STYLES = new Set(['', 'calico', 'cozy-warm', 'starlight-conservatory', 'sunken-reef', 'hypr-glow']);
const PLAIN_STYLES = new Set(['clean-minimal', 'slate-flat', 'macos-minimal', 'kittyless']);
const SYSTEM_STYLES = new Set(['windows-98', 'windows-xp', 'windows-aero']);

export function craftFor({ shellStyle = '', kittyless = false } = {}) {
    const style = String(shellStyle || '');
    if (SYSTEM_STYLES.has(style)) {
        return 'system';
    }
    if (kittyless || PLAIN_STYLES.has(style)) {
        return 'plain';
    }
    return FOLIO_STYLES.has(style) ? 'folio' : 'plain';
}

export function normalisePerf(value) {
    return PERF_LEVELS.includes(value) ? value : null;
}

export function autoPerf({ lowMemory = false, touch = false, narrow = false, deviceMemory = 0, cores = 0 } = {}) {
    if (lowMemory) {
        return 'lite';
    }
    if (touch && narrow) {
        return 'balanced';
    }
    if (deviceMemory >= 8 && cores >= 8) {
        return 'full';
    }
    return 'balanced';
}

export function isView(value) {
    return VIEWS.includes(value);
}
