const ASSIGNMENTS_URL = '/api/boxes-and-kitties/audio/assignments';

/**
 * The sounds chosen in the Workshop Audio tab: this campaign first, then the account.
 * The server leaves out Library sounds that were deleted, and a file that will not play
 * is dropped here, so the default music or sound effect takes its place.
 */
export function createOverrides(resolved = {}) {
    const music = { ...(resolved?.music || {}) };
    const sfx = { ...(resolved?.sfx || {}) };
    return {
        sfx,
        music(mood) {
            const slot = music[mood];
            if (slot?.type === 'off') return null;
            if (slot?.type !== 'library' || !slot.url) return undefined;
            const track = { id: slot.id, url: slot.url, title: slot.name || '', credit: null, gainDb: 0, library: true };
            return { track, mood, playedAs: mood, borrowed: false };
        },
        drop(id) {
            let found = false;
            for (const group of [music, sfx]) {
                for (const [key, slot] of Object.entries(group)) {
                    if (slot?.id !== id) continue;
                    delete group[key];
                    found = true;
                }
            }
            return found;
        },
    };
}

export async function loadOverrides(campaign, signal) {
    const query = campaign ? `?campaign=${encodeURIComponent(campaign)}` : '';
    const response = await fetch(`${ASSIGNMENTS_URL}${query}`, { credentials: 'same-origin', cache: 'no-store', signal });
    if (!response.ok && campaign) return loadOverrides('', signal);
    const data = response.ok ? await response.json() : null;
    return createOverrides(data?.resolved);
}

const following = new WeakMap();

/** Loads the choices for the open campaign; null when they are unchanged or a newer load won. */
export async function follow(state, force = false) {
    const id = state.current?.campaignId || '';
    if (!force && following.has(state) && following.get(state) === id) return null;
    following.set(state, id);
    const next = await loadOverrides(id, state.signal);
    return following.get(state) === id ? next : null;
}
