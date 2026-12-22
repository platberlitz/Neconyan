import { collectGroupConversationMemorySummaries, collectSoloConversationMemorySummary } from '../../public/scripts/neconyan-conversation/memory-utils.js';
import { getCurrentActivityFromSchedule } from '../../public/scripts/neconyan-conversation/schedule-utils.js';
import { getCharacterData } from '../endpoints/conversation-generation.js';
import { unScopeConversationStorageKey } from '../endpoints/conversation-utils.js';
import { isNeconyanAssistant } from '../../public/scripts/neconyan-assistant-knowledge.js';
import { collectConversationPartnerAvatars } from '../../public/scripts/neconyan-conversation/partners-utils.js';

/**
 * Whether a Conversation request on a saved connection profile expands its macros. The built-in
 * assistants write and explain macros, so what they read stays as written.
 */
export function expandsConversationMacros(snapshot) {
    return !isNeconyanAssistant(snapshot.macros?.extra?.character);
}

/** Resolve saved context inside the captured persona, using the user's timezone rather than the server's. */
export async function buildSavedConversationContext(request, current, target, character, settings, timeZone, now, { speakerAvatar = target.avatar } = {}) {
    const characters = {};
    for (const [key, value] of Object.entries(current.store.characters)) {
        const local = unScopeConversationStorageKey(key, target.personaId);
        if (local !== null) characters[local] = value;
    }
    const speakers = [{ avatar: speakerAvatar, name: character.name }];
    const group = current.group;
    const others = group ? [...new Set(group.members || [])] : [target.avatar, ...collectConversationPartnerAvatars(target.avatar, settings, current.branch?.messages || [])];
    for (const avatar of others.slice(0, 32)) {
        if (avatar === speakerAvatar || group?.disabled_members?.includes(avatar)) continue;
        let member;
        try { member = await getCharacterData(request, avatar, { allowOverride: false, requireExisting: avatar !== target.avatar }); } catch { continue; }
        speakers.push({ avatar, name: member.name });
    }
    const schedule = characters[speakerAvatar]?.schedule;
    let lifeContext = '';
    if (schedule) {
        const activity = getCurrentActivityFromSchedule(schedule, `${target.personaId}\u001f${speakerAvatar}`, new Date(now),
            new Map(Object.entries(current.store.runtimeStatusOverrides || {})), timeZone);
        const timeLabel = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(now);
        lifeContext = `Current life context: It is ${timeLabel} for ${character.name}, who is currently ${activity.activity} (status: ${activity.status}). Let this naturally color your availability, mood, and what you mention. Stay in this moment of your day.`;
    }
    return { speakers, context: {
        partnerNames: speakers.slice(1).map(speaker => speaker.name), lifeContext,
        soloMemory: settings.include_related_memory && target.groupId ? collectSoloConversationMemorySummary(characters, speakerAvatar) : null,
        groupMemories: settings.include_related_memory && !target.groupId ? collectGroupConversationMemorySummaries(characters, speakerAvatar, {
            groups: current.store.groups, personaId: target.personaId, max: 4,
        }) : [],
    } };
}
