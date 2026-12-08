import { findCastMember, getCharacterCast, resolveCastMember } from './character-cast.js';
import { characterMatchesName, getCharacterDisplayName, getCharacterNames, getCharacterNickname } from './character-names.js';

// A card stands behind a portrait only when it has a Display name and an avatar file.
function canBindPortrait(character) {
    return !!getCharacterDisplayName(character) && !!character?.avatar && character.avatar !== 'none';
}

function sameName(a, b) {
    return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
}

/**
 * Mirror of the server's loose portrait name: drops bracketed notes, separators and
 * trailing copy numbers, so "Mira" is whole words within "Mira Lee (Singer)".
 * @param {string} value
 * @returns {string}
 */
function loosePortraitName(value) {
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
    const needle = loosePortraitName(written);
    return !!needle && ` ${loosePortraitName(name)} `.includes(` ${needle} `);
}

/**
 * Whether the open card answers to a written name: exactly, or as whole words within its
 * Display name or its {{char}} name. The server applies the same test before it serves
 * the card's avatar, so the card bound here is the one the server accepts.
 */
function openCardAnswersTo(card, writtenName) {
    if (characterMatchesName(card, writtenName, { caseInsensitive: true })) return true;
    return nameHasWords(getCharacterDisplayName(card), writtenName) || nameHasWords(getCharacterNickname(card), writtenName);
}

/**
 * Indexes the character library by every name a card answers to, so a tracker entry that
 * names another card (a group member, a library card) can find it without a scan per portrait.
 * A Display name match outranks a {{char}} match. Two cards matching at the same rank stay
 * unresolved, so neither is ever picked for the other.
 * @param {object[]} characters
 * @returns {(writtenName: string) => object|null}
 */
function createLibraryLookup(characters) {
    const byDisplayName = new Map();
    const byOtherName = new Map();
    const add = (index, key, card) => {
        const cards = index.get(key) ?? [];
        if (!cards.includes(card)) cards.push(card);
        index.set(key, cards);
    };
    for (const card of characters) {
        if (!canBindPortrait(card)) continue;
        const displayName = getCharacterDisplayName(card).trim().toLowerCase();
        for (const name of getCharacterNames(card)) {
            const key = name.toLowerCase();
            add(key === displayName ? byDisplayName : byOtherName, key, card);
        }
    }
    return writtenName => {
        const key = String(writtenName ?? '').trim().toLowerCase();
        if (!key) return null;
        const exact = byDisplayName.get(key);
        if (exact?.length === 1) return exact[0];
        if (exact?.length > 1) return null;
        const other = byOtherName.get(key);
        return other?.length === 1 ? other[0] : null;
    };
}

// Whether a member answers to the written name by its own name, an alias or its solo card's
// names, rather than only as whole words within one of them.
function castMemberIsNamed(member, solo, writtenName) {
    if (sameName(member.name, writtenName) || (member.aliases ?? []).some(alias => sameName(alias, writtenName))) return true;
    return !!solo && characterMatchesName(solo, writtenName, { caseInsensitive: true });
}

/**
 * Finds the solo card behind a cast member of the open card, for names written in its tracker.
 * @param {object} character The open card, which declares a cast
 * @param {object[]|undefined} characters The character library
 * @returns {(writtenName: string) => { member: object|null, card: object|null }|null} The member
 *   the name means and its solo card (null when unlinked, deleted or ambiguous); `member: null`
 *   with another card the name is exactly, when a member only held it as whole words; or null
 *   when the name is not a cast member.
 */
function createCastLookup(character, characters) {
    const library = Array.isArray(characters)
        ? characters.filter(entry => entry !== character && !(character.avatar && entry?.avatar === character.avatar))
        : [];
    let findLibraryCard = null;
    const found = new Map();
    return writtenName => {
        const key = String(writtenName ?? '').trim().toLowerCase();
        if (!found.has(key)) {
            const member = findCastMember(character, writtenName, library);
            const solo = member ? resolveCastMember(member, library) : null;
            let match = member ? { member, card: canBindPortrait(solo) ? solo : null } : null;
            if (member && !castMemberIsNamed(member, solo, writtenName)) {
                // 'Lee' within a member called 'Mira Lee' gives way to a card actually called Lee.
                findLibraryCard ??= createLibraryLookup(library);
                const named = findLibraryCard(writtenName);
                if (named && named !== solo) match = { member: null, card: named };
            }
            found.set(key, match);
        }
        return found.get(key);
    };
}

/**
 * Finds the card with a cast that sent a group chat message. A group has no open card,
 * so its cast members' portraits come from the card that wrote the message.
 * @param {object} [message] Chat message
 * @param {object[]} [characters] The character library
 * @returns {object|null}
 */
export function findCastSpeaker(message, characters) {
    const avatar = message?.original_avatar;
    if (!avatar || message.is_user || message.is_system || !Array.isArray(characters)) return null;
    const speaker = characters.find(character => character?.avatar === avatar);
    return speaker && getCharacterCast(speaker).length ? speaker : null;
}

/**
 * Points every tracker portrait URL at the card whose portrait it should show.
 * When the open card declares a cast, a name that means one of its members shows that
 * member's solo card, or no portrait when the solo card is missing, never the open card's.
 * Otherwise the open card answers first, for its Display name and its {{char}} name; when
 * `characters` is given, an entry naming another single card is bound to that card instead.
 * The server still checks the written name against the bound card before trusting the avatar,
 * except for cast members (`cast=1`), whose card was chosen here.
 * @param {string} html Message HTML
 * @param {object} [character] The card the chat is open on
 * @param {object[]} [characters] The character library
 * @returns {string}
 */
export function bindPortraitUrls(html, character, characters = undefined) {
    if (!html.includes('/thumbnail/portrait?')) return html;
    const current = canBindPortrait(character) ? character : null;
    const findCastCard = current && getCharacterCast(current).length ? createCastLookup(current, characters) : null;
    let findLibraryCard = null;
    return html.replace(/(["']|&quot;|&#39;)(\/thumbnail\/portrait\?)(.*?)\1/g, (match, quote, endpoint, query) => {
        const params = new URLSearchParams(query.replaceAll('&amp;', '&'));
        const writtenName = params.get('name');
        const castMatch = findCastCard?.(writtenName);
        if (castMatch?.member) {
            const solo = castMatch.card;
            params.set('char', solo ? getCharacterDisplayName(solo) : castMatch.member.name);
            if (solo) params.set('avatar', solo.avatar);
            else params.delete('avatar');
            const nickname = solo ? getCharacterNickname(solo) : '';
            if (nickname && !sameName(nickname, getCharacterDisplayName(solo))) params.set('nickname', nickname);
            else params.delete('nickname');
            params.set('cast', '1');
            return `${quote}${endpoint}${params.toString().replaceAll('&', '&amp;')}${quote}`;
        }
        params.delete('cast');
        // The open card answers first, as it did before other cards could be looked up.
        let card = castMatch?.card ?? (current && openCardAnswersTo(character, writtenName) ? current : null);
        if (!card && Array.isArray(characters)) {
            findLibraryCard ??= createLibraryLookup(characters);
            card = findLibraryCard(writtenName);
        }
        card ??= current;
        if (!card) return match;

        const displayName = getCharacterDisplayName(card);
        const nickname = getCharacterNickname(card);
        params.set('char', displayName);
        params.set('avatar', card.avatar);
        if (nickname && !sameName(nickname, displayName)) params.set('nickname', nickname);
        else params.delete('nickname');
        return `${quote}${endpoint}${params.toString().replaceAll('&', '&amp;')}${quote}`;
    });
}
