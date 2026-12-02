/**
 * Character Display name vs Character name ({{char}}) helpers.
 *
 * Follows Character Card V3:
 * - `data.name` (mirrored to root `name`) is the Display name shown in library lists,
 *   Home, Chats Archive, pickers, and editor titles.
 * - `data.nickname` is the optional Character name used for `{{char}}`, chat bubbles,
 *   prompts, and stop strings. When empty or omitted, it falls back to Display name.
 *
 * Kept dependency-free so Jest suites with partial `unstable_mockModule` mocks of
 * core modules never fail to link.
 */

/**
 * Normalize an optional character nickname value.
 * @param {unknown} value
 * @returns {string} Trimmed nickname, or empty string when absent.
 */
export function normalizeCharacterNickname(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * Return the character's Display name (`name` / `data.name`).
 * Prefers top-level `name` when populated because the browser stores the sanitised
 * Display name there after loading from the server.
 * @param {object|null|undefined} character
 * @returns {string}
 */
export function getCharacterDisplayName(character) {
    if (!character || typeof character !== 'object') {
        return '';
    }
    if (typeof character.name === 'string' && character.name.length > 0) {
        return character.name;
    }
    if (typeof character.data?.name === 'string' && character.data.name.length > 0) {
        return character.data.name;
    }
    return '';
}

/**
 * Return the character's optional trimmed Character name (`data.nickname`).
 * @param {object|null|undefined} character
 * @returns {string}
 */
export function getCharacterNickname(character) {
    if (!character || typeof character !== 'object') {
        return '';
    }
    const raw = character.data?.nickname !== undefined ? character.data.nickname : character.nickname;
    return normalizeCharacterNickname(raw);
}

/**
 * Return the effective in-chat / `{{char}}` name: `data.nickname` when set,
 * otherwise the Display name.
 * @param {object|null|undefined} character
 * @returns {string}
 */
export function getCharacterChatName(character) {
    return getCharacterNickname(character) || getCharacterDisplayName(character);
}

/**
 * Return all distinct non-empty names associated with a character
 * (Display name and optional Character name). Also reads `displayName`, which
 * normalized partner records carry beside their chat `name`.
 * @param {object|null|undefined} character
 * @returns {string[]}
 */
export function getCharacterNames(character) {
    if (!character || typeof character !== 'object') {
        return [];
    }
    const names = [];
    const seen = new Set();
    for (const candidate of [
        getCharacterDisplayName(character),
        getCharacterNickname(character),
        typeof character.data?.name === 'string' ? character.data.name : '',
        typeof character.displayName === 'string' ? character.displayName : '',
    ]) {
        const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            names.push(trimmed);
        }
    }
    return names;
}

/**
 * Check whether `name` matches either the character's Display name or Character name.
 * Used for legacy chat attribution, Companion matching, and group mention/ban checks.
 * @param {object|null|undefined} character
 * @param {unknown} name
 * @param {{ caseInsensitive?: boolean }} [options]
 * @returns {boolean}
 */
export function characterMatchesName(character, name, { caseInsensitive = false } = {}) {
    if (!character || typeof name !== 'string') {
        return false;
    }
    const target = name.trim();
    if (!target) {
        return false;
    }
    const needle = caseInsensitive ? target.toLowerCase() : target;
    for (const candidate of getCharacterNames(character)) {
        const value = caseInsensitive ? candidate.toLowerCase() : candidate;
        if (value === needle) {
            return true;
        }
    }
    return false;
}
