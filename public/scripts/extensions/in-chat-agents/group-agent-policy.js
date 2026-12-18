/**
 * Group chat rules for Agents: which member replies an Agent runs for, and how often Companions run.
 * Kept free of DOM and app state so the browser, the server and tests share one copy.
 */

import { getMemberChattiness } from '../../group-chat-options.js';
import { getGroupMemberRole } from '../../group-chat-roles.js';
import { canGroupMemberSee, readGroupScene } from '../../group-chat-visibility.js';

export const GROUP_CADENCE_TURN = 'turn';
export const GROUP_CADENCE_REPLY = 'reply';
export const GROUP_CADENCES = Object.freeze([GROUP_CADENCE_TURN, GROUP_CADENCE_REPLY]);
const GROUP_MEMBER_MODES = Object.freeze(['all', 'only', 'except']);

/**
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string} 'turn' or 'reply', or the fallback for anything else
 */
export function normalizeGroupCadence(value, fallback = GROUP_CADENCE_TURN) {
    return GROUP_CADENCES.includes(/** @type {string} */ (value)) ? /** @type {string} */ (value) : fallback;
}

/**
 * Agents settings loaded at startup. New installs run group Companions once per turn;
 * settings saved before that choice existed keep running them after every reply.
 * @param {Record<string, unknown>} saved
 * @returns {{settings: Record<string, unknown>, changed: boolean}}
 */
export function savedGroupCadenceSettings(saved) {
    if (GROUP_CADENCES.includes(/** @type {string} */ (saved?.companionGroupCadence))) return { settings: saved, changed: false };
    return { settings: { ...saved, companionGroupCadence: GROUP_CADENCE_REPLY }, changed: true };
}

/**
 * The cadence one Companion follows in a group chat.
 * @param {{companion?: {groupCadence?: unknown}}|null|undefined} agent
 * @param {unknown} globalCadence The Agents setting 'In group chats, run Companions'
 * @returns {string} 'turn' or 'reply'
 */
export function effectiveCompanionGroupCadence(agent, globalCadence) {
    const own = agent?.companion?.groupCadence;
    return GROUP_CADENCES.includes(/** @type {string} */ (own))
        ? /** @type {string} */ (own)
        : normalizeGroupCadence(globalCadence, GROUP_CADENCE_REPLY);
}

/**
 * The 'Run for' condition, or null when the Agent runs for every member.
 * @param {unknown} raw
 * @returns {{mode: string, avatars: string[], skipNarrator: boolean}|null}
 */
export function normalizeGroupMembersCondition(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const source = /** @type {{mode?: unknown, avatars?: unknown, skipNarrator?: unknown}} */ (raw);
    const avatars = Array.isArray(source.avatars)
        ? [...new Set(source.avatars.filter(avatar => typeof avatar === 'string' && avatar.trim()).map(avatar => avatar.trim()))]
        : [];
    const requested = GROUP_MEMBER_MODES.includes(/** @type {string} */ (source.mode)) ? /** @type {string} */ (source.mode) : 'all';
    const mode = requested !== 'all' && avatars.length ? requested : 'all';
    const skipNarrator = source.skipNarrator === true;
    if (mode === 'all' && !skipNarrator) {
        return null;
    }
    return { mode, avatars: mode === 'all' ? [] : avatars, skipNarrator };
}

/**
 * Whether an Agent with this condition runs for a reply by this member.
 * Members who left the group simply never match; an empty list runs for everyone.
 * @param {unknown} condition The Agent's conditions.groupMembers
 * @param {{avatar?: string, narrator?: boolean}|null|undefined} speaker
 * @returns {boolean}
 */
export function groupMembersAllow(condition, speaker) {
    const rule = normalizeGroupMembersCondition(condition);
    if (!rule || !speaker) {
        return true;
    }
    if (rule.skipNarrator && speaker.narrator === true) {
        return false;
    }
    const listed = Boolean(speaker.avatar) && rule.avatars.includes(String(speaker.avatar));
    if (rule.mode === 'only') {
        return listed;
    }
    if (rule.mode === 'except') {
        return !listed;
    }
    return true;
}

/**
 * Group members as {{group-cards}} describes them: muted, away, Narrator and chattiness.
 * @param {{members?: string[], disabled_members?: string[]}|null|undefined} group
 * @param {(avatar: string) => object|null|undefined} findCard Character card by avatar
 * @param {object|null|undefined} metadata Chat metadata, for who is away
 * @returns {{card: object|null|undefined, muted: boolean, away: boolean, narrator: boolean, talkativeness: number}[]}
 */
export function describeGroupCardMembers(group, findCard, metadata) {
    const members = Array.isArray(group?.members) ? group.members : [];
    const away = readGroupScene(metadata, members).away;
    return members.map(avatar => {
        const card = findCard(avatar);
        return {
            card,
            muted: Boolean(group?.disabled_members?.includes(avatar)),
            away: away.includes(avatar),
            narrator: getGroupMemberRole(group, { ...card, avatar }) === 'narrator',
            talkativeness: getMemberChattiness(group, avatar, { talkativeness: card?.data?.extensions?.talkativeness ?? card?.talkativeness }, 0.5),
        };
    });
}

/**
 * Who a Companion note made in a group chat may reach: the members who heard the reply and every line
 * and earlier note the Companion read for it. Also who was away, and whether the reply was a whisper.
 * @param {{members?: string[], source?: object, read?: object[], notes?: object[], rules?: object}} input
 * @returns {{by: string[], away: string[], private?: true}}
 */
export function describeCompanionGroupHearing({ members = [], source = null, read = [], notes = [], rules = {} } = {}) {
    const lines = [source, ...read].filter(Boolean);
    const by = members.filter(avatar => lines.every(message => canGroupMemberSee(message, avatar, rules))
        && notes.every(note => !Array.isArray(note?.groupHeard?.by) || note.groupHeard.by.includes(avatar)));
    const audience = source?.extra?.group_scene;
    const present = audience?.everyone !== true && Array.isArray(audience?.present) ? audience.present : members;
    return {
        by,
        away: members.filter(avatar => !present.includes(avatar)),
        ...(audience?.whisper_to?.length ? { private: true } : {}),
    };
}
