import {
    characters, chat, getMediaDisplay, getMediaIndex, getMessageTextHTML, getThumbnailUrl,
    name1, name2, this_chid, unshallowCharacter, user_avatar,
} from '../../script.js';
import { MEDIA_DISPLAY, MEDIA_TYPE } from '../constants.js';
import { groups, selected_group } from '../group-chats.js';
import { t } from '../i18n.js';

// Hidden and system messages stay out, as they do in the readable export.
const shownMessages = () => [...chat.entries()].filter(([, message]) => message && !message.is_system);

export const countMessages = () => shownMessages().length;

const openGroup = () => selected_group ? groups.find(group => group.id === selected_group) : null;

export const chatName = () => String(openGroup()?.name || name2 || '').trim();

function faceOf(message) {
    if (message.force_avatar) return message.force_avatar;
    if (message.is_user) return user_avatar ? getThumbnailUrl('persona', user_avatar) : null;
    const avatar = characters[this_chid]?.avatar;
    return avatar && avatar !== 'none' ? getThumbnailUrl('avatar', avatar) : null;
}

function attachments(message) {
    const media = Array.isArray(message.extra?.media) ? message.extra.media : [];
    const shown = getMediaDisplay(message) === MEDIA_DISPLAY.GALLERY ? media.slice(getMediaIndex(message)).slice(0, 1) : media;
    const pictures = shown.filter(item => item?.url && item.type === MEDIA_TYPE.IMAGE).map(item => item.url);
    const notes = shown.filter(item => item?.url && item.type !== MEDIA_TYPE.IMAGE).map(() => t`Video or sound left out`);
    // File names can say more than their owner means to, so only the fact that one was attached is kept.
    if (message.extra?.files?.length) notes.push(t`Attached file left out`);
    return { pictures, notes };
}

export function collectMessages() {
    return shownMessages().map(([messageId, message]) => ({
        name: String(message.name || (message.is_user ? name1 : name2) || '').trim(),
        mine: !!message.is_user,
        html: getMessageTextHTML(message, { messageId, updateGreeting: false }),
        face: faceOf(message),
        ...attachments(message),
    }));
}

export async function collectCards() {
    const members = openGroup()?.members;
    const indexes = members
        ? members.map(avatar => characters.findIndex(character => character.avatar === avatar))
        : [Number(this_chid)];
    const cards = [];
    for (const index of indexes) {
        if (!characters[index]) continue;
        await unshallowCharacter(index);
        const character = characters[index];
        const fill = text => String(text || '').replace(/\{\{char\}\}|<BOT>/gi, () => character.name).replace(/\{\{user\}\}|<USER>/gi, () => name1).trim();
        const sections = [
            [t`Description`, character.description],
            [t`Personality`, character.personality],
            [t`Scenario`, character.scenario],
        ].map(([label, text]) => ({ label, text: fill(text) })).filter(section => section.text);
        if (sections.length) cards.push({ name: character.name, sections });
    }
    return cards;
}
