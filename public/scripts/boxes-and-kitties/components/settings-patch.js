export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// What turned `base` into `next`, done to `fresh` instead. Lists are compared entry by entry.
export function rebase(base, next, fresh) {
    if (same(base, next)) return fresh;
    // Colours have their places, so the later palette stays whole.
    if (same(base, fresh) || /^#/.test(next?.[0])) return next;
    if (Array.isArray(next)) {
        const was = base ?? [], now = fresh ?? [];
        return [...now.filter(x => next.includes(x) || !was.includes(x)), ...next.filter(x => !was.includes(x) && !now.includes(x))];
    }
    // A group that is missing counts as an empty one.
    if (![base, next, fresh].every(x => x === undefined || (x && typeof x === 'object' && !Array.isArray(x)))) return next;
    const all = Object.keys({ ...fresh, ...next }).map(key => [key, rebase(base?.[key], next?.[key], fresh?.[key])]).filter(([, x]) => x !== undefined);
    return next || all.length ? Object.fromEntries(all) : next;
}

// Only the settings that were changed.
export const changes = (base, next, fresh) => Object.fromEntries(Object.keys(next).filter(key => !same(base[key], next[key])).map(key => [key, rebase(base[key], next[key], fresh?.[key])]));

// After a conflict a function is asked again; a plain patch is refused if another screen changed the same fields.
export async function putSettingsPatch(api, saved, patch) {
    const merges = typeof patch === 'function';
    const put = at => api.putSettings(at?.revision ?? 0, merges ? patch(at?.values ?? {}) : patch);
    try {
        return await put(saved);
    } catch (error) {
        const fresh = error?.code === 'settings_conflict' && error.data?.settings;
        if (!fresh) throw error;
        if (!merges && Object.keys(patch).some(key => !same(fresh.values?.[key], saved?.values?.[key]))) {
            throw Object.assign(new Error('This changed on another screen. Check it, then save again.'), { data: error.data });
        }
        return put(fresh);
    }
}

export function settingsFailure(error, adopt, say) {
    if (error?.name === 'AbortError') return;
    if (error?.code !== 'settings_conflict' || !error.data?.settings) return say(error?.message || 'That setting could not be saved.');
    adopt(error.data.settings);
    say('Your settings changed on another device. Showing the latest.');
}

// Saves campaign settings. On an out-of-date screen the change is worked out again on what is saved now.
export async function putTable(api, id, state, adopt, change) {
    const send = async () => {
        const { seq = 0, table } = state() ?? {};
        adopt(await api.putTable(id, { seq, ...(typeof change === 'function' ? change(table ?? {}) : change) }));
    };
    try {
        await send();
    } catch (error) {
        if (error?.code !== 'stale_seq') throw error;
        adopt(await api.campaign(id));
        await send();
    }
}
