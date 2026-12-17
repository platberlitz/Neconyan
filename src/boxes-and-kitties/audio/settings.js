// Account sound settings for Boxes & Kitties: music and effects are on by default.
export const AUDIO_VOLUME_KEYS = Object.freeze(['master', 'music', 'sfx', 'voice']);
export const AUDIO_TOGGLE_KEYS = Object.freeze(['musicEnabled', 'sfxEnabled', 'muted', 'fewerSounds']);

export const AUDIO_SETTINGS_DEFAULTS = Object.freeze({
    musicEnabled: true,
    sfxEnabled: true,
    muted: false,
    fewerSounds: false,
    master: 80,
    music: 45,
    sfx: 70,
    voice: 100,
    optionalAssetsPromptDismissed: '',
    spotifyClientId: '',
});

const PROMPT_VERSION = /^[a-z0-9][a-z0-9.+-]{0,63}$/;
// A Spotify app's Client ID (32 hex characters). It is not a secret; tokens never live here.
export const SPOTIFY_CLIENT_ID = /^[0-9a-f]{32}$/i;

function volumeOf(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(100, Math.max(0, Math.round(number / 5) * 5));
}

export function normaliseAudioSettings(value, previous) {
    const base = { ...AUDIO_SETTINGS_DEFAULTS };
    if (previous && typeof previous === 'object' && !Array.isArray(previous)) {
        Object.assign(base, normaliseAudioSettings(previous));
    }
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const next = { ...base };
    for (const key of AUDIO_TOGGLE_KEYS) {
        if (source[key] !== undefined) next[key] = source[key] === true;
    }
    for (const key of AUDIO_VOLUME_KEYS) {
        if (source[key] !== undefined) next[key] = volumeOf(source[key], base[key]);
    }
    if (source.optionalAssetsPromptDismissed !== undefined) {
        const text = String(source.optionalAssetsPromptDismissed ?? '');
        next.optionalAssetsPromptDismissed = PROMPT_VERSION.test(text) ? text : '';
    }
    if (source.spotifyClientId !== undefined) {
        const text = String(source.spotifyClientId ?? '').trim();
        next.spotifyClientId = SPOTIFY_CLIENT_ID.test(text) ? text.toLowerCase() : '';
    }
    return next;
}

export function isAudioSettingsPatch(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const allowed = new Set([...AUDIO_TOGGLE_KEYS, ...AUDIO_VOLUME_KEYS, 'optionalAssetsPromptDismissed', 'spotifyClientId']);
    for (const [key, entry] of Object.entries(value)) {
        if (!allowed.has(key)) return false;
        if (AUDIO_TOGGLE_KEYS.includes(key) && typeof entry !== 'boolean') return false;
        if (AUDIO_VOLUME_KEYS.includes(key) && (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0 || entry > 100)) return false;
        if (key === 'optionalAssetsPromptDismissed' && (typeof entry !== 'string' || (entry !== '' && !PROMPT_VERSION.test(entry)))) return false;
        if (key === 'spotifyClientId' && (typeof entry !== 'string' || (entry !== '' && !SPOTIFY_CLIENT_ID.test(entry.trim())))) return false;
    }
    return true;
}
