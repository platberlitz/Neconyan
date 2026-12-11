import { getCurrentLocale, localizeMessage, t } from './i18n.js';

// The browser's own words for a failed request. Safari adds the host in brackets.
const BROWSER_NETWORK_ERROR = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?)( \(.*\))?$/;

/**
 * Text of an error for the person, in the page's language. Error.message itself stays English for the logs.
 * An error made of several sentences carries them in messageParts, so each one finds its own translation.
 * @param {unknown} error
 * @returns {string}
 */
export function shownError(error) {
    const parts = error?.messageParts ?? [error?.message ?? error];
    const isEnglish = /^en\b/i.test(getCurrentLocale());
    return parts.map(part => !isEnglish && BROWSER_NETWORK_ERROR.test(String(part ?? '').trim())
        ? t`The server could not be reached.`
        : localizeMessage(part)).join(' ');
}
