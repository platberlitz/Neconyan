/**
 * Recognises SillyTavern and SillyBunny group chat files. Kept free of page and server access.
 */

/** @typedef {{ name: string, avatar: string }} GroupChatSpeaker */

const GROUP_CHAT_HEADER = JSON.stringify({ chat_metadata: {}, user_name: 'unused', character_name: 'unused' });

function parseChatLine(line) {
    try {
        const record = JSON.parse(line);
        return record && typeof record === 'object' && !Array.isArray(record) ? record : null;
    } catch { return null; }
}

/**
 * Reads a chat file as a group chat. Group chats record which card wrote each reply; ordinary chats do so
 * only for single messages sent with /sendas, so every visible character reply has to name its card.
 * @param {string} text Contents of a .jsonl chat file
 * @returns {{ speakers: GroupChatSpeaker[], text: string } | null} Null when the file is an ordinary chat.
 * The text gains a header line when it had none, because the server reads the first line as the header.
 */
export function readGroupChatImport(text) {
    if (!text.includes('"original_avatar"')) return null;
    const records = text.split('\n').map(parseChatLine).filter(Boolean);
    const speakers = new Map();
    let hasVisibleReply = false;
    for (const record of records) {
        if (typeof record.mes !== 'string' || record.is_user || record.extra?.type === 'narrator') continue;
        const avatar = typeof record.original_avatar === 'string' ? record.original_avatar : '';
        if (!record.is_system) {
            if (!avatar) return null;
            hasVisibleReply = true;
        }
        if (avatar && !speakers.has(avatar)) speakers.set(avatar, { name: String(record.name ?? ''), avatar });
    }
    if (!hasVisibleReply) return null;
    const headerless = typeof records[0].mes === 'string' && !Object.hasOwn(records[0], 'chat_metadata');
    return { speakers: [...speakers.values()], text: headerless ? `${GROUP_CHAT_HEADER}\n${text}` : text };
}

/**
 * Finds the installed character for each speaker: by file name, then by a name only one character has.
 * @param {GroupChatSpeaker[]} speakers
 * @param {{ name: string, avatar: string }[]} characters Installed characters
 * @returns {{ members: string[], missing: string[] }} Member file names, and the names nobody could be found for
 */
export function matchGroupChatMembers(speakers, characters) {
    const members = new Set();
    const missing = new Set();
    for (const { name, avatar } of speakers) {
        const sameName = characters.filter(character => character.name === name);
        const match = characters.find(character => character.avatar === avatar) ?? (sameName.length === 1 ? sameName[0] : null);
        if (match) members.add(match.avatar);
        else missing.add(name || avatar);
    }
    return { members: [...members], missing: [...missing] };
}
