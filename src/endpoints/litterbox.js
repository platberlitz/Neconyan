import express from 'express';
import { roleplayAccountBase, roleplayAccountStamp, roleplayError, withRoleplayAccount } from '../roleplay-store.js';
import { settleRoleplayPendingLocked } from '../roleplay-lifecycle.js';
import { LITTERBOX_KIND_HOOKS } from '../litterbox/kinds.js';
import { purgeItemLocked } from '../litterbox/purge.js';
import { recoverLitterboxLocked } from '../litterbox/recovery.js';
import { confirmRestoreLocked, restoreAnswer, restoreItemLocked } from '../litterbox/restore.js';
import { annotateItemLocked, listItems, litterboxEnabled, readAllItems, readLitterboxSettings, restoreDone } from '../litterbox/store.js';
import { invalidateCharacterListCache } from './characters.js';
import { roleplayNativeHost } from './chats.js';

const context = Object.freeze({ host: roleplayNativeHost });

/** Finishes whatever an earlier stop left undone, in the store first and then here. */
function recoverLocked(lease, directories) {
    settleRoleplayPendingLocked(lease, roleplayNativeHost);
    return recoverLitterboxLocked(lease, directories, LITTERBOX_KIND_HOOKS, context);
}

/** At server start, after the account's store is ready. */
export function recoverLitterbox(base) {
    return withRoleplayAccount(base, null, lease => recoverLocked(lease, base.directories));
}

const route = handler => (request, response) => {
    try {
        const base = roleplayAccountBase(request.user?.directories);
        const expectedOwner = request.get?.('X-Neconyan-Account');
        if (!base || base.owner !== request.user?.profile?.handle || (expectedOwner && expectedOwner !== base.owner)) {
            throw roleplayError('LITTERBOX_ACCOUNT_CHANGED', 'The account changed. Reload the page and try again.', 409);
        }
        return withRoleplayAccount(base, roleplayAccountStamp(base), lease => handler(request, response, lease));
    } catch (error) {
        if (response.headersSent) throw error;
        if (!error.status || error.status >= 500) console.error('Litterbox request failed.', error);
        return response.status(error.status || 500).json({ error: error.message, code: error.code ?? null, ...(error.owner ? { owner: error.owner } : {}) });
    }
};

export const router = express.Router();

router.post('/list', route((request, response, lease) => {
    const { directories } = request.user;
    recoverLocked(lease, directories);
    invalidateCharacterListCache(request.user.profile.handle);
    const { offset, limit, kind } = request.body ?? {};
    const restored = readAllItems(directories).items.filter(restoreDone).map(restoreAnswer);
    return response.json({ ...listItems(directories, { offset, limit, kind }), restored, enabled: litterboxEnabled(), settings: readLitterboxSettings(directories) });
}));

router.post('/restore', route((request, response, lease) => {
    settleRoleplayPendingLocked(lease, roleplayNativeHost);
    // Also after a restore that stopped half-way: part of it may be back already.
    try {
        return response.json(restoreItemLocked(lease, request.body?.id, request.body?.options, LITTERBOX_KIND_HOOKS, context));
    } finally {
        invalidateCharacterListCache(request.user.profile.handle);
    }
}));

router.post('/restore/done', route((request, response, lease) => {
    confirmRestoreLocked(lease, request.body?.id);
    return response.json({ ok: true });
}));

router.post('/delete', route((request, response, lease) => {
    settleRoleplayPendingLocked(lease, roleplayNativeHost);
    purgeItemLocked(lease, request.body?.id, LITTERBOX_KIND_HOOKS, context);
    return response.json({ ok: true });
}));

router.post('/annotate', route((request, response, lease) => {
    const linked = request.body?.linked;
    if (linked === null || typeof linked !== 'object' || Array.isArray(linked)) throw roleplayError('LITTERBOX_INVALID', 'The links are invalid.', 400);
    annotateItemLocked(lease, request.body?.id, linked);
    return response.json({ ok: true });
}));

router.post('/settings/get', route((request, response) => response.json({ enabled: litterboxEnabled(), ...readLitterboxSettings(request.user.directories) })));
