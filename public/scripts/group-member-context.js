// Which group members' own context joins a turn's prompt. Shared by the page and the server,
// so it stays free of DOM and host state.
import { groupSceneCardMembers } from './group-chat-visibility.js';

/**
 * Members whose Character's Note and character lorebooks join a group turn: the speakers first,
 * then every other member still in the scene (not away) who is not muted.
 * @param {object} metadata Chat metadata
 * @param {object} group Group record
 * @param {string[]} [speakers] Avatars speaking this turn
 * @returns {string[]}
 */
export function groupContextMembers(metadata, group, speakers = []) {
    const members = Array.isArray(group?.members) ? group.members.filter(avatar => typeof avatar === 'string' && avatar) : [];
    const muted = Array.isArray(group?.disabled_members) ? group.disabled_members : [];
    const speaking = speakers.filter(avatar => members.includes(avatar));
    const present = groupSceneCardMembers(metadata, members, speaking).filter(avatar => !muted.includes(avatar));
    return [...new Set([...speaking, ...present])];
}

/** The avatar file name without its extension, as character lorebook links are keyed. */
export function avatarFileStem(avatar) {
    return String(avatar ?? '').replace(/\.[^/.]+$/, '');
}

/**
 * A card's character lorebooks: its own book, then the extra books linked to it.
 * @param {object} card Character card (the library entry or a card file)
 * @param {string} avatar Character avatar file name
 * @param {object[]} charLore `world_info.charLore`
 * @returns {string[]}
 */
export function characterLorebookNames(card, avatar, charLore) {
    const stem = avatarFileStem(avatar);
    const link = Array.isArray(charLore) ? charLore.find(item => item?.name === stem) : null;
    const extraBooks = Array.isArray(link?.extraBooks) ? link.extraBooks : [];
    const own = card?.data?.data?.extensions?.world ?? card?.data?.extensions?.world;
    return [...new Set([own, ...extraBooks].filter(name => typeof name === 'string' && name))];
}
