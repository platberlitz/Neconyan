import path from 'node:path';
import { normalizeExtensionBootId } from '../../public/scripts/extension-boot-lifecycle/index.js';
import { CHATROOM_TEMPLATE_ID, getActiveCompanionResults, getAgentTemplateId, getExcludedCompanionPromptIds, isDiceRollerAgent } from '../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { companionExtraCharacterAvatars } from '../../public/scripts/extensions/in-chat-agents/companion/companion-prompts.js';
import { agentCollectionDirectory, readAgentCollection, readAgentRecordLocked } from '../in-chat-agent-storage.js';
import { roleplayError, roleplayHash, roleplayLease, saveRoleplayAccount, withRoleplayAccount } from '../roleplay-store.js';
import { readRoleplayEntityLocked } from './roleplay-source.js';
import { captureChatProfile } from './profiles.js';
import { readRoleplaySettingsJson } from './settings-cache.js';
import { isSettingsFileTooLarge, settingsTooLargeError } from '../settings-read-limit.js';
import { MAX_AGENT_FALLBACK_CONNECTIONS, agentNeedsModel, isNativeCompanion, nativeAgentDefinition } from './agent-definition.js';
import { uiText } from '../../public/scripts/ui-text.js';

const fail = message => roleplayError('ROLEPLAY_AGENT_SOURCE_CHANGED', message, 409);
const executionMode = value => ['single', 'sequential'].includes(value) ? value : 'parallel';

/** The caller holds the account lock. Only record identities and private-profile fingerprints are saved. */
export function captureRoleplayAgents(lease, settings, { group = false, serverPrompt = true, characterAvatars = [], historyAgentIds = [], hasHistory = false, forcedIds = [] } = {}) {
    return captureRoleplayAgentSet(lease, settings, { group, serverPrompt, characterAvatars, historyAgentIds, hasHistory, forcedIds }).policy;
}

/** Policy and runnable definitions come from the same protected, synchronous read. */
export function captureRoleplayAgentSet(lease, settings, { group = false, serverPrompt = true, characterAvatars = [], historyAgentIds = [], hasHistory = false, forcedIds = [] } = {}) {
    const empty = { policy: null, definitions: [] };
    if (!serverPrompt) return empty;
    const { scope } = roleplayLease(lease);
    const extensions = settings.extension_settings ?? {};
    const global = extensions.inChatAgents?.globalSettings ?? {};
    const disabled = global.enabled === false || extensions.disabledExtensions?.map(normalizeExtensionBootId).includes('in-chat-agents');
    if (!Array.isArray(forcedIds) || forcedIds.length > 512 || forcedIds.some(id => typeof id !== 'string' || !id)) throw fail('The requested manual Agents are invalid.');
    if (forcedIds.length && disabled) throw fail('Enable Agents before accepting this manual action.');
    if (disabled && !hasHistory) return empty;
    const directory = agentCollectionDirectory(scope.directories);
    const library = readAgentCollection(directory);
    if (library.errors.length) throw fail('The saved Agent library needs recovery before generation.');
    const scoped = global.separateRecentChats && global.scopedEnabledAgentIdsInitialized;
    const ids = global.enabledAgentIdsByChatType?.[group ? 'group' : 'individual'] ?? [];
    if (!Array.isArray(ids)) throw fail('The saved Agent enablement scope is invalid.');
    const agents = [], historyAgents = [], extraCharacters = new Map();
    const definitions = new Map(), cards = new Map();
    // Reuse a shared connection only during this synchronous capture. The next
    // capture must read it again so edits still invalidate accepted work.
    const bindings = new Map();
    const hiddenIds = Array.isArray(global.hiddenCompanionAgentIds) ? [...new Set(global.hiddenCompanionAgentIds.filter(id => typeof id === 'string'))] : [];
    for (const raw of library.records) {
        const enabled = !disabled && (forcedIds.includes(raw.id) || (scoped ? ids.includes(raw.id) : raw.enabled));
        if (!enabled && !historyAgentIds.includes(raw.id)) continue;
        const agent = nativeAgentDefinition(raw);
        const stored = readAgentRecordLocked(lease, 'agent', raw.id);
        if (!stored || roleplayHash(stored.record) !== roleplayHash(raw)) throw fail(uiText('An enabled Agent changed.'));
        const file = stored.file;
        let binding = null, fallbacks = [];
        if (enabled && !isDiceRollerAgent(agent) && (agentNeedsModel(agent) || forcedIds.includes(agent.id) && agent.prompt.trim())) {
            const profileId = agent.connectionProfile || (isNativeCompanion(agent) ? global.companionConnectionProfile : '')
                || global.connectionProfile || extensions.connectionManager?.selectedProfile || '';
            if (typeof profileId !== 'string') throw fail('An Agent model connection is invalid.');
            if (profileId) {
                if (!bindings.has(profileId)) bindings.set(profileId, captureChatProfile(scope.directories, profileId));
                binding = { kind: 'profile', ...bindings.get(profileId) };
            }
            fallbacks = captureFallbackBindings(scope.directories, bindings,
                isNativeCompanion(agent) ? global.companionConnectionFallbacks : global.connectionFallbacks, profileId);
        }
        const profile = extensions.connectionManager?.profiles?.find(item => item.id === binding?.profileId);
        const reference = { id: agent.id, revision: roleplayHash(raw), rawHash: file.rawHash, physical: file.physical, binding,
            order: agent.injection.order, profileLabel: String(profile?.name || binding?.profileId || ''), ...(fallbacks.length ? { fallbacks } : {}) };
        const fallbackDefinitions = fallbacks.map(fallback => ({ binding: fallback, profileLabel: String(extensions.connectionManager?.profiles
            ?.find(item => item.id === fallback.profileId)?.name || fallback.profileId) }));
        if (enabled) agents.push(reference);
        if (enabled) definitions.set(agent.id, { ...agent, binding, fallbacks: fallbackDefinitions, revision: reference.revision, profileLabel: reference.profileLabel });
        if (historyAgentIds.includes(raw.id)) historyAgents.push(reference);
        if (enabled && getAgentTemplateId(agent) === CHATROOM_TEMPLATE_ID) {
            for (const avatar of companionExtraCharacterAvatars(agent.settings.chatroomExtraCharacterAvatars)) {
                if (characterAvatars.includes(avatar) || extraCharacters.has(avatar)) continue;
                const character = readRoleplayEntityLocked(lease, 'character', avatar);
                if (character.changed) saveRoleplayAccount(lease);
                const { contentHash, physical } = character;
                const descriptor = Object.fromEntries(Object.entries(character).filter(([key]) => !['data', 'changed', 'kind', 'contentHash', 'physical'].includes(key)));
                extraCharacters.set(avatar, { avatar, descriptor, contentHash, physical });
                cards.set(avatar, character.data);
            }
        }
    }
    if (forcedIds.some(id => !agents.some(agent => agent.id === id))) throw fail(uiText('A requested manual Agent no longer exists.'));
    if (!agents.length && !hasHistory) return empty;
    agents.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const excludedCompanionPromptIds = [...getExcludedCompanionPromptIds(extensions)];
    const helperPrefill = global.helperPrefillMessages ?? '';
    const kimiPartialPrefill = global.kimiPartialPrefill ?? '';
    if (typeof kimiPartialPrefill !== 'string' || Buffer.byteLength(kimiPartialPrefill) > 64 * 1024) throw fail('The saved Agent partial prefill is invalid.');
    if (typeof helperPrefill !== 'string' || Buffer.byteLength(helperPrefill) > 64 * 1024) throw fail('The saved Agent helper messages are invalid.');
    const policy = { version: 1, group: Boolean(group), globalHash: roleplayHash(global), agents, historyAgents, hiddenIds,
        ...(excludedCompanionPromptIds.length ? { excludedCompanionPromptIds } : {}),
        characterAvatars, historyAgentIds, hasHistory, forcedIds, extraCharacters: [...extraCharacters.values()],
        appendMode: executionMode(global.appendAgentsExecutionMode),
        companionMode: executionMode(global.companionExecutionMode),
        concurrentCompanions: Boolean(global.companionConcurrentWithPostGen),
        // Saved settings without the choice keep running Companions after every group reply.
        ...(group && global.companionGroupCadence === 'turn' ? { groupCadence: 'turn' } : {}),
        reviewPostMain: global.postMainInterceptShowMessageFirst !== false,
        refusalGuard: global.promptTransformRefusalGuard !== false, helperPrefill, kimiPartialPrefill };
    if (global.companionAutoCleanupEnabled === true) {
        const value = global.companionAutoCleanupOlderNotes;
        const count = value === '' || value === null || value === undefined ? 3 : Number(value);
        policy.companionAutoCleanup = { enabled: true,
            olderNotesToKeep: Number.isFinite(count) ? Math.max(0, Math.min(1000, Math.trunc(count))) : 3 };
    }
    return { policy, definitions: agents.map(reference => {
        const agent = definitions.get(reference.id);
        agent.extraCharacterCards = [...cards].filter(([avatar]) => companionExtraCharacterAvatars(agent.settings.chatroomExtraCharacterAvatars).includes(avatar))
            .map(([, card]) => card);
        return agent;
    }) };
}

/** Up to ten saved fallback connections. A deleted profile is left out rather than stopping the reply. */
function captureFallbackBindings(directories, bindings, ids, primaryId) {
    if (!Array.isArray(ids)) return [];
    const unique = [...new Set(ids.filter(id => typeof id === 'string' && id && id !== primaryId))].slice(0, MAX_AGENT_FALLBACK_CONNECTIONS);
    return unique.flatMap(id => {
        try {
            if (!bindings.has(id)) bindings.set(id, captureChatProfile(directories, id));
        } catch {
            return [];
        }
        return [{ kind: 'profile', ...bindings.get(id) }];
    });
}

export function readRoleplayAgentsLocked(lease, policy) {
    const { scope } = roleplayLease(lease);
    let settings;
    try {
        settings = readRoleplaySettingsJson(path.join(scope.directories.root, 'settings.json'));
    } catch (error) {
        // A protected-file refusal keeps its original recovery error; malformed
        // JSON or a missing file keep this caller's Agent error.
        if (isSettingsFileTooLarge(error)) throw settingsTooLargeError();
        if (error?.code === 'ROLEPLAY_STORE_DAMAGED') throw error;
        throw fail('The saved Agent settings are unreadable.');
    }
    if (!settings) throw fail('The saved Agent settings are unreadable.');
    const current = captureRoleplayAgentSet(lease, settings, { group: policy.group, characterAvatars: policy.characterAvatars ?? [],
        historyAgentIds: policy.historyAgentIds ?? [], hasHistory: policy.hasHistory ?? false, forcedIds: policy.forcedIds ?? [] });
    if (roleplayHash(current.policy) !== roleplayHash(policy)) throw fail(uiText('The accepted Agents or their model connections have changed.'));
    return current.definitions;
}

/**
 * One fully checked read per job. Later callers in the same run reuse the
 * definitions captured by that check; an edit after it still blocks every paid
 * dispatch, because each Agent step re-captures the Agent set in its freshness
 * gate immediately before the request. Pass a fresh Map for each run and clear
 * it on the retry-once path.
 */
export function readRoleplayAgents(base, snapshot, cache) {
    if (!snapshot.agents) return [];
    if (cache?.has(snapshot.agents)) return cache.get(snapshot.agents);
    const agents = withRoleplayAccount(base, snapshot.account, lease => readRoleplayAgentsLocked(lease, snapshot.agents));
    cache?.set(snapshot.agents, agents);
    return agents;
}

export function agentHistorySources(records) {
    const ids = new Set();
    let hasHistory = false;
    for (const record of records.slice(1)) {
        for (const [id, result] of Object.entries(getActiveCompanionResults(record))) {
            if (result?.status === 'done' && result.includeInChatHistory) { ids.add(id); hasHistory = true; }
        }
        const scripts = record.extra?.inChatAgents;
        if (scripts?.regexScriptRefs?.length || scripts?.regexScripts?.length || scripts?.nativeRegexScripts?.length) hasHistory = true;
        for (const reference of scripts?.regexScriptRefs ?? []) if (typeof reference.agentId === 'string') ids.add(reference.agentId);
    }
    if (ids.size > 512) throw fail('The saved Agent history references exceed their limit.');
    return { hasHistory, historyAgentIds: [...ids] };
}

export function readRoleplayHistoryAgents(base, snapshot) {
    if (!snapshot.agents) return [];
    return withRoleplayAccount(base, snapshot.account, lease => {
        readRoleplayAgentsLocked(lease, snapshot.agents);
        return (snapshot.agents.historyAgents ?? []).map(reference => {
            const stored = readAgentRecordLocked(lease, 'agent', reference.id);
            if (!stored || roleplayHash(stored.record) !== reference.revision) throw fail('A saved Agent history source has changed.');
            return nativeAgentDefinition(stored.record);
        });
    });
}
