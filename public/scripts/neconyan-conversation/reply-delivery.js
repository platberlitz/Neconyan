import { extractCharacterReplyCommandParts, getCharacterReplyCommandMetadata, normalizeConversationOutputText } from './generation-utils.js';
import { getSpeakerPrefixMatch, stripSpeakerPrefixText } from './partners-utils.js';
import { getCharacterChatName } from '../character-names.js';

/**
 * The composer's split for text the person sends: blank lines make separate
 * messages and Shift+Enter line breaks stay inside one message.
 */
export function splitChatroomMessages(text) {
    const parts = String(text || '').split(/\n\s*\n+/).map(part => part.trim()).filter(Boolean);
    return parts.length ? parts : [String(text || '').trim()].filter(Boolean);
}

const OPENING_FENCE = /^(`{3,}|~{3,})/;

/**
 * One bubble per line of a model reply, the way a person sends several short
 * messages. A closed code fence stays whole with the lines inside it, because
 * a code block cut into single lines cannot be read. An opening fence with no
 * closing fence is ordinary text, so a stray fence line cannot glue the rest
 * of the reply into one bubble. The closing fence uses the same character and
 * is at least as long as the opening one, and an opening fence carries no
 * second run of its character, so a code span such as ```text``` is text.
 */
export function splitConversationReplyLines(text) {
    const lines = String(text || '').split(/\r?\n/);
    const bubbles = [];
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index].trim();
        if (!line) continue;
        const opening = OPENING_FENCE.exec(line);
        if (opening && !line.slice(opening[0].length).includes(opening[1][0])) {
            const closing = new RegExp(`^\\s*\\${opening[1][0]}{${opening[1].length},}\\s*$`);
            const end = lines.findIndex((candidate, at) => at > index && closing.test(candidate));
            if (end > index) {
                bubbles.push(lines.slice(index, end + 1).join('\n').trim());
                index = end;
                continue;
            }
        }
        bubbles.push(line);
    }
    return bubbles;
}

/** A group reply is cut where the speaker changes; the lines after a speaker name stay with that speaker. */
function splitReply(text, speakers, groupId) {
    const blocks = splitConversationReplyLines(text);
    if (groupId && blocks.length > 1 && blocks.some(block => getSpeakerPrefixMatch(block, speakers))) {
        return blocks.reduce((chunks, block) => {
            if (!chunks.length || getSpeakerPrefixMatch(block, speakers)) chunks.push(block);
            else chunks[chunks.length - 1] += `\n${block}`;
            return chunks;
        }, []);
    }
    return blocks;
}

function withCommands(extra, commands) {
    const result = { ...extra };
    delete result.conversation_commands;
    const metadata = getCharacterReplyCommandMetadata(commands);
    if (metadata) result.conversation_commands = metadata;
    return result;
}

/** Both hosts use the same bubble ordering and first-committed-bubble command boundary. */
export async function deliverConversationReply(rawText, settings, {
    fallbackSpeaker, groupId = '', extra = {}, getSpeakers = () => [],
    validateTarget = () => true, append, commitCommands, generateImage,
}) {
    const result = { text: [], posted: false };
    const referenced = new Set();
    const pendingCommands = [];
    const commitAfterPost = async () => {
        if (!result.posted) return;
        for (const { commands, avatar, chunk } of pendingCommands.splice(0)) await commitCommands(commands, avatar, { chunk });
    };
    const chunks = splitReply(rawText, groupId ? getSpeakers() : [], groupId);
    for (let chunk = 0; chunk < chunks.length; chunk++) {
        if (!validateTarget()) return result;
        const match = groupId ? getSpeakerPrefixMatch(chunks[chunk], getSpeakers()) : null;
        const speaker = match?.speaker || fallbackSpeaker;
        // Command arguments still need their quotes when the command parser reads them.
        const text = match ? match.text : stripSpeakerPrefixText(chunks[chunk], getCharacterChatName(speaker) || getCharacterChatName(fallbackSpeaker) || 'Character');
        const commands = extractCharacterReplyCommandParts(text, settings, { preserveCommandOnlyText: false });
        const messages = splitConversationReplyLines(commands.text).map(normalizeConversationOutputText).filter(Boolean);
        const speakerAvatar = speaker.avatar || fallbackSpeaker.avatar;
        if (!messages.length && (commands.scheduleUpdates.length || commands.reminders.length)) {
            pendingCommands.push({ commands, avatar: speakerAvatar, chunk });
            await commitAfterPost();
        }
        for (let bubble = 0; bubble < messages.length; bubble++) {
            const attachReplyReference = !referenced.has(speakerAvatar);
            const saved = await append(messages[bubble], speaker, {
                chunk, bubble, attachReplyReference, extra: withCommands(extra, bubble === 0 ? commands : null),
            });
            if (!saved) return result;
            if (attachReplyReference) referenced.add(speakerAvatar);
            result.text.push(messages[bubble]);
            result.posted = true;
            await commitAfterPost();
            if (bubble === 0 && (commands.scheduleUpdates.length || commands.reminders.length)) {
                await commitCommands(commands, speakerAvatar, { chunk });
            }
        }
        for (let image = 0; image < commands.selfieRequests.length; image++) {
            const attachReplyReference = !referenced.has(speakerAvatar);
            const saved = await generateImage(commands.selfieRequests[image], speaker, { chunk, image, attachReplyReference, extra });
            if (saved && attachReplyReference) referenced.add(speakerAvatar);
            result.posted = result.posted || saved;
            await commitAfterPost();
        }
    }
    return result;
}
