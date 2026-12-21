// Surprise Me's connection used to live on each device. This moves an old
// device choice onto the account once, and never overwrites a choice already
// saved there.
export const SURPRISE_DEVICE_KEY = 'neconyan:boxes-and-kitties:surprise-profile:v1';
const PROFILE_ID = /^[\w-]{1,128}$/;

export function readDeviceSurprise(storage) {
    try {
        const value = storage?.getItem(SURPRISE_DEVICE_KEY);
        return typeof value === 'string' ? value : null;
    } catch {
        return null;
    }
}

export function forgetDeviceSurprise(storage) {
    try {
        storage?.removeItem(SURPRISE_DEVICE_KEY);
        return true;
    } catch {
        return false;
    }
}

/** The account's choice as a select value: '' for the scenario prep model. */
export function surpriseValue(account) {
    return account?.kind === 'profile' && PROFILE_ID.test(account.profileId || '') ? `profile:${account.profileId}` : '';
}

export function surpriseChoice(value) {
    const id = typeof value === 'string' && value.startsWith('profile:') ? value.slice('profile:'.length) : '';
    return PROFILE_ID.test(id) ? { kind: 'profile', profileId: id } : { kind: 'prep' };
}

/**
 * What to do with an old device choice.
 * account: null (never chosen), { kind: 'prep' } or { kind: 'profile', profileId }.
 * device: the stored id or null. profileIds: the connection profiles that exist.
 * Returns { forget, save, offer }: forget the device value, save this choice to
 * an empty account, or offer the device's profile id on a notice.
 */
export function planSurpriseAdoption({ account = null, device = null, profileIds = [] } = {}) {
    const forget = device !== null;
    const usable = typeof device === 'string' && PROFILE_ID.test(device) && profileIds.includes(device) ? device : null;
    if (!usable) return { forget, save: null, offer: null };
    if (!account) return { forget, save: { kind: 'profile', profileId: usable }, offer: null };
    const current = account.kind === 'profile' ? account.profileId : null;
    return { forget, save: null, offer: current === usable ? null : usable };
}
