import path from 'node:path';
import { readRoleplayFile } from './roleplay-store.js';
import { isSettingsFileTooLarge, ROLEPLAY_SETTINGS_MAX_BYTES, settingsTooLargeError } from './settings-read-limit.js';

/**
 * Read an account's settings.json with the one shared settings read limit and
 * the protected-file checks of readRoleplayFile. A missing file returns null.
 * A file above the limit throws the settings size error (its own code and
 * status 413) instead of the damaged-records error; damage, symbolic links and
 * hard links keep ROLEPLAY_STORE_DAMAGED.
 * @param {{ root: string }} directories The account's directories.
 * @param {{ flush?: boolean, allowMissingParent?: boolean }} [options] Passed to readRoleplayFile.
 */
export function readAccountSettingsFile(directories, { flush, allowMissingParent } = {}) {
    try {
        return readRoleplayFile(path.join(directories.root, 'settings.json'), ROLEPLAY_SETTINGS_MAX_BYTES, { flush, allowMissingParent });
    } catch (error) {
        if (isSettingsFileTooLarge(error)) throw settingsTooLargeError();
        throw error;
    }
}
