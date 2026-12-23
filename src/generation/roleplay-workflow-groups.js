import { roleplayError, roleplayHash, withRoleplayAccount } from '../roleplay-store.js';
import { characterMatchesName, getCharacterChatName, getCharacterNames } from '../character-names.js';
import { assertRoleplaySourceLocked, readRoleplayEntityLocked } from './roleplay-source.js';
import { savedGroupAwayMembers, savedGroupReplyAudience, savedGroupReplyTarget } from './roleplay-group-scene.js';
import { groupScenePrompt, readGroupScene } from '../../public/scripts/group-chat-visibility.js';
import { buildGroupSpeakerStops, buildOwnLinesReminder, getGroupActivationStrategy, getOtherMemberNames,
    isAddressedToEntireGroup, isKeepOwnLinesEnabled } from '../../public/scripts/group-chat-scene.js';
import { buildNarratorReminder, getGroupMemberRole } from '../../public/scripts/group-chat-roles.js';
import { getListRotateNextAvatar, getMemberChattiness } from '../../public/scripts/group-chat-options.js';
import { MAX_DIRECTOR_REASON_LENGTH } from '../../public/scripts/group-chat-turn-state.js';
import { captureChatProfile } from './profiles.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const invalid = message => { throw roleplayError('ROLEPLAY_WORKFLOW_INVALID', message, 409); };
const MAX_SPEAKERS = 64;

/** A member's saved Chat Completion profile, frozen for this turn; never a silent fallback to the chat's connection. */
function memberConnection(directories, group, avatar, name) {
    const profileId = group.member_profiles?.[avatar];
    if (profileId === undefined || profileId === null || profileId === '') return null;
    if (typeof profileId !== 'string' || profileId.length > 256) invalid('A saved group connection profile is invalid.');
    let binding;
    try {
        binding = captureChatProfile(directories, profileId.trim());
    } catch (error) {
        invalid(formatLocaleSlots(uiText('${0}\'s connection profile is unavailable: ${1} Pick another profile or the chat\'s connection.'), name, error?.message || 'it could not be read.'));
    }
    return { kind: 'profile', ...binding };
}

function draw(random) {
    const value = random();
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) invalid('The saved group speaker draw is invalid.');
    return value;
}

function shuffle(items, random) {
    const list = [...items];
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(draw(random) * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
}

function mentions(name, text) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    return new RegExp(`(^|[^\\p{L}\\p{N}_])@?${escaped}([^\\p{L}\\p{N}_]|$)`, 'iu').test(text);
}

function contextPrompt(name, targetName = '') {
    const targetText = targetName ? ` The immediate call or message is directed at ${name} by ${targetName}; ${name} should answer ${targetName}.` : '';
    return `[Group context: write only as ${name}. Pay attention to who addressed whom in the recent chat. If the user calls for ${name}, answer the user. If another character calls for ${name}, answer that character. Characters may also talk to each other naturally when the context calls for it.${targetText}]`;
}

/**
 * The saved group context for one speaker, with the Keep own lines sentence that names the user once their persona is known.
 * @param {{ contextPrompt?: string, ownLines?: string[], name?: string, narrator?: true }} speaker Captured speaker
 * @param {string} userName The user's persona name
 * @returns {string}
 */
export function groupSpeakerContextPrompt(speaker, userName) {
    const prompt = typeof speaker?.contextPrompt === 'string' ? speaker.contextPrompt : '';
    // The Narrator gets the page's Narrator / GM reminder in place of the member context.
    if (speaker?.narrator === true) return [buildNarratorReminder(userName), prompt].filter(Boolean).join('\n');
    if (!Array.isArray(speaker?.ownLines) || !speaker.ownLines.length) return prompt;
    const reminder = buildOwnLinesReminder(speaker.name, speaker.ownLines, userName);
    const end = prompt.indexOf(']\n') >= 0 ? prompt.indexOf(']\n') : prompt.length - 1;
    if (!reminder || prompt[end] !== ']') return prompt;
    return `${prompt.slice(0, end)}${reminder}${prompt.slice(end)}`;
}

function memberName(lease, cards, avatar) {
    if (cards.has(avatar)) return cards.get(avatar).name;
    try {
        const card = readRoleplayEntityLocked(lease, 'character', avatar).data;
        return getCharacterChatName(card) || avatar;
    } catch {
        return avatar;
    }
}

/** The page's scene line, written only once someone has used the Scene strip in this chat. */
function groupSceneLine(lease, metadata, members, cards) {
    if (!metadata?.group_scene) return '';
    return groupScenePrompt(readGroupScene(metadata, members), members.map(avatar => ({ avatar, name: memberName(lease, cards, avatar) })));
}

/** Freeze the exact enabled member order and model selection before paying for any speaker. */
export function captureRoleplayGroupSpeakers(base, account, source, { effect, forcedAvatars, selectedSpeakerAvatar,
    random = Math.random, generationId = Date.now(), directorReason = '' } = {}) {
    if (!source.locator?.group || !source.groupId || !['append', 'continue', 'swipe', 'replace'].includes(effect)
        || !Number.isSafeInteger(generationId) || generationId < 0) invalid('The accepted group turn is invalid.');
    if (typeof directorReason !== 'string' || directorReason.length > MAX_DIRECTOR_REASON_LENGTH
        || directorReason && (forcedAvatars === undefined || effect !== 'append')) invalid('The Scene Director note is invalid.');
    const reason = directorReason.trim();
    return withRoleplayAccount(base, account, lease => {
        const saved = assertRoleplaySourceLocked(lease, source, { effect });
        const group = readRoleplayEntityLocked(lease, 'group', source.groupId).data;
        if (!Array.isArray(group.members) || !Array.isArray(group.disabled_members ?? [])
            || new Set(group.members).size !== group.members.length || group.members.length > MAX_SPEAKERS) {
            invalid('The saved group has no bounded unique speaker list.');
        }
        // Members marked away in the saved scene cannot be picked, as in the page.
        const metadata = saved.records[0]?.chat_metadata;
        const away = savedGroupAwayMembers(metadata, group.members);
        // A whisper turn is answered only by the members it is whispered to, as in the page.
        const whisper = effect === 'append' ? readGroupScene(metadata, group.members).whisper_to : [];
        const enabled = group.members.filter(avatar => !group.disabled_members?.includes(avatar) && !away.includes(avatar)
            && (!whisper.length || whisper.includes(avatar)));
        if (!enabled.length) invalid(whisper.length ? uiText('Nobody the whisper is for can answer it.') : uiText('The group has no enabled saved speakers.'));
        const cards = new Map(enabled.map(avatar => {
            const card = readRoleplayEntityLocked(lease, 'character', avatar).data;
            const name = getCharacterChatName(card);
            if (typeof name !== 'string' || !name.trim()) invalid('An enabled group member has no saved name.');
            return [avatar, { name, card }];
        }));
        const last = saved.records.at(-1);
        const freshUser = last?.is_user === true && effect === 'append';
        const text = typeof last?.mes === 'string' ? last.mes : '';
        const wholeGroup = freshUser && isAddressedToEntireGroup(text);
        let selected;
        if (forcedAvatars !== undefined) {
            if (!Array.isArray(forcedAvatars) || !forcedAvatars.length || forcedAvatars.length > MAX_SPEAKERS
                || forcedAvatars.some(avatar => !enabled.includes(avatar)) || new Set(forcedAvatars).size !== forcedAvatars.length) {
                invalid('The forced group speakers are not distinct enabled members.');
            }
            selected = [...forcedAvatars];
        } else if (effect !== 'append') {
            const record = saved.records[(effect === 'replace' ? source.range?.start : source.message?.index) + 1];
            const avatar = record?.original_avatar || enabled.find(member => characterMatchesName(cards.get(member).card, record?.name));
            if (!avatar || !enabled.includes(avatar) || selectedSpeakerAvatar && selectedSpeakerAvatar !== avatar) {
                invalid('The selected group message no longer belongs to an enabled speaker.');
            }
            selected = [avatar];
        } else if (wholeGroup || whisper.length) selected = [...enabled];
        else {
            const addressed = enabled.find(avatar => getCharacterNames(cards.get(avatar).card).some(candidate => mentions(candidate, text)));
            if (addressed) selected = [addressed];
            else if (selectedSpeakerAvatar !== undefined) {
                if (!enabled.includes(selectedSpeakerAvatar)) invalid('The selected group speaker is disabled or missing.');
                selected = [selectedSpeakerAvatar];
            } else {
                const strategy = getGroupActivationStrategy(group);
                // List order starts at the first member, or carries on from the last speaker when the group says so.
                if (strategy === 1) selected = [getListRotateNextAvatar(group, enabled, saved.records.slice(1))];
                else if (strategy === 3) {
                    const spoken = [];
                    for (const message of saved.records.slice(1).reverse()) {
                        if (message.is_user) break;
                        if (!message.is_system && enabled.includes(message.original_avatar)) spoken.push(message.original_avatar);
                    }
                    const available = enabled.filter(avatar => !spoken.includes(avatar));
                    const lastAvatar = enabled.includes(last?.original_avatar) ? last.original_avatar : '';
                    const pool = available.length ? available : enabled.length > 1 && lastAvatar
                        ? enabled.filter(avatar => avatar !== lastAvatar) : enabled;
                    selected = [pool[Math.floor(draw(random) * pool.length)]];
                } else if (strategy === 2 && !freshUser) selected = [shuffle(enabled, random)[0]];
                else if (strategy === 0 || strategy === 4) {
                    const banned = !freshUser && !group.allow_self_responses && !last?.is_user ? last?.name : null;
                    const isBanned = avatar => Boolean(banned && characterMatchesName(cards.get(avatar).card, banned, { caseInsensitive: true }));
                    const mentioned = enabled.filter(avatar => !isBanned(avatar)
                        && getCharacterNames(cards.get(avatar).card).some(candidate =>
                            candidate.split(/\W+/u).some(word => word && text.toLowerCase().includes(word.toLowerCase()))));
                    const shuffled = shuffle(enabled, random);
                    // The group's chattiness for a member wins over the card, as on the page.
                    const chatty = shuffled.filter(avatar => !isBanned(avatar)
                        && getMemberChattiness(group, avatar, { talkativeness: cards.get(avatar).card.data?.extensions?.talkativeness
                            ?? cards.get(avatar).card.talkativeness }, 0.5) >= draw(random));
                    const pool = [...new Set([...mentioned, ...chatty])];
                    selected = [pool[0] ?? shuffled.find(avatar => !isBanned(avatar)) ?? shuffled[0]];
                } else invalid('Manual group selection needs an explicit saved speaker.');
            }
        }
        if (effect !== 'append' && selected.length !== 1) invalid('An anchored group edit needs its original speaker.');
        if (effect !== 'append') {
            const record = saved.records[(effect === 'replace' ? source.range?.start : source.message?.index) + 1];
            const original = record?.original_avatar || enabled.find(member => characterMatchesName(cards.get(member).card, record?.name));
            if (original !== selected[0]) invalid('A group edit cannot change the saved message speaker.');
        }
        const targetName = selected.length === 1 && getCharacterNames(cards.get(selected[0]).card).some(candidate => mentions(candidate, text))
            ? last?.is_user ? 'the user' : last?.name || 'another character' : '';
        const sceneLine = groupSceneLine(lease, metadata, group.members, cards);
        const whisperNames = whisper.map(avatar => memberName(lease, cards, avatar));
        // Keep own lines names every member, as the page does, and leaves the Narrator's lines alone.
        const memberNames = isKeepOwnLinesEnabled(group) ? group.members.map(avatar => memberName(lease, cards, avatar)) : [];
        const speakers = selected.map((avatar, index) => {
            const name = cards.get(avatar).name;
            const narrator = getGroupMemberRole(group, { avatar, data: cards.get(avatar).card.data }) === 'narrator';
            const ownLines = memberNames.length && !narrator ? getOtherMemberNames(memberNames, name) : [];
            const stops = ownLines.length ? buildGroupSpeakerStops(group, memberNames, name) : [];
            const connection = memberConnection(base.directories, group, avatar, name);
            const modelOverride = connection ? '' : group.member_models?.[avatar] ?? '';
            if (typeof modelOverride !== 'string' || modelOverride.length > 256) invalid('A saved group model override is invalid.');
            // Only the first speaker can answer a line they missed; each later one answers the reply before them.
            const hears = index === 0 && effect === 'append' && group.hear_reply_target !== false
                ? savedGroupReplyTarget(saved.records, avatar) : null;
            return { avatar, name, modelOverride: modelOverride.trim(), ...(connection ? { connection } : {}),
                contextPrompt: [narrator ? '' : contextPrompt(name, targetName), sceneLine].filter(Boolean).join('\n'),
                audience: savedGroupReplyAudience(metadata, group.members, avatar),
                ...(whisperNames.length ? { whisper: whisperNames } : {}), ...(hears !== null ? { hears } : {}),
                ...(ownLines.length ? { ownLines, stops } : {}), ...(narrator ? { narrator: true } : {}) };
        });
        const value = { version: 1, groupId: source.groupId, sourceHash: roleplayHash(source),
            generationId, speakers, strategy: getGroupActivationStrategy(group), ...(reason ? { directorReason: reason } : {}) };
        return { ...value, hash: roleplayHash(value) };
    });
}
