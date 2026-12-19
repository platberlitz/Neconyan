import { AUDIO_MOODS } from '../../../public/scripts/boxes-and-kitties/shared/audio-mood.js';
import { SFX_CUE_MAP } from '../../../public/scripts/boxes-and-kitties/shared/audio-slots.js';

// Which sound plays in each music mood and effect cue. Account choices apply
// everywhere; a campaign can override single slots. A slot only refers to a
// Library id, so a deleted sound quietly falls back to the default.
export const AUDIO_LIBRARY_ID = /^aud-[a-z2-7]{12}$/;
export const AUDIO_SLOT_GROUPS = Object.freeze(['music', 'sfx']);

const MOOD_SET = new Set(AUDIO_MOODS);

export function isSlotKey(group, key) {
    if (group === 'music') return MOOD_SET.has(key);
    if (group === 'sfx') return Object.hasOwn(SFX_CUE_MAP, key);
    return false;
}

/** A clean slot value, or null for anything malformed. Spotify links are for music slots only. */
export function normaliseSlot(value, group = 'music') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (value.type === 'default' && Object.keys(value).length === 1) return { type: 'default' };
    if (value.type === 'off' && Object.keys(value).length === 1) return { type: 'off' };
    if (value.type === 'library' && Object.keys(value).length === 2 && AUDIO_LIBRARY_ID.test(String(value.id))) {
        return { type: 'library', id: value.id };
    }
    if (value.type === 'spotify' && group === 'music') return spotifySlot(value);
    return null;
}

// { type: 'spotify', uri, kind, name? } with a spotify:track|playlist|album URI.
function spotifySlot({ type, uri, kind, name, ...rest }) {
    const found = /^spotify:(track|playlist|album):[A-Za-z0-9]{22}$/.exec(typeof uri === 'string' ? uri : '');
    if (Object.keys(rest).length || !found || kind !== found[1]) return null;
    if (name !== undefined && typeof name !== 'string') return null;
    const label = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    return label ? { type, uri, kind, name: label } : { type, uri, kind };
}

/** Keep only known slots with valid values; 'default' means no entry. */
export function normaliseAssignments(value) {
    const out = { music: {}, sfx: {} };
    for (const group of AUDIO_SLOT_GROUPS) {
        const source = value?.[group];
        if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
        for (const [key, slot] of Object.entries(source)) {
            const clean = isSlotKey(group, key) ? normaliseSlot(slot, group) : null;
            if (clean && clean.type !== 'default') out[group][key] = clean;
        }
    }
    return out;
}

/** A patch is { music?: { mood: slot }, sfx?: { cue: slot } } with nothing else. */
export function isAssignmentsPatch(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    if (!keys.length || keys.some(key => !AUDIO_SLOT_GROUPS.includes(key))) return false;
    return keys.every(group => {
        const slots = value[group];
        if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return false;
        return Object.entries(slots).every(([key, slot]) => isSlotKey(group, key) && normaliseSlot(slot, group) !== null);
    });
}

/** Apply a validated patch; a 'default' slot removes the entry. */
export function applyAssignmentsPatch(current, patch) {
    const next = normaliseAssignments(current);
    for (const group of AUDIO_SLOT_GROUPS) {
        for (const [key, slot] of Object.entries(patch?.[group] ?? {})) {
            const clean = isSlotKey(group, key) ? normaliseSlot(slot, group) : null;
            if (!clean) continue;
            if (clean.type === 'default') delete next[group][key];
            else next[group][key] = clean;
        }
    }
    return next;
}

/**
 * Merge account and campaign slots. `has(id)` says whether a Library sound
 * still exists; a missing one is left out so the default plays instead.
 * Each resolved slot carries scope 'campaign' or 'account'.
 */
export function resolveAssignments(account, campaign, has = () => true) {
    const base = normaliseAssignments(account);
    const over = normaliseAssignments(campaign);
    const out = { music: {}, sfx: {} };
    for (const group of AUDIO_SLOT_GROUPS) {
        const keys = new Set([...Object.keys(base[group]), ...Object.keys(over[group])]);
        for (const key of keys) {
            for (const [scope, source] of [['campaign', over], ['account', base]]) {
                const slot = source[group][key];
                if (!slot) continue;
                if (slot.type === 'library' && !has(slot.id)) continue;
                out[group][key] = { ...slot, scope };
                break;
            }
        }
    }
    return out;
}
