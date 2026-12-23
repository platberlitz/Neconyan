/**
 * Whether deletes go to the Litterbox, and for how long. Kept free of imports so any delete dialog can ask.
 * Until the server has answered it says 'off', so no dialog promises a copy that may not be made.
 */
const policy = { enabled: false, retentionDays: 30, known: false };
const listeners = new Set();

export const isLitterboxOn = () => policy.known && policy.enabled;
export const litterboxTimer = () => policy.retentionDays;

export function setLitterboxPolicy({ enabled, retentionDays }) {
    policy.enabled = enabled === true;
    policy.retentionDays = Number.isInteger(retentionDays) ? retentionDays : null;
    policy.known = true;
    for (const listener of listeners) listener({ ...policy });
}

export function onLitterboxPolicy(listener) {
    listeners.add(listener);
    if (policy.known) listener({ ...policy });
    return () => listeners.delete(listener);
}
