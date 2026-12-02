// Shared by the browser and the server, so both name the same sprite folder on disk.

const ILLEGAL = /[/?<>\\:*|"]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x80-\x9f]/g;
const RESERVED = /^\.+$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const WINDOWS_TRAILING = /[. ]+$/;
const UNUSABLE_DEFAULT_PARTS = new Set(['__proto__', 'constructor', 'prototype']);
const encoder = new TextEncoder();

function truncateUtf8(value, limit) {
    let bytes = 0;
    let end = 0;
    for (const segment of value) {
        bytes += encoder.encode(segment).length;
        if (bytes > limit) break;
        end += segment.length;
    }
    return value.slice(0, end);
}

/**
 * Removes what a filename cannot hold, exactly as the sanitize-filename package does with an empty replacement.
 * @param {string} value Folder name part.
 * @returns {string} The part as stored on disk, possibly empty.
 */
export function sanitizeSpriteFolderPart(value) {
    return truncateUtf8(String(value).replace(ILLEGAL, '').replace(CONTROL, '').replace(RESERVED, '')
        .replace(WINDOWS_RESERVED, '').replace(WINDOWS_TRAILING, ''), 255);
}

/**
 * Maps a sprite folder name to the parts stored on disk. Character names may hold characters a
 * filename cannot (Re:Zero), so each part is sanitised the same way for reads, writes and URLs.
 * @param {unknown} name Folder name, optionally with one subfolder (Bob/formal).
 * @returns {string[]|null} The safe parts, or null when the name cannot map to a folder.
 */
export function spriteFolderParts(name) {
    const parts = typeof name === 'string' && !name.includes('\\') ? name.split('/').map(sanitizeSpriteFolderPart) : [];
    if (!parts.length || parts.length > 2 || parts.some(part => !part || part === '.' || part === '..')) return null;
    return parts;
}

/**
 * The folder a card's sprites use when no expression set or folder override names one: the
 * Display name as stored on disk, or the avatar file name when the Display name leaves no usable
 * folder (only symbols, or a part longer than 200 bytes).
 * @param {unknown} displayName The card's Display name.
 * @param {unknown} avatar The card's avatar filename.
 * @returns {string} Folder name, already safe to send to the sprite routes and jobs.
 */
export function defaultSpriteFolderName(displayName, avatar) {
    const parts = spriteFolderParts(displayName);
    if (parts?.every(part => !UNUSABLE_DEFAULT_PARTS.has(part) && encoder.encode(part).length <= 200)) return parts.join('/');
    return String(avatar ?? '').replace(/\.[^/.]+$/, '');
}
