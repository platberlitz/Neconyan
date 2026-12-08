/**
 * Character card cast helpers.
 *
 * A card that plays several characters (a 'dual' card) lists them in
 * `data.extensions.neconyan_cast`:
 *
 *     { version: 1, members: [{ name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav'] }] }
 *
 * - `name` is required: trimmed, 1 to 100 characters, a single line, unique ignoring case.
 * - `avatar` optionally links a solo card by its file name: a plain `.png` basename, never
 *   the card's own file. `null` means unlinked.
 * - `aliases` is optional: up to 4 extra single-line names, omitted when empty.
 * - Up to 8 members, in order (index 0 is `{{char1}}`).
 * - A cast with any other `version` belongs to a newer app: it reads as an empty cast and
 *   the server leaves the stored value untouched.
 *
 * Shared by the browser and the server, and kept dependency-free (apart from the equally
 * dependency-free name helpers) so Jest suites with partial module mocks never fail to link.
 */

import { characterMatchesName, getCharacterDisplayName, getCharacterNickname } from './character-names.js';

export const CHARACTER_CAST_EXTENSION_KEY = 'neconyan_cast';
export const CHARACTER_CAST_VERSION = 1;
export const CHARACTER_CAST_MAX_MEMBERS = 8;
export const CHARACTER_CAST_MAX_ALIASES = 4;

const CAST_TEXT_MAX_LENGTH = 100;
// Line breaks, tabs and other control characters make a name span lines or hide text.
// eslint-disable-next-line no-control-regex
const CAST_TEXT_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const CAST_SUGGESTION_SEPARATOR = /\s*[&+/]\s*|\s+and\s+/i;

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sameText(a, b) {
    return a.toLowerCase() === b.toLowerCase();
}

/**
 * Trim a cast name or alias, or return '' when it is not a usable single-line name.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeCastText(value) {
    if (typeof value !== 'string') {
        return '';
    }
    const text = value.trim();
    if (!text || text.length > CAST_TEXT_MAX_LENGTH || CAST_TEXT_FORBIDDEN.test(text)) {
        return '';
    }
    return text;
}

/**
 * Return the avatar when it is a plain `.png` basename other than the card's own file.
 * @param {unknown} value
 * @param {unknown} selfAvatar
 * @returns {string|null}
 */
function normalizeCastAvatar(value, selfAvatar) {
    if (typeof value !== 'string' || value.length <= 4 || !value.endsWith('.png')) {
        return null;
    }
    if (value.includes('/') || value.includes('\\') || value.includes('..') || CAST_TEXT_FORBIDDEN.test(value)) {
        return null;
    }
    if (typeof selfAvatar === 'string' && value === selfAvatar) {
        return null;
    }
    return value;
}

/**
 * @typedef {object} CastMember
 * @property {string} name Written name, returned by `{{charN}}`.
 * @property {string|null} avatar Linked solo card file name, or null when unlinked.
 * @property {string[]} [aliases] Other names the member answers to; omitted when empty.
 */

/**
 * @typedef {object} CharacterCast
 * @property {1} version
 * @property {CastMember[]} members
 */

/**
 * @param {unknown} entry
 * @param {unknown} [selfAvatar]
 * @returns {CastMember|null}
 */
function normalizeCastMember(entry, selfAvatar) {
    if (!isPlainObject(entry)) {
        return null;
    }
    const name = normalizeCastText(entry.name);
    if (!name) {
        return null;
    }
    /** @type {CastMember} */
    const member = { name, avatar: normalizeCastAvatar(entry.avatar, selfAvatar) };
    if (Array.isArray(entry.aliases)) {
        const aliases = [];
        for (const raw of entry.aliases) {
            if (aliases.length >= CHARACTER_CAST_MAX_ALIASES) {
                break;
            }
            const alias = normalizeCastText(raw);
            if (!alias || sameText(alias, name) || aliases.some(existing => sameText(existing, alias))) {
                continue;
            }
            aliases.push(alias);
        }
        if (aliases.length) {
            member.aliases = aliases;
        }
    }
    return member;
}

/**
 * Whether a stored cast value was written by a newer cast format. Such values read as an
 * empty cast and are never rewritten.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isUnknownCastVersion(value) {
    return isPlainObject(value) && value.version !== undefined && value.version !== CHARACTER_CAST_VERSION;
}

/**
 * Clean a stored or submitted cast: drops invalid and duplicate members, unusable aliases,
 * links to the card's own file and anything past the 8-member cap.
 * @param {unknown} value
 * @param {{ selfAvatar?: string|null }} [options] `selfAvatar` is the card's own file name.
 * @returns {CharacterCast|null} The clean cast, or null when no member survives or the
 *   value uses an unknown version.
 */
export function normalizeCharacterCast(value, { selfAvatar = null } = {}) {
    if (!isPlainObject(value) || isUnknownCastVersion(value) || !Array.isArray(value.members)) {
        return null;
    }
    /** @type {CastMember[]} */
    const members = [];
    for (const entry of value.members) {
        if (members.length >= CHARACTER_CAST_MAX_MEMBERS) {
            break;
        }
        const member = normalizeCastMember(entry, selfAvatar);
        if (!member || members.some(existing => sameText(existing.name, member.name))) {
            continue;
        }
        members.push(member);
    }
    return members.length ? { version: CHARACTER_CAST_VERSION, members } : null;
}

/**
 * The clean cast members declared by a character card, or an empty list.
 * @param {object|null|undefined} character
 * @returns {CastMember[]}
 */
export function getCharacterCast(character) {
    if (!isPlainObject(character)) {
        return [];
    }
    const value = character.data?.extensions?.[CHARACTER_CAST_EXTENSION_KEY];
    return normalizeCharacterCast(value, { selfAvatar: character.avatar ?? null })?.members ?? [];
}

/**
 * The members' written names in cast order (no aliases).
 * @param {object|null|undefined} character
 * @returns {string[]}
 */
export function getCastNames(character) {
    return getCharacterCast(character).map(member => member.name);
}

/**
 * A member's written name followed by its aliases.
 * @param {unknown} member
 * @returns {string[]}
 */
export function getCastMemberLookupNames(member) {
    const clean = normalizeCastMember(member);
    return clean ? [clean.name, ...(clean.aliases ?? [])] : [];
}

/**
 * Every name and alias of a card's cast, without case-insensitive repeats.
 * @param {object|null|undefined} character
 * @returns {string[]}
 */
export function getCastLookupNames(character) {
    const names = [];
    for (const member of getCharacterCast(character)) {
        for (const name of getCastMemberLookupNames(member)) {
            if (!names.some(existing => sameText(existing, name))) {
                names.push(name);
            }
        }
    }
    return names;
}

/**
 * Find the solo library card behind a cast member: the card whose file is the member's
 * avatar, otherwise the only card whose Display name or Character name is the member's
 * name (ignoring case). Never writes anything.
 * @param {unknown} member
 * @param {object[]|null|undefined} characters Character library.
 * @returns {object|null}
 */
export function resolveCastMember(member, characters) {
    const clean = normalizeCastMember(member);
    if (!clean || !Array.isArray(characters)) {
        return null;
    }
    if (clean.avatar) {
        const linked = characters.find(character => isPlainObject(character) && character.avatar === clean.avatar);
        if (linked) {
            return linked;
        }
    }
    const named = characters.filter(character => isPlainObject(character)
        && characterMatchesName(character, clean.name, { caseInsensitive: true }));
    return named.length === 1 ? named[0] : null;
}

/**
 * Point cast links at a solo card's new file name after that card was renamed. Only the
 * links change; written names and aliases stay as they are.
 * @param {unknown} value Stored cast value.
 * @param {string} oldAvatar Solo card's previous file name.
 * @param {string} newAvatar Solo card's new file name.
 * @returns {CharacterCast|null} The updated cast, or null when nothing links to `oldAvatar`.
 */
export function relinkCastAvatar(value, oldAvatar, newAvatar) {
    if (typeof oldAvatar !== 'string' || !oldAvatar || typeof newAvatar !== 'string' || !newAvatar || oldAvatar === newAvatar) {
        return null;
    }
    const cast = normalizeCharacterCast(value);
    if (!cast || !cast.members.some(member => member.avatar === oldAvatar)) {
        return null;
    }
    const members = cast.members.map(member => member.avatar === oldAvatar ? { ...member, avatar: newAvatar } : member);
    return { version: CHARACTER_CAST_VERSION, members };
}

/**
 * Loose form used for whole-word matches: drops bracketed notes, separators and trailing
 * copy numbers (the same rule portrait binding uses).
 * @param {string} value
 * @returns {string}
 */
function looseCastName(value) {
    return String(value || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s\d+$|(?<=\p{L})\d+$/u, '')
        .trim()
        .replace(/\s+/g, ' ');
}

/** Whether `written` appears in `name` as one or more whole words. */
function nameHasWords(name, written) {
    const needle = looseCastName(written);
    return !!needle && ` ${looseCastName(name)} `.includes(` ${needle} `);
}

function onlyMatch(members, predicate) {
    const matches = members.filter(predicate);
    return matches.length === 1 ? matches[0] : null;
}

/**
 * Find the cast member a written name (from a tracker, a reply or a colour rule) means.
 * Tries, in order: a member's exact name, one member's alias, the Display name or
 * Character name of one member's linked solo card (when `characters` is given), then one
 * member whose names hold the written name as whole words. Every step ignores case, and
 * a step that matches several members counts as no match.
 * @param {object|null|undefined} character Card that declares the cast.
 * @param {unknown} writtenName
 * @param {object[]} [characters] Character library, for linked solo cards.
 * @returns {CastMember|null}
 */
export function findCastMember(character, writtenName, characters) {
    const written = typeof writtenName === 'string' ? writtenName.trim() : '';
    const members = getCharacterCast(character);
    if (!written || !members.length) {
        return null;
    }

    const exact = members.find(member => sameText(member.name, written));
    if (exact) {
        return exact;
    }

    const byAlias = onlyMatch(members, member => (member.aliases ?? []).some(alias => sameText(alias, written)));
    if (byAlias) {
        return byAlias;
    }

    const library = Array.isArray(characters)
        ? characters.filter(entry => entry !== character && !(character.avatar && entry?.avatar === character.avatar))
        : null;
    const solos = new Map(members.map(member => [member, library ? resolveCastMember(member, library) : null]));
    const bySolo = onlyMatch(members, member => {
        const solo = solos.get(member);
        return !!solo && characterMatchesName(solo, written, { caseInsensitive: true });
    });
    if (bySolo) {
        return bySolo;
    }

    return onlyMatch(members, member => {
        const solo = solos.get(member);
        const names = [
            ...getCastMemberLookupNames(member),
            ...(solo ? [getCharacterDisplayName(solo), getCharacterNickname(solo)] : []),
        ];
        return names.some(name => nameHasWords(name, written));
    });
}

/**
 * Suggest cast names from a card name such as 'Kaveh & Alhaitham' or 'Kaveh and Alhaitham': splits
 * on `&`, `+`, `/` and ' and '. A name that does not split into two or more names suggests
 * nothing.
 * @param {unknown} name
 * @returns {string[]}
 */
export function suggestCastFromName(name) {
    if (typeof name !== 'string') {
        return [];
    }
    const names = [];
    for (const part of name.split(CAST_SUGGESTION_SEPARATOR)) {
        const text = normalizeCastText(part);
        if (!text || names.some(existing => sameText(existing, text))) {
            continue;
        }
        names.push(text);
        if (names.length >= CHARACTER_CAST_MAX_MEMBERS) {
            break;
        }
    }
    return names.length >= 2 ? names : [];
}

/**
 * Join cast names for `{{cast}}`: 'A', 'A and B', 'A, B and C' (no Oxford comma).
 * @param {unknown} names
 * @returns {string}
 */
export function formatCastList(names) {
    const clean = normalizeMacroCastNames(names);
    if (clean.length <= 1) {
        return clean[0] ?? '';
    }
    return `${clean.slice(0, -1).join(', ')} and ${clean[clean.length - 1]}`;
}

/**
 * Clean a list of cast names supplied by a snapshot or draft: strings only, each 1 to 100
 * characters without control characters, at most eight.
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeMacroCastNames(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    const names = [];
    for (const entry of value) {
        const text = normalizeCastText(entry);
        if (text) {
            names.push(text);
        }
        if (names.length >= CHARACTER_CAST_MAX_MEMBERS) {
            break;
        }
    }
    return names;
}

/**
 * The cast names that `{{char1}}` to `{{char8}}` and `{{cast}}` read for a card. When the
 * `{{char}}` name in use does not belong to the card (a name override for someone else), the
 * card's cast does not apply.
 * @param {object|null|undefined} character The card `{{char}}` describes.
 * @param {unknown} [charName] The `{{char}}` value in use.
 * @returns {string[]}
 */
export function getMacroCastNames(character, charName) {
    const names = getCastNames(character);
    if (!names.length) {
        return [];
    }
    if (typeof charName === 'string' && charName.trim() && !characterMatchesName(character, charName, { caseInsensitive: true })) {
        return [];
    }
    return names;
}

/**
 * One cast macro's value. `char1` and `cast` fall back to the `{{char}}` name when the card has
 * no cast; `char2` to `char8` are then empty and `castCount` is '0'.
 * @param {string} macroName `char1` to `char8`, `cast` or `castCount`.
 * @param {unknown} castNames
 * @param {unknown} charName
 * @returns {string}
 */
export function getCastMacroValue(macroName, castNames, charName) {
    const names = normalizeMacroCastNames(castNames);
    const fallback = typeof charName === 'string' ? charName : '';
    const key = String(macroName ?? '').toLowerCase();
    if (key === 'cast') {
        return names.length ? formatCastList(names) : fallback;
    }
    if (key === 'castcount') {
        return String(names.length);
    }
    const slot = /^char([1-8])$/.exec(key);
    if (!slot) {
        return '';
    }
    const index = Number(slot[1]) - 1;
    if (!names.length) {
        return index === 0 ? fallback : '';
    }
    return names[index] ?? '';
}

/**
 * Flat values for the legacy macro path: `char1` to `char8`, `cast` and `castCount`.
 * @param {unknown} castNames
 * @param {unknown} charName
 * @returns {Record<string, string>}
 */
export function getCastMacroValues(castNames, charName) {
    const values = {};
    for (let slot = 1; slot <= CHARACTER_CAST_MAX_MEMBERS; slot++) {
        values[`char${slot}`] = getCastMacroValue(`char${slot}`, castNames, charName);
    }
    values.cast = getCastMacroValue('cast', castNames, charName);
    values.castCount = getCastMacroValue('castCount', castNames, charName);
    return values;
}
