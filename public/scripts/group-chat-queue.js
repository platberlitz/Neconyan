/**
 * Who the user has lined up to answer next in a group chat, in order.
 * Pure helpers so the browser bar and the Node tests share one rule.
 */

/**
 * Adds a member to the end of the queue, or takes them out when already queued.
 * @param {string[]} queue Current queue of avatar ids
 * @param {string} avatar Member avatar id
 * @returns {string[]} New queue
 */
export function toggleQueuedSpeaker(queue, avatar) {
    const current = Array.isArray(queue) ? queue.filter(Boolean) : [];
    if (!avatar) return current;
    return current.includes(avatar) ? current.filter(item => item !== avatar) : [...current, avatar];
}

/**
 * Keeps queued members who can still speak, in their queued order, without repeats.
 * @param {string[]} queue Current queue of avatar ids
 * @param {string[]} allowed Members who can speak now
 * @returns {string[]}
 */
export function pruneSpeakerQueue(queue, allowed) {
    const open = new Set(Array.isArray(allowed) ? allowed : []);
    const seen = new Set();
    const result = [];
    for (const avatar of Array.isArray(queue) ? queue : []) {
        if (!avatar || seen.has(avatar) || !open.has(avatar)) continue;
        seen.add(avatar);
        result.push(avatar);
    }
    return result;
}

/**
 * One-based place of a member in the queue, or 0 when not queued.
 * @param {string[]} queue Current queue of avatar ids
 * @param {string} avatar Member avatar id
 * @returns {number}
 */
export function queuePosition(queue, avatar) {
    return Array.isArray(queue) ? queue.indexOf(avatar) + 1 : 0;
}
