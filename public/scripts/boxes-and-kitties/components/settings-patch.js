// After a revision conflict, saves again only when no other screen changed the same fields.
export async function putSettingsPatch(api, saved, patch) {
    try {
        return await api.putSettings(saved?.revision ?? 0, patch);
    } catch (error) {
        const fresh = error?.code === 'settings_conflict' && error.data?.settings;
        if (!fresh) throw error;
        if (Object.keys(patch).some(key => JSON.stringify(fresh.values?.[key]) !== JSON.stringify(saved?.values?.[key]))) {
            throw Object.assign(new Error('This changed on another screen. Check it, then save again.'), { data: error.data });
        }
        return api.putSettings(fresh.revision ?? 0, patch);
    }
}

export function settingsFailure(error, adopt, say) {
    if (error?.name === 'AbortError') return;
    if (error?.code !== 'settings_conflict' || !error.data?.settings) return say(error?.message || 'That setting could not be saved.');
    adopt(error.data.settings);
    say('Your settings changed on another device. Showing the latest.');
}
