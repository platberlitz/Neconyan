import { roleplayHash } from '../roleplay-store.js';

export const ROLEPLAY_TROPE_GUARD_KEY = 'roleplay-trope-guard';

/** Every Companion result except the rewrite marker on the Trope Guard note must match the saved Companion stage. */
export function withoutTropeGuardRewriteMarkers(results = {}) {
    return Object.fromEntries(Object.entries(results ?? {}).map(([id, record]) => {
        if (!record || typeof record !== 'object' || !Object.hasOwn(record, 'tropeGuardRewrite')) return [id, record];
        const rest = { ...record };
        delete rest.tropeGuardRewrite;
        return [id, rest];
    }));
}

/** The identity binds the rewrite to the exact post-pass text and Companion results it read. */
export function roleplayTropeGuardIdentity(intent, postHash, companionsHash) {
    return roleplayHash({ intent, post: postHash, companions: companionsHash });
}
