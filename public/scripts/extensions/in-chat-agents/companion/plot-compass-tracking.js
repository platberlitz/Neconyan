import { characters, getRequestHeaders } from '../../../../script.js';
import { eventSource, event_types } from '../../../events.js';
import { getContext } from '../../../extensions.js';
import { groups } from '../../../group-chats.js';
import { getStringHash } from '../../../macro-primitives.js';
import { areAgentsLoaded, getAgents, saveAgent } from '../agent-store.js';
import {
    copyPlotCompassChat,
    getPlotCompassScopeKey,
    listPlotCompassScopes,
    movePlotCompassCharacter,
    movePlotCompassChat,
} from './companion-shared.js';
import { getPlotCompassIdentity } from './plot-compass-context.js';
import { dropPlotCompassDrafts, hasPlotCompassDrafts } from './plot-compass-drafts.js';
import {
    getPendingPlotCompassRenames,
    isSamePlotCompassIdentity,
    movePlotCompassRename,
    recordPlotCompassRename,
} from './plot-compass-stamp.js';

const CREATED_CHAT_NAME = /\d{4}-\d{1,2}-\d{1,2}@\d{1,2}h\d{1,2}m\d{1,2}s/;

let refreshControls = () => {};
let settling = Promise.resolve();

function chatName(fileName) {
    return String(fileName ?? '').replace(/\.jsonl$/i, '');
}

async function updateScopes(change) {
    let failed = false;
    let changed = false;
    for (const agent of getAgents()) {
        if (change(agent.settings) === agent.settings) continue;
        try {
            await saveAgent(agent.id, {
                update: current => {
                    const settings = change(current.settings);
                    return settings === current.settings ? null : { ...current, settings };
                },
            });
            changed = true;
        } catch (error) {
            failed = true;
            console.warn('[In-Chat Agents] Saved objectives could not follow their chat yet.', error);
        }
    }
    if (changed) refreshControls();
    return !failed;
}

async function getExistingChatNames(identity) {
    if (identity.groupId) {
        const chats = groups.find(group => String(group.id) === String(identity.groupId))?.chats;
        return Array.isArray(chats) ? chats.map(chatName) : null;
    }
    const response = await fetch('/api/characters/chats', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ avatar_url: identity.avatar, simple: true }),
    });
    const files = response.ok ? await response.json() : null;
    return Array.isArray(files) ? files.map(file => chatName(file?.file_name)) : null;
}

// Objectives saved before chats and cards were followed can still sit under the old name. Each is moved only when
// one old name, and nothing that still exists, can own it.
function findRenamedAvatar(settings, identity) {
    if (identity.groupId || !identity.avatar || !CREATED_CHAT_NAME.test(identity.chatId ?? '')) return '';
    const live = new Set(characters.map(character => character.avatar));
    if (!live.has(identity.avatar)) return '';
    const matches = new Set(listPlotCompassScopes(settings)
        .filter(({ parts: [owner, avatar, chat] }) => owner === 'character' && chat === identity.chatId && !live.has(avatar))
        .map(({ parts }) => parts[1]));
    return matches.size === 1 ? [...matches][0] : '';
}

function findRenamedChat(settings, identity, metadata) {
    const currentKey = getPlotCompassScopeKey('chat', identity);
    if (!currentKey || metadata?.main_chat || !Number.isSafeInteger(metadata?.chat_id_hash)) return '';
    const [owner, ownerId] = JSON.parse(currentKey);
    const scopes = listPlotCompassScopes(settings);
    if (scopes.some(({ key }) => key === currentKey)) return '';
    const matches = scopes.filter(({ parts }) => parts[0] === owner && parts[1] === ownerId && parts[2]
        && getStringHash(parts[2]) === metadata.chat_id_hash);
    return matches.length === 1 ? matches[0].parts[2] : '';
}

async function recoverScopes() {
    const identity = getPlotCompassIdentity();
    if (!identity.chatId) return;
    const metadata = getContext().chatMetadata;
    const recoverAvatar = settings => {
        const avatar = findRenamedAvatar(settings, identity);
        return avatar ? movePlotCompassCharacter(settings, avatar, identity.avatar, { replace: false }) : settings;
    };
    await updateScopes(recoverAvatar);

    if (!getAgents().some(agent => findRenamedChat(agent.settings, identity, metadata))) return;
    const existing = await getExistingChatNames(identity);
    if (!existing?.includes(identity.chatId) || !isSamePlotCompassIdentity(identity, getPlotCompassIdentity())) return;
    await updateScopes(settings => {
        const chatId = findRenamedChat(settings, identity, metadata);
        return chatId && !existing.includes(chatId)
            ? movePlotCompassChat(settings, { ...identity, chatId }, identity, { replace: false })
            : settings;
    });
}

async function followRenames() {
    if (!areAgentsLoaded()) return;
    for (const rename of getPendingPlotCompassRenames()) {
        if (await updateScopes(settings => movePlotCompassRename(settings, rename))) rename.moved = true;
    }
}

function enqueue(task) {
    settling = settling.then(task).catch(error => {
        console.warn('[In-Chat Agents] Saved objectives could not be checked.', error);
    });
    return settling;
}

export function settlePlotCompassScopes() {
    return enqueue(async () => {
        await followRenames();
        if (areAgentsLoaded()) await recoverScopes();
    });
}

export function trackPlotCompassScopes(refresh) {
    refreshControls = refresh;
    eventSource.on(event_types.CHAT_RENAMED, ({ avatarId, groupId, oldFileName, newFileName } = {}) => {
        const owner = groupId ? { groupId: String(groupId) } : { avatar: avatarId };
        recordPlotCompassRename({ ...owner, chatId: chatName(oldFileName) }, { ...owner, chatId: chatName(newFileName) });
        return enqueue(async () => {
            await followRenames();
            // The chat was redrawn before this rename was known, so unsaved text is only found for it now.
            if (hasPlotCompassDrafts()) refreshControls();
        });
    });
    eventSource.on(event_types.CHARACTER_RENAMED, (oldAvatar, newAvatar) => {
        recordPlotCompassRename({ avatar: oldAvatar }, { avatar: newAvatar });
        return enqueue(followRenames);
    });
    eventSource.on(event_types.CHAT_COPIED, ({ from, to } = {}) => enqueue(async () => {
        await followRenames();
        if (areAgentsLoaded()) await updateScopes(settings => copyPlotCompassChat(settings, from, to));
    }));
    eventSource.on(event_types.CHAT_DELETED, (chatId, avatar) => {
        if (chatId && avatar) dropPlotCompassDrafts({ avatar, chatId });
    });
    eventSource.on(event_types.GROUP_CHAT_DELETED, chatId => {
        if (chatId) dropPlotCompassDrafts({ groupId: null, chatId });
    });
    eventSource.on(event_types.CHARACTER_DELETED, ({ character } = {}) => {
        if (character?.avatar) dropPlotCompassDrafts({ avatar: character.avatar });
    });
    eventSource.on(event_types.CHAT_CHANGED, () => void settlePlotCompassScopes());
}
