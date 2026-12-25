import { uiText } from '../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';

// One size limit for every server read of an account's settings.json. This
// module imports only the two dependency-free caption helpers so that partial
// mocks of roleplay-store.js in tests keep linking.

export const ROLEPLAY_SETTINGS_MAX_BYTES = 64 * 1024 * 1024;
export const ROLEPLAY_SETTINGS_TOO_LARGE = 'ROLEPLAY_SETTINGS_TOO_LARGE';

/**
 * Whether a protected-read refusal was only because the file is larger than
 * the reader's limit. Damage, symbolic links and hard links return false.
 * @param {unknown} error An error thrown by readRoleplayFile or inspectRoleplayFile.
 */
export function isSettingsFileTooLarge(error) {
    return error?.code === 'ROLEPLAY_STORE_DAMAGED' && error?.protectedRead?.reason === 'file-too-large';
}

/**
 * The error for an account whose settings.json is larger than
 * ROLEPLAY_SETTINGS_MAX_BYTES. It has its own code and status so that clients
 * can tell it from damaged or unsafe saved records.
 */
export function settingsTooLargeError() {
    return Object.assign(new Error(formatLocaleSlots(uiText('This account\'s settings file is larger than Neconyan can read (more than ${0} MiB). Nothing was changed.'), ROLEPLAY_SETTINGS_MAX_BYTES / 1024 / 1024)), {
        code: ROLEPLAY_SETTINGS_TOO_LARGE,
        status: 413,
    });
}
