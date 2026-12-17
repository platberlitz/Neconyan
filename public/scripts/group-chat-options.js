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
