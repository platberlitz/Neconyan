import { characters, default_user_avatar, getCharacters, printCharactersDebounced, saveSettings } from '../../script.js';
import { extension_settings } from '../extensions.js';
import { power_user } from '../power-user.js';
import { tag_map, tags } from '../tags.js';
import { accountStorage } from '../util/AccountStorage.js';
import { getCardEntryExclusions, setCardEntryExclusions } from '../world-info-card-exclusions.js';
import { litterboxRequest } from './api.js';

const isEmpty = value => value === undefined || value === null || (Array.isArray(value) && !value.length);

/** Fills a place only while nothing newer is in it. */
function fill(record, key, value) {
    if (record && !isEmpty(value) && isEmpty(Object.hasOwn(record, key) ? record[key] : undefined)) record[key] = value;
}

function restoreTags(key, saved) {
    if (!Array.isArray(saved)) return;
    const known = new Set(tags.map(tag => tag.id));
    fill(tag_map, key, saved.filter(id => known.has(id)));
}

async function restoreCharacterLinks(avatar, linked) {
    restoreTags(avatar, linked.tags);
    for (const [key, value] of Object.entries(linked.accountStorage ?? {})) {
        if (accountStorage.getItem(key) === null) accountStorage.setItem(key, value);
    }
    if (linked.entryExclusions) {
        const { updateCardEntryExclusions } = await import('../world-info.js');
        await updateCardEntryExclusions(store => getCardEntryExclusions(store, avatar).length ? store : setCardEntryExclusions(store, avatar, linked.entryExclusions));
    }
    if (linked.quickReplies) {
        const { quickReplyApi } = await import('../extensions/quick-reply/index.js');
        const settings = quickReplyApi?.settings;
        if (settings && !settings.characterConfigs[avatar]?.setList?.length) {
            const { QuickReplyConfig } = await import('../extensions/quick-reply/src/QuickReplyConfig.js');
            settings.characterConfigs[avatar] = QuickReplyConfig.from(structuredClone(linked.quickReplies));
            settings.characterConfigs[avatar].scope = 'character';
            settings.save();
        }
    }
    if (linked.galleryFolder) {
        extension_settings.gallery ??= {};
        extension_settings.gallery.folders ??= {};
        fill(extension_settings.gallery.folders, avatar, linked.galleryFolder);
    }
    if (linked.attachments) {
        extension_settings.character_attachments ??= {};
        fill(extension_settings.character_attachments, avatar, linked.attachments);
    }
    if (linked.regexAllowed) {
        const { allowScopedScripts } = await import('../extensions/regex/engine.js');
        allowScopedScripts({ avatar });
    }
}

function restorePersona(avatar, { name, description, default: wasDefault }) {
    fill(power_user.personas, avatar, name);
    fill(power_user.persona_descriptions, avatar, description);
    if (wasDefault && (!power_user.default_persona || power_user.default_persona === default_user_avatar)) power_user.default_persona = avatar;
}

/** Links the page knows how to write, by kind. A kind that is missing here keeps waiting on the server. */
const writers = {
    character: answer => restoreCharacterLinks(answer.origin.avatar, answer.linked),
    group: answer => restoreTags(answer.origin.groupId, answer.linked.tags),
    lorebook: async answer => {
        if (!answer.linked.lorebookLinks) return;
        // A copy under a new name is another book. Everything linked before may use the one that took the name.
        if (answer.renamedFrom) {
            answer.report.push({ code: 'lorebook-links-dropped' });
            return;
        }
        const { restoreLorebookLinks } = await import('../lorebook-link-cleanup.js');
        for (const name of await restoreLorebookLinks(answer.name, answer.linked.lorebookLinks)) answer.report.push({ code: 'link-taken', name });
    },
    // A copy beside a live Agent stays switched off, or both would run.
    agent: async answer => (await import('../extensions/in-chat-agents/agent-store.js')).adoptRestoredAgent(answer.recordId, answer.renamedFrom ? [] : answer.linked.chatTypes),
    persona: answer => { if (answer.linked.persona) restorePersona(answer.name, answer.linked.persona); },
};

/** Shows the restored thing in the app without a reload. */
async function showRestored(answer) {
    switch (answer.kind) {
        case 'character':
        case 'group':
        case 'chat':
        case 'group-chat':
            await getCharacters();
            printCharactersDebounced();
            break;
        case 'lorebook':
            await (await import('../world-info.js')).updateWorldInfoList();
            break;
        case 'preset':
            if (answer.preset) (await import('../preset-manager.js')).getPresetManager(answer.origin.apiId)?.updateList(answer.name, answer.preset, { select: false });
            break;
        case 'background':
            await (await import('../backgrounds.js')).getBackgrounds();
            break;
        case 'persona':
            await (await import('../personas.js')).getUserAvatars();
            break;
        case 'agent':
            await (await import('../extensions/in-chat-agents/agent-store.js')).adoptRestoredAgent(answer.recordId);
            globalThis.dispatchEvent(new CustomEvent('neconyan:agent-restored', { detail: { id: answer.recordId } }));
            break;
        case 'agent-group':
            await (await import('../extensions/in-chat-agents/agent-store.js')).adoptRestoredGroup(answer.recordId);
            globalThis.dispatchEvent(new CustomEvent('neconyan:agent-kit-restored'));
            break;
        case 'conversation-dm':
        case 'conversation-group':
            await (await import('../neconyan-conversation/store-sync.js')).adoptConversationRestore(answer.conversation?.scope);
            break;
        case 'story':
            globalThis.dispatchEvent(new CustomEvent('neconyan:story-restored', { detail: { id: answer.recordId, title: answer.name } }));
            break;
    }
}

/**
 * Finishes a restore on the page. The server keeps the links until they are saved, so a page closed half-way
 * gets the same answer again from the next list.
 */
export async function applyRestoreAnswer(answer) {
    const needsLinks = Object.keys(answer.linked ?? {}).some(key => !['notebooks', 'defaultMarker', 'conversationLinks', 'background'].includes(key));
    if (needsLinks && writers[answer.kind]) {
        await writers[answer.kind](answer);
        if (!await saveSettings(0, { returnResult: true })) throw new Error('The restored links could not be saved.');
        await litterboxRequest('/restore/done', { id: answer.id });
    }
    await showRestored(answer);
    window.dispatchEvent(new CustomEvent('neconyan:litterbox-restored', { detail: { kind: answer.kind, id: answer.id, origin: answer.origin ?? null, partial: answer.partial === true } }));
}

export const findCharacter = avatar => characters.findIndex(character => character.avatar === avatar);
