import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import express from 'express';
import sanitize from 'sanitize-filename';
import { roleplayAccountBase, roleplayAccountStamp, roleplayError, withRoleplayAccount } from '../roleplay-store.js';
import { settleRoleplayPendingLocked } from '../roleplay-lifecycle.js';
import { LITTERBOX_KIND_HOOKS } from '../litterbox/kinds.js';
import { purgeItemLocked } from '../litterbox/purge.js';
import { recoverLitterboxLocked } from '../litterbox/recovery.js';
import { confirmRestoreLocked, restoreAnswer, restoreItemLocked } from '../litterbox/restore.js';
import {
    annotateItemLocked, isLitterboxId, keptFiles, listItems, litterboxEnabled, readAllItems, readLitterboxSettings, readLitterboxState, restoreDone, validRetentionDays,
    writeLitterboxSettingsLocked, writeLitterboxStateLocked,
} from '../litterbox/store.js';
import { startLitterboxSweeper } from '../litterbox/sweeper.js';
import { countDueWith, markLitterboxLocked } from '../litterbox/timer.js';
import { invalidateCharacterListCache } from './characters.js';
import { roleplayNativeHost } from './chats.js';
import { getPresetSettingsByAPI } from './presets.js';
import { uiText } from '../../public/scripts/ui-text.js';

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

/** Starts the hourly look for items whose time is up. */
export function startLitterbox({ owners, directoriesFor }) {
    return startLitterboxSweeper({ owners, directoriesFor, recover: recoverLocked, kinds: LITTERBOX_KIND_HOOKS, context });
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
            throw roleplayError('LITTERBOX_ACCOUNT_CHANGED', uiText('The account changed. Reload the page and try again.'), 409);
        }
        const stamp = roleplayAccountStamp(base);
        const answer = withRoleplayAccount(base, stamp, lease => handler(request, lease));
        const result = after ? await after(answer, base, stamp, response) : answer;
        return response.headersSent ? undefined : response.json(result);
    } catch (error) {
        if (response.headersSent) {
            console.error('Litterbox download stopped.', error);
            return response.destroy(error);
        }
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
    // Looking may start the 24 hour notice, but it never deletes anything.
    const { times, soon } = markLitterboxLocked(lease, { now: Date.now() });
    const list = listItems(directories, { offset, limit, kind });
    const items = list.items.map(row => ({ ...row, dueSince: times.get(row.id)?.dueSince ?? null, leavesAt: times.get(row.id)?.leavesAt ?? null }));
    return { ...list, items, soon, restored, enabled: litterboxEnabled(), settings: readLitterboxSettings(directories) };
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

/** Removes only the items the page showed, so something deleted meanwhile on another device stays. */
router.post('/empty', route((request, lease) => {
    const ids = request.body?.ids;
    if (!Array.isArray(ids) || !ids.every(isLitterboxId)) throw roleplayError('LITTERBOX_INVALID', 'Choose which items to delete.', 400);
    settleRoleplayPendingLocked(lease, roleplayNativeHost);
    return [...new Set(ids)];
}, async (ids, base, stamp) => {
    let deleted = 0;
    for (const id of ids) {
        try {
            withRoleplayAccount(base, stamp, lease => purgeItemLocked(lease, id, LITTERBOX_KIND_HOOKS, context));
            deleted++;
        } catch (error) {
            if (error?.code === 'LITTERBOX_ITEM_GONE') deleted++;
            else console.warn(`Litterbox: item ${id} could not be deleted.`, error);
        }
        await new Promise(resolve => setImmediate(resolve));
    }
    return { ok: true, deleted, kept: ids.length - deleted };
}));

/** The files as they were, for anything that cannot be restored here. */
router.post('/download', route((request) => keptFiles(request.user.directories, request.body?.id), async ({ label, files }, _base, _stamp, response) => {
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', error => response.destroy(error));
    archive.on('warning', error => response.destroy(error));
    response.on('close', () => archive.abort());
    response.attachment(`${sanitize(label) || 'litterbox-item'}.zip`);
    archive.pipe(response);
    for (const { filename, name } of files) archive.file(filename, { name });
    await archive.finalize();
}));

router.post('/annotate', route((request, lease) => {
    const linked = request.body?.linked;
    if (linked === null || typeof linked !== 'object' || Array.isArray(linked)) throw roleplayError('LITTERBOX_INVALID', 'The links are invalid.', 400);
    annotateItemLocked(lease, request.body?.id, linked);
    return { ok: true };
}));

/** Where the subject of a Time Machine version lives while it exists. */
function liveFileOf(directories, { kind, target }) {
    if (kind === 'character') return path.join(directories.characters, target);
    if (kind === 'lorebook') return path.join(directories.worlds, `${target}.json`);
    const slash = target.indexOf('/');
    const { folder, extension } = getPresetSettingsByAPI(target.slice(0, slash), directories);
    return path.join(folder, `${target.slice(slash + 1)}${extension}`);
}

/** For the Time Machine: which of its subjects wait here, and which were deleted for good since it last looked. */
router.post('/targets', route(request => {
    const { directories } = request.user;
    return {
        targets: readAllItems(directories).items
            .filter(item => item.manifest.timeMachine && !restoreDone(item))
            .map(({ id, manifest }) => ({ ...manifest.timeMachine, id })),
        purged: readLitterboxState(directories).purgedTargets
            .map(line => ({ ...line, live: fs.lstatSync(liveFileOf(directories, line), { throwIfNoEntry: false }) !== undefined })),
    };
}));

/** The Time Machine has dropped those versions. A line written since for the same name stays. */
router.post('/purged-targets/ack', route((request, lease) => {
    const told = request.body?.targets;
    if (!Array.isArray(told)) throw roleplayError('LITTERBOX_INVALID', 'The list is not valid.', 400);
    const keyOf = line => JSON.stringify([line?.kind, line?.target, line?.purgedAt]);
    const done = new Set(told.map(keyOf));
    const state = readLitterboxState(request.user.directories);
    const left = state.purgedTargets.filter(line => !done.has(keyOf(line)));
    if (left.length !== state.purgedTargets.length) writeLitterboxStateLocked(lease, { ...state, purgedTargets: left });
    return { ok: true };
}));

router.post('/settings/get', route(request => ({ enabled: litterboxEnabled(), ...readLitterboxSettings(request.user.directories) })));

router.post('/settings/save', route((request, lease) => {
    const { directories } = request.user;
    const { retentionDays, confirmed } = request.body ?? {};
    if (!validRetentionDays(retentionDays)) throw roleplayError('LITTERBOX_SETTINGS_INVALID', 'Choose between 1 and 365 days, or Never.', 400);
    const now = Date.now();
    const length = days => days ?? Infinity;
    if (confirmed !== true && length(retentionDays) < length(readLitterboxSettings(directories).retentionDays)) {
        const due = countDueWith(directories, retentionDays, now);
        if (due) return { ok: false, needsConfirm: true, due };
    }
    writeLitterboxSettingsLocked(lease, { retentionDays });
    const { soon } = markLitterboxLocked(lease, { now });
    return { ok: true, enabled: litterboxEnabled(), retentionDays, soon };
}));
