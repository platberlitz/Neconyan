// Remembers which picture each thumbnail address currently shows, so the browser can keep it until the picture changes.
// Labels come from the server with the character, persona and background lists. Without one, an address is checked every time.

const REFRESH_INTERVAL = 30_000;

const versions = new Map();
const forgotten = new Map();
let sequence = 0;

const keyOf = (type, file) => `${type}/${file}`;

/**
 * Marks the start of a request for labels. Pass the result to `rememberThumbnailVersions`.
 * @returns {number} Point in time to compare replacements with
 */
export function beginThumbnailVersions() {
    return sequence;
}

/**
 * Stores labels from a server answer, except for pictures replaced after that answer was asked for.
 * @param {'avatar'|'persona'|'bg'} type Kind of picture
 * @param {Record<string, string>|null|undefined} labels Labels by file name
 * @param {number} since Result of `beginThumbnailVersions` from before the request
 */
export function rememberThumbnailVersions(type, labels, since) {
    for (const [file, version] of Object.entries(labels ?? {})) {
        const key = keyOf(type, file);
        if (typeof version !== 'string' || !version || (forgotten.get(key) ?? 0) > since) continue;
        versions.set(key, version);
    }
}

/**
 * Drops the label of a picture that is being replaced under the same name.
 * @param {'avatar'|'persona'|'bg'} type Kind of picture
 * @param {string} file File name
 */
export function forgetThumbnailVersion(type, file) {
    const key = keyOf(type, file);
    forgotten.set(key, ++sequence);
    versions.delete(key);
}

/** @returns {boolean} Whether the current picture behind this name is known */
export function hasThumbnailVersion(type, file) {
    return versions.has(keyOf(type, file));
}

/**
 * Adds the label to an address that is only drawn. An address that is saved, such as `force_avatar`, must stay without one.
 * @param {'avatar'|'persona'|'bg'} type Kind of picture
 * @param {string} file File name
 * @param {string} url Address of the thumbnail or of the full picture
 * @returns {string} Address to draw
 */
export function withThumbnailVersion(type, file, url) {
    const key = keyOf(type, file);
    // An open page draws an address it already holds without asking again, so a replaced picture needs a new address
    // even before its label arrives. The server never issues this stand-in and has it checked every time.
    const version = versions.get(key) ?? (forgotten.has(key) ? `r${forgotten.get(key)}` : null);
    return version ? `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(version)}` : url;
}

/** Removes the label again, for addresses handed to extensions that may save them. */
export function withoutThumbnailVersion(url) {
    return url.replace(/[?&]v=[^&]*$/, '');
}

/**
 * Asks for current labels when someone returns to a page left open, in case another browser replaced a picture meanwhile.
 * @param {() => HeadersInit} getHeaders Request headers
 */
export function refreshThumbnailVersionsOnReturn(getHeaders) {
    let last = Date.now();
    const refresh = async () => {
        if (document.visibilityState !== 'visible' || Date.now() - last < REFRESH_INTERVAL) return;
        last = Date.now();
        const since = beginThumbnailVersions();
        try {
            const response = await fetch('/thumbnail/versions', { method: 'POST', headers: getHeaders(), body: '{}' });
            if (!response.ok) return;
            const { avatar, persona } = await response.json();
            rememberThumbnailVersions('avatar', avatar, since);
            rememberThumbnailVersions('persona', persona, since);
        } catch {
            // The labels already held stay in use until the next list or return.
        }
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
}
