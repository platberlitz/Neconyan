// Cast members on a multi-character card ('Kaveh & Alhaitham') borrow the colours their
// solo cards already use. Pure helpers: callers pass the card, the character library, the
// saved colour tables and the live registry, so nothing here reads host state.
import { findCastMember, getCastMemberLookupNames, getCharacterCast, resolveCastMember } from '../../../../character-cast.js';
import { getCharacterDisplayName, getCharacterNickname } from '../../../../character-names.js';
import { normalizeRegistryIdentity, normalizeRegistryIdentityName } from './group-profiles.js';
import { getCardColorStorageKeys } from './storage-keys.js';

export const CAST_INHERITED_FIELDS = Object.freeze(['color', 'baseColor', 'style', 'font', 'gradient', 'gradientGenerator']);

const HEX_COLOR = /^#?(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function identityOf(value) {
    return normalizeRegistryIdentity(String(value ?? ''));
}

function uniqueNames(names) {
    const seen = new Set();
    const result = [];
    for (const name of names) {
        const clean = normalizeRegistryIdentityName(String(name ?? ''));
        const identity = clean.toLowerCase();
        if (!identity || seen.has(identity)) continue;
        seen.add(identity);
        result.push(clean);
    }
    return result;
}

function hasUsableColor(entry) {
    return isPlainObject(entry) && [entry.color, entry.baseColor].some(value => typeof value === 'string' && HEX_COLOR.test(value.trim()));
}

function cloneValue(value) {
    if (value === null || typeof value !== 'object') return value;
    try {
        return structuredClone(value);
    } catch {
        return JSON.parse(JSON.stringify(value));
    }
}

/** The card's cast members, or an empty list for an ordinary card. */
export function getCastMembers(character) {
    return getCharacterCast(character);
}

function getSoloLibrary(character, characters) {
    if (!Array.isArray(characters)) return [];
    return characters.filter(entry => isPlainObject(entry)
        && entry !== character
        && !(character?.avatar && entry.avatar === character.avatar));
}

/**
 * The solo library card behind a cast member, never the card that declares the cast.
 * @returns {object|null}
 */
export function resolveCastSolo(member, character, characters) {
    return resolveCastMember(member, getSoloLibrary(character, characters));
}

/**
 * Names a solo colour can be saved under, in lookup order: the solo card's Display name and
 * Character name, then the member's written name and aliases.
 * @returns {string[]}
 */
export function getCastMemberColorNames(member, solo) {
    return uniqueNames([
        ...(solo ? [getCharacterDisplayName(solo), getCharacterNickname(solo)] : []),
        ...getCastMemberLookupNames(member),
    ]);
}

/**
 * Find the entry for the first of `names` in a colour table, using the registry's identity
 * rules: a canonical name wins over an alias, and an alias several entries claim matches none.
 * Entries without a usable colour are ignored.
 * @returns {{ key: string, entry: object }|null}
 */
export function findColorEntryByNames(colors, names) {
    if (!isPlainObject(colors)) return null;
    const entries = Object.entries(colors).filter(([, entry]) => isPlainObject(entry));
    for (const name of names) {
        const identity = identityOf(name);
        if (!identity) continue;
        const canonical = entries.find(([key, entry]) => identityOf(entry.name || key) === identity || identityOf(key) === identity);
        if (canonical) {
            if (hasUsableColor(canonical[1])) return { key: canonical[0], entry: canonical[1] };
            continue;
        }
        const aliased = entries.filter(([, entry]) => Array.isArray(entry.aliases) && entry.aliases.some(alias => identityOf(alias) === identity));
        if (aliased.length === 1 && hasUsableColor(aliased[0][1])) return { key: aliased[0][0], entry: aliased[0][1] };
    }
    return null;
}

/**
 * The colour a member's solo card uses: the solo card's own saved table first, then colours
 * saved into the solo card file, then the account-wide table.
 * @param {object} options
 * @param {object} options.member Cast member.
 * @param {object|null} options.solo Linked solo card.
 * @param {object} [options.colorStore] `extension_settings['dialogue-colors'].colorData`.
 * @param {(payload: object) => object|null} [options.readCardColors] Normalises colours saved in a card file.
 * @returns {{ entry: object, source: 'solo-storage'|'solo-card'|'global', key?: string }|null}
 */
export function findSoloColorEntry({ member, solo, colorStore, readCardColors } = {}) {
    if (!isPlainObject(solo)) return null;
    const names = getCastMemberColorNames(member, solo);
    const store = isPlainObject(colorStore) ? colorStore : {};

    const saved = findSoloStorageEntry(names, solo, store);
    if (saved) return saved;

    const embedded = solo.data?.extensions?.dialogueColors;
    if (isPlainObject(embedded)) {
        let colors = null;
        try {
            colors = typeof readCardColors === 'function' ? readCardColors(embedded) : embedded.colors;
        } catch {
            colors = null;
        }
        const found = findColorEntryByNames(colors, names);
        if (found) return { entry: found.entry, source: 'solo-card' };
    }

    const global = findColorEntryByNames(store.dc_global?.colors, names);
    return global ? { entry: global.entry, source: 'global', key: 'dc_global' } : null;
}

function findSoloStorageEntry(names, solo, store) {
    for (const key of getCardColorStorageKeys(solo)) {
        const found = findColorEntryByNames(store[key]?.colors, names);
        if (found) return { entry: found.entry, source: 'solo-storage', key };
    }
    return null;
}

/**
 * Avatars of linked solo cards whose file has to be read before their member can be coloured:
 * the character list holds only a shallow copy of each card, without the colours saved in it,
 * and the solo card's own saved table has nothing for the member.
 * @param {object} options
 * @param {object} options.character Active card.
 * @param {object[]} options.characters Character library.
 * @param {object} [options.colorStore] Saved colour tables.
 * @param {(member: object) => boolean} [options.skipMember] Members that need no colour now.
 * @returns {string[]}
 */
export function getSoloCardsToLoad({ character, characters, colorStore, skipMember } = {}) {
    const store = isPlainObject(colorStore) ? colorStore : {};
    const avatars = [];
    for (const member of getCharacterCast(character)) {
        if (typeof skipMember === 'function' && skipMember(member)) continue;
        const solo = resolveCastSolo(member, character, characters);
        if (!solo?.shallow || typeof solo.avatar !== 'string' || !solo.avatar) continue;
        if (findSoloStorageEntry(getCastMemberColorNames(member, solo), solo, store)) continue;
        if (!avatars.includes(solo.avatar)) avatars.push(solo.avatar);
    }
    return avatars;
}

/** The colour and look fields a member borrows, deep-copied. */
export function pickInheritedFields(entry) {
    const fields = {};
    if (!isPlainObject(entry)) return fields;
    for (const field of CAST_INHERITED_FIELDS) {
        if (entry[field] !== undefined && entry[field] !== null && entry[field] !== '') fields[field] = cloneValue(entry[field]);
    }
    return fields;
}

/**
 * The registry key that already holds a member: its written name first, then an alias.
 * @returns {string|null}
 */
export function findRegistryKeyForMember(registry, member) {
    if (!isPlainObject(registry)) return null;
    const found = findRegistryEntryByNames(registry, getCastMemberLookupNames(member));
    return found ? found.key : null;
}

function findRegistryEntryByNames(registry, names) {
    const entries = Object.entries(registry).filter(([, entry]) => isPlainObject(entry));
    for (const name of names) {
        const identity = identityOf(name);
        if (!identity) continue;
        const canonical = entries.find(([key, entry]) => identityOf(entry.name || key) === identity);
        if (canonical) return { key: canonical[0], entry: canonical[1] };
    }
    for (const name of names) {
        const identity = identityOf(name);
        if (!identity) continue;
        const aliased = entries.filter(([, entry]) => Array.isArray(entry.aliases) && entry.aliases.some(alias => identityOf(alias) === identity));
        if (aliased.length === 1) return { key: aliased[0][0], entry: aliased[0][1] };
    }
    return null;
}

/**
 * Member aliases that an entry does not list yet and that no other entry owns, so adding
 * them never steals another speaker's colour.
 * @returns {string[]}
 */
export function getMissingCastAliases(registry, key, member) {
    const entry = isPlainObject(registry) ? registry[key] : null;
    const own = new Set([identityOf(entry?.name || key), ...(Array.isArray(entry?.aliases) ? entry.aliases.map(identityOf) : [])]);
    const missing = [];
    for (const alias of uniqueNames([member?.name, ...(member?.aliases ?? [])])) {
        const identity = identityOf(alias);
        if (!identity || own.has(identity)) continue;
        const owner = Object.entries(registry || {}).some(([otherKey, other]) => otherKey !== key && isPlainObject(other)
            && (identityOf(other.name || otherKey) === identity
                || (Array.isArray(other.aliases) && other.aliases.some(value => identityOf(value) === identity))));
        if (owner) continue;
        own.add(identity);
        missing.push(alias);
    }
    return missing;
}

/**
 * Aliases for a member entry that does not exist yet: the member's aliases plus `extraNames`,
 * minus the member's own name and names another entry already owns.
 * @returns {string[]}
 */
export function getNewMemberAliases(registry, member, extraNames = []) {
    const nameIdentity = identityOf(member?.name);
    return getMissingCastAliases(registry, null, { name: member?.name, aliases: [...(member?.aliases ?? []), ...extraNames] })
        .filter(alias => identityOf(alias) !== nameIdentity);
}

/**
 * What to do for each cast member of the active card.
 * - `seed` (chat load): members the card has no colour for get their solo card's colour;
 *   members it already has keep theirs.
 * - `refresh` (the Refresh button): every member whose solo card has a colour takes it.
 * Members whose solo card is missing or has no colour are left to the normal automatic colour.
 * @param {object} options
 * @param {object} options.character Active card.
 * @param {object[]} options.characters Character library.
 * @param {object} [options.colorStore] Saved colour tables.
 * @param {object} [options.registry] The card's current colours.
 * @param {'seed'|'refresh'} [options.mode]
 * @param {(payload: object) => object|null} [options.readCardColors]
 * @param {Set<string>} [options.pendingAvatars] Solo cards still being read: their members wait.
 * @returns {Array<{ member: object, action: 'create'|'update'|'keep'|'skip', key: string|null, fields?: object, source?: string, reason?: string, aliases: string[] }>}
 */
export function planCastColorSync({ character, characters, colorStore, registry = {}, mode = 'seed', readCardColors, pendingAvatars } = {}) {
    const plan = [];
    for (const member of getCharacterCast(character)) {
        const key = findRegistryKeyForMember(registry, member);
        const aliases = key ? getMissingCastAliases(registry, key, member) : getNewMemberAliases(registry, member);
        if (mode !== 'refresh' && key) {
            plan.push({ member, action: 'keep', key, aliases });
            continue;
        }
        const solo = resolveCastSolo(member, character, characters);
        if (solo && pendingAvatars?.has(solo.avatar)) {
            plan.push({ member, action: key ? 'keep' : 'skip', key, aliases, reason: 'loading' });
            continue;
        }
        const found = solo ? findSoloColorEntry({ member, solo, colorStore, readCardColors }) : null;
        if (!found) {
            plan.push({ member, action: key ? 'keep' : 'skip', key, aliases, reason: solo ? 'no-colour' : 'unlinked' });
            continue;
        }
        plan.push({
            member,
            action: key ? 'update' : 'create',
            key,
            aliases,
            fields: pickInheritedFields(found.entry),
            source: found.source,
        });
    }
    return plan;
}

/**
 * The cast member a detected speaker name means: a member's written name or alias, or the
 * Display name or Character name of a member's linked solo card. Looser word matches do not
 * count, so an unrelated speaker never joins a member's colour.
 * @returns {object|null}
 */
export function matchCastSpeaker(character, name, characters) {
    const identity = identityOf(name);
    if (!identity) return null;
    const member = findCastMember(character, String(name), getSoloLibrary(character, characters));
    if (!member) return null;
    const solo = resolveCastSolo(member, character, characters);
    return getCastMemberColorNames(member, solo).some(candidate => identityOf(candidate) === identity) ? member : null;
}

let castSpeakerResolver = null;

/**
 * Lets the runtime cast sync claim speakers before the generic detector creates an entry.
 * Kept here so attribution code can ask without importing the runtime module.
 * @param {Function|null} resolver
 */
export function setCastSpeakerResolver(resolver) {
    castSpeakerResolver = typeof resolver === 'function' ? resolver : null;
}

/**
 * @returns {{ key: string, entry: object, created: boolean }|null}
 */
export function resolveCastSpeaker(name, color, options = {}) {
    if (!castSpeakerResolver) return null;
    try {
        return castSpeakerResolver(name, color, options) || null;
    } catch (error) {
        console.warn('[Dialogue Colors] Cast speaker lookup failed', error);
        return null;
    }
}
