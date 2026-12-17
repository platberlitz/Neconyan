/**
 * Per-group settings for members and new chats.
 * Kept free of DOM and app state so the browser, the server and tests share one copy.
 */

/**
 * A member's chattiness override for this group, or null when the group uses the card value.
 * @param {object} group Group record
 * @param {string} avatar Member avatar file name
 * @returns {number|null} 0 to 1
 */
export function getMemberChattinessOverride(group, avatar) {
    const overrides = group?.member_talkativeness;
    if (!overrides || typeof overrides !== 'object' || !avatar || !Object.hasOwn(overrides, avatar)) {
        return null;
    }
    const value = overrides[avatar];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

/**
 * How chatty a member is in this group: the group's override, then the card's talkativeness, then the fallback.
 * Natural order and the Scene Director's fallback roll against this value.
 * @param {object} group Group record
 * @param {string} avatar Member avatar file name
 * @param {{talkativeness?: unknown}|null|undefined} character Character card (only `talkativeness` is read)
 * @param {number} [fallback=0.5] Value for a card without a usable talkativeness
 * @returns {number}
 */
export function getMemberChattiness(group, avatar, character, fallback = 0.5) {
    const override = getMemberChattinessOverride(group, avatar);
    if (override !== null) {
        return override;
    }
    const card = character?.talkativeness;
    // The same reading Natural order has always used: a missing or unreadable value takes the default.
    return card === undefined || card === null || isNaN(Number(card)) ? fallback : Number(card);
}

/**
 * Sets, or with null clears, a member's chattiness override in place.
 * @param {object} group Group record
 * @param {string} avatar Member avatar file name
 * @param {number|null} value 0 to 1, or null to use the card value
 */
export function setMemberChattinessOverride(group, avatar, value) {
    if (!group || typeof group !== 'object' || !avatar) {
        return;
    }
    const overrides = group.member_talkativeness && typeof group.member_talkativeness === 'object' ? { ...group.member_talkativeness } : {};
    const number = Number(value);
    if (value === null || value === undefined || value === '' || !Number.isFinite(number)) {
        delete overrides[avatar];
    } else {
        overrides[avatar] = Math.min(1, Math.max(0, Math.round(number * 100) / 100));
    }
    group.member_talkativeness = overrides;
}

/**
 * Keeps only valid overrides for current members, for a group the server is about to create.
 * @param {unknown} value Submitted map
 * @param {string[]} members Member avatar file names
 * @returns {Record<string, number>}
 */
export function sanitizeMemberChattiness(value, members) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    const list = Array.isArray(members) ? members : [];
    return Object.fromEntries(Object.entries(value)
        .filter(([avatar, chattiness]) => list.includes(avatar) && typeof chattiness === 'number'
            && Number.isFinite(chattiness) && chattiness >= 0 && chattiness <= 1));
}

/**
 * Whether a plain send in List order carries on from the last speaker. Groups saved before this option stay off;
 * new groups are created with it on.
 * @param {object} group Group record
 * @returns {boolean}
 */
export function isListRotateEnabled(group) {
    return group?.list_rotate === true;
}

/**
 * The newest member reply in a chat, skipping the user's lines and system lines.
 * @param {object[]} messages Chat messages, oldest first, without the file header
 * @param {string[]} members Member avatar file names
 * @returns {string} Avatar file name, or '' when no member has spoken
 */
export function findLastGroupSpeaker(messages, members) {
    const list = Array.isArray(members) ? members : [];
    const history = Array.isArray(messages) ? messages : [];
    for (let index = history.length - 1; index >= 0; index--) {
        const message = history[index];
        if (!message || message.is_user || message.is_system) continue;
        if (message.original_avatar && list.includes(message.original_avatar)) return message.original_avatar;
    }
    return '';
}

/**
 * Who answers a plain send in List order. With carry-on switched off this is always the first available member.
 * With it on, it is the next available member in roster order after whoever spoke last; muted and away members are
 * stepped over without losing the place.
 * @param {object} group Group record (reads `members` and `list_rotate`)
 * @param {string[]} members Members who can answer now, in roster order
 * @param {object[]} chat Chat messages, oldest first, without the file header
 * @returns {string} Avatar file name, or '' when nobody can answer
 */
export function getListRotateNextAvatar(group, members, chat) {
    const available = Array.isArray(members) ? members.filter(Boolean) : [];
    if (!available.length) return '';
    if (!isListRotateEnabled(group)) return available[0];
    const roster = Array.isArray(group?.members) && group.members.length ? group.members : available;
    const last = findLastGroupSpeaker(chat, roster);
    const index = roster.indexOf(last);
    if (index === -1) return available[0];
    for (let step = 1; step <= roster.length; step++) {
        const candidate = roster[(index + step) % roster.length];
        if (available.includes(candidate)) return candidate;
    }
    return available[0];
}

/** Longest group greeting or scenario the server keeps on create. */
export const GROUP_OPENING_TEXT_LIMIT = 100000;

/**
 * How a new chat in this group opens: 'group' posts the group's own greeting, 'member' (the default, and what groups
 * saved before the option do) posts the first available member's card greeting.
 * @param {object} group Group record
 * @returns {'group'|'member'}
 */
export function getGroupGreetingMode(group) {
    return group?.greeting_mode === 'group' ? 'group' : 'member';
}

/**
 * The group's own greeting when it opens new chats with one; '' means use a member's greeting.
 * @param {object} group Group record
 * @returns {string}
 */
export function getGroupGreetingText(group) {
    return getGroupGreetingMode(group) === 'group' && typeof group?.greeting === 'string' ? group.greeting.trim() : '';
}

/**
 * The scenario for a group chat: the chat's own override, then the group's scenario, then the card's.
 * Blank or whitespace-only values are skipped.
 * @param {unknown} chatScenario `chat_metadata.scenario`
 * @param {unknown} groupScenario `group.scenario`
 * @param {unknown} cardScenario The speaking card's scenario
 * @returns {string}
 */
export function resolveGroupScenario(chatScenario, groupScenario, cardScenario) {
    for (const value of [chatScenario, groupScenario, cardScenario]) {
        if (typeof value === 'string' && value.trim()) return value;
    }
    return '';
}

/**
 * The group's own scenario, or '' when it has none.
 * @param {object} group Group record
 * @returns {string}
 */
export function getGroupScenario(group) {
    return typeof group?.scenario === 'string' && group.scenario.trim() ? group.scenario : '';
}

/**
 * Greeting and scenario fields for a group the server is about to create.
 * @param {object} body Submitted group
 * @returns {{greeting: string, greeting_mode: 'group'|'member', scenario: string}}
 */
export function sanitizeGroupOpening(body) {
    const text = value => typeof value === 'string' && value.length <= GROUP_OPENING_TEXT_LIMIT ? value : '';
    return { greeting: text(body?.greeting), greeting_mode: getGroupGreetingMode(body), scenario: text(body?.scenario) };
}
