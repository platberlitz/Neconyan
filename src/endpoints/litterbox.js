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

/** Finishes the restores whose links the server can only write after the lock. The rest wait for the page. */
async function completeRestores(base, stamp, answers) {
    const waiting = [];
    for (const answer of answers) {
        const complete = LITTERBOX_KIND_HOOKS[answer.kind]?.completeRestore;
        try {
            if (!complete) {
                waiting.push(answer);
                continue;
            }
            await complete(base.directories, answer);
            withRoleplayAccount(base, stamp, lease => confirmRestoreLocked(lease, answer.id));
        } catch (error) {
            console.error('Litterbox: the links of a restored item will be tried again.', answer.id, error);
        }
    }
    return waiting;
}

/** The handler answers inside the account lock; `after` may still work on that answer once it is released. */
const route = (handler, after = null) => async (request, response) => {
    try {
        const base = roleplayAccountBase(request.user?.directories);
        const expectedOwner = request.get?.('X-Neconyan-Account');
        if (!base || base.owner !== request.user?.profile?.handle || (expectedOwner && expectedOwner !== base.owner)) {
            throw roleplayError('LITTERBOX_ACCOUNT_CHANGED', 'The account changed. Reload the page and try again.', 409);
        }
        const stamp = roleplayAccountStamp(base);
        const answer = withRoleplayAccount(base, stamp, lease => handler(request, lease));
        return response.json(after ? await after(answer, base, stamp) : answer);
    } catch (error) {
        if (response.headersSent) throw error;
        if (!error.status || error.status >= 500) console.error('Litterbox request failed.', error);
        return response.status(error.status || 500).json({ error: error.message, code: error.code ?? null, ...(error.owner ? { owner: error.owner } : {}) });
    }
};

export const router = express.Router();

router.post('/list', route((request, lease) => {
    const { directories } = request.user;
    recoverLocked(lease, directories);
    invalidateCharacterListCache(request.user.profile.handle);
    const { offset, limit, kind } = request.body ?? {};
    const restored = readAllItems(directories).items.filter(restoreDone).map(restoreAnswer);
    return { ...listItems(directories, { offset, limit, kind }), restored, enabled: litterboxEnabled(), settings: readLitterboxSettings(directories) };
}, async (answer, base, stamp) => ({ ...answer, restored: await completeRestores(base, stamp, answer.restored) })));

router.post('/restore', route((request, lease) => {
    settleRoleplayPendingLocked(lease, roleplayNativeHost);
    // Also after a restore that stopped half-way: part of it may be back already.
    try {
        return restoreItemLocked(lease, request.body?.id, request.body?.options, LITTERBOX_KIND_HOOKS, context);
    } finally {
        invalidateCharacterListCache(request.user.profile.handle);
    }
}, async (answer, base, stamp) => {
    await completeRestores(base, stamp, [answer]);
    return answer;
}));

router.post('/restore/done', route((request, lease) => {
    confirmRestoreLocked(lease, request.body?.id);
    return { ok: true };
}));

router.post('/delete', route((request, lease) => {
    settleRoleplayPendingLocked(lease, roleplayNativeHost);
    purgeItemLocked(lease, request.body?.id, LITTERBOX_KIND_HOOKS, context);
    return { ok: true };
}));

router.post('/annotate', route((request, lease) => {
    const linked = request.body?.linked;
    if (linked === null || typeof linked !== 'object' || Array.isArray(linked)) throw roleplayError('LITTERBOX_INVALID', 'The links are invalid.', 400);
    annotateItemLocked(lease, request.body?.id, linked);
    return { ok: true };
}));

router.post('/settings/get', route(request => ({ enabled: litterboxEnabled(), ...readLitterboxSettings(request.user.directories) })));
