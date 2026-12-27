import fs, { promises as fsPromises } from 'node:fs';
import path from 'node:path';

import storage from 'node-persist';
import express from 'express';
import lodash from 'lodash';
import { checkForNewContent, CONTENT_TYPES } from './content-manager.js';
import {
    KEY_PREFIX,
    toKey,
    requireAdminMiddleware,
    getUserAvatar,
    getAllUserHandles,
    getPasswordSalt,
    getPasswordHash,
    isAcceptablePasswordInput,
    getUserDirectories,
    ensurePublicDirectoriesExist,
} from '../users.js';
import { DEFAULT_USER } from '../constants.js';
import { isPathUnderParent } from '../util.js';
import { validateOwner } from '../jobs/store.js';
import { cancelAllShares } from '../shares/store.js';
import { recreateRoleplayAccount, resetRoleplayAccount, settleRoleplayAccountReset, roleplayAccountBase, roleplayStoreDirectory } from '../roleplay-store.js';
import { bootstrapRoleplayAccount } from '../roleplay-lifecycle.js';
import { roleplayNativeHost } from './chats.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const router = express.Router();

/**
 * Slugifies a given text string.
 * - Converts to lowercase
 * - Trims whitespace
 * - Replaces spaces and special characters with hyphens
 * - Removes leading and trailing hyphens
 * - Uses lodash.deburr to remove diacritical marks
 * @param {string} text Text to slugify
 * @returns {string} Slugified text
 */
function slugify(text) {
    return lodash.deburr(String(text ?? '').toLowerCase().trim()).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

router.post('/get', requireAdminMiddleware, async (_request, response) => {
    try {
        /** @type {import('../users.js').User[]} */
        const users = await storage.values(x => x.key.startsWith(KEY_PREFIX));

        /** @type {Promise<import('../users.js').UserViewModel>[]} */
        const viewModelPromises = users
            .map(user => new Promise(resolve => {
                getUserAvatar(user.handle).then(avatar =>
                    resolve({
                        handle: user.handle,
                        name: user.name,
                        avatar: avatar,
                        admin: user.admin,
                        enabled: user.enabled,
                        created: user.created,
                        password: !!user.password,
                    }),
                );
            }));

        const viewModels = await Promise.all(viewModelPromises);
        viewModels.sort((x, y) => (x.created ?? 0) - (y.created ?? 0));
        return response.json(viewModels);
    } catch (error) {
        console.error('User list failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/disable', requireAdminMiddleware, async (request, response) => {
    try {
        if (!request.body.handle) {
            console.warn('Disable user failed: Missing required fields');
            return response.status(400).json({ error: uiText('Some details are missing. Fill in every field and try again.') });
        }

        if (request.body.handle === request.user.profile.handle) {
            console.warn('Disable user failed: Cannot disable yourself');
            return response.status(400).json({ error: uiText('You cannot turn off your own account.') });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Disable user failed: User not found');
            return response.status(404).json({ error: uiText('That user could not be found.') });
        }

        user.enabled = false;
        await storage.setItem(toKey(request.body.handle), user);
        return response.sendStatus(204);
    } catch (error) {
        console.error('User disable failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/enable', requireAdminMiddleware, async (request, response) => {
    try {
        if (!request.body.handle) {
            console.warn('Enable user failed: Missing required fields');
            return response.status(400).json({ error: uiText('Some details are missing. Fill in every field and try again.') });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Enable user failed: User not found');
            return response.status(404).json({ error: uiText('That user could not be found.') });
        }

        user.enabled = true;
        await storage.setItem(toKey(request.body.handle), user);
        return response.sendStatus(204);
    } catch (error) {
        console.error('User enable failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/promote', requireAdminMiddleware, async (request, response) => {
    try {
        if (!request.body.handle) {
            console.warn('Promote user failed: Missing required fields');
            return response.status(400).json({ error: uiText('Some details are missing. Fill in every field and try again.') });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Promote user failed: User not found');
            return response.status(404).json({ error: uiText('That user could not be found.') });
        }

        user.admin = true;
        await storage.setItem(toKey(request.body.handle), user);
        return response.sendStatus(204);
    } catch (error) {
        console.error('User promote failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/demote', requireAdminMiddleware, async (request, response) => {
    try {
        if (!request.body.handle) {
            console.warn('Demote user failed: Missing required fields');
            return response.status(400).json({ error: uiText('Some details are missing. Fill in every field and try again.') });
        }

        if (request.body.handle === request.user.profile.handle) {
            console.warn('Demote user failed: Cannot demote yourself');
            return response.status(400).json({ error: uiText('You cannot remove your own admin rights.') });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(request.body.handle));

        if (!user) {
            console.error('Demote user failed: User not found');
            return response.status(404).json({ error: uiText('That user could not be found.') });
        }

        user.admin = false;
        await storage.setItem(toKey(request.body.handle), user);
        return response.sendStatus(204);
    } catch (error) {
        console.error('User demote failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/create', requireAdminMiddleware, async (request, response) => {
    try {
        if (!request.body.handle || !request.body.name) {
            console.warn('Create user failed: Missing required fields');
            return response.status(400).json({ error: uiText('Some details are missing. Fill in every field and try again.') });
        }

        if (request.body.password !== undefined && request.body.password !== '' && !isAcceptablePasswordInput(request.body.password)) {
            console.warn('Create user failed: Invalid password input');
            return response.status(400).json({ error: uiText('That password is not valid.') });
        }

        const handles = await getAllUserHandles();
        const handle = slugify(request.body.handle);

        if (!handle) {
            console.warn('Create user failed: Invalid handle');
            return response.status(400).json({ error: uiText('That user name is not valid.') });
        }

        if (handles.some(x => x === handle)) {
            console.warn('Create user failed: User with that handle already exists');
            return response.status(409).json({ error: uiText('A user with that name already exists.') });
        }

        const directories = getUserDirectories(handle);
        const scope = { owner: handle, directories };
        // A deleted name gets a fresh incarnation (new account id and data epoch); an interrupted delete is finished first.
        if (fs.lstatSync(roleplayStoreDirectory(scope), { throwIfNoEntry: false })) {
            // A store still serving a name with no user record (deleted before retirement existed) is retired too.
            if (settleRoleplayAccountReset(scope)) resetRoleplayAccount(scope, null, 'retire');
            recreateRoleplayAccount(scope);
        }
        if (!bootstrapRoleplayAccount(scope, roleplayNativeHost)) throw new Error('The account could not be prepared.');

        const salt = getPasswordSalt();
        const password = request.body.password ? getPasswordHash(request.body.password, salt) : '';

        const newUser = {
            handle: handle,
            name: request.body.name || 'Anonymous',
            created: Date.now(),
            password: password,
            salt: salt,
            admin: !!request.body.admin,
            enabled: true,
        };

        await storage.setItem(toKey(handle), newUser);

        // Create user directories
        console.info('Creating data directories for', newUser.handle);
        await ensurePublicDirectoriesExist();
        await checkForNewContent([directories], [CONTENT_TYPES.SETTINGS]);
        return response.json({ handle: newUser.handle });
    } catch (error) {
        console.error('User create failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/delete', requireAdminMiddleware, async (request, response) => {
    try {
        const handle = request.body?.handle;
        if (!handle) {
            console.warn('Delete user failed: Missing required fields');
            return response.status(400).json({ error: uiText('Some details are missing. Fill in every field and try again.') });
        }

        try {
            validateOwner(handle);
        } catch {
            console.warn('Delete user failed: Invalid handle');
            return response.status(400).json({ error: uiText('That user name is not valid.') });
        }

        if (handle !== handle.trim() || handle.startsWith('_') || handle.startsWith('.')) {
            console.warn('Delete user failed: Reserved or invalid handle');
            return response.status(400).json({ error: uiText('That user name is not valid.') });
        }

        if (handle === request.user.profile.handle) {
            console.warn('Delete user failed: Cannot delete yourself');
            return response.status(400).json({ error: uiText('You cannot delete your own account.') });
        }

        if (handle === DEFAULT_USER.handle) {
            console.warn('Delete user failed: Cannot delete default user');
            return response.status(400).json({ error: uiText('The default user cannot be deleted, because the app needs it as a fallback.') });
        }

        if (typeof globalThis.DATA_ROOT !== 'string' || !globalThis.DATA_ROOT.trim()) {
            return response.sendStatus(500);
        }
        const resolvedDataRoot = path.resolve(globalThis.DATA_ROOT);
        const expectedRoot = path.resolve(resolvedDataRoot, handle);
        if (expectedRoot === resolvedDataRoot || path.dirname(expectedRoot) !== resolvedDataRoot
            || path.basename(expectedRoot) !== handle || !isPathUnderParent(resolvedDataRoot, expectedRoot)) {
            console.warn('Delete user failed: Handle escapes data root');
            return response.status(400).json({ error: uiText('That user name is not valid.') });
        }

        /** @type {import('../users.js').User} */
        const user = await storage.getItem(toKey(handle));
        if (!user || user.handle !== handle) {
            console.error('Delete user failed: User not found');
            return response.status(404).json({ error: uiText('That user could not be found.') });
        }

        const directories = getUserDirectories(handle);
        if (path.resolve(directories.root) !== expectedRoot) {
            console.error('Delete user failed: Resolved user directory mismatch');
            return response.status(400).json({ error: uiText('That user name is not valid.') });
        }
        // Retire protected records (receipts and old jobs kept) before the user record goes, so a failure keeps the user.
        const account = roleplayAccountBase(directories);
        if (account) resetRoleplayAccount(account, null, request.body.purge ? 'purge' : 'retire');

        // Otherwise a new account with the same name would bring the old links back to life.
        cancelAllShares(handle);
        await storage.removeItem(toKey(handle));

        if (request.body.purge) {
            console.info('Deleting data directories for', handle);
            await fsPromises.rm(directories.root, { recursive: true, force: true });
        }

        return response.sendStatus(204);
    } catch (error) {
        console.error('User delete failed:', error);
        return response.sendStatus(500);
    }
});

router.post('/slugify', requireAdminMiddleware, async (request, response) => {
    try {
        if (!request.body.text) {
            console.warn('Slugify failed: Missing required fields');
            return response.status(400).json({ error: uiText('Some details are missing. Fill in every field and try again.') });
        }

        const text = slugify(request.body.text);

        return response.send(text);
    } catch (error) {
        console.error('Slugify failed:', error);
        return response.sendStatus(500);
    }
});
