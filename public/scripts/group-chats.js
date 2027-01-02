import { Fuse } from '../lib.js';

import { roleplayLoadErrorMessage } from './roleplay-load-error.js';
import { offerRoleplayRecovery } from './roleplay-recovery-route.js';
import { getPendingChatNameCommit } from './chat-label.js';
import { characterMatchesName, getCharacterChatName, getCharacterNames, getCharacterNickname } from './character-names.js';
import {
    shuffle,
    onlyUnique,
    debounce,
    delay,
    isDataURL,
    createThumbnail,
    extractAllWords,
    saveBase64AsFile,
    PAGINATION_TEMPLATE,
    getBase64Async,
    resetScrollHeight,
    initScrollHeight,
    localizePagination,
    toggleDrawer,
    renderPaginationDropdown,
    paginationDropdownChangeHandler,
    uuidv4,
    getSortableDelay,
} from './utils.js';
import { ensureMewmoryMessageIds } from './mewmory/message-identity.js';
import { fingerprintMessages, rememberChatPatchBase, snapshotChatMessages } from './chat-patch-save.js';
import { prepareSavedRoleplayRegexDisplay } from './extensions/in-chat-agents/regex-display-ingress.js';
import { evaluateCharacterPurrks } from './purrks/model.js';
import { RA_CountCharTokens, humanizedDateTime, dragElement, favsToHotswap, getMessageTimeStamp } from './RossAscends-mods.js';
import { power_user, loadMovingUIState, sortEntitiesList } from './power-user.js';
import { getCurrentUserHandle } from './user.js';
import { debounce_timeout } from './constants.js';

import {
    chat,
    sendSystemMessage,
    printMessages,
    scrollReopenedChatToBottom,
    printCharacters,
    characters,
    default_avatar,
    clearChat,
    Generate,
    select_rm_info,
    setCharacterId,
    setCharacterName,
    setEditedMessageId,
    is_send_press,
    resetChatState,
    setSendButtonState,
    getCharacters,
    system_message_types,
    online_status,
    talkativeness_default,
    selectRightMenuWithAnimation,
    deleteLastMessage,
    showSwipeButtons,
    hideSwipeButtons,
    chat_metadata,
    updateChatMetadata,
    getThumbnailUrl,
    getThumbnailUrlForViewport,
    setMenuType,
    menu_type,
    select_selected_character,
    cancelTtsPlay,
    sendMessageAsUser,
    getBiasStrings,
    flushPendingChatSavesForNavigation,
    leaveCurrentChat,
    prepareOpenChatForDeletion,
    flushCharacterSaveDebounced,
    deactivateSendButtons,
    activateSendButtons,
    eventSource,
    event_types,
    getCurrentChatId,
    setCharacterSettingsOverrides,
    system_avatar,
    getRequestHeaders,
    refreshCsrfToken,
    sendChatImport,
    substituteParams,
    loadRoleplayChat,
    saveRoleplayChatRequest,
    carryServerWrites,
    setExternalAbortController,
    baseChatReplace,
    createLazyFields,
    depth_prompt_depth_default,
    loadItemizedPrompts,
    animation_duration,
    depth_prompt_role_default,
    shouldAutoContinue,
    unshallowCharacter,
    chatElement,
    ensureMessageMediaIsArray,
    syncCharacterMenuActiveEntity,
    incrementChatGeneration,
    getChatGeneration,
    name1,
    name2,
    main_api,
    CONNECT_API_MAP,
    generateRawData,
    extractMessageFromData,
    stopGeneration,
    this_chid,
} from '../script.js';
import { getQueuedChatSaveAbortReason } from './chat-save-guard.js';
import { mayStartReply } from './startup-gate.js';
import { getChatBackupSaveOptions } from './chat-backup-sequence.js';
import { roleplaySaveNotice, unconfirmedReplyNotice } from './roleplay-reply-notice.js';
import { clearSaveFailureNotice, groupChatSaveNoticeKey } from './save-failure-notices.js';
import { deletionSaveFailureMessage, markReportedSaveFailure, reportChatSaveFailure, saveFailureKind, settingsSaveFailureMessage } from './save-failure-wording.js';
import { beginRoleplaySave, confirmRoleplayOverwrite, finishRoleplaySave, rememberRoleplayRead, roleplayAccountStamp, sendRoleplayLifecycle, sendRoleplaySave } from './roleplay-save-chain.js';
import { printTagList, createTagMapFromList, applyTagsOnCharacterSelect, tag_map, applyTagsOnGroupSelect, printTagFilters, tag_filter_type } from './tags.js';
import { FILTER_TYPES, FilterHelper } from './filters.js';
import { isExternalMediaAllowed } from './chats.js';
import { POPUP_TYPE, Popup, callGenericPopup } from './popup.js';
import { getCurrentLocale, t, translate } from './i18n.js';
import { confirmDelete, sendDelete } from './litterbox-policy.js';
import { formatInterfaceCount, formatLocaleSlots } from './localization-format.js';
import { uiText } from './ui-text.js';
import { isImageInputIssue } from './prompt-media-policy.js';
import { accountStorage } from './util/AccountStorage.js';
import { fetchWithCsrfRetry } from './csrf-token-refresh.js';
import { oai_settings } from './openai.js';
import {
    buildChatRequestConnection,
    buildTextRequestConnection,
    chatCompletionModelKey,
    describeMemberConnection,
    resolveMemberConnectionProfile,
    runWithChatRequestConnection,
    textCompletionModelKey,
} from './chat-request-connection.js';
import { textgenerationwebui_settings } from './textgen-settings.js';
import { extension_settings } from './extensions.js';
import { getRegexedString, regex_placement } from './extensions/regex/engine.js';
import {
    buildDirectorPrompt,
    buildGroupSpeakerStops,
    buildOwnLinesReminder,
    getGroupActivationStrategy,
    getGroupDirectorTimeoutMs,
    getGroupDirectorTimeoutSeconds,
    getGroupTalkBurstCount,
    getOtherMemberNames,
    GROUP_DIRECTOR_MAX_SPEAKERS,
    GROUP_DIRECTOR_RESPONSE_TOKENS,
    GROUP_DIRECTOR_STRATEGY,
    isAddressedToEntireGroup,
    isHearReplyTargetEnabled,
    isKeepOwnLinesEnabled,
    parseDirectorResponse,
    pickNextListSpeaker,
    summariseMemberCard,
} from './group-chat-scene.js';
import { buildEnsemblePrompt, createEnsembleMessages } from './group-chat-ensemble.js';
import { messageAutomaticGenerationSuppressed } from './generation-outcome.js';
import { addGroupHearer, beginGroupPromptScope, canGroupMemberSee, changeGroupHearers, filterGroupPromptMessages, groupHeardCount, groupMessageAudience, groupSceneCardMembers, groupScenePrompt, groupSceneTurnNeedsPage, groupWhisperPrompt, readGroupScene, readGroupSceneRules } from './group-chat-visibility.js';
import { initGroupSceneControls, renderGroupScene, toggleGroupAway, toggleGroupScene, toggleGroupWhisper } from './group-chat-scene-ui.js';
import { getGroupSpeakerPool } from './group-chat-speakers.js';
import { initGroupSpeakerMenu, openGroupSpeakerMenu, toggleGroupMemberMute } from './group-chat-speaker-menu.js';
import { pruneSpeakerQueue, queuePosition, toggleQueuedSpeaker } from './group-chat-queue.js';
import { describeGroupStage } from './group-chat-stage.js';
import { closeGroupMemberCard, getOpenGroupMemberCardAvatar, initGroupMemberCard, openGroupMemberCard, refreshGroupMemberCard, speakingPlace } from './group-chat-member-card.js';
import { initGroupHeardEditor, refreshGroupHeardBadges } from './group-chat-heard-editor.js';
import { importPresenceRecords } from './group-chat-heard-tools.js';
import { buildNarratorReminder, getGroupMemberRole } from './group-chat-roles.js';
import { groupContextMembers } from './group-member-context.js';
import {
    getGroupGreetingMode,
    getGroupGreetingText,
    getGroupScenario,
    getListRotateNextAvatar,
    getMemberChattiness,
    getMemberChattinessOverride,
    isListRotateEnabled,
    setMemberChattinessOverride,
} from './group-chat-options.js';
import { renameGroupMemberFields, renameGroupSceneRecords } from './group-member-rename.js';
import { appendComposerSendAdditions } from './composer-send-hooks.js';
import { claimChatOpenRequest, endChatOpensFor } from './chat-open-requests.js';
import { waitForAgentWorkIdle } from './extensions/in-chat-agents/agent-work-state.js';
import { beginGroupTalkBurst, beginGroupTurn, endGroupTalkBurst, finishGroupTurn, markGroupTurnSpeaker } from './group-chat-turn-state.js';

export {
    selected_group,
    openGroupId,
    hideMutedSprites,
    is_group_generating,
    group_generation_id,
    groups,
    saveGroupChat,
    generateGroupWrapper,
    deleteGroup,
    getGroupAvatar,
    getGroups,
    prefetchGroups,
    regenerateGroup,
    resetSelectedGroup,
    select_group_chats,
    getGroupChatNames,
    getSelectedGroupSpeakerAvatar,
    updateGroupSpeakerControls,
};

let is_group_generating = false; // Group generation flag
let hideMutedSprites = false;
/** @type {Group[]} */
let groups = [];
/** @type {string|null} */
let selected_group = null;
let group_generation_id = null;
let fav_grp_checked = false;
let openGroupId = null;
let newGroupMembers = [];
let groupChatSaveQueue = Promise.resolve();
/** @type {{groupId: string, chatId: string, remaining: number, cancelled: boolean, controller: AbortController}|null} */
let activeGroupTalkBurst = null;
let activeGroupEnsemble = null;

export function isGroupEnsembleActive() {
    return Boolean(activeGroupEnsemble && activeGroupEnsemble.groupId === selected_group
        && activeGroupEnsemble.chatId === getCurrentChatId());
}
const groupSaveStates = new Map();
let groupMetadataSaveQueue = Promise.resolve();
let groupListReadGeneration = 0;
let startupGroupListPromise = null;
const groupReadEvidence = new WeakMap();
const groupBackgroundState = new WeakMap();
const queuedGroupMetadataById = new Map();
const queuedGroupChatIntegrityByFile = new Map();

/** Finish the selected group's existing metadata queue before freezing an import source. */
export async function captureGroupImportTarget(groupId = selected_group) {
    const group = groups.find(item => item.id === groupId);
    const stamp = roleplayAccountStamp();
    if (!group || selected_group !== groupId || stamp.owner !== getCurrentUserHandle()) throw new Error(uiText('The selected group changed.'));
    const delayed = pendingGroupMetadataSaves.get(groupId);
    if (delayed) {
        clearTimeout(delayed.timer);
        pendingGroupMetadataSaves.delete(groupId);
        await _save(delayed.job);
    }
    await groupMetadataSaveQueue.catch(() => {});
    if (selected_group !== groupId || groups.find(item => item.id === groupId) !== group
        || roleplayAccountStamp() !== stamp || stamp.owner !== getCurrentUserHandle()
        || (groupSaveStates.get(groupId)?.status && groupSaveStates.get(groupId).status !== 'saved')) {
        throw new Error(uiText('The selected group changed before import.'));
    }
    const applied = groupBackgroundState.get(group);
    if (applied?.failed) throw new Error(uiText('Reload the group before importing a chat.'));
    if (applied && JSON.stringify(snapshotGroupMetadata(group)) !== JSON.stringify(applied.contents)) {
        throw new Error(uiText('Save the group changes before importing a chat.'));
    }
    const source = applied?.evidence?.source ?? groupReadEvidence.get(group)?.source;
    if (!source) throw new Error(uiText('Reload the group before importing a chat.'));
    return { groupId, group, stamp, source: structuredClone(source),
        revision: groupSaveStates.get(groupId)?.revision, readEvidence: groupReadEvidence.get(group),
        backgroundState: groupBackgroundState.get(group), contents: snapshotGroupMetadata(group) };
}

const GROUP_MEMBER_MODELS_KEY = 'member_models';
const GROUP_MEMBER_PROFILES_KEY = 'member_profiles';
const ENTITY_SELECTION_PULSE_CLEANUP_MS = 900;
let entitySelectionPulseId = 0;

const GROUP_SAVE_STATUS_COPY = Object.freeze({
    draft: 'Draft, not saved',
    unsaved: 'Unsaved changes',
    saving: 'Saving...',
    saved: 'Saved',
    error: 'Couldn\'t save',
});

function setGroupSaveStatus(status, groupId = openGroupId, revision = groupSaveStates.get(groupId)?.revision ?? 0) {
    const state = groupSaveStates.get(groupId);
    if (revision !== (state?.revision ?? 0)) {
        return;
    }

    const normalizedStatus = GROUP_SAVE_STATUS_COPY[status] ? status : 'saved';
    if (groupId) {
        groupSaveStates.set(groupId, { revision, status: normalizedStatus });
    }
    const element = document.getElementById('sb_group_save_status');
    if (!(element instanceof HTMLElement) || openGroupId !== groupId) {
        return;
    }

    element.dataset.saveStatus = normalizedStatus;
    // The key moves with the state, or the page localiser would put the first state back.
    const nextCopy = GROUP_SAVE_STATUS_COPY[normalizedStatus];
    if (element.dataset.i18n !== nextCopy) {
        element.dataset.i18n = nextCopy;
    }
    const shownCopy = translate(nextCopy);
    if (element.textContent !== shownCopy) {
        element.textContent = shownCopy;
    }
}

function markGroupSaveDirty(groupId = openGroupId) {
    const revision = (groupSaveStates.get(groupId)?.revision ?? 0) + 1;
    groupSaveStates.set(groupId, { revision, status: 'unsaved' });
    setGroupSaveStatus('unsaved', groupId, revision);
    return revision;
}

function pulseSelectedEntityCard(card) {
    const charactersBlock = card?.closest?.('#rm_print_characters_block');
    if (!(charactersBlock instanceof HTMLElement) || !(card instanceof HTMLElement)) {
        return;
    }

    charactersBlock.querySelectorAll('.sb-just-selected').forEach(element => {
        element.classList.remove('sb-just-selected');
        element.removeAttribute('data-sb-selection-pulse');
    });

    const pulseToken = String(++entitySelectionPulseId);
    let cleanupTimer = 0;
    const cleanupPulse = () => {
        window.clearTimeout(cleanupTimer);
        card.removeEventListener('animationend', cleanupPulseOnAnimationEnd);
        if (card.dataset.sbSelectionPulse !== pulseToken) {
            return;
        }

        card.classList.remove('sb-just-selected');
        card.removeAttribute('data-sb-selection-pulse');
    };
    const cleanupPulseOnAnimationEnd = (event) => {
        if (event.target !== card || event.animationName !== 'sb-entity-select-pulse') {
            return;
        }

        cleanupPulse();
    };

    card.dataset.sbSelectionPulse = pulseToken;
    card.classList.add('sb-just-selected');
    card.addEventListener('animationend', cleanupPulseOnAnimationEnd, { once: true });
    cleanupTimer = window.setTimeout(cleanupPulse, ENTITY_SELECTION_PULSE_CLEANUP_MS);
}

function getGroupMemberModels(group) {
    if (!group || typeof group !== 'object') {
        return {};
    }

    if (!group[GROUP_MEMBER_MODELS_KEY] || typeof group[GROUP_MEMBER_MODELS_KEY] !== 'object') {
        group[GROUP_MEMBER_MODELS_KEY] = {};
    }

    return group[GROUP_MEMBER_MODELS_KEY];
}

function getGroupMemberModel(group, avatarId) {
    return String(getGroupMemberModels(group)[avatarId] ?? '').trim();
}

function setGroupMemberModel(group, avatarId, model) {
    if (!group || !avatarId) {
        return;
    }

    const models = getGroupMemberModels(group);
    const value = String(model ?? '').trim();
    if (value) {
        models[avatarId] = value;
    } else {
        delete models[avatarId];
    }
}

function getGroupMemberProfiles(group) {
    if (!group || typeof group !== 'object') {
        return {};
    }

    if (!group[GROUP_MEMBER_PROFILES_KEY] || typeof group[GROUP_MEMBER_PROFILES_KEY] !== 'object') {
        group[GROUP_MEMBER_PROFILES_KEY] = {};
    }

    return group[GROUP_MEMBER_PROFILES_KEY];
}

function getGroupMemberProfile(group, avatarId) {
    return String(getGroupMemberProfiles(group)[avatarId] ?? '').trim();
}

/** A saved profile replaces any typed model, so one member never carries both. */
function setGroupMemberProfile(group, avatarId, profileId) {
    if (!group || !avatarId) {
        return;
    }

    const profiles = getGroupMemberProfiles(group);
    const value = String(profileId ?? '').trim();
    if (value) {
        profiles[avatarId] = value;
        delete getGroupMemberModels(group)[avatarId];
    } else {
        delete profiles[avatarId];
    }
}

/** Connection Manager pieces a member profile needs, loaded only when a member has one. */
async function loadGroupMemberConnectionTools() {
    const [{ extension_settings }, { CONNECT_API_MAP }, shared] = await Promise.all([
        import('./extensions.js'),
        import('./slash-commands.js'),
        import('./extensions/shared.js'),
    ]);
    return {
        profiles: extension_settings.connectionManager?.profiles,
        disabled: extension_settings.disabledExtensions?.includes('connection-manager') === true,
        apiMap: CONNECT_API_MAP,
        proxy: shared.getChatCompletionProfileReverseProxy,
        serviceTier: shared.getProfileServiceTier,
        overrides: profile => shared.getChatCompletionProfileRequestOverrides(profile, {}).overrides,
    };
}

async function resolveGroupMemberConnection(group, avatarId) {
    const profileId = getGroupMemberProfile(group, avatarId);
    if (!profileId) {
        return null;
    }

    const name = characters.find(character => character.avatar === avatarId)?.name || avatarId;
    try {
        const tools = await loadGroupMemberConnectionTools();
        const { profile, backend, source } = resolveMemberConnectionProfile({
            name, profileId, profiles: tools.profiles, disabled: tools.disabled, mainApi: main_api, apiMap: tools.apiMap,
        });
        if (backend === 'text') {
            return buildTextRequestConnection({ profile, type: source, serverUrls: textgenerationwebui_settings.server_urls });
        }
        return buildChatRequestConnection({
            profile,
            source,
            proxy: tools.proxy(profile, source),
            serviceTier: tools.serviceTier(profile),
            overrides: tools.overrides(profile),
        });
    } catch (error) {
        // Never fall back to the chat's connection: the member stops with the reason instead.
        reportGroupReplyFailure(error);
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { failureShown: true });
    }
}

/**
 * Runs one member's reply through their saved connection profile, or their typed model on the chat's connection.
 * @template T
 * @param {object} group Group
 * @param {string} avatarId Member avatar
 * @param {() => Promise<T>} callback The member's reply
 * @returns {Promise<T>}
 */
async function runWithGroupMemberConnection(group, avatarId, callback) {
    const connection = await resolveGroupMemberConnection(group, avatarId);
    if (connection) {
        console.debug(`[Group] Using connection profile ${connection.profileId} for ${avatarId}: ${connection.model}`);
        const settings = connection.backend === 'text' ? textgenerationwebui_settings : oai_settings;
        return runWithChatRequestConnection(settings, connection, callback);
    }

    const model = getGroupMemberModel(group, avatarId);
    const text = main_api === 'textgenerationwebui';
    const settings = text ? textgenerationwebui_settings : oai_settings;
    const settingKey = !model ? ''
        : text ? textCompletionModelKey(settings.type)
            : main_api === 'openai' ? chatCompletionModelKey(settings.chat_completion_source) : '';
    if (!settingKey) {
        return callback();
    }

    console.debug(`[Group] Using model override for ${avatarId}: ${model}`);
    return runWithChatRequestConnection(settings, { backend: text ? 'text' : 'chat', settings: { [settingKey]: model }, payload: null }, callback);
}

const GROUP_SPEAKER_CONTROLS_HIDDEN_KEY = 'GroupSpeakerControlsHidden';
/** Members the user picked to answer next, in order. Not saved: it clears on send and on chat change. */
let groupSpeakerQueue = [];
let groupSpeakerControlsInitialized = false;
let activeGroupTypingName = '';
let groupSpeakerAvatarRenderKey = '';
/** A short notice on the stage line, such as 'Pip is muted', after a reply was refused. */
let groupStageNotice = null;
let groupStageNoticeTimer = 0;
/** Manual order: the user's message went in and nobody was picked to answer it. */
let groupAwaitingPick = false;

function getCharacterIdByAvatar(avatarId) {
    return characters.findIndex(character => character.avatar === avatarId);
}

function getSelectedGroupSpeakerAvatar() {
    return groupSpeakerQueue[0] || '';
}

function getGroupEnabledMembers(group) {
    if (!group || !Array.isArray(group.members)) {
        return [];
    }

    const away = group.id === selected_group ? readGroupScene(chat_metadata, group.members).away : [];
    return group.members.filter(member => !group.disabled_members?.includes(member) && !away.includes(member));
}

let activeGroupAudience = null;
let activeGroupTurnAudience = null;
let activeGroupReplyTarget = null;

/** Every new group message records who heard it, so members who arrive or step out later only remember what they heard. */
export function getGroupMessageAudience({ forUser = false } = {}) {
    if (!forUser && (activeGroupAudience || activeGroupTurnAudience)) return structuredClone(activeGroupAudience || activeGroupTurnAudience);
    const group = groups.find(item => item.id === selected_group);
    if (!group || !Array.isArray(group.members)) return null;
    const scene = readGroupScene(chat_metadata, group.members);
    return groupMessageAudience(scene, group.members, scene.whisper_to);
}

function getGroupSceneRules(group) {
    const seesAll = group ? readGroupScene(chat_metadata, group.members).sees_all : [];
    return seesAll.length ? { seesAll } : {};
}

/** Lines before the chat's memory starting point, which no member hears in a prompt. */
function getGroupStartRules() {
    const before = readGroupSceneRules(chat_metadata, chat).before;
    return before ? { before } : {};
}

/** Who sees what when members remember: who heard each line, members who remember only with the group, and the chat's memory starting point. */
function getGroupMemoryRules(group) {
    const withGroup = readGroupSceneRules(chat_metadata).withGroup;
    return { ...getGroupSceneRules(group), ...(withGroup ? { withGroup } : {}), ...getGroupStartRules() };
}

/** The message a speaker answers: the last line before their turn, or before their own line when they swipe or continue it. */
function findGroupReplyTarget(group, type) {
    if (!group || !isHearReplyTargetEnabled(group)) return null;
    const end = ['swipe', 'continue'].includes(type) ? chat.length - 1 : chat.length;
    for (let index = end - 1; index >= 0; index--) {
        if (!chat[index]?.is_system) return chat[index];
    }
    return null;
}

/**
 * Stamps a new reply with who hears it, and records that its speakers heard the message they answered.
 * @param {object} message New chat message
 */
export function stampGroupReply(message) {
    const audience = getGroupMessageAudience();
    if (!audience) return;
    message.extra = message.extra || {};
    message.extra.group_scene = audience;
    const target = activeGroupReplyTarget;
    if (!target || target.message === message || !chat.includes(target.message)) return;
    for (const avatar of target.avatars) addGroupHearer(target.message, avatar);
}

/**
 * Lets a member hear everything said so far in the open group chat, except whispers to someone else.
 * @param {string} avatar Member avatar
 * @returns {Promise<number>} How many messages they newly heard
 */
export async function catchUpGroupMember(avatar) {
    const group = groups.find(item => item.id === selected_group);
    if (!group?.members.includes(avatar)) return 0;
    let count = 0;
    for (const message of chat) {
        if (addGroupHearer(message, avatar, { everySwipe: true })) count++;
    }
    if (count) {
        await saveGroupChat(group.id, false);
        refreshGroupHeardBadges();
    }
    return count;
}

/**
 * Makes a member forget everything said so far in the open group chat.
 * @param {string} avatar Member avatar
 * @returns {Promise<number>} How many messages they no longer remember
 */
export async function forgetGroupMember(avatar) {
    const group = groups.find(item => item.id === selected_group);
    if (!group?.members.includes(avatar)) return 0;
    let count = 0;
    for (const message of chat) {
        if (message?.is_system) continue;
        if (changeGroupHearers(message, { remove: [avatar] }, group.members)) count++;
    }
    if (count) {
        await saveGroupChat(group.id, false);
        refreshGroupHeardBadges();
    }
    return count;
}

/**
 * How many members of the open group heard a message, when some did not.
 * @param {object} message Chat message
 * @returns {{ heard: number, total: number }|null}
 */
export function getGroupHeardCount(message) {
    const group = groups.find(item => item.id === selected_group);
    if (!group || message?.is_system) return null;
    return groupHeardCount(message, group.members, getGroupSceneRules(group));
}

/**
 * Saves edits to who heard messages in the open group chat.
 * @returns {Promise<boolean>} Whether the chat was saved
 */
export async function saveGroupHearers() {
    return selected_group ? saveGroupChat(selected_group, false) : false;
}

/** Rules for who sees what in the open group chat. */
export function getOpenGroupSceneRules() {
    return getGroupSceneRules(groups.find(item => item.id === selected_group));
}

/**
 * Offers to catch up a member who joined the open group chat after it started.
 * @param {string} groupId Group the member joined
 * @param {string} avatar New member
 */
export function noteLateGroupMember(groupId, avatar) {
    if (groupId !== selected_group || !Array.isArray(chat)) return;
    const start = getGroupStartRules();
    if (!chat.some(message => !message?.is_system && !start.before?.has(message) && !canGroupMemberSee(message, avatar))) return;
    const name = characters[getCharacterIdByAvatar(avatar)]?.name || avatar;
    toastr.info(t`Tap here to catch them up on what was said.`, t`${name} has not heard the earlier messages`, {
        onclick: async () => {
            if (selected_group !== groupId) return;
            if (is_send_press || is_group_generating) {
                toastr.info(t`Wait for the current reply to finish.`);
                return;
            }
            await catchUpGroupMember(avatar);
        },
    });
}

function beginGroupTurnAudience(type) {
    const previous = activeGroupTurnAudience;
    const saved = ['swipe', 'continue'].includes(type)
        ? chat.at(-1)?.extra?.group_scene || { present: groups.find(item => item.id === selected_group)?.members || [], whisper_to: [] } : null;
    activeGroupTurnAudience = saved ? structuredClone(saved) : getGroupMessageAudience({ forUser: true });
    return () => { activeGroupTurnAudience = previous; };
}

/**
 * Server group replies follow the scene, whispers and the line each speaker answers, but only the page can write a turn for a chosen speaker who is away.
 * The server refuses the same turns, using the same rule.
 * @param {number[]} speakerIds Chosen speakers
 * @returns {boolean}
 */
function usesGroupSceneVisibility(speakerIds = []) {
    const group = groups.find(item => item.id === selected_group);
    if (!group) return false;
    const avatars = speakerIds.map(chid => characters[chid]?.avatar).filter(Boolean);
    return groupSceneTurnNeedsPage(chat_metadata, group.members, avatars);
}

function getGroupScenePrompt(group) {
    if (!chat_metadata.group_scene) return '';
    const prompt = groupScenePrompt(readGroupScene(chat_metadata, group.members), group.members.map(avatar => ({ avatar, name: getCharacterChatName(characters[getCharacterIdByAvatar(avatar)]) || avatar })));
    const targets = getGroupMessageAudience()?.whisper_to || [];
    const whisper = groupWhisperPrompt(name1, targets.map(avatar => getCharacterChatName(characters[getCharacterIdByAvatar(avatar)]) || avatar));
    return prompt + (whisper ? `\n${whisper}` : '');
}

async function runWithGroupScene(avatars, callback, type = 'normal') {
    const previous = activeGroupAudience;
    const previousTarget = activeGroupReplyTarget;
    const group = groups.find(item => item.id === selected_group);
    const replyTarget = avatars.length ? findGroupReplyTarget(group, type) : null;
    activeGroupAudience = getGroupMessageAudience();
    activeGroupReplyTarget = replyTarget ? { message: replyTarget, avatars: [...avatars] } : null;
    const restore = beginGroupPromptScope(avatars, chat, { ...getGroupMemoryRules(group), ...(replyTarget ? { replyTarget } : {}) });
    try { return await callback(); } finally { restore(); activeGroupAudience = previous; activeGroupReplyTarget = previousTarget; }
}

/**
 * Lists the messages a member's Purrks may react to: what they heard, limited to what this prompt may show.
 * @param {string} avatar Member avatar
 * @returns {object[]} Visible chat messages
 */
export function getGroupPurrksMessages(avatar) {
    if (!Array.isArray(chat)) return [];
    const rules = getGroupMemoryRules(groups.find(item => item.id === selected_group));
    return filterGroupPromptMessages(chat.filter(message => !message?.is_system && canGroupMemberSee(message, avatar, rules)));
}

/** The member a prompt preview stands in for: the whisper target, the chosen speaker, else the first member in the scene. */
export function getGroupPreviewSpeakerChid() {
    const group = groups.find(item => item.id === selected_group);
    if (!group) return -1;
    const members = getGroupEnabledMembers(group);
    const whispers = (getGroupMessageAudience()?.whisper_to || []).filter(avatar => members.includes(avatar));
    const avatar = whispers[0] || groupSpeakerQueue.find(member => members.includes(member)) || members[0];
    return avatar ? getCharacterIdByAvatar(avatar) : -1;
}

/**
 * Limits a group prompt preview to what the previewed member heard.
 * @param {number} chid Previewed member
 * @returns {() => void} Restores the previous scope
 */
export function beginGroupPreviewScope(chid) {
    const avatar = characters[chid]?.avatar;
    if (!avatar) return () => {};
    const group = groups.find(item => item.id === selected_group);
    const replyTarget = findGroupReplyTarget(group, 'normal');
    return beginGroupPromptScope([avatar], chat, { ...getGroupMemoryRules(group), ...(replyTarget ? { replyTarget } : {}) });
}

/** The queued members who can still speak, as character ids in queue order. Drops muted, away and removed members from the queue. */
function getQueuedGroupSpeakerChids(group) {
    groupSpeakerQueue = pruneSpeakerQueue(groupSpeakerQueue, getGroupEnabledMembers(group));
    return groupSpeakerQueue.map(avatar => getCharacterIdByAvatar(avatar)).filter(chid => chid !== -1);
}

function getSelectedGroupSpeakerChid(group) {
    return getQueuedGroupSpeakerChids(group)[0] ?? -1;
}

/**
 * Resolves macros in a member's greeting as that member, so {{char}} and card fields name the greeter.
 * @param {string} text Greeting text
 * @param {number} chid Greeting member's character index
 * @param {string} characterName Greeting member's name
 * @returns {string}
 */
function substituteGroupGreetingMacros(text, chid, characterName) {
    if (!text) {
        return text;
    }

    const previousChid = this_chid;
    setCharacterId(chid);
    try {
        return substituteParams(text, { name2Override: characterName });
    } finally {
        setCharacterId(previousChid);
    }
}

function buildGroupGreetingMessage(avatarId) {
    const chid = getCharacterIdByAvatar(avatarId);
    const character = characters[chid];
    if (!character) {
        return null;
    }

    const chatName = getCharacterChatName(character);
    const prepareGreeting = greeting => substituteGroupGreetingMacros(getRegexedString(greeting, regex_placement.AI_OUTPUT), chid, chatName);
    const firstMes = character.first_mes || '';
    const alternateGreetings = character.data?.alternate_greetings;
    const message = {
        name: chatName,
        is_user: false,
        is_system: false,
        force_avatar: getThumbnailUrl('avatar', character.avatar),
        original_avatar: character.avatar,
        send_date: getMessageTimeStamp(),
        mes: prepareGreeting(firstMes),
        extra: getGroupMessageAudience() ? { group_scene: getGroupMessageAudience() } : {},
    };

    if (Array.isArray(alternateGreetings) && alternateGreetings.length > 0) {
        const swipes = [message.mes, ...alternateGreetings.map(prepareGreeting)];

        if (!message.mes) {
            swipes.shift();
            message.mes = swipes[0];
        }

        message.swipe_id = 0;
        message.swipes = swipes;
        message.swipe_info = swipes.map(_ => ({
            send_date: message.send_date,
            gen_started: void 0,
            gen_finished: void 0,
            extra: {},
        }));
    }

    return message.mes ? message : null;
}

function getGroupGreetingMember(group, preferredAvatar = '') {
    const members = getGroupEnabledMembers(group);
    const orderedMembers = members.includes(preferredAvatar)
        ? [preferredAvatar, ...members.filter(avatarId => avatarId !== preferredAvatar)]
        : members;

    for (const avatarId of orderedMembers) {
        const message = buildGroupGreetingMessage(avatarId);
        if (message) {
            return { avatarId, message };
        }
    }

    return null;
}

function captureGroupGreetingValidity(group, messageId) {
    const generation = getChatGeneration();
    const chatId = group.chat_id;
    const account = roleplayAccountStamp();
    const message = chat[messageId];
    return () => {
        try {
            // Matched by id: a group list reload swaps in a fresh object for the same group.
            return generation === getChatGeneration() && selected_group === group.id
                && groups.find(x => x.id === group.id)?.chat_id === chatId
                && account === roleplayAccountStamp() && account.owner === getCurrentUserHandle()
                && chat[messageId] === message;
        } catch { return false; }
    };
}

async function emitGroupGreetingMessageEvents(messageId, isCurrent) {
    if (!isCurrent()) return;
    await eventSource.emit(event_types.MESSAGE_RECEIVED, messageId, 'first_message');
    if (!isCurrent()) return;
    await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, messageId, 'first_message');
}

/**
 * The group's own greeting as the first message of a new chat. A Narrator / GM member posts it when the group has one
 * available; otherwise it is a narrator line like /sys writes.
 * @param {Group} group Group record
 * @returns {ChatMessage|null} Null when the group opens with a member's card greeting
 */
function buildGroupOwnGreetingMessage(group) {
    const text = getGroupGreetingText(group);
    if (!text) {
        return null;
    }

    const audience = getGroupMessageAudience();
    const extra = audience ? { group_scene: audience } : {};
    const narratorAvatar = getGroupEnabledMembers(group)
        .find(avatar => getGroupMemberRole(group, characters[getCharacterIdByAvatar(avatar)]) === 'narrator');
    if (narratorAvatar) {
        const chid = getCharacterIdByAvatar(narratorAvatar);
        const character = characters[chid];
        const chatName = getCharacterChatName(character);
        return {
            name: chatName,
            is_user: false,
            is_system: false,
            force_avatar: getThumbnailUrl('avatar', character.avatar),
            original_avatar: character.avatar,
            send_date: getMessageTimeStamp(),
            mes: substituteGroupGreetingMacros(getRegexedString(text, regex_placement.AI_OUTPUT), chid, chatName),
            extra,
        };
    }

    return {
        name: String(chat_metadata.narrator_name || 'System'),
        is_user: false,
        is_system: false,
        force_avatar: system_avatar,
        send_date: getMessageTimeStamp(),
        mes: substituteParams(text, { name2Override: String(group.name || '') }),
        extra: { ...extra, type: system_message_types.NARRATOR },
    };
}

function addFreshGroupGreeting(group) {
    const ownGreeting = buildGroupOwnGreetingMessage(group);
    if (ownGreeting) {
        const messageId = chat.length;
        chat.push(ownGreeting);
        return messageId;
    }

    const greeting = getGroupGreetingMember(group, getSelectedGroupSpeakerAvatar());
    if (!greeting) {
        return -1;
    }

    const messageId = chat.length;
    chat.push(greeting.message);
    return messageId;
}

async function addSelectedGroupGreeting() {
    const group = groups.find(x => x.id === selected_group);
    const chid = group ? getSelectedGroupSpeakerChid(group) : -1;
    if (!selected_group || chid === -1) {
        updateGroupSpeakerControls();
        toastr.warning(t`Pick a group member first.`);
        return;
    }

    const message = buildGroupGreetingMessage(characters[chid].avatar);
    if (!message) {
        toastr.warning(t`Selected group member has no greeting.`);
        return;
    }

    const messageId = chat.length;
    chat.push(message);
    const isCurrent = captureGroupGreetingValidity(group, messageId);
    await saveGroupChat(selected_group, false);
    if (!isCurrent()) return;
    await printMessages();
    await emitGroupGreetingMessageEvents(messageId, isCurrent);
}

function buildContextAwareGroupPrompt(speakerName, options = {}) {
    const targetName = options.targetName || '';
    const targetText = targetName ? ` The immediate call or message is directed at ${speakerName} by ${targetName}; ${speakerName} should answer ${targetName}.` : '';
    const ownLinesText = options.ownLines ? buildOwnLinesReminder(speakerName, options.otherNames, options.userName) : '';
    return `[Group context: write only as ${speakerName}. Pay attention to who addressed whom in the recent chat. If the user calls for ${speakerName}, answer the user. If another character calls for ${speakerName}, answer that character. Characters may also talk to each other naturally when the context calls for it.${targetText}${ownLinesText}]`;
}

function getSelectedGroupRecord() {
    return selected_group ? groups.find(x => x.id == selected_group) : undefined;
}

export function isGroupNarratorActive() {
    return Boolean(selected_group) && getGroupMemberRole(getSelectedGroupRecord(), characters[this_chid]) === 'narrator';
}

/**
 * Whether reply cleanup should also cut at markdown-styled member names such as `**Mira:**`.
 * @returns {boolean}
 */
export function shouldTrimGroupMarkdownNames() {
    const group = getSelectedGroupRecord();
    return Boolean(group) && isKeepOwnLinesEnabled(group);
}

/**
 * Add `\nName:` stops for the other members of the open group to a Chat Completion request.
 * @param {string[]} existing Stop strings the user configured
 * @param {number} [limit] Provider stop limit
 * @param {string} [type] Generation type
 * @returns {string[]}
 */
export function getGroupSpeakerStopStrings(existing, limit, type) {
    const group = getSelectedGroupRecord();
    if (!group || isGroupEnsembleActive() || isGroupNarratorActive() || ['quiet', 'impersonate'].includes(type)) {
        return existing;
    }
    return buildGroupSpeakerStops(group, getGroupNames(), name2, existing, limit);
}

function findDirectlyAddressedMember(group, text) {
    const lowerText = String(text || '').toLowerCase();
    if (!lowerText || !group) {
        return -1;
    }

    for (const avatar of getGroupEnabledMembers(group)) {
        const character = characters.find(x => x.avatar === avatar);
        const names = getCharacterNames(character);
        if (!names.length) continue;
        for (const candidate of names) {
            const escapedName = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const directMention = new RegExp(`(^|[^\\p{L}\\p{N}_])@?${escapedName}([^\\p{L}\\p{N}_]|$)`, 'iu');
            if (directMention.test(lowerText)) {
                return getCharacterIdByAvatar(avatar);
            }
        }
    }

    return -1;
}


function getMessageSpeakerName(message) {
    if (!message) return '';
    return message.is_user ? 'the user' : (message.name || 'another character');
}

function clearSelectedGroupSpeaker() {
    if (!groupSpeakerQueue.length) {
        return;
    }
    groupSpeakerQueue = [];
    updateGroupNextUp();
    refreshGroupMemberCard();
}

const GROUP_PHONE_QUERY = '(max-width: 768px)';
const GROUP_STAGE_NOTICE_MS = 6000;

function isGroupPhoneLayout() {
    return typeof window.matchMedia === 'function' && window.matchMedia(GROUP_PHONE_QUERY).matches;
}

function getGroupMemberName(avatarId) {
    return characters[getCharacterIdByAvatar(avatarId)]?.name || '';
}

/**
 * Why a member cannot speak right now.
 * @returns {''|'muted'|'away'}
 */
function getGroupMemberBlock(group, avatarId) {
    if (!group || !avatarId) return '';
    if (group.disabled_members?.includes(avatarId)) return 'muted';
    if (group.id === selected_group && readGroupScene(chat_metadata, group.members).away.includes(avatarId)) return 'away';
    return '';
}

/** Says on the stage line and in a toast why a picked member did not answer. */
function showGroupStageNotice(name, reason) {
    groupStageNotice = { name, reason, until: Date.now() + GROUP_STAGE_NOTICE_MS };
    clearTimeout(groupStageNoticeTimer);
    groupStageNoticeTimer = setTimeout(() => {
        groupStageNotice = null;
        updateGroupNextUp();
    }, GROUP_STAGE_NOTICE_MS);
    toastr.warning(reason === 'away' ? t`${name} is away. Bring them back to let them speak.` : t`${name} is muted. Unmute to let them speak.`);
    updateGroupNextUp();
}

/**
 * Reports the first forced speaker who is muted or away.
 * @param {object} group
 * @param {number[]} chids
 * @returns {boolean} true when one was reported
 */
function reportBlockedGroupSpeakers(group, chids) {
    for (const chid of chids) {
        const reason = getGroupMemberBlock(group, characters[chid]?.avatar);
        if (reason) {
            showGroupStageNotice(characters[chid].name, reason);
            return true;
        }
    }
    return false;
}

function getGroupMemberChattinessPercent(group, character) {
    const value = getMemberChattiness(group, character?.avatar, character, talkativeness_default);
    return Math.round(Math.min(1, Math.max(0, Number(value) || 0)) * 100);
}

function getGroupMemberCardModel(avatarId) {
    const group = getSelectedGroupRecord();
    const chid = getCharacterIdByAvatar(avatarId);
    if (!group || chid === -1 || !group.members?.includes(avatarId)) {
        return null;
    }

    const character = characters[chid];
    const scene = readGroupScene(chat_metadata, group.members);
    const queue = pruneSpeakerQueue(groupSpeakerQueue, getGroupEnabledMembers(group));
    return {
        avatar: avatarId,
        name: character.name,
        thumb: getThumbnailUrlForViewport('avatar', avatarId),
        muted: Boolean(group.disabled_members?.includes(avatarId)),
        away: scene.away.includes(avatarId),
        narrator: getGroupMemberRole(group, character) === 'narrator',
        queuePosition: queuePosition(queue, avatarId),
        queueNames: queue.map(getGroupMemberName).filter(Boolean),
        chattiness: getGroupMemberChattinessPercent(group, character),
        whispered: scene.whisper_to.includes(avatarId),
    };
}

/** Adds a member to the end of the queue, or takes them out. */
function toggleGroupSpeakerQueue(avatarId) {
    const group = getSelectedGroupRecord();
    const reason = getGroupMemberBlock(group, avatarId);
    if (reason && !queuePosition(groupSpeakerQueue, avatarId)) {
        showGroupStageNotice(getGroupMemberName(avatarId), reason);
        return;
    }
    groupSpeakerQueue = toggleQueuedSpeaker(groupSpeakerQueue, avatarId);
    groupAwaitingPick = false;
    updateGroupNextUp();
    refreshGroupMemberCard();
}

/**
 * Makes a member answer now. When they are in a queue of two or more, the whole queue answers in order.
 * @param {string} avatarId
 * @param {{ single?: boolean }} [options] single: this member only
 */
function speakGroupMemberNow(avatarId, { single = false } = {}) {
    const group = getSelectedGroupRecord();
    const chid = getCharacterIdByAvatar(avatarId);
    if (!group || chid === -1) {
        return;
    }

    const reason = getGroupMemberBlock(group, avatarId);
    if (reason) {
        showGroupStageNotice(characters[chid].name, reason);
        return;
    }

    const queue = pruneSpeakerQueue(groupSpeakerQueue, getGroupEnabledMembers(group));
    groupAwaitingPick = false;
    if (!single && queue.length > 1 && queue.includes(avatarId)) {
        const chids = queue.map(getCharacterIdByAvatar).filter(id => id !== -1);
        groupSpeakerQueue = [];
        updateGroupNextUp();
        return Generate('normal', { force_chids: chids });
    }

    groupSpeakerQueue = groupSpeakerQueue.filter(item => item !== avatarId);
    updateGroupNextUp();
    return Generate('normal', { force_chid: chid });
}

/** Tapping a face lines the member up and opens their card; tapping it again takes them out and closes it. */
function pickGroupSpeakerFace(avatarId, anchor) {
    const group = getSelectedGroupRecord();
    if (!group || !avatarId) {
        return;
    }

    const blocked = Boolean(getGroupMemberBlock(group, avatarId));
    const queued = queuePosition(groupSpeakerQueue, avatarId) > 0;
    if (getOpenGroupMemberCardAvatar() === avatarId) {
        if (!blocked && queued) {
            groupSpeakerQueue = toggleQueuedSpeaker(groupSpeakerQueue, avatarId);
        }
        closeGroupMemberCard();
    } else {
        if (!blocked && !queued) {
            groupSpeakerQueue = toggleQueuedSpeaker(groupSpeakerQueue, avatarId);
        }
        openGroupMemberCard(avatarId, anchor);
    }
    updateGroupNextUp();
    refreshGroupMemberCard();
}

function toggleGroupMemberCardFor(avatarId, anchor) {
    if (getOpenGroupMemberCardAvatar() === avatarId) {
        closeGroupMemberCard();
    } else {
        openGroupMemberCard(avatarId, anchor);
    }
    updateGroupNextUp();
}

/** The cast rail is one Tab stop: arrow keys move between faces. */
function focusGroupSpeakerFace(face) {
    if (!face) return;
    $('#group_speaker_controls .group_speaker_avatar').attr('tabindex', '-1');
    face.setAttribute('tabindex', '0');
    face.focus();
    face.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

/**
 * Brings each face up to date: queued, predicted next, speaking, muted, away, narrator and card open.
 * @param {object|null} group
 * @param {string[]} nextRing Avatars the reply order will pick
 * @param {string} reason Scene Director note for the title
 */
function syncGroupSpeakerFaces(group, nextRing = [], reason = '') {
    const faces = $('#group_speaker_controls .group_speaker_avatar');
    if (!faces.length) {
        return;
    }

    const away = group?.id === selected_group ? readGroupScene(chat_metadata, group.members).away : [];
    const openAvatar = getOpenGroupMemberCardAvatar();
    faces.each(function () {
        const avatar = String(this.getAttribute('data-avatar') || '');
        const character = characters[getCharacterIdByAvatar(avatar)];
        const name = character?.name || avatar;
        const muted = Boolean(group?.disabled_members?.includes(avatar));
        const isAway = away.includes(avatar);
        const narrator = Boolean(group && character) && getGroupMemberRole(group, character) === 'narrator';
        const position = queuePosition(groupSpeakerQueue, avatar);
        const isNext = !position && nextRing.includes(avatar);
        const speaking = Boolean(activeGroupTypingName) && name === activeGroupTypingName;
        this.classList.toggle('is-muted', muted);
        this.classList.toggle('is-away', isAway && !muted);
        this.classList.toggle('is-narrator', narrator);
        this.classList.toggle('is-queued', position > 0);
        this.classList.toggle('selected', position === 1);
        this.classList.toggle('is-next-up', isNext);
        this.classList.toggle('is-speaking', speaking);
        this.classList.toggle('is-card-open', avatar === openAvatar);
        const face = $(this);
        face.attr('data-queue', position ? String(position) : null);
        face.find('.group_speaker_order').attr('data-label', position ? String(position) : null);
        face.find('.group_speaker_state')
            .toggleClass('fa-comment-slash', muted)
            .toggleClass('fa-moon', isAway && !muted);
        face.find('.group_speaker_tag').attr('data-label', (muted ? translate('Muted', 'scoped.group.member_muted') : isAway ? t`Away` : isNext ? translate('next', 'scoped.group.face_next') : narrator ? t`Narrator` : '') || null);
        const label = [
            name,
            narrator ? t`Narrator / GM` : '',
            muted ? translate('muted', 'scoped.group.label_muted') : '',
            isAway ? translate('away', 'scoped.group.label_away') : '',
            position === 1 ? t`speaks next` : '',
            position ? formatLocaleSlots(translate('${0} in queue', 'scoped.group.queue_position'), speakingPlace(position)) : '',
            isNext ? t`up next` : '',
        ].filter(Boolean).join(', ');
        face.attr({
            'aria-label': label,
            'aria-pressed': String(position > 0),
            title: isNext ? `${t`Next up: ${name}`}${reason ? ` · ${reason}` : ''}` : position === 1 ? t`Next up: ${name}` : t`${name}: speak next / now`,
        });
    });
    if (!faces.filter('[tabindex="0"]').length) {
        faces.first().attr('tabindex', '0');
    }
}

function limitGroupSpeakersForControl(activatedMembers, forceSingleSpeaker) {
    if (!forceSingleSpeaker || activatedMembers.length <= 1) {
        return activatedMembers;
    }

    return activatedMembers.slice(0, 1);
}

function setGroupDirectorChoosingIndicator(active) {
    activeGroupTypingName = '';
    const indicator = $('#group_typing_indicator');
    if (!indicator.length) {
        return;
    }

    indicator.text(active ? t`Choosing who speaks next...` : '');
    indicator.toggleClass('displayNone', !active);
    $('#group_speaker_controls').toggleClass('is-typing', Boolean(active));
    syncGroupSpeakingFace();
}

function syncGroupSpeakingFace() {
    $('#group_speaker_controls .group_speaker_avatar').each(function () {
        const name = getGroupMemberName(String(this.getAttribute('data-avatar') || ''));
        this.classList.toggle('is-speaking', Boolean(activeGroupTypingName) && name === activeGroupTypingName);
    });
}

function setGroupTypingIndicator(characterName = '', directorNote = '') {
    const nextTypingName = String(characterName || '');
    activeGroupTypingName = nextTypingName;
    const indicator = $('#group_typing_indicator');
    if (!indicator.length) {
        return;
    }

    const note = activeGroupTypingName && directorNote ? ` · ${directorNote}` : '';
    indicator.text(activeGroupTypingName ? formatLocaleSlots(translate('${0} is typing...', 'scoped.group.is_typing'), activeGroupTypingName) + note : '');
    indicator.toggleClass('displayNone', !activeGroupTypingName);
    $('#group_speaker_controls').toggleClass('is-typing', Boolean(activeGroupTypingName));
    syncGroupSpeakingFace();
}

function isGroupSpeakerControlsHidden() {
    return accountStorage.getItem(GROUP_SPEAKER_CONTROLS_HIDDEN_KEY) === 'true';
}

function setGroupSpeakerControlsHidden(hidden) {
    accountStorage.setItem(GROUP_SPEAKER_CONTROLS_HIDDEN_KEY, String(Boolean(hidden)));
    updateGroupSpeakerControls();
}

function updateGroupSpeakerControls() {
    renderGroupScene();
    const container = $('#group_speaker_controls');
    if (!container.length) {
        return;
    }

    const group = selected_group ? groups.find(x => x.id === selected_group) : null;
    // Every member gets a face, muted and away ones too, so they can be brought back from the bar.
    const roster = Array.isArray(group?.members) ? group.members.filter(avatarId => getCharacterIdByAvatar(avatarId) !== -1) : [];
    const isAvailable = Boolean(group) && roster.length > 0;
    const isHidden = isGroupSpeakerControlsHidden();
    container.toggleClass('displayNone', !isAvailable || isHidden);
    $('#group_speaker_hidden_row').toggleClass('displayNone', !isAvailable || !isHidden);
    // The wand entry is injected later than this runs, so gate it with a body class instead of a direct toggle.
    // Keyed on the hidden flag alone: the way back must exist whenever the bar is hidden.
    document.body.classList.toggle('groupSpeakerControlsHidden', isHidden);
    if (!isAvailable || isHidden) {
        closeGroupMemberCard();
    }
    if (!isAvailable) {
        groupSpeakerQueue = [];
        groupAwaitingPick = false;
        setGroupTypingIndicator('');
        groupSpeakerAvatarRenderKey = '';
        container.find('.group_speaker_list').empty();
        updateGroupNextUp();
        return;
    }

    // A queued member who was muted, sent away or removed leaves the queue.
    groupSpeakerQueue = pruneSpeakerQueue(groupSpeakerQueue, getGroupEnabledMembers(group));
    const avatarRenderKey = JSON.stringify({
        groupId: group.id,
        members: roster,
        names: roster.map(getGroupMemberName),
    });
    if (avatarRenderKey !== groupSpeakerAvatarRenderKey) {
        groupSpeakerAvatarRenderKey = avatarRenderKey;
        const avatarList = container.find('.group_speaker_list').empty();
        for (const avatarId of roster) {
            const item = $('<button type="button" class="group_speaker_avatar" data-i18n-ignore tabindex="-1" aria-pressed="false"></button>');
            item.attr('data-avatar', avatarId);
            item.append($('<img alt="">').attr({
                src: getThumbnailUrlForViewport('avatar', avatarId),
                loading: 'lazy',
                decoding: 'async',
            }));
            item.append('<i class="group_speaker_role fa-solid fa-book-open" aria-hidden="true"></i>');
            item.append('<b class="group_speaker_order" aria-hidden="true"></b>');
            item.append('<i class="group_speaker_state fa-solid" aria-hidden="true"></i>');
            item.append($('<span data-i18n-ignore></span>').text(getGroupMemberName(avatarId)));
            item.append('<small class="group_speaker_tag" aria-hidden="true"></small>');
            avatarList.append(item);
        }
    }

    updateGroupNextUp();
    refreshGroupMemberCard();
}

function syncGroupTalkButton() {
    const button = $('#group_let_them_talk');
    if (!button.length) {
        return;
    }

    const running = Boolean(activeGroupTalkBurst);
    button.toggleClass('is-running', running).attr('aria-pressed', String(running));
    button.attr('title', running ? t`Stop the characters talking` : t`Let the characters talk among themselves`);
    button.find('i').toggleClass('fa-comments', !running).toggleClass('fa-circle-stop', running);
    button.find('span').text(running ? t`Stop` : t`Let them talk`);
    updateGroupNextUp();
}

/**
 * Ends a running 'Let them talk' burst and stops the reply being written, if any.
 */
export function stopGroupTalkBurst() {
    if (!activeGroupTalkBurst) {
        return;
    }

    activeGroupTalkBurst.cancelled = true;
    activeGroupTalkBurst.controller.abort();
    if (is_send_press || is_group_generating) {
        stopGeneration();
    }
}

/**
 * Lets the group members take several turns in a row while the user listens.
 * Each reply is saved as soon as it finishes; Stop, a user message or leaving the chat ends the burst.
 * @returns {Promise<void>}
 */
export async function letGroupMembersTalk() {
    if (activeGroupTalkBurst) {
        stopGroupTalkBurst();
        return;
    }

    const group = selected_group ? groups.find(x => x.id === selected_group) : null;
    if (!group || getGroupEnabledMembers(group).length < 2) {
        toastr.warning(t`Unmute at least two members first.`);
        return;
    }

    if (is_send_press || is_group_generating) {
        toastr.info(t`Wait for the current reply to finish.`);
        return;
    }

    const chatId = String(getCurrentChatId() || '');
    const burst = { groupId: group.id, chatId, remaining: getGroupTalkBurstCount(group), cancelled: false, controller: new AbortController() };
    const cancel = () => {
        burst.cancelled = true;
        burst.controller.abort();
    };
    activeGroupTalkBurst = burst;
    beginGroupTalkBurst();
    eventSource.on(event_types.GENERATION_STOPPED, cancel);
    eventSource.on(event_types.MESSAGE_SENT, cancel);
    eventSource.on(event_types.CHAT_CHANGED, cancel);
    syncGroupTalkButton();

    try {
        while (!burst.cancelled && burst.remaining > 0) {
            if (selected_group !== burst.groupId || String(getCurrentChatId() || '') !== burst.chatId) {
                break;
            }

            const before = chat.length;
            const result = await Generate('normal', { suppressUserMessage: true, suppressAutoContinue: true, signal: burst.controller.signal });
            const added = chat.slice(before).filter(message => message && !message.is_user && !message.is_system);
            if (result?.generationOutcome || added.some(messageAutomaticGenerationSuppressed) || added.length === 0) {
                break;
            }
            burst.remaining -= added.length;
            updateGroupNextUp();
        }
    } catch (error) {
        if (!burst.cancelled) {
            console.warn('[Group talk] The conversation stopped early.', error);
        }
    } finally {
        eventSource.removeListener(event_types.GENERATION_STOPPED, cancel);
        eventSource.removeListener(event_types.MESSAGE_SENT, cancel);
        eventSource.removeListener(event_types.CHAT_CHANGED, cancel);
        if (activeGroupTalkBurst === burst) {
            activeGroupTalkBurst = null;
        }
        syncGroupTalkButton();
        void endGroupTalkBurst({ groupId: burst.groupId, chatId: burst.chatId });
    }
}

function initGroupSpeakerControls() {
    initGroupSceneControls();
    initGroupSpeakerMenu({ saveGroup: id => editGroup(id, false, false), editMember: openCharacterDefinition });
    initGroupHeardEditor();
    if (groupSpeakerControlsInitialized) {
        return;
    }

    groupSpeakerControlsInitialized = true;
    initGroupMemberCard({
        getModel: getGroupMemberCardModel,
        speakNow: avatarId => speakGroupMemberNow(avatarId),
        toggleNext: avatarId => toggleGroupSpeakerQueue(avatarId),
        whisper: avatarId => toggleGroupWhisper(avatarId),
        away: avatarId => toggleGroupAway(avatarId),
        mute: avatarId => toggleGroupMemberMute(avatarId),
        more: avatarId => openGroupSpeakerMenu(avatarId),
        onChange: () => updateGroupNextUp(),
    });

    const container = $('#group_speaker_controls');
    container.on('click', '.group_speaker_avatar', function (event) {
        const avatarId = String(this.getAttribute('data-avatar') || '');
        $('#group_speaker_controls .group_speaker_avatar').attr('tabindex', '-1');
        this.setAttribute('tabindex', '0');
        if (event.shiftKey && selected_group) {
            speakGroupMemberNow(avatarId, { single: true });
            return;
        }
        pickGroupSpeakerFace(avatarId, this);
    });

    container.on('keydown', '.group_speaker_avatar', function (event) {
        const faces = container.find('.group_speaker_avatar').toArray();
        const index = faces.indexOf(this);
        const avatarId = String(this.getAttribute('data-avatar') || '');
        let target = null;
        switch (event.key) {
            case 'ArrowRight':
                target = faces[(index + 1) % faces.length];
                break;
            case 'ArrowLeft':
                target = faces[(index - 1 + faces.length) % faces.length];
                break;
            case 'Home':
                target = faces[0];
                break;
            case 'End':
                target = faces[faces.length - 1];
                break;
            case 'Enter':
                if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
                event.preventDefault();
                toggleGroupSpeakerQueue(avatarId);
                return;
            case ' ':
                event.preventDefault();
                toggleGroupMemberCardFor(avatarId, this);
                return;
            case 'Escape':
                if (getOpenGroupMemberCardAvatar()) {
                    event.preventDefault();
                    event.stopPropagation();
                    closeGroupMemberCard();
                }
                return;
            default:
                return;
        }
        event.preventDefault();
        focusGroupSpeakerFace(target);
    });
    // Space activates a button on keyup; the card already opened on keydown.
    container.on('keyup', '.group_speaker_avatar', event => {
        if (event.key === ' ') event.preventDefault();
    });

    container.on('click', '#group_pick_for_me', () => {
        const members = getGroupEnabledMembers(getSelectedGroupRecord());
        if (!members.length) {
            toastr.warning(t`Unmute someone first.`);
            return;
        }
        speakGroupMemberNow(members[Math.floor(Math.random() * members.length)], { single: true });
    });

    $(document).on('click', '#group_add_greeting', addSelectedGroupGreeting);
    container.on('click', '#group_let_them_talk', letGroupMembersTalk);
    $(document).on('click', '#group_speaker_hide', () => {
        toggleGroupScene(false);
        setGroupSpeakerControlsHidden(true);
        $('#group_speaker_show').trigger('focus');
    });
    $(document).on('click', '#group_speaker_show', () => {
        setGroupSpeakerControlsHidden(false);
        $('#group_scene_open').trigger('focus');
    });
    $(document).on('click', '#wand_group_speaker_controls', () => setGroupSpeakerControlsHidden(false));
    eventSource.on(event_types.MESSAGE_RECEIVED, () => updateGroupNextUp());
    eventSource.on(event_types.MESSAGE_SENT, () => updateGroupNextUp());
    eventSource.on(event_types.GENERATION_STARTED, (type, _options, dryRun) => {
        if (dryRun || type === 'quiet' || !groupAwaitingPick) return;
        groupAwaitingPick = false;
        updateGroupNextUp();
    });
    eventSource.on(event_types.CHAT_CHANGED, () => {
        groupSpeakerQueue = [];
        groupAwaitingPick = false;
        groupStageNotice = null;
        closeGroupMemberCard();
        updateGroupNextUp();
    });
    window.matchMedia?.(GROUP_PHONE_QUERY).addEventListener?.('change', () => updateGroupNextUp());
}

let groupDirectorPreview = null;
let groupDirectorFailure = '';
let groupDirectorFallbackNoticeChat = '';

/**
 * Tell the user once per chat that the Scene Director did not choose this turn, and why.
 * @param {string} failure 'timeout', 'error' or 'unusable'
 */
function notifyGroupDirectorFallback(failure, group = null) {
    const chatId = String(getCurrentChatId() || '');
    if (groupDirectorFallbackNoticeChat === chatId) {
        return;
    }
    groupDirectorFallbackNoticeChat = chatId;
    const seconds = getGroupDirectorTimeoutSeconds(group);
    const message = failure === 'timeout'
        ? formatInterfaceCount('scene_director_timeout', seconds, { translate, getCurrentLocale })
        : t`The Scene Director's answer could not be used, so the usual order picked who speaks. Check the director's connection profile in the group's settings.`;
    const shown = toastr.warning(message, t`Scene Director`);
    if (failure === 'timeout') shown?.find?.('.toast-message').attr('data-i18n-ignore', '');
}

function describeGroupDirectorStatus(preview, picked, group = null) {
    if (!preview) {
        return t`Scene Director is on: before each reply it picks who answers.`;
    }
    if (preview.fallback === 'timeout') {
        const seconds = Number.isFinite(Number(preview.timeoutSeconds))
            ? Number(preview.timeoutSeconds)
            : getGroupDirectorTimeoutSeconds(group);
        return formatInterfaceCount('scene_director_last_timeout', seconds, { translate, getCurrentLocale });
    }
    if (preview.fallback) {
        return t`Last turn: the Scene Director's answer could not be used, so the usual order picked the speaker.`;
    }
    const reason = preview.reason ? ` · ${preview.reason}` : '';
    return `${picked ? t`Last turn: the Scene Director picked ${picked}` : t`Last turn: the Scene Director handed the scene back to you`}${reason}`;
}

function updateGroupNextUp(directed = null) {
    const group = groups.find(item => item.id === selected_group);
    if (directed) groupDirectorPreview = { groupId: selected_group, chatId: getCurrentChatId(), ...directed };
    const nextUp = $('#group_next_up');
    const stageScene = $('#group_stage_scene');
    const stageButton = $('#group_scene_open');
    const directorStatus = $('#group_scene_director_status');
    if (!group) {
        nextUp.removeAttr('data-i18n-ignore').text('');
        stageScene.text('');
        stageButton.removeAttr('aria-label').removeAttr('title');
        $('#group_manual_prompt').addClass('displayNone');
        directorStatus.removeAttr('data-i18n-ignore').text('').addClass('displayNone');
        syncGroupSpeakerFaces(null);
        return;
    }
    const nameList = avatars => avatars.map(avatar => characters[getCharacterIdByAvatar(avatar)]?.name).filter(Boolean);
    const members = getGroupEnabledMembers(group);
    const scene = readGroupScene(chat_metadata, group.members);
    const whispers = getGroupMessageAudience()?.whisper_to || [];
    const strategy = getGroupActivationStrategy(group);
    const currentPreview = groupDirectorPreview?.groupId === selected_group && groupDirectorPreview.chatId === getCurrentChatId() ? groupDirectorPreview : null;
    const isDirector = strategy === group_activation_strategy.DIRECTOR;
    const directedAvatars = isDirector && currentPreview && !currentPreview.fallback
        ? currentPreview.chids.map(chid => characters[chid]?.avatar).filter(Boolean) : [];
    const picked = nameList(directedAvatars).join(', ');
    const queue = groupSpeakerQueue.filter(avatar => members.includes(avatar));
    let predicted = [];
    let reason = '';
    if (strategy === group_activation_strategy.LIST) {
        predicted = [getListRotateNextAvatar(group, members, chat)].filter(Boolean);
    } else if (strategy === group_activation_strategy.POOLED) {
        predicted = getGroupSpeakerPool(members, chat);
    } else if (isDirector && currentPreview && !currentPreview.fallback) {
        predicted = directedAvatars;
        reason = currentPreview.reason || '';
    }
    const strategyName = {
        [group_activation_strategy.NATURAL]: 'natural',
        [group_activation_strategy.LIST]: 'list',
        [group_activation_strategy.MANUAL]: 'manual',
        [group_activation_strategy.POOLED]: 'pooled',
        [group_activation_strategy.DIRECTOR]: 'director',
    }[strategy] || 'natural';
    const notice = groupStageNotice && groupStageNotice.until > Date.now() ? groupStageNotice : null;
    const awaitingPick = groupAwaitingPick && !queue.length && strategy === group_activation_strategy.MANUAL;
    const stage = describeGroupStage({
        blocked: notice,
        talking: activeGroupTalkBurst && !activeGroupTalkBurst.cancelled ? activeGroupTalkBurst.remaining : null,
        awaitingPick,
        whisper: nameList(whispers),
        queue: nameList(queue),
        strategy: strategyName,
        predicted: nameList(predicted),
        directorWaiting: isDirector && Boolean(currentPreview) && !currentPreview.fallback && !picked,
        directorReason: reason,
        location: scene.location,
        present: group.members.filter(avatar => !scene.away.includes(avatar)).length,
        total: group.members.length,
    }, t, (english, key, ...values) => formatLocaleSlots(translate(english, key), ...values));
    const phone = isGroupPhoneLayout();
    const usesNames = Boolean(notice || whispers.length || queue.length || predicted.length);
    nextUp[0]?.toggleAttribute('data-i18n-ignore', usesNames);
    nextUp.text(phone ? stage.short : stage.long);
    stageScene.text(phone ? stage.sceneShort : stage.sceneLong);
    stageButton.attr({ 'aria-label': stage.sentence, title: stage.sentence });
    $('#group_speaker_controls').attr('data-stage-tone', stage.tone);
    $('#group_manual_prompt').toggleClass('displayNone', !awaitingPick);
    // The scene panel says what the director did last, so its work is visible without reading the console.
    directorStatus[0]?.toggleAttribute('data-i18n-ignore', isDirector && (Boolean(picked) || currentPreview?.fallback === 'timeout'));
    directorStatus.text(isDirector ? describeGroupDirectorStatus(currentPreview, picked, group) : '').toggleClass('displayNone', !isDirector);
    // Ring the predicted speaker instead of spending a row of the composer on the preview.
    const nextRing = queue.length ? [] : whispers.length ? whispers : predicted;
    syncGroupSpeakerFaces(group, nextRing, reason);
}

export const group_activation_strategy = {
    NATURAL: 0,
    LIST: 1,
    MANUAL: 2,
    POOLED: 3,
    DIRECTOR: GROUP_DIRECTOR_STRATEGY,
};

export const group_generation_mode = {
    SWAP: 0,
    APPEND: 1,
    APPEND_DISABLED: 2,
};

export const groupCandidatesFilter = new FilterHelper(debounce(printGroupCandidates, debounce_timeout.quick));
export const groupMembersFilter = new FilterHelper(debounce(printGroupMembers, debounce_timeout.quick));
const pendingGroupMetadataSaves = new Map();
/**
 * Groups whose `chat_id` names a chat that is still being opened, with what to put back if it does not open.
 * @type {Map<string, { chatId: string, previousChatId: string, previousDateLastChat: number }>}
 */
const openingGroupChats = new Map();

/**
 * Points a group at the chat about to be opened. A newer open of the same group takes over from an older one
 * and keeps the chat that was really open last as the one to go back to.
 * @param {Group} group Group in the current list
 * @param {string} chatId Chat being opened
 * @returns {object} Claim to pass to endGroupChatOpening
 */
function beginGroupChatOpening(group, chatId) {
    endGroupChatOpening(group.id, openingGroupChats.get(group.id), false);
    const claim = { chatId, previousChatId: group.chat_id, previousDateLastChat: group.date_last_chat };
    openingGroupChats.set(group.id, claim);
    group.chat_id = chatId;
    group.date_last_chat = Date.now();
    return claim;
}

/**
 * Puts the chat being opened back on a group that a list reload has just replaced with the saved copy.
 * @param {Group} [group] Group in the current list
 */
function followGroupChatOpening(group) {
    const claim = openingGroupChats.get(group?.id);
    if (claim && group.chat_id === claim.previousChatId && group.chats?.map(String).includes(claim.chatId)) group.chat_id = claim.chatId;
}

/**
 * Settles a chat opening. One that did not open is taken back, unless a newer open owns the group by then.
 * @param {string} groupId Group ID
 * @param {object} [claim] Claim from beginGroupChatOpening
 * @param {boolean} opened Whether the chat opened
 */
function endGroupChatOpening(groupId, claim, opened) {
    if (!claim || openingGroupChats.get(groupId) !== claim) return;
    // A group list reload meanwhile swaps in a fresh copy of this group.
    const group = groups.find(x => x.id === groupId);
    if (opened) followGroupChatOpening(group);
    openingGroupChats.delete(groupId);
    if (opened || group?.chat_id !== claim.chatId) return;
    group.chat_id = claim.previousChatId;
    group.date_last_chat = claim.previousDateLastChat;
}

function snapshotGroupMetadata(group) {
    const snapshot = structuredClone(group);
    // A chat that has not opened yet must not be saved as the group's last one.
    const opening = openingGroupChats.get(group.id);
    if (opening && snapshot.chat_id === opening.chatId) snapshot.chat_id = opening.previousChatId;
    for (const key of ['__roleplay', 'date_added', 'create_date', 'date_last_chat', 'chat_size']) delete snapshot[key];
    return snapshot;
}

function saveGroupDebounced(job) {
    const timer = setTimeout(() => {
        if (pendingGroupMetadataSaves.get(job.groupId)?.job !== job) return;
        pendingGroupMetadataSaves.delete(job.groupId);
        void _save(job).catch(error => console.error('Error while saving group.', error));
    }, debounce_timeout.relaxed);
    pendingGroupMetadataSaves.set(job.groupId, { timer, job });
}
/** @type {Map<string, number>} */
let groupChatQueueOrder = new Map();

/**
 * Saves a group to the server.
 * @param {Group} group Group object to save
 * @param {boolean} reload Whether to refresh the character and group library after saving
 */
async function _save(job) {
    const { group, groupId, reload, account, revision, token, snapshot, background } = job;
    // ponytail: one metadata queue; split by group only if independent saves become slow.
    const save = groupMetadataSaveQueue.catch(() => {}).then(async () => {
        if (!background && typeof setGroupSaveStatus === 'function') {
            setGroupSaveStatus('saving', groupId, revision);
        }
        try {
            if (account !== getCurrentUserHandle()) throw new Error('account_changed');
            const response = await sendRoleplaySave(token, snapshot, (body, stamp, _kind, signal) => fetchWithCsrfRetry('/api/groups/edit', () => ({
                method: 'POST', headers: { ...getRequestHeaders(), 'X-Neconyan-Account': stamp.owner }, body, signal,
            }), { refreshCsrfToken, signal }));
            // Neconyan: surface metadata-save failures so chat rename can roll back consistently.
            if (!response.ok || account !== getCurrentUserHandle()) {
                throw new Error(formatLocaleSlots(uiText('Could not save group ${0}.'), groupId));
            }
            if (groups.includes(group)) {
                const evidence = { account: roleplayAccountStamp().account, source: response.data.roleplay.source };
                if (!background) groupReadEvidence.set(group, evidence);
                groupBackgroundState.set(group, { evidence, contents: snapshot, failed: false });
            }
            await finishRoleplaySave(token);
            if (!background && reload && revision === (groupSaveStates.get(groupId)?.revision ?? 0)) {
                // The edited group is already current in memory; a server reload can replace newer input.
                await printCharacters();
            }
            if (!background && typeof setGroupSaveStatus === 'function') {
                setGroupSaveStatus('saved', groupId, revision);
            }
        } catch (error) {
            if (background && groups.includes(group)) {
                const state = groupBackgroundState.get(group);
                if (state) state.failed = true;
            }
            if (!background && typeof setGroupSaveStatus === 'function') {
                setGroupSaveStatus('error', groupId, revision);
            }
            throw error;
        } finally {
            await finishRoleplaySave(token);
            if (queuedGroupMetadataById.get(groupId) === job) queuedGroupMetadataById.delete(groupId);
        }
    });
    groupMetadataSaveQueue = save;
    return save;
}

// Group chats
async function regenerateGroup({ requestedBy } = {}) {
    if (is_group_generating) return;
    // The replies below are deleted first, so wait for extensions that are still loading before that.
    const allowed = mayStartReply(() => `${selected_group}/${getCurrentChatId()}`, { requestedBy });
    if (allowed !== true && !await allowed) {
        if (!is_group_generating) setSendButtonState(false);
        return;
    }
    if (is_group_generating) return;
    let generationId = getLastMessageGenerationId();

    while (chat.length > 0) {
        const lastMes = chat[chat.length - 1];
        const this_generationId = lastMes.extra?.gen_id;

        // for new generations after the update
        if ((generationId && this_generationId) && generationId !== this_generationId) {
            break;
        } else if (lastMes.is_user || lastMes.is_system) {
            // legacy for generations before the update
            break;
        }

        await deleteLastMessage();
    }

    const abortController = new AbortController();
    setExternalAbortController(abortController);
    return generateGroupWrapper(false, 'normal', { signal: abortController.signal });
}

/**
 * Loads group chat messages from the server.
 * @param {string} chatId Chat ID
 * @param {boolean} allowCreate Whether a missing file is an explicitly new chat
 * @returns {Promise<{records: ChatFile, evidence: object}>} Chat messages and their captured save authority
 */
async function loadGroupChat(chatId, allowCreate = false) {
    return loadRoleplayChat({ group: true, chat: String(chatId) }, { allowCreate });
}

/**
 * Checks whether a group chat file currently exists on the server.
 * @param {string} chatId Chat ID
 * @returns {Promise<'present'|'missing'|'unknown'>} Current availability state
 */
async function groupChatExists(chatId) {
    if (!chatId) {
        return 'missing';
    }

    try {
        const response = await fetchWithCsrfRetry('/api/chats/group/info', () => ({
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id: chatId }),
        }), { refreshCsrfToken });

        if (response.ok) {
            return 'present';
        }

        return response.status === 404 ? 'missing' : 'unknown';
    } catch {
        return 'unknown';
    }
}

/**
 * Validates a group by checking if all members exist and removing duplicates.
 * @param {Group} group Group to validate
 * @param {object} [options] Validation options
 * @param {boolean} [options.trustActiveChat=false] Whether to keep the active chat id even before its JSONL exists
 * @returns {Promise<Group|undefined>} The group as it is now in the group list, or undefined when it is gone
 */
async function validateGroup(group, { trustActiveChat = false } = {}) {
    if (!group) return;

    // Check the chat files before changing anything: a group list reload during the check swaps in
    // a fresh object for this group, and the fixes below belong on that one.
    const checkedChats = Array.isArray(group.chats) ? group.chats.map(chatId => String(chatId)).filter(onlyUnique) : [];
    const results = await Promise.allSettled(checkedChats.map(chatId => groupChatExists(chatId)));
    const availabilityByChat = new Map(checkedChats.map((chatId, i) => [chatId, results[i].status === 'fulfilled' ? results[i].value : 'unknown']));
    group = groups.find(x => x.id === group.id);
    if (!group) return;
    followGroupChatOpening(group);

    // Validate that all members exist as characters
    let dirty = false;
    group.members = group.members.filter(member => {
        const character = characters.find(x => x.avatar === member || x.name === member);
        if (!character) {
            const msg = t`${member} is listed in this group but no longer exists as a character, so they will be removed from the group.`;
            toastr.warning(msg, t`Group Validation`);
            console.warn(msg);
            dirty = true;
        }
        return character;
    });

    if (typeof group.chat_id === 'number') {
        group.chat_id = String(group.chat_id);
        dirty = true;
    }

    // Remove duplicate chat ids and normalize IDs to strings
    if (Array.isArray(group.chats)) {
        const lengthBefore = group.chats.length;
        group.chats = group.chats.map(chatId => String(chatId)).filter(onlyUnique);
        const lengthAfter = group.chats.length;
        if (lengthBefore !== lengthAfter) {
            dirty = true;
        }
    }

    // Recover from stale chat IDs that no longer have a JSONL on disk.
    if (Array.isArray(group.chats) && group.chats.length) {
        const presentChats = [];
        const retainedChats = [];

        for (const chatId of group.chats) {
            const availability = availabilityByChat.get(chatId) ?? 'unknown';
            const isActiveChat = chatId === String(group.chat_id ?? '');

            if (availability === 'present') {
                presentChats.push(chatId);
                retainedChats.push(chatId);
                continue;
            }

            if (availability !== 'missing' || isActiveChat) {
                retainedChats.push(chatId);
            }
        }

        if (retainedChats.length !== group.chats.length) {
            group.chats = retainedChats;
            dirty = true;
        }

        // Neconyan: a newly-created group chat has no JSONL yet, so keep its active branch id.
        if (!trustActiveChat && presentChats.length && !presentChats.includes(String(group.chat_id ?? ''))) {
            const opening = openingGroupChats.get(group.id);
            const missingChat = String(group.chat_id ?? '');
            group.chat_id = presentChats[presentChats.length - 1];
            // The chat asked for has no file, so this one opens in its place.
            if (opening?.chatId === missingChat) opening.chatId = group.chat_id;
            dirty = true;
        }
    }

    if (!Array.isArray(group.chats)) {
        group.chats = [];
        dirty = true;
    }

    if (dirty) {
        await editGroup(group.id, true, false);
    }
    return group;
}

/**
 * Tells the user that a group, or the chat being opened in it, was removed while it was opening,
 * and closes the half-open group so Home shows again.
 * @param {string} groupId Group ID
 * @param {string} groupName Group name for the notice
 * @param {string} [missingChatId] The chat that is no longer listed, when the group itself still exists
 * @param {object} [options]
 * @param {boolean} [options.quiet=false] Only log it; the caller tells the user
 */
async function reportVanishedGroupOpen(groupId, groupName, missingChatId = '', { quiet = false } = {}) {
    console.warn(missingChatId ? `Group ${groupId} no longer lists chat ${missingChatId}, so it could not open.`
        : `Group ${groupId} no longer exists, so it could not open.`);
    if (quiet) return;
    toastr.error(missingChatId ? t`That chat is no longer in the group '${groupName}', so it could not open.`
        : t`The group '${groupName}' no longer exists, so it could not open.`);
    if (selected_group !== groupId) return;
    // Its toast is shown; a newer open of the same group or chat waiting behind this one would only repeat it.
    endChatOpensFor(groupId, missingChatId);
    resetSelectedGroup();
    incrementChatGeneration();
    chat.splice(0, chat.length);
    chatElement.find('.mes').remove();
    updateChatMetadata({}, true);
    await eventSource.emit(event_types.CHAT_CHANGED, getCurrentChatId());
}

/**
 * Loads the chat messages for a specific group.
 * @param {string} groupId - The ID of the group to load chat messages for.
 * @param {boolean} reload - Whether to reload the group chat after loading.
 * @param {object} options - Load options.
 * @param {boolean} [options.switchMenu=true] Whether to switch the right menu to the group editor.
 * @param {boolean} [options.newlyCreated=false] Whether the active group chat was created before loading.
 * @returns {Promise<boolean>} Whether this open finished and is still the current chat.
 */
export async function getGroupChat(groupId, reload = false, { switchMenu = true, newlyCreated = false, readOnlyRoute = false, navigationGuard = () => true, expectedSourceId = '', verifyTarget = () => true } = {}) {
    incrementChatGeneration();
    const generation = getChatGeneration();
    const account = roleplayAccountStamp();

    const opening = () => {
        try {
            return navigationGuard() && generation === getChatGeneration() && selected_group === groupId
                && getCurrentUserHandle() === account.owner && roleplayAccountStamp() === account;
        } catch { return false; }
    };
    let group = groups.find((x) => x.id === groupId);
    let vanished = group ? '' : 'group';
    const groupName = String(group?.name || groupId);
    // A group list reload (getGroups) swaps in fresh group objects mid-open, so follow the group by id
    // and keep opening the same chat on the fresh copy.
    const stillCurrent = (chatId = group.chat_id) => {
        if (!opening() || group.chat_id !== chatId) return false;
        const live = groups.find(x => x.id === groupId);
        if (live === group) return true;
        if (!live) {
            vanished = 'group';
            return false;
        }
        if (chatId) {
            const listed = (item) => Array.isArray(item.chats) && item.chats.map(String).includes(String(chatId));
            if (listed(group) && !listed(live)) {
                vanished = 'chat';
                return false;
            }
            live.chat_id = chatId;
        }
        group = live;
        return true;
    };
    // Every early return lands here. Only an open that is still the current one, and whose group or
    // chat disappeared, is reported; a newer open simply wins. Read-only routes report it themselves.
    const giveUp = async () => {
        if (vanished && opening()) {
            await reportVanishedGroupOpen(groupId, groupName, vanished === 'chat' ? group.chat_id : '', { quiet: readOnlyRoute });
        }
        return false;
    };
    if (!group) return giveUp();

    // Run validation before any loading
    if (!readOnlyRoute) group = await validateGroup(group, { trustActiveChat: newlyCreated }) ?? group;
    if (!stillCurrent()) return giveUp();
    await unshallowGroupMembers(groupId);
    if (!stillCurrent()) return giveUp();

    if (!group.chat_id) {
        if (readOnlyRoute) return false;
        const freshChatId = humanizedDateTime();
        group.chat_id = freshChatId;
        group.chats = Array.isArray(group.chats) ? group.chats : [];
        group.chats.push(freshChatId);
        await editGroup(group.id, true, false);
        if (!stillCurrent(freshChatId)) return giveUp();
    }

    const chat_id = group.chat_id;
    let data;
    let loaded;
    try {
        // A listed chat with no file yet (API-created group, or never saved) opens as an empty vacancy;
        // the server only offers one when no live record owns that name.
        loaded = await loadGroupChat(chat_id, !readOnlyRoute);
        if (!stillCurrent(chat_id)) return giveUp();
        if (expectedSourceId && loaded.evidence?.source?.instanceId !== expectedSourceId) throw Object.assign(new Error('The saved chat changed while opening.'), { status: 409 });
        data = loaded.records;
        const displayProofs = prepareSavedRoleplayRegexDisplay(data);
        if (displayProofs) await displayProofs;
        if (!stillCurrent(chat_id)) return giveUp();
    } catch (error) {
        if (readOnlyRoute) throw error;
        console.error(error);
        const message = roleplayLoadErrorMessage(error);
        if (!offerRoleplayRecovery(message, error, { chat: { group: true, chat: String(chat_id) }, groupId: String(group.id) })) toastr.error(message);
        return false;
    }
    const metadata = data?.[0]?.chat_metadata ?? {};
    // What the server holds for this file version, taken before the page changes any message.
    const savedFingerprints = Array.isArray(data) && data.length > 1 ? fingerprintMessages(data, 1) : null;

    // Remove chat file header if present
    if (Array.isArray(data) && data.length && Object.hasOwn(data[0], 'chat_metadata')) {
        data.shift();
    }

    // Neconyan: initialize empty, untainted group chats even when the chat id was created before this load.
    const freshChat = !readOnlyRoute && !metadata.tainted && (!Array.isArray(data) || !data.length);

    // Neconyan: no integrity slug means the server treats the file as intact and mints one on the
    // first real save. Stamping one in on load only dirtied legacy chats into a needless rewrite.
    await loadItemizedPrompts(chat_id);
    if (!stillCurrent(chat_id)) return giveUp();
    if (readOnlyRoute && !await verifyTarget()) return false;
    if (!stillCurrent(chat_id)) return giveUp();
    if (!rememberRoleplayRead({ group: true, chat: String(chat_id) }, loaded.evidence, { resetBlocked: true })) {
        toastr.error(t`The last save has not finished yet. Your current edits are kept, so try again in a moment.`);
        return false;
    }
    clearSaveFailureNotice(groupChatSaveNoticeKey(chat_id));
    if (savedFingerprints) rememberChatPatchBase(loaded.evidence.source, savedFingerprints);

    let freshGroupGreetingMessageId = -1;
    let greetingStillCurrent;

    if (group && Array.isArray(group.members) && freshChat) {
        chat.splice(0, chat.length);
        chatElement.find('.mes').remove();
        freshGroupGreetingMessageId = addFreshGroupGreeting(group);
        if (freshGroupGreetingMessageId !== -1) greetingStillCurrent = captureGroupGreetingValidity(group, freshGroupGreetingMessageId);
        metadata.tainted = true;
        updateChatMetadata(metadata, true);
        const savedFreshGroupChat = await saveGroupChat(groupId, false);
        if (!stillCurrent(chat_id)) return giveUp();
        if (savedFreshGroupChat && chat_metadata.integrity) {
            metadata.integrity = chat_metadata.integrity;
        }
        await printMessages({ reveal: true });
        if (!stillCurrent(chat_id)) return giveUp();
    } else if (Array.isArray(data) && data.length) {
        // Chats from the SillyTavern Presence extension keep who heard each line.
        importPresenceRecords(data, metadata);
        chat.splice(0, chat.length, ...data);
        chat.forEach(ensureMessageMediaIsArray);
        chatElement.find('.mes').remove();
        await printMessages({ reveal: true });
        if (!stillCurrent(chat_id)) return giveUp();
    }

    updateChatMetadata(metadata, true);

    if (reload && switchMenu) {
        select_group_chats(groupId, true);
    }

    await eventSource.emit(event_types.CHAT_CHANGED, getCurrentChatId());
    if (!stillCurrent(chat_id)) return giveUp();
    if (freshChat) await eventSource.emit(event_types.GROUP_CHAT_CREATED);
    if (!stillCurrent(chat_id)) return giveUp();
    if (freshGroupGreetingMessageId !== -1) await emitGroupGreetingMessageEvents(freshGroupGreetingMessageId, greetingStillCurrent);
    return stillCurrent(chat_id) || giveUp();
}

/** The saved-only adapter skips group repair, vacancy creation and greetings. */
export async function openSavedGroupChat(groupId, chatName, navigationGuard = () => true, { expectedSourceId = '', verifyTarget = () => true } = {}) {
    const findGroup = () => groups.find(item => String(item.id) === groupId && item.chats?.map(String).includes(chatName));
    if (!findGroup() || is_send_press || is_group_generating || !navigationGuard()) return false;
    const request = claimChatOpenRequest({ group: groupId, chat: chatName });
    if (!await flushPendingChatSavesForNavigation() || !navigationGuard() || !request.isLatest()) return false;
    setCharacterId(undefined);
    setCharacterName('');
    resetSelectedGroup();
    await clearChat({ clearData: true, navigationGuard });
    if (!navigationGuard() || !request.isLatest()) return false;
    // The group list may have reloaded while the old chat closed; open the chat on the fresh copy.
    const group = findGroup();
    if (!group) return false;
    cancelTtsPlay();
    const previousChatId = group.chat_id;
    selected_group = group.id;
    group.chat_id = chatName;
    updateChatMetadata({}, true);
    const generation = getChatGeneration();
    const rollback = () => {
        // getGroupChat claims one generation. A further bump while this group is still selected means later
        // work owns the chat (another open, a new chat or a reload, or a swipe once it shows), so leave it be.
        // This open passes readOnlyRoute, so getGroupChat reports a vanished group or chat quietly: it only logs
        // and returns before deselecting or bumping the generation, so it never stops a rollback here.
        if (selected_group === group.id && getChatGeneration() !== generation + 1) {
            return;
        }
        if (selected_group === group.id) {
            resetSelectedGroup();
        }
        if (group.chat_id === chatName) {
            group.chat_id = previousChatId;
        }
        syncCharacterMenuActiveEntity();
    };
    try {
        const opened = await getGroupChat(group.id, false, { switchMenu: false, readOnlyRoute: true, navigationGuard, expectedSourceId, verifyTarget });
        if (!opened) {
            rollback();
        }
        return opened;
    } catch (error) {
        rollback();
        throw error;
    }
}

/**
 * Retrieves the members of a group
 *
 * @param {string} [groupId=selected_group] - The ID of the group to retrieve members from. Defaults to the currently selected group.
 * @returns {Character[]} An array of character objects representing the members of the group. If the group is not found, an empty array is returned.
 */
export function getGroupMembers(groupId = selected_group) {
    const group = groups.find((x) => x.id === groupId);
    return group?.members.map(member => characters.find(x => x.avatar === member)) ?? [];
}

/**
 * Retrieves the member names of a group. If the group is not selected, an empty array is returned.
 * @returns {string[]} An array of character names representing the members of the group.
 */
export function getGroupNames() {
    if (!selected_group) {
        return [];
    }
    const groupMembers = groups.find(x => x.id == selected_group)?.members;
    return Array.isArray(groupMembers)
        ? groupMembers.map(x => getCharacterChatName(characters.find(y => y.avatar === x))).filter(x => x)
        : [];
}

/**
 * Finds the character ID for a group member.
 * @param {number|string} arg 0-based member index or character name
 * @param {Boolean} full Whether to return a key-value object containing extra data
 * @returns {number|Object} 0-based character ID or key-value object if full is true
 */
export function findGroupMemberId(arg, full = false) {
    arg = arg?.toString()?.trim();

    if (!arg) {
        console.warn('WARN: No argument provided for findGroupMemberId');
        return;
    }

    const group = groups.find(x => x.id == selected_group);

    if (!group || !Array.isArray(group.members)) {
        console.warn('WARN: No group found for selected group ID');
        return;
    }

    const index = parseInt(arg);
    const searchByString = isNaN(index);

    if (searchByString) {
        const memberNames = group.members.map(x => {
            const character = characters.find(y => y.avatar === x);
            return {
                avatar: x,
                name: character?.name,
                nickname: getCharacterNickname(character),
                index: characters.findIndex(y => y.avatar === x),
            };
        });
        const fuse = new Fuse(memberNames, { keys: ['avatar', 'name', 'nickname'] });
        const result = fuse.search(arg);

        if (!result.length) {
            console.warn(`WARN: No group member found using string ${arg}`);
            return;
        }

        const chid = result[0].item.index;

        if (chid === -1) {
            console.warn(`WARN: No character found for group member ${arg}`);
            return;
        }

        console.log(`Targeting group member ${chid} (${arg}) from search result`, result[0]);

        return !full ? chid : { ...{ id: chid }, ...result[0].item };
    } else {
        const memberAvatar = group.members[index];

        if (memberAvatar === undefined) {
            console.warn(`WARN: No group member found at index ${index}`);
            return;
        }

        const chid = characters.findIndex(x => x.avatar === memberAvatar);

        if (chid === -1) {
            console.warn(`WARN: No character found for group member ${memberAvatar} at index ${index}`);
            return;
        }

        console.log(`Targeting group member ${memberAvatar} at index ${index}`);

        return !full ? chid : {
            id: chid,
            avatar: memberAvatar,
            name: characters.find(y => y.avatar === memberAvatar)?.name,
            index: index,
        };
    }
}

/**
 * A member's Character's Note and Purrks depth placements, written as that member.
 * Purrks read only the messages the member heard.
 * @param {object} character Member card
 * @param {string} member Member avatar
 * @returns {{depth: number, text: string, role: string|number}[]}
 */
function getMemberDepthPrompts(character, member) {
    const prompts = [];
    const memberPurrks = typeof evaluateCharacterPurrks === 'function'
        ? evaluateCharacterPurrks(character, {
            chatMetadata: chat_metadata,
            messages: getGroupPurrksMessages(member),
            characterKey: character.avatar || member,
        })
        : null;
    const memberChatName = getCharacterChatName(character);
    const baseDepthText = character.data?.extensions?.depth_prompt?.prompt?.trim() || '';
    const depthPromptText = baseChatReplace(baseDepthText, null, memberChatName) || '';
    const depthPromptDepth = character.data?.extensions?.depth_prompt?.depth ?? depth_prompt_depth_default;
    const depthPromptRole = character.data?.extensions?.depth_prompt?.role ?? depth_prompt_role_default;

    if (depthPromptText) {
        prompts.push({ text: depthPromptText, depth: depthPromptDepth, role: depthPromptRole });
    }
    for (const purrk of memberPurrks?.placements.depth ?? []) {
        prompts.push({ text: baseChatReplace(purrk.prompt, null, memberChatName), depth: purrk.depth, role: purrk.roleNumber });
    }
    return prompts;
}

/**
 * In Swap mode the speaker's own Character's Note goes in as in a solo chat; this adds the notes of
 * every other member still in the scene who is not muted.
 * @param {string} groupId Group ID
 * @param {number} characterId Current Character ID
 * @returns {{depth: number, text: string, role: string|number}[]}
 */
export function getGroupMemberDepthPrompts(groupId, characterId) {
    const group = groupId ? groups.find(x => x.id === groupId) : null;
    if (!group || group.generation_mode !== group_generation_mode.SWAP || !Array.isArray(group.members)) {
        return [];
    }
    const speaker = characters[characterId]?.avatar;
    return groupContextMembers(chat_metadata, group, speaker ? [speaker] : [])
        .filter(member => member !== speaker)
        .flatMap(member => {
            const character = characters.find(x => x.avatar === member);
            return character ? getMemberDepthPrompts(character, member) : [];
        });
}

/**
 * Gets depth prompts for group members.
 * @param {string} groupId Group ID
 * @param {number} characterId Current Character ID
 * @returns {{depth: number, text: string, role: string}[]} Array of depth prompts
 */
export function getGroupDepthPrompts(groupId, characterId) {
    if (!groupId) {
        return [];
    }

    console.debug('getGroupDepthPrompts entered for group: ', groupId);
    const group = groups.find(x => x.id === groupId);

    if (!group || !Array.isArray(group.members) || !group.members.length) {
        return [];
    }

    if (group.generation_mode === group_generation_mode.SWAP) {
        return [];
    }

    const depthPrompts = [];
    const inScene = groupSceneCardMembers(chat_metadata, group.members, [characters[characterId]?.avatar]);

    for (const member of group.members) {
        const index = characters.findIndex(x => x.avatar === member);
        const character = characters[index];

        if (index === -1 || !character) {
            console.debug(`Skipping missing member: ${member}`);
            continue;
        }

        if (!inScene.includes(member)) {
            console.debug(`Skipping away group member: ${member}`);
            continue;
        }

        if (group.disabled_members.includes(member) && characterId !== index) {
            console.debug(`Skipping disabled group member: ${member}`);
            continue;
        }

        depthPrompts.push(...getMemberDepthPrompts(character, member));
    }

    return depthPrompts;
}

/**
 * Combines group members cards into a single string. Only for groups with generation mode set to APPEND or APPEND_DISABLED.
 * @param {string} groupId Group ID
 * @param {number} characterId Current Character ID
 * @returns {{description: string, personality: string, scenario: string, mesExamples: string}} Group character cards combined
 */
export function getGroupCharacterCards(groupId, characterId) {
    const lazy = getGroupCharacterCardsLazy(groupId, characterId);
    if (!lazy) return null;

    // Resolve all lazy fields into a plain object
    return {
        description: lazy.description,
        personality: lazy.personality,
        scenario: lazy.scenario,
        mesExamples: lazy.mesExamples,
    };
}

/**
 * Returns group character cards with lazy evaluation.
 * Each field is only processed when first accessed.
 * @param {string} groupId Group ID
 * @param {number} characterId Current Character ID
 * @returns {{description: string, personality: string, scenario: string, mesExamples: string}} Group character cards with lazy getters
 */
export function getGroupCharacterCardsLazy(groupId, characterId) {
    const group = groups.find(x => x.id === groupId);

    // If no group cards should be generated, return null so caller knows to fall back
    const ensemble = isGroupEnsembleActive() ? activeGroupEnsemble : null;
    if (!group || (!group?.generation_mode && !ensemble) || !Array.isArray(group.members) || !group.members.length) {
        return null;
    }

    /**
     * Runs baseChatReplace on a text, with custom <FIELDNAME> replace
     * @param {string} value Value to replace
     * @param {string} fieldName Name of the field
     * @param {string} characterName Name of the character
     * @param {boolean} trim Whether to trim the value
     * @returns {string} Replaced text
     */
    function customTransform(value, fieldName, characterName, trim) {
        if (!value) return '';
        value = value.replace(/<FIELDNAME>/gi, fieldName);
        value = trim ? value.trim() : value;
        return baseChatReplace(value, null, characterName);
    }

    /**
     * Prepares text with prefix/suffix for a character field
     * @param {string} value Value to replace
     * @param {string} characterName Name of the character
     * @param {string} fieldName Name of the field
     * @param {function(string): string} [preprocess] Preprocess function
     * @returns {string} Prepared text
     */
    function replaceAndPrepareForJoin(value, characterName, fieldName, preprocess = null) {
        value = value?.trim() ?? '';
        if (!value) return '';
        if (typeof preprocess === 'function') {
            value = preprocess(value);
        }
        const prefix = customTransform(group.generation_mode_join_prefix, fieldName, characterName, false);
        const suffix = customTransform(group.generation_mode_join_suffix, fieldName, characterName, false);
        value = customTransform(value, fieldName, characterName, true);
        return `${ensemble ? `${characterName}:\n` : ''}${prefix}${value}${suffix}`;
    }

    /**
     * Collects and joins field values from all group members
     * @param {string} fieldName Display name of the field
     * @param {function(Character): string} getter Function to get field value from character
     * @param {function(string): string} [preprocess] Optional preprocess function
     * @returns {string} Combined field values
     */
    function collectField(fieldName, getter, preprocess = null) {
        const values = [];
        const speakers = ensemble ? ensemble.members.map(speaker => speaker.avatar) : [characters[characterId]?.avatar];
        const inScene = groupSceneCardMembers(chat_metadata, group.members, speakers);
        for (const member of group.members) {
            if (ensemble && !ensemble.members.some(speaker => speaker.avatar === member)) continue;
            if (!inScene.includes(member)) continue;
            const index = characters.findIndex(x => x.avatar === member);
            const character = characters[index];
            if (index === -1 || !character) continue;
            if (group.disabled_members.includes(member) && characterId !== index && group.generation_mode !== group_generation_mode.APPEND_DISABLED) {
                continue;
            }
            values.push(replaceAndPrepareForJoin(getter(character), getCharacterChatName(character), fieldName, preprocess));
        }
        return values.filter(x => x.length).join('\n');
    }

    // A chat's own scenario wins, then the group's, then the members' joined cards.
    const scenarioOverride = String(chat_metadata.scenario?.trim() ? chat_metadata.scenario : getGroupScenario(group));
    const mesExamplesOverride = String(chat_metadata.mes_example || '');

    return createLazyFields({
        description: () => collectField('Description', c => {
            const memberPurrks = typeof evaluateCharacterPurrks === 'function'
                ? evaluateCharacterPurrks(c, {
                    chatMetadata: chat_metadata,
                    messages: getGroupPurrksMessages(c.avatar),
                    characterKey: c.avatar || '',
                })
                : null;
            return [c.description?.trim() || '', ...(memberPurrks?.placements.description ?? [])].filter(Boolean).join('\n\n');
        }),
        personality: () => collectField('Personality', c => c.personality),
        scenario: () => baseChatReplace(scenarioOverride?.trim()) || collectField('Scenario', c => c.scenario),
        mesExamples: () => baseChatReplace(mesExamplesOverride?.trim()) ||
            collectField('Example Messages', c => c.mes_example, x => !x.startsWith('<START>') ? `<START>\n${x}` : x),
    });
}

function resetSelectedGroup() {
    selected_group = null;
    is_group_generating = false;
}

function cloneGroupChatSavePayload(chatData) {
    ensureMewmoryMessageIds(chatData, uuidv4);
    return snapshotChatMessages(chatData);
}

function applyQueuedGroupChatIntegrity(metadata, chatId, isActiveGroupChatSave) {
    if (isActiveGroupChatSave && typeof chat_metadata.integrity === 'string' && chat_metadata.integrity) {
        metadata.integrity = chat_metadata.integrity;
        return;
    }

    const queuedIntegrity = chatId ? queuedGroupChatIntegrityByFile.get(chatId) : undefined;
    if (typeof queuedIntegrity === 'string' && queuedIntegrity) {
        metadata.integrity = queuedIntegrity;
    }
}

function rememberQueuedGroupChatIntegrity(chatId, integrity) {
    if (chatId && typeof integrity === 'string' && integrity) {
        queuedGroupChatIntegrityByFile.set(chatId, integrity);
    }
}

/**
 * Saves a group chat to the server.
 * @param {string} groupId Group ID
 * @param {boolean} shouldSaveGroup Whether to save the group after saving the chat
 * @param {boolean} force Force the saving on integrity error
 * @param {boolean} throwOnError Rethrow save errors after notifying the user
 * @param {object} [options] Additional save options
 * @param {boolean} [options.deferBackup] Save chat data without creating a regular chat backup yet
 * @returns {Promise<boolean>} A promise that resolves when the group chat has been saved.
 */
function saveGroupChat(groupId, shouldSaveGroup, force = false, throwOnError = false, options = {}) {
    const namingCommit = getPendingChatNameCommit();
    if (namingCommit) return namingCommit.then(() => saveGroupChat(groupId, shouldSaveGroup, force, throwOnError, options));
    const group = groups.find(x => x.id == groupId);
    if (!group) {
        console.warn('Group not found', groupId);
        return Promise.resolve(false);
    }

    const chatSnapshot = cloneGroupChatSavePayload(chat);
    const metadataSnapshot = structuredClone(chat_metadata);
    const chatIdSnapshot = group.chat_id;
    const currentGeneration = getChatGeneration();
    options = getChatBackupSaveOptions(options, JSON.stringify([groupId, chatIdSnapshot, currentGeneration]), uuidv4);
    const account = options.account ?? getCurrentUserHandle();
    let roleplaySave;
    try {
        roleplaySave = beginRoleplaySave({ group: true, chat: String(chatIdSnapshot) }, { operationKey: uuidv4(), owner: account });
    } catch (error) {
        console.error(error);
        const saveFailure = reportChatSaveFailure(groupChatSaveNoticeKey(chatIdSnapshot), t`Group Chat could not be saved`,
            { error, quiet: options.quietSaveFailure === true });
        return throwOnError ? Promise.reject(markReportedSaveFailure(error, saveFailure)) : Promise.resolve(false);
    }
    const saveTask = groupChatSaveQueue
        .catch(error => console.warn('Previous group chat save failed before queued save.', error))
        .then(() => saveGroupChatImmediately({
            groupId,
            shouldSaveGroup,
            force,
            throwOnError,
            chatId: chatIdSnapshot,
            chatData: chatSnapshot,
            metadata: metadataSnapshot,
            deferBackup: Boolean(options.deferBackup),
            deferSequenceId: options.deferSequenceId,
            allowShrink: Boolean(options.allowShrink),
            mewmoryHidePolicy: options.mewmoryHidePolicy,
            onMewmoryHideSaved: options.onMewmoryHideSaved,
            quietSaveFailure: options.quietSaveFailure === true,
            scheduledGeneration: currentGeneration,
            account,
            roleplaySave,
        }))
        .finally(() => finishRoleplaySave(roleplaySave));

    groupChatSaveQueue = saveTask.catch(() => {});
    return saveTask;
}

/**
 * Waits for saves already queued on the serial group chat save queue to settle.
 * Neconyan: group saves run on their own queue, so navigation has to drain it separately.
 * @returns {Promise<void>}
 */
export async function waitForQueuedGroupChatSaves() {
    for (let attempt = 0; attempt < 5; attempt++) {
        const queue = groupChatSaveQueue;
        await queue.catch(() => {});
        if (queue === groupChatSaveQueue) {
            return;
        }
    }
}

async function saveGroupChatImmediately({ groupId, shouldSaveGroup, force = false, throwOnError = false, chatId, chatData, metadata, deferBackup = false, deferSequenceId, allowShrink = false, scheduledGeneration, account, roleplaySave, mewmoryHidePolicy, onMewmoryHideSaved, quietSaveFailure = false }) {
    if (account !== undefined && account !== getCurrentUserHandle()) return false;
    const group = groups.find(x => x.id == groupId);
    if (!group) {
        console.warn('Group not found', groupId);
        return false;
    }

    // Neconyan: abort saves whose identity or generation changed while queued to prevent chat cloning.
    const abortReason = getQueuedChatSaveAbortReason({
        scheduledGroupId: groupId,
        currentGroupId: selected_group,
        scheduledChatId: chatId,
        currentChatId: group.chat_id,
        scheduledGeneration,
        currentGeneration: getChatGeneration(),
    });

    if (abortReason) {
        console.warn(`saveGroupChatImmediately aborted, but ${abortReason} changed while queued.`);
        return false;
    }

    if (chatId && Array.isArray(group.chats) && !group.chats.includes(chatId)) {
        group.chats.push(chatId);
        shouldSaveGroup = true;
    }
    group.date_last_chat = Date.now();
    const isActiveGroupChatSave = selected_group === groupId && group.chat_id === chatId;
    const metadataForSave = structuredClone(metadata || chat_metadata);
    applyQueuedGroupChatIntegrity(metadataForSave, chatId, isActiveGroupChatSave);
    /** @type {ChatHeader} */
    const chatHeader = {
        chat_metadata: metadataForSave,
        user_name: 'unused',
        character_name: 'unused',
    };
    const chatMessages = Array.isArray(chatData) ? chatData : cloneGroupChatSavePayload(chat);
    const saveNoticeKey = groupChatSaveNoticeKey(chatId);
    let response;
    try {
        response = await saveRoleplayChatRequest(roleplaySave, {
            id: chatId, chat: [chatHeader, ...chatMessages], force: force,
            deferBackup: Boolean(deferBackup), deferSequenceId, allowShrink: Boolean(allowShrink),
            ...(mewmoryHidePolicy ? { mewmoryHidePolicy } : {}),
        }, {
            catchUp: writes => selected_group === groupId
                && String(groups.find(x => x.id == groupId)?.chat_id) === String(chatId) && carryServerWrites(writes),
        });
    } catch (error) {
        // A dropped connection or an unconfirmed save throws here; the debounced caller only logs, so tell the person too.
        console.error('Group chat could not be saved', error);
        const saveFailure = reportChatSaveFailure(saveNoticeKey, t`Group Chat could not be saved`, { error, quiet: quietSaveFailure });
        if (throwOnError) throw markReportedSaveFailure(error, saveFailure);
        return false;
    }

    if (!response.ok) {
        const errorData = response.data;
        const isIntegrityError = errorData?.error === 'integrity' && !force
            && (errorData.roleplay?.source || Number.isSafeInteger(errorData.roleplay?.vacancy));
        if (!isIntegrityError) {
            const notice = errorData?.error === 'destructive'
                ? t`This save would have deleted messages, so the saved chat was left unchanged. Reload the page to bring it up to date.`
                : roleplaySaveNotice(errorData);
            const saveFailure = reportChatSaveFailure(saveNoticeKey, t`Group Chat could not be saved`, { response, notice, quiet: quietSaveFailure });
            console.error('Group chat could not be saved', response);
            if (throwOnError) {
                const storeNotice = roleplaySaveNotice(errorData);
                throw markReportedSaveFailure(Object.assign(new Error('Group chat could not be saved'), storeNotice ? { saveNotice: storeNotice } : {}), saveFailure);
            }
            return false;
        }

        const popupResult = await Popup.show.input(
            t`ERROR: Chat integrity check failed while saving the file.`,
            t`<p>After you click OK, the page will be reloaded to prevent data corruption.</p>
              <p>To confirm an overwrite (and potentially <b>LOSE YOUR DATA</b>), enter <code>OVERWRITE</code> (in all caps) in the box below before clicking OK.</p>`,
            '',
            { okButton: 'OK', cancelButton: false },
        );

        const forceSaveConfirmed = popupResult === 'OVERWRITE';

        if (!forceSaveConfirmed) {
            console.warn('Chat integrity check failed, and user did not confirm the overwrite. Reloading the page.');
            window.location.reload();
            return false;
        }

        confirmRoleplayOverwrite(roleplaySave, uuidv4());
        return await saveGroupChatImmediately({ groupId, shouldSaveGroup, force: true, throwOnError, chatId, chatData: chatMessages, metadata: metadataForSave, deferBackup, deferSequenceId, allowShrink, scheduledGeneration, account, roleplaySave, mewmoryHidePolicy, onMewmoryHideSaved, quietSaveFailure });
    }

    const responseData = response.data;
    clearSaveFailureNotice(saveNoticeKey);
    if (account !== undefined && account !== getCurrentUserHandle()) return false;
    rememberQueuedGroupChatIntegrity(chatId, responseData?.integrity);
    if (isActiveGroupChatSave && typeof responseData?.integrity === 'string' && responseData.integrity) {
        chat_metadata.integrity = responseData.integrity;
    }
    if (mewmoryHidePolicy) {
        try {
            onMewmoryHideSaved?.(responseData);
        } catch (error) {
            console.warn('Mewmory hide result callback failed after the group chat was saved.', error);
        }
    }

    if (shouldSaveGroup) {
        // Neconyan: strict saves cannot acknowledge deferred group metadata writes.
        if (throwOnError && !groups.some(candidate => candidate.id === group.id)) {
            throw new Error('Group not found');
        }
        await editGroup(throwOnError ? group.id : groupId, throwOnError, false, account);
    }

    return true;
}

/**
 * Renames a group member across all groups and their chats.
 * @param {string} oldAvatar Old avatar name
 * @param {string} newAvatar New avatar name
 * @param {string} newName New character name
 * @param {{ preserveMessageName?: boolean }} [options] Rename options
 */
export async function renameGroupMember(oldAvatar, newAvatar, newName, { preserveMessageName = false } = {}) {
    // Scan every group for our renamed character
    for (const group of groups) {
        try {
            // Try finding the member by old avatar link
            const memberIndex = group.members.findIndex(x => x == oldAvatar);

            // Character was not present in the group...
            if (memberIndex == -1) {
                continue;
            }

            // Replace group member avatar id and save the changes
            Object.assign(group, renameGroupMemberFields(group, oldAvatar, newAvatar));
            await editGroup(group.id, true, false, getCurrentUserHandle(), { background: true,
                backgroundChanges: { memberRename: { from: oldAvatar, to: newAvatar } } });
            console.log(`Renamed character ${newName} in group: ${group.name}`);

            // Load all chats from this group
            for (const chatId of group.chats) {
                const { records: messages, evidence } = await loadGroupChat(chatId);

                // Only save the chat if there were any changes to the chat content
                let hadChanges = false;
                // Chat shouldn't be empty
                if (Array.isArray(messages) && messages.length) {
                    // Who heard each message is listed by avatar file, even in chats where they never spoke
                    const sceneChanged = renameGroupSceneRecords(messages, oldAvatar, newAvatar);
                    // Iterate over every chat message
                    for (const message of messages) {
                        // Skip the chat header
                        if (Object.hasOwn(message, 'chat_metadata')) {
                            continue;
                        }

                        // Only look at character messages
                        if (message.is_user || message.is_system) {
                            continue;
                        }

                        // Message belonged to the old-named character:
                        // Update name (unless character speaks via a separate nickname), avatar thumbnail URL and original avatar link
                        if (message.force_avatar && message.force_avatar.indexOf(encodeURIComponent(oldAvatar)) !== -1) {
                            if (!preserveMessageName) {
                                message.name = newName;
                            }
                            message.force_avatar = message.force_avatar.replace(encodeURIComponent(oldAvatar), encodeURIComponent(newAvatar));
                            message.original_avatar = newAvatar;
                            hadChanges = true;
                        }
                    }

                    if (hadChanges || sceneChanged) {
                        if (hadChanges) {
                            await eventSource.emit(event_types.CHARACTER_RENAMED_IN_PAST_CHAT, messages, oldAvatar, newAvatar);
                        }

                        const token = beginRoleplaySave({ group: true, chat: String(chatId) }, { operationKey: uuidv4(), evidence });
                        try {
                            const saved = await saveRoleplayChatRequest(token, { id: chatId, chat: [...messages] });
                            if (!saved.ok) throw new Error('Group member could not be renamed');
                        } finally {
                            await finishRoleplaySave(token);
                        }

                        console.log(`Renamed character ${newName} in group chat: ${chatId}`);
                    }
                }
            }
        } catch (error) {
            console.log(`An error during renaming the character ${newName} in group: ${group.name}`);
            console.error(error);
        }
    }
}

/** Starts the group list request beside other start-up work. */
function prefetchGroups() {
    startupGroupListPromise ??= fetch('/api/groups/all', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
    });
    return startupGroupListPromise;
}

/**
 * Fetches all groups from the server and processes them.
 */
async function getGroups() {
    const readGeneration = ++groupListReadGeneration;
    const account = roleplayAccountStamp();
    const started = new Map(groups.map(group => [group.id, { group, revision: groupSaveStates.get(group.id)?.revision,
        evidence: groupReadEvidence.get(group), background: groupBackgroundState.get(group) }]));
    const pendingResponse = startupGroupListPromise;
    startupGroupListPromise = null;
    const response = await (pendingResponse ?? fetch('/api/groups/all', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
    }));

    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        try {
            if (readGeneration !== groupListReadGeneration || getCurrentUserHandle() !== account.owner
                || roleplayAccountStamp() !== account) return;
        } catch { return; }
        const failure = { code: error.code ?? error.error };
        const message = roleplayLoadErrorMessage(failure);
        if (!offerRoleplayRecovery(message, failure, null)) toastr.error(message);
        return;
    }

    if (response.ok) {
        /** @type {Group[]} */
        const data = await response.json();
        try {
            if (readGeneration !== groupListReadGeneration || getCurrentUserHandle() !== account.owner
                || roleplayAccountStamp() !== account) return;
        } catch { return; }
        const previous = groups;
        const applied = [];

        // Convert groups to new format
        for (const group of data) {
            const read = group.__roleplay;
            delete group.__roleplay;
            if (typeof group.id === 'number') {
                group.id = String(group.id);
            }
            if (group.disabled_members == undefined) {
                group.disabled_members = [];
            }
            if (group.chat_id == undefined) {
                group.chat_id = group.id;
                group.chats = [group.id];
                group.members = group.members
                    .map(x => characters.find(y => y.name == x)?.avatar)
                    .filter(x => x)
                    .filter(onlyUnique);
            }
            if (typeof group.chat_id === 'number') {
                group.chat_id = String(group.chat_id);
            }
            if (Array.isArray(group.chats) && group.chats.some(x => typeof x === 'number')) {
                group.chats = group.chats.map(x => String(x));
            }
            const current = previous.find(item => item.id === group.id);
            const atStart = started.get(group.id);
            const saveState = groupSaveStates.get(group.id);
            if (current && (current !== atStart?.group || saveState?.revision !== atStart?.revision
                || (saveState && saveState.status !== 'saved') || groupReadEvidence.get(current) !== atStart?.evidence
                || groupBackgroundState.get(current) !== atStart?.background || groupBackgroundState.get(current)?.failed)) {
                applied.push(current);
                continue;
            }
            if (!read || read.locator?.kind !== 'group' || read.locator.groupId !== group.id
                || !rememberRoleplayRead(read.locator, read)) {
                if (current) applied.push(current);
                continue;
            }
            const evidence = { account: read.account, source: read.source };
            groupReadEvidence.set(group, evidence);
            groupBackgroundState.set(group, { evidence, contents: snapshotGroupMetadata(group), failed: false });
            applied.push(group);
        }
        groups = applied;
    }
}

/**
 * Gets a group UI block for the list.
 * @param {Group} group Group object
 * @returns {JQuery<HTMLElement>} jQuery element representing the group block
 */
export function getGroupBlock(group) {
    let count = 0;
    let namesList = [];

    // Build inline name list
    if (Array.isArray(group.members) && group.members.length) {
        for (const member of group.members) {
            const character = characters.find(x => x.avatar === member || x.name === member);
            if (character) {
                namesList.push(character.name);
                count++;
            }
        }
    }

    const template = $('#group_list_template .group_select').clone();
    template.data('id', group.id);
    template.attr({ 'data-grid': group.id, 'data-chid': group.id });
    template.find('.ch_name').text(group.name).attr('title', `[Group] ${group.name}`);
    template.find('.group_fav_icon').css('display', 'none');
    template.addClass(group.fav ? 'is_fav' : '');
    template.toggleClass('is-active-entity', String(selected_group) === String(group.id));
    template.find('.ch_fav').val(String(group.fav));
    template.find('.group_select_counter').text(count + ' ' + (count != 1 ? t`characters` : t`character`));
    template.find('.group_select_block_list').text(namesList.join(', '));
    const isCurrentChat = String(selected_group) === String(group.id);
    template.find('.group_current_chat').toggle(isCurrentChat);
    template.toggleClass('is-current-chat', isCurrentChat);
    template.attr('aria-current', isCurrentChat ? 'page' : null);
    // Preserve names when the localiser revisits translated captions.
    template.find('[data-entity-action="open-chat"]').attr('aria-label', t`Open ${group.name}`).attr('data-i18n-ignore', '');
    template.find('[data-entity-action="edit-group"]').attr('aria-label', t`Edit ${group.name}`).attr('data-i18n-ignore', '');

    // Display inline tags
    const tagsElement = template.find('.tags');
    printTagList(tagsElement, { forEntityOrKey: group.id, tagOptions: { isCharacterList: true } });

    const avatar = getGroupAvatar(group);
    if (avatar) {
        $(template).find('.avatar').replaceWith(avatar);
    }

    return template;
}

/**
 * Updates the avatar display for a given group.
 * @param {Group} group Group object
 */
function updateGroupAvatar(group) {
    $('#group_avatar_preview').empty().append(getGroupAvatar(group));

    $('.group_select').each(function () {
        if ($(this).data('id') == group.id) {
            $(this).find('.avatar').replaceWith(getGroupAvatar(group));
        }
    });

    favsToHotswap();
}

/**
 * Checks if a URL is a valid image URL.
 * @param {string} url URL to check
 * @returns {boolean} True if valid, false otherwise
 */
function isValidImageUrl(url) {
    // check if empty dict
    if (!url || typeof url !== 'string' || Object.keys(url).length === 0) {
        return false;
    }
    // Quotes, angle brackets, whitespace and control characters never belong in an avatar URL.
    // eslint-disable-next-line no-control-regex
    if (/["'<>`\s\u0000-\u001f\u007f]/.test(url)) {
        return false;
    }
    if (url.slice(0, 5).toLowerCase() === 'data:') {
        // Only raster images: an SVG or HTML data URL can carry script.
        return isDataURL(url) && /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-z0-9+/]+=*$/i.test(url);
    }
    return url.startsWith('user') || url.startsWith('/user');
}

/**
 * Gets a group avatar element.
 * @param {Group} group Group object
 * @returns {JQuery<HTMLElement>} Group avatar element
 */
function getGroupAvatar(group) {
    if (!group) {
        return $('<div class="avatar"></div>').append($('<img>').attr('src', default_avatar));
    }
    // if isDataURL or if it's a valid local file url
    if (isValidImageUrl(group.avatar_url)) {
        return $('<div class="avatar" data-i18n-ignore></div>')
            .attr('title', t`[Group] ${group.name}`)
            .append($('<img>').attr('src', group.avatar_url));
    }

    const memberAvatars = [];
    if (group && Array.isArray(group.members) && group.members.length) {
        for (const member of group.members) {
            const charIndex = characters.findIndex(x => x.avatar === member);
            if (charIndex !== -1 && characters[charIndex].avatar !== 'none') {
                const avatar = getThumbnailUrlForViewport('avatar', characters[charIndex].avatar);
                memberAvatars.push(avatar);
            }
            if (memberAvatars.length === 4) {
                break;
            }
        }
    }

    const avatarCount = memberAvatars.length;

    if (avatarCount >= 1 && avatarCount <= 4) {
        const groupAvatar = $(`#group_avatars_template .collage_${avatarCount}`).clone();

        for (let i = 0; i < avatarCount; i++) {
            groupAvatar.find(`.img_${i + 1}`).attr({
                src: memberAvatars[i],
                loading: 'lazy',
                decoding: 'async',
            });
        }

        groupAvatar.attr({ title: t`[Group] ${group.name}`, 'data-i18n-ignore': '' });
        return groupAvatar;
    }

    // catch edge case where group had one member and that member is deleted
    if (avatarCount === 0) {
        return $('<div class="missing-avatar fa-solid fa-user-slash"></div>');
    }

    // default avatar
    const groupAvatar = $('#group_avatars_template .collage_1').clone();
    groupAvatar.find('.img_1').attr({
        src: group.avatar_url || system_avatar,
        loading: 'lazy',
        decoding: 'async',
    });
    groupAvatar.attr({ title: t`[Group] ${group.name}`, 'data-i18n-ignore': '' });
    return groupAvatar;
}

/**
 * Gets chat IDs for a group.
 * @param {string} groupId Group ID
 * @returns {string[]} Array of chat IDs
 */
function getGroupChatNames(groupId) {
    const group = groups.find(x => x.id === groupId);

    if (!group) {
        return [];
    }

    const names = [];
    for (const chatId of group.chats) {
        names.push(chatId);
    }
    return names;
}

/**
 * Tells the user a server-run group turn did not start. An image refusal has already raised its own notice
 * (see postSubmission in roleplay-workflows.js), so it gets no second, generic toast. An error whose text this feature
 * already put into the reader's language is marked, so the run-time localiser cannot match it again. A turn the server
 * could not be asked about is reported as not confirmed, never as failed: the server may be writing it.
 * @param {any} error The failure
 */
function reportGroupReplyFailure(error) {
    console.error('Group reply failed', error);
    if (isImageInputIssue(error)) return;
    const unconfirmed = unconfirmedReplyNotice(error);
    const shown = unconfirmed
        ? toastr.error(unconfirmed.message, unconfirmed.title)
        : toastr.error(error?.message || t`The group reply could not start. Please try again.`, t`Group reply failed`);
    if (error?.localized === true) shown?.find?.('.toast-message, .toast-title').attr('data-i18n-ignore', '');
}

/**
 * Generates text for the group chat by queueing members according to the activation strategy.
 * @param {boolean} byAutoMode If the generation was triggered programmatically.
 * @param {string?} type Generation type
 * @param {object} params Additional Generate parameters
 * @returns {Promise<string|void>} Generated text or nothing if no generation occurred
 */
async function generateGroupWrapper(byAutoMode, type = null, params = {}) {
    function throwIfAborted() {
        params.signal?.throwIfAborted();
    }

    if (online_status === 'no_connection') {
        is_group_generating = false;
        setSendButtonState(false);
        return Promise.resolve();
    }

    if (is_group_generating) {
        return Promise.resolve();
    }

    // Auto-navigate back to group menu
    if (menu_type !== 'group_edit') {
        select_group_chats(selected_group, false);
        if (typeof document === 'undefined' || (document.hidden !== true && document.visibilityState !== 'hidden')) {
            await delay(1);
        }
    }

    /** @type {any} Caution: JS war crimes ahead */
    let textResult = '';
    const group = groups.find((x) => x.id === selected_group);

    if (!group || !Array.isArray(group.members) || !group.members.length) {
        sendSystemMessage(system_message_types.EMPTY, '', { isSmallSys: true });
        return Promise.resolve();
    }

    const restoreAudience = beginGroupTurnAudience(type);
    try {
        throwIfAborted();
        hideSwipeButtons();
        is_group_generating = true;
        setSendButtonState(true);
        setCharacterName('');
        setCharacterId(undefined);
        const userInput = params.suppressUserMessage ? '' : String($('#send_textarea').val());

        // id of this specific batch for regeneration purposes
        group_generation_id = Date.now();
        const lastMessage = chat[chat.length - 1];
        let activationText = '';
        let isUserInput = false;

        if (userInput?.length && !byAutoMode) {
            isUserInput = true;
            activationText = userInput;
        } else {
            if (lastMessage && !lastMessage.is_system) {
                activationText = lastMessage.mes;
            }
        }

        const activationStrategy = getGroupActivationStrategy(group);
        const whisperTargets = getGroupMessageAudience()?.whisper_to || [];
        const enabledMembers = getGroupEnabledMembers(group).filter(avatar => !whisperTargets.length || whisperTargets.includes(avatar));
        if ((whisperTargets.length && !enabledMembers.length)
            || (!['swipe', 'continue'].includes(type) && chat_metadata.group_scene?.whisper_to?.length && !whisperTargets.length)) {
            toastr.warning(t`Your whisper recipient is unavailable. Choose someone present or switch to everyone.`);
            return;
        }
        let activatedMembers = [];

        const queuedSpeakerChids = getQueuedGroupSpeakerChids(group);
        const forcedChids = Array.isArray(params?.force_chids) ? params.force_chids
            : typeof params?.force_chid == 'number' ? [params.force_chid] : null;
        let usedSpeakerQueue = false;
        const addressedMemberChid = activeGroupTalkBurst && !isUserInput ? -1 : findDirectlyAddressedMember(group, activationText);
        const isWholeGroupAddress = isAddressedToEntireGroup(activationText);
        let useSceneDirector = false;
        let directorNote = '';
        if (whisperTargets.length && !['swipe', 'continue', 'quiet', 'impersonate'].includes(type)) {
            activatedMembers = enabledMembers.map(avatar => getCharacterIdByAvatar(avatar)).filter(chid => chid !== -1);
        } else if (params && Array.isArray(params.force_chids)) {
            activatedMembers = params.force_chids;
        } else if (params && typeof params.force_chid == 'number') {
            activatedMembers = [params.force_chid];
        } else if (!['quiet', 'swipe', 'continue', 'impersonate'].includes(type) && addressedMemberChid !== -1) {
            activatedMembers = [addressedMemberChid];
        } else if (!['quiet', 'swipe', 'continue', 'impersonate'].includes(type) && queuedSpeakerChids.length) {
            activatedMembers = queuedSpeakerChids;
            usedSpeakerQueue = true;
        } else if (!['quiet', 'swipe', 'continue', 'impersonate'].includes(type) && isWholeGroupAddress && isUserInput) {
            activatedMembers = enabledMembers.map(avatar => getCharacterIdByAvatar(avatar)).filter(chid => chid !== -1);
        } else if (type === 'quiet') {
            activatedMembers = activateSwipe(enabledMembers, { allowSystem: true }).slice(0, 1);

            if (activatedMembers.length === 0) {
                activatedMembers = activateListOrder(enabledMembers.slice(0, 1));
            }
        } else if (type === 'swipe' || type === 'continue') {
            activatedMembers = activateSwipe(enabledMembers, { allowSystem: false });

            if (activatedMembers.length === 0) {
                toastr.warning(t`Deleted group member swiped. To get a reply, add them back to the group.`);
                return;
            }
        } else if (type === 'impersonate') {
            activatedMembers = activateImpersonate(enabledMembers);
        } else if (activationStrategy === group_activation_strategy.NATURAL || activationStrategy === group_activation_strategy.DIRECTOR) {
            useSceneDirector = activationStrategy === group_activation_strategy.DIRECTOR;
            activatedMembers = activateNaturalOrder(enabledMembers, activationText, lastMessage, group.allow_self_responses, isUserInput, group);
        } else if (activationStrategy === group_activation_strategy.LIST && activeGroupTalkBurst && !isUserInput) {
            activatedMembers = activateListOrder([pickNextListSpeaker(enabledMembers, lastMessage?.original_avatar || '')]);
        } else if (activationStrategy === group_activation_strategy.LIST && isListRotateEnabled(group)) {
            activatedMembers = activateListOrder([getListRotateNextAvatar(group, enabledMembers, chat)]);
        } else if (activationStrategy === group_activation_strategy.LIST) {
            activatedMembers = activateListOrder(enabledMembers);
        } else if (activationStrategy === group_activation_strategy.POOLED) {
            activatedMembers = activatePooledOrder(enabledMembers, lastMessage, isUserInput);
        } else if (activationStrategy === group_activation_strategy.MANUAL && !isUserInput) {
            activatedMembers = shuffle(enabledMembers).slice(0, 1).map(x => characters.findIndex(y => y.avatar === x)).filter(x => x !== -1);
        }

        const canUseMultiSpeakerTurn = (params && Array.isArray(params.force_chids)) || (isWholeGroupAddress && isUserInput)
            || (usedSpeakerQueue && activatedMembers.length > 1);
        const shouldForceSingleSpeaker = !canUseMultiSpeakerTurn && !['quiet', 'swipe', 'continue', 'impersonate'].includes(type);
        activatedMembers = limitGroupSpeakersForControl(activatedMembers, shouldForceSingleSpeaker);
        const shouldRenderUserMessage = Boolean(userInput) && !byAutoMode && !['quiet', 'swipe', 'continue', 'impersonate'].includes(type);
        let didRenderUserMessage = false;

        if (shouldRenderUserMessage) {
            if (activatedMembers.length > 0) {
                setCharacterId(activatedMembers[0]);
            }

            const bias = getBiasStrings(userInput, type);
            if (bias.messageBias && !userInput.replace(/\{\{[\s\S]*?\}\}/gm, '').trim()) {
                sendSystemMessage(system_message_types.GENERIC, ' ', { bias: bias.messageBias });
            } else {
                await sendMessageAsUser(appendComposerSendAdditions(userInput), bias.messageBias);
            }
            didRenderUserMessage = true;
            $('#send_textarea').val('')[0].dispatchEvent(new Event('input', { bubbles: true }));
        }

        if (useSceneDirector) {
            setGroupDirectorChoosingIndicator(true);
            await unshallowGroupMembers(selected_group);
            const burst = activeGroupTalkBurst && !isUserInput ? activeGroupTalkBurst : null;
            const directed = await runGroupSceneDirector(group, enabledMembers, {
                signal: params?.signal ?? null,
                maxSpeakers: burst ? Math.max(1, Math.min(GROUP_DIRECTOR_MAX_SPEAKERS, burst.remaining)) : GROUP_DIRECTOR_MAX_SPEAKERS,
                continuing: Boolean(burst),
            });
            setGroupDirectorChoosingIndicator(false);
            throwIfAborted();
            if (directed) {
                activatedMembers = directed.chids;
                directorNote = directed.reason;
                updateGroupNextUp(directed);
                if (!directed.chids.length) {
                    toastr.info(directed.reason || t`The scene is waiting for you.`, t`Waiting for you`);
                }
            } else if (groupDirectorFailure) {
                directorNote = t`usual order, the Scene Director did not choose`;
                updateGroupNextUp({ chids: [], reason: '', fallback: groupDirectorFailure, timeoutSeconds: getGroupDirectorTimeoutSeconds(group) });
                notifyGroupDirectorFallback(groupDirectorFailure, group);
            }
        }

        const unavailableMembers = activatedMembers.filter(chid => !enabledMembers.includes(characters[chid]?.avatar));
        activatedMembers = activatedMembers.filter(chid => enabledMembers.includes(characters[chid]?.avatar));
        // A member picked by hand who is muted or away says so instead of failing silently.
        const reportedBlocked = Boolean(forcedChids) && unavailableMembers.length > 0
            && reportBlockedGroupSpeakers(group, unavailableMembers);
        if (activatedMembers.length === 0) {
            if ((type === 'swipe' || type === 'continue') && !reportedBlocked) {
                toastr.warning(t`The speaker is muted, away or no longer in the group.`);
            }
            if (activationStrategy === group_activation_strategy.MANUAL && isUserInput && didRenderUserMessage && !forcedChids) {
                // Manual order waits for a pick; the bar asks who answers instead of doing nothing.
                groupAwaitingPick = true;
                updateGroupNextUp();
            }
            return Promise.resolve();
        }

        const memberName = avatar => getCharacterChatName(characters.find(character => character.avatar === avatar)) || avatar;
        beginGroupTurn({
            groupId: group.id,
            chatId: String(getCurrentChatId() || ''),
            startIndex: chat.length,
            speakers: activatedMembers.map(chid => ({ avatar: characters[chid]?.avatar, name: getCharacterChatName(characters[chid]) })),
            whisperTargets: whisperTargets.map(memberName),
            directorReason: directorNote,
        });

        const ensembleTurn = group.ensemble_replies === true && activatedMembers.length > 1
            && !['quiet', 'swipe', 'continue', 'impersonate'].includes(type);
        // Scene-specific turns use the browser's prompt and visibility rules. The Scene Director
        // picks in the page; the server then writes the speakers it chose, Narrator included.
        const ordinaryTurn = !ensembleTurn && !usesGroupSceneVisibility(activatedMembers)
            && !['quiet', 'swipe', 'continue', 'impersonate'].includes(type) && !params?.quiet_prompt && getCurrentChatId();
        const automaticRouting = ordinaryTurn && params?.skipNativeRoleplay === undefined;
        const routing = automaticRouting ? await import('./browser-reply-routing.js') : null;
        const preferServer = routing?.prefersServerReplies() === true;
        let serverRequired = Boolean(routing) && !preferServer && await routing.requiresServerReply(activatedMembers);
        let serverRequirementKnown = Boolean(routing) && !preferServer;
        // A preferred server turn may fall back to the browser only when no
        // Notebook context needs the server's prompt. Probe only on that fallback.
        const serverMustOwn = async () => {
            if (serverRequired || !preferServer) return serverRequired;
            if (!serverRequirementKnown) {
                serverRequired = await routing.requiresServerReply(activatedMembers);
                serverRequirementKnown = true;
            }
            return serverRequired;
        };
        let groupWorkflows = null;
        let forcedAvatars = [];
        let groupReady = false;
        if (ordinaryTurn && (params?.skipNativeRoleplay === false || preferServer || serverRequired)) {
            groupWorkflows = await import('./neconyan-conversation/roleplay-workflows.js');
            const { roleplayAccountStamp } = await import('./roleplay-save-chain.js');
            let ready = true;
            try { roleplayAccountStamp(); } catch { ready = false; }
            forcedAvatars = activatedMembers.map(chid => characters[chid]?.avatar).filter(Boolean);
            groupReady = ready && forcedAvatars.length === activatedMembers.length;
            // Explicit server callers keep their existing path. Automatic routing
            // must not lose page instructions the group server payload cannot carry.
            if (automaticRouting && groupReady && await groupWorkflows.groupPagePromptsBlocked()) {
                if (await serverMustOwn()) {
                    throw new Error('The selected Notebook context cannot be combined with these page prompts. Nothing was generated.');
                }
                groupReady = false;
            }
        }
        throwIfAborted();
        const useGroupServer = ordinaryTurn && groupReady
            && (params?.skipNativeRoleplay === false || preferServer || serverRequired);
        let sceneRefused = false;
        if (useGroupServer) {
            deactivateSendButtons();
            setGroupTypingIndicator(characters[activatedMembers[0]]?.name || '', directorNote);
            await eventSource.emit(event_types.GROUP_WRAPPER_STARTED, { selected_group, type, nativeRoleplay: true });
            try {
                textResult = await groupWorkflows.submitRoleplayGroupTurn({ groupId: selected_group, forcedAvatars,
                    generationId: group_generation_id, directorReason: directorNote, signal: params?.signal ?? null });
            } catch (error) {
                // The saved scene needs the page for this turn and nothing was started, so write it here.
                sceneRefused = error?.body?.code === 'roleplay_group_scene' && !params?.signal?.aborted && !await serverMustOwn();
                if (!sceneRefused) {
                    if (!params?.signal?.aborted && error?.name !== 'AbortError') reportGroupReplyFailure(error);
                    throw error;
                }
            }
            if (!sceneRefused) {
                if (queuedSpeakerChids.length && !forcedChids) {
                    clearSelectedGroupSpeaker();
                }
                return Promise.resolve(textResult);
            }
        }
        if (automaticRouting && (preferServer || serverRequired) && await serverMustOwn()) {
            throw new Error('The selected Notebook context needs a server reply. Please reload and try again.');
        }

        await unshallowGroupMembers(selected_group);
        groupChatQueueOrder = new Map();

        if (power_user.show_group_chat_queue) {
            for (let i = 0; i < activatedMembers.length; ++i) {
                groupChatQueueOrder.set(characters[activatedMembers[i]].avatar, i + 1);
            }
        }
        await eventSource.emit(event_types.GROUP_WRAPPER_STARTED, { selected_group, type });
        if (ensembleTurn) {
            textResult = await generateGroupEnsemble(group, activatedMembers, { ...params, suppressUserMessage: didRenderUserMessage || params.suppressUserMessage });
            clearSelectedGroupSpeaker();
            return textResult;
        }
        // now the real generation begins: cycle through every activated character
        for (const chId of activatedMembers) {
            throwIfAborted();
            setSendButtonState(true);
            deactivateSendButtons();
            const activeSpeakerName = getCharacterChatName(characters[chId]);
            setCharacterId(chId);
            setCharacterName(activeSpeakerName);
            setGroupTypingIndicator(activeSpeakerName, directorNote);
            markGroupTurnSpeaker(characters[chId]?.avatar);
            if (power_user.show_group_chat_queue) {
                printGroupMembers();
            }
            await eventSource.emit(event_types.GROUP_MEMBER_DRAFTED, chId);

            // Wait for generation to finish
            const generateType = ['swipe', 'impersonate', 'quiet', 'continue'].includes(type) ? type : 'normal';
            const speakerName = activeSpeakerName || 'the selected speaker';
            const contextPrompt = getGroupMemberRole(group, characters[chId]) === 'narrator' ? buildNarratorReminder(name1) : buildContextAwareGroupPrompt(speakerName, {
                targetName: addressedMemberChid === chId ? getMessageSpeakerName(lastMessage) : '',
                ownLines: isKeepOwnLinesEnabled(group),
                otherNames: getOtherMemberNames(getGroupNames(), speakerName),
                userName: name1,
            });
            const mergedParams = { ...(params || {}) };
            mergedParams.quiet_prompt = [mergedParams.quiet_prompt, contextPrompt, getGroupScenePrompt(group)].filter(Boolean).join('\n');
            mergedParams.quietToLoud = true;
            mergedParams.suppressUserMessage = didRenderUserMessage || mergedParams.suppressUserMessage;
            // Impersonation writes the user's own line, and the user heard everything.
            const sceneAvatars = type === 'impersonate' ? [] : [characters[chId].avatar];
            textResult = await runWithGroupScene(sceneAvatars, () => runWithGroupMemberConnection(group, characters[chId]?.avatar, () => Generate(generateType, { automatic_trigger: byAutoMode, ...mergedParams })), generateType);
            if (textResult?.generationOutcome) break;
            let messageChunk = textResult?.messageChunk;

            if (messageChunk) {
                while (shouldAutoContinue(messageChunk, type === 'impersonate', mergedParams)) {
                    throwIfAborted();
                    setSendButtonState(true);
                    textResult = await runWithGroupScene(sceneAvatars, () => runWithGroupMemberConnection(group, characters[chId]?.avatar, () => Generate('continue', { automatic_trigger: byAutoMode, ...mergedParams, companionHistoryTarget: undefined })), 'continue');
                    if (textResult?.generationOutcome) break;
                    messageChunk = textResult?.messageChunk;
                }
            }

            if (textResult?.generationOutcome) break;
            if (power_user.show_group_chat_queue) {
                groupChatQueueOrder.delete(characters[chId].avatar);
                groupChatQueueOrder.forEach((value, key, map) => map.set(key, value - 1));
            }
            setGroupTypingIndicator('');
        }

        if (queuedSpeakerChids.length && !forcedChids) {
            clearSelectedGroupSpeaker();
        }
    } catch (error) {
        if (!params.signal?.aborted && error?.name !== 'AbortError') throw error;
    } finally {
        restoreAudience();
        setGroupTypingIndicator('');
        finishGroupTurn();
        is_group_generating = false;
        setSendButtonState(false);
        setCharacterId(undefined);
        if (power_user.show_group_chat_queue) {
            groupChatQueueOrder = new Map();
            printGroupMembers();
        }
        setCharacterName('');
        activateSendButtons();
        showSwipeButtons();
        await eventSource.emit(event_types.GROUP_WRAPPER_FINISHED, { selected_group, type });
    }

    return Promise.resolve(textResult);
}

async function generateGroupEnsemble(group, chids, params) {
    const scope = { groupId: group.id, chatId: getCurrentChatId(), generation: getChatGeneration(),
        members: chids.map(chid => ({ name: getCharacterChatName(characters[chid]), avatar: characters[chid].avatar })) };
    const before = chat.length;
    activeGroupEnsemble = scope;
    deactivateSendButtons();
    setCharacterId(chids[0]);
    setCharacterName('Narrator');
    setGroupTypingIndicator(scope.members.map(member => member.name).join(', '));
    try {
        await eventSource.emit(event_types.GROUP_MEMBER_DRAFTED, chids[0]);
        return await runWithGroupScene(scope.members.map(member => member.avatar), () => Generate('normal', { ...params, skipNativeRoleplay: true, suppressAutoContinue: true, quietToLoud: true,
            quiet_prompt: [params.quiet_prompt, buildEnsemblePrompt(scope.members.map(member => member.name), name1), getGroupScenePrompt(group)].filter(Boolean).join('\n') }));
    } finally {
        activeGroupEnsemble = null;
        // Keep completed output even when an after-reply Agent or cancellation interrupts the call.
        const current = () => selected_group === scope.groupId && getCurrentChatId() === scope.chatId && getChatGeneration() === scope.generation;
        const findReply = () => chat.findIndex((message, i) => i >= before && !message.is_user && !message.is_system && message.extra?.gen_id === group_generation_id);
        // After-reply Agents read the whole reply, so let them finish before it becomes passages.
        if (current() && chat[findReply()]?.mes) await waitForAgentWorkIdle({ isCancelled: () => !current() });
        if (current()) {
            const index = findReply();
            if (index !== -1 && chat[index].mes) {
                const messages = createEnsembleMessages(chat[index], scope.members, avatar => getThumbnailUrl('avatar', avatar), system_avatar);
                chat.splice(index, 1, ...messages);
                await Promise.all([saveGroupChat(group.id, false, false, true), printMessages()]);
            }
        }
    }
}

/**
 * Gets the generation ID of the last chat message.
 * @returns {number|null} Generation ID or null
 */
function getLastMessageGenerationId() {
    let generationId = null;
    if (chat.length > 0) {
        const lastMes = chat[chat.length - 1];
        if (!lastMes.is_user && !lastMes.is_system && lastMes.extra) {
            generationId = lastMes.extra.gen_id;
        }
    }
    return generationId;
}

/**
 * Activate group chat members for 'impersonate' generation type.
 * @param {string[]} members Array of group member avatar ids
 * @returns {number[]} Array of character ids
 */
function activateImpersonate(members) {
    const randomIndex = Math.floor(Math.random() * members.length);
    const activatedMembers = [members[randomIndex]];
    const memberIds = activatedMembers
        .map((x) => characters.findIndex((y) => y.avatar === x))
        .filter((x) => x !== -1);
    return memberIds;
}

/**
 * Activates a group member based on the last message.
 * @param {string[]} members Array of group member avatar ids
 * @param {Object} [options] Options object
 * @param {boolean} [options.allowSystem] Whether to allow system messages
 * @returns {number[]} Array of character ids
 */
function activateSwipe(members, { allowSystem = false } = {}) {
    let activatedNames = [];
    const lastMessage = chat[chat.length - 1];

    if (!lastMessage) {
        return [];
    }

    if (lastMessage.is_user || (!allowSystem && lastMessage.is_system) || lastMessage.extra?.type === system_message_types.NARRATOR) {
        for (const message of chat.slice().reverse()) {
            if (message.is_user || (!allowSystem && message.is_system) || message.extra?.type === system_message_types.NARRATOR) {
                continue;
            }

            if (message.original_avatar) {
                activatedNames.push(message.original_avatar);
                break;
            }
        }

        if (activatedNames.length === 0) {
            activatedNames.push(shuffle(members.slice())[0]);
        }
    }

    // pre-update group chat swipe
    if (!lastMessage.original_avatar) {
        const matches = characters.filter(x => characterMatchesName(x, lastMessage.name));

        for (const match of matches) {
            if (members.includes(match.avatar)) {
                activatedNames.push(match.avatar);
                break;
            }
        }
    } else {
        activatedNames.push(lastMessage.original_avatar);
    }

    const memberIds = activatedNames
        .map((x) => characters.findIndex((y) => y.avatar === x))
        .filter((x) => x !== -1);
    return memberIds;
}

/**
 * Activate group members for the list activation order.
 * @param {string[]} members Array of group member avatar ids
 * @returns {number[]} Array of character ids
 */
function resolveCardMacros(text, characterName) {
    return String(text || '')
        .replace(/\{\{char\}\}/gi, characterName)
        .replace(/\{\{user\}\}/gi, name1 || 'User');
}

function getGroupDirectorMembers(members) {
    return members.map(avatar => {
        const chid = getCharacterIdByAvatar(avatar);
        const character = characters[chid];
        const chatName = getCharacterChatName(character);
        if (!chatName) {
            return null;
        }
        const card = character.description || character.personality || '';
        return { chid, avatar, name: chatName, role: getGroupMemberRole(getSelectedGroupRecord(), character), summary: summariseMemberCard(resolveCardMacros(card, chatName)) };
    }).filter(Boolean);
}

function getGroupDirectorHistory(members) {
    const start = getGroupStartRules();
    return chat
        .filter(message => message && !message.is_system && !message.extra?.group_scene?.whisper_to?.length
            && members.every(avatar => canGroupMemberSee(message, avatar, start)) && String(message.mes || '').trim())
        .slice(-12)
        .map(message => ({ name: message.name, text: message.mes, isUser: Boolean(message.is_user) }));
}

async function requestGroupDirectorText(group, prompt, signal) {
    const profileId = String(group?.director_profile || '');
    const { ConnectionManagerRequestService } = profileId ? await import('./extensions/shared.js') : {};
    let hasProfile = false;
    try {
        hasProfile = Boolean(profileId) && ConnectionManagerRequestService.getSupportedProfiles().some(profile => profile.id === profileId);
    } catch {
        hasProfile = false;
    }
    if (hasProfile) {
        const response = await ConnectionManagerRequestService.sendRequest(profileId, prompt, GROUP_DIRECTOR_RESPONSE_TOKENS,
            { stream: false, signal, extractData: true, includePreset: false, includeInstruct: true });
        return typeof response === 'string' ? response : String(response?.content ?? '');
    }
    const data = await generateRawData({
        prompt,
        api: main_api,
        instructOverride: main_api === 'openai',
        responseLength: GROUP_DIRECTOR_RESPONSE_TOKENS,
        signal,
        cacheScope: 'auxiliary',
    });
    return String(extractMessageFromData(data, main_api, { excludeReasoning: true }) || '');
}

/**
 * Ask the scene director who speaks next. Resolves to null on a timeout, a failure or an unusable answer,
 * so the caller keeps its own pick and the reply is never held up for long.
 * @param {object} group Group record
 * @param {string[]} members Avatars of members who may speak
 * @param {object} [options]
 * @param {AbortSignal|null} [options.signal] Stop signal for the whole turn
 * @param {number} [options.maxSpeakers] Most speakers to pick
 * @param {boolean} [options.continuing] The user is listening while the characters talk among themselves
 * @returns {Promise<{chids: number[], reason: string}|null>}
 */
export async function runGroupSceneDirector(group, members, { signal = null, maxSpeakers = GROUP_DIRECTOR_MAX_SPEAKERS, continuing = false } = {}) {
    groupDirectorFailure = '';
    const entries = getGroupDirectorMembers(Array.isArray(members) ? members : []);
    if (entries.length < 2 || signal?.aborted) {
        return null;
    }
    let timedOut = false;

    const prompt = buildDirectorPrompt({ members: entries, messages: getGroupDirectorHistory(members), userName: name1, maxSpeakers, continuing });
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener?.('abort', stop, { once: true });
    const timeoutMs = getGroupDirectorTimeoutMs(group);
    let timer = null;
    const timeout = new Promise(resolve => {
        timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
            resolve(null);
        }, timeoutMs);
    });

    try {
        const text = await Promise.race([requestGroupDirectorText(group, prompt, controller.signal), timeout]);
        if (typeof text !== 'string' || controller.signal.aborted) {
            groupDirectorFailure = timedOut ? 'timeout' : '';
            return null;
        }
        const { speakers, reason, paused } = parseDirectorResponse(text, entries.map(entry => entry.name), maxSpeakers);
        const chids = speakers.map(name => entries.find(entry => entry.name === name)?.chid).filter(chid => Number.isInteger(chid));
        if (!chids.length && !paused) {
            groupDirectorFailure = 'unusable';
            console.warn('[Group director] The answer named no member, so the usual speaker choice is used.', text);
            return null;
        }
        return { chids, reason };
    } catch (error) {
        if (!signal?.aborted) {
            groupDirectorFailure = timedOut ? 'timeout' : 'error';
            console.warn('[Group director] Falling back to the usual speaker choice.', error);
        }
        return null;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', stop);
    }
}

function activateListOrder(members) {
    let activatedMembers = members.filter(onlyUnique);

    // map to character ids
    const memberIds = activatedMembers
        .map((x) => characters.findIndex((y) => y.avatar === x))
        .filter((x) => x !== -1);
    return memberIds;
}

/**
 * Activate group members based on the last message.
 * @param {string[]} members List of member avatars
 * @param {Object} lastMessage Last message
 * @param {boolean} isUserInput Whether the user has input text
 * @returns {number[]} List of character ids
 */
function activatePooledOrder(members, lastMessage, isUserInput) {
    /** @type {string} */
    let activatedMember = null;
    /** @type {string[]} */
    const spokenSinceUser = [];

    for (const message of chat.slice().reverse()) {
        if (message.is_user || isUserInput) {
            break;
        }

        if (message.is_system || message.extra?.type === system_message_types.NARRATOR) {
            continue;
        }

        if (message.original_avatar) {
            spokenSinceUser.push(message.original_avatar);
        }
    }

    const haveNotSpoken = members.filter(x => !spokenSinceUser.includes(x));

    if (haveNotSpoken.length) {
        activatedMember = haveNotSpoken[Math.floor(Math.random() * haveNotSpoken.length)];
    }

    if (activatedMember === null) {
        const lastMessageAvatar = members.length > 1 && lastMessage && !lastMessage.is_user && lastMessage.original_avatar;
        const randomPool = lastMessageAvatar ? members.filter(x => x !== lastMessage.original_avatar) : members;
        activatedMember = randomPool[Math.floor(Math.random() * randomPool.length)];
    }

    const memberId = characters.findIndex(y => y.avatar === activatedMember);
    return memberId !== -1 ? [memberId] : [];
}

/**
 * Activate group members for the natural activation order.
 * @param {string[]} members Array of group member avatar ids
 * @param {string} input User input that triggered the generation
 * @param {ChatMessage} lastMessage Last message in the chat
 * @param {boolean} allowSelfResponses If the group allows self-responses
 * @param {boolean} isUserInput If the generation was triggered by user input
 * @param {Group} [group] Group whose chattiness overrides apply
 * @returns {number[]} Array of character ids
 */
function activateNaturalOrder(members, input, lastMessage, allowSelfResponses, isUserInput, group = null) {
    let activatedMembers = [];

    // prevents the same character from speaking twice
    let bannedUser = !isUserInput && lastMessage && !lastMessage.is_user && lastMessage.name;

    // ...unless allowed to do so
    if (allowSelfResponses) {
        bannedUser = undefined;
    }

    // find mentions (excluding self)
    if (input && input.length) {
        for (let inputWord of extractAllWords(input)) {
            for (let member of members) {
                const character = characters.find(x => x.avatar === member);

                if (!character || characterMatchesName(character, bannedUser, { caseInsensitive: true })) {
                    continue;
                }

                if (getCharacterNames(character).some(candidate => extractAllWords(candidate).includes(inputWord))) {
                    activatedMembers.push(member);
                    break;
                }
            }
        }
    }

    const chattyMembers = [];
    // activation by talkativeness (in shuffled order, except banned)
    const shuffledMembers = shuffle([...members]);
    for (let member of shuffledMembers) {
        const character = characters.find((x) => x.avatar === member);

        if (!character || characterMatchesName(character, bannedUser, { caseInsensitive: true })) {
            continue;
        }

        const rollValue = Math.random();
        const talkativeness = getMemberChattiness(group, member, character, talkativeness_default);
        if (talkativeness >= rollValue) {
            activatedMembers.push(member);
        }
        if (talkativeness > 0) {
            chattyMembers.push(member);
        }
    }

    // pick 1 at random if no one was activated
    let retries = 0;
    // try to limit the selected random character to those with talkativeness > 0
    const randomPool = chattyMembers.length > 0 ? chattyMembers : members;
    while (activatedMembers.length === 0 && ++retries <= randomPool.length) {
        const randomIndex = Math.floor(Math.random() * randomPool.length);
        const character = characters.find((x) => x.avatar === randomPool[randomIndex]);

        if (!character) {
            continue;
        }

        activatedMembers.push(randomPool[randomIndex]);
    }

    // de-duplicate array of character avatars
    activatedMembers = activatedMembers.filter(onlyUnique);

    // map to character ids
    const memberIds = activatedMembers
        .map((x) => characters.findIndex((y) => y.avatar === x))
        .filter((x) => x !== -1);
    return memberIds;
}

/**
 * Deletes a group from the server by ID.
 * @param {string} id Group ID to delete
 * @param {object|null} [move] What confirmDelete answered, when the user was asked
 * @returns {Promise<true|undefined>} True once the group is deleted, nothing when the server refused
 */
async function deleteGroup(id, move = null) {
    const group = groups.find((x) => x.id === id);

    const response = await sendDelete(move, extra => sendRoleplayLifecycle('/api/groups/delete', { id, ...extra }, uuidv4(),
        (body, signal) => fetch('/api/groups/delete', { method: 'POST', headers: getRequestHeaders(), body, signal })));

    if (!response.ok) return;

    if (group && Array.isArray(group.chats)) {
        for (const chatId of group.chats) {
            await eventSource.emit(event_types.GROUP_CHAT_DELETED, chatId);
        }
    }

    // An open of the deleted group still waiting ends here; opens of anything else go on. Only the deleted
    // group's own chat is closed.
    endChatOpensFor(id);
    const closeChat = selected_group === id;
    if (closeChat) {
        await clearChat();
        selected_group = null;
    }
    delete tag_map[id];
    if (closeChat) {
        resetChatState();
        await printMessages();
    }
    await getCharacters();

    select_rm_info(move?.reported ? 'group_delete_no_toast' : 'group_delete', id);

    if (closeChat) {
        $('#rm_button_selected_ch').children('h2').text('');
    }
    return true;
}

/**
 * Edits a group by ID.
 * @param {string} id Group ID to edit
 * @param {boolean} immediately Whether to save immediately
 * @param {boolean} reload Whether to reload the groups after saving
 * @returns {Promise<void>} Promise that resolves when the group is edited
 */
export async function editGroup(id, immediately, reload = true, account = getCurrentUserHandle(), { background = false, backgroundChanges = null } = {}) {
    let group = groups.find((x) => x.id === id);

    if (!group) {
        return;
    }

    const previous = pendingGroupMetadataSaves.get(id);
    let coalesced = null;
    if (previous) {
        clearTimeout(previous.timer);
        pendingGroupMetadataSaves.delete(id);
        if (previous.job.background === background) {
            coalesced = previous.job;
            if (queuedGroupMetadataById.get(id) === coalesced) queuedGroupMetadataById.delete(id);
            void finishRoleplaySave(coalesced.token);
        } else {
            // Different actors own different contents and authority; dispatch both in order.
            void _save(previous.job).catch(error => console.error('Error while saving group.', error));
        }
    }
    const prior = queuedGroupMetadataById.get(id);
    const applied = groupBackgroundState.get(group);
    if (background && (!backgroundChanges || Object.keys(backgroundChanges).some(key => !['memberRename', 'conversation_settings'].includes(key))
        || (!prior && !coalesced && !applied))) {
        if (applied) applied.failed = true;
        throw new Error(uiText('Reload the group before background changes.'));
    }
    const revision = background ? groupSaveStates.get(id)?.revision ?? 0 : markGroupSaveDirty(id);
    const base = background ? structuredClone(coalesced?.snapshot ?? prior?.snapshot ?? applied.contents) : null;
    const changes = background ? structuredClone(backgroundChanges) : null;
    if (changes?.memberRename) {
        const { from, to } = changes.memberRename;
        if (typeof from !== 'string' || typeof to !== 'string' || !Array.isArray(base.members) || !base.members.includes(from)) {
            throw new Error(uiText('Reload the group before renaming its member.'));
        }
        Object.assign(changes, renameGroupMemberFields(base, from, to));
        delete changes.memberRename;
    }
    const snapshot = background ? { ...base, ...changes } : snapshotGroupMetadata(group);
    const sourceAfter = background ? coalesced ? coalesced.sourceAfter : prior?.token ?? null : null;
    const sourceEvidence = background && !sourceAfter ? coalesced?.sourceEvidence ?? applied.evidence : null;
    const token = beginRoleplaySave({ kind: 'group', groupId: String(id) }, { operationKey: uuidv4(), owner: account,
        ...(background ? sourceAfter ? { after: sourceAfter } : { evidence: sourceEvidence } : {}) });
    const job = { group, groupId: id, reload, account, revision, token, snapshot, background, sourceAfter, sourceEvidence };
    queuedGroupMetadataById.set(id, job);
    if (immediately) {
        return await _save(job);
    }

    saveGroupDebounced(job);
}

/**
 * Unshallows all definitions of group members.
 * @param {string} groupId Id of the group
 * @returns {Promise<void>} Promise that resolves when all group members are unshallowed
 */
export async function unshallowGroupMembers(groupId) {
    const group = groups.find(x => x.id == groupId);
    if (!group) {
        return;
    }
    const members = group.members;
    if (!Array.isArray(members)) {
        return;
    }
    for (const member of members) {
        const index = characters.findIndex(x => x.avatar === member);
        if (index === -1) {
            continue;
        }
        await unshallowCharacter(String(index));
    }
}

/**
 * Modifies a group member by adding or removing them.
 * @param {string} groupId Group ID
 * @param {JQuery<HTMLElement>} groupMember Group member element
 * @param {boolean} isDelete If true, removes the member; otherwise adds the member
 */
async function modifyGroupMember(groupId, groupMember, isDelete) {
    const id = groupMember.data('id');
    const thisGroup = groups.find((x) => x.id == groupId);
    const membersArray = thisGroup?.members ?? newGroupMembers;

    if (isDelete) {
        const index = membersArray.findIndex((x) => x === id);
        if (index !== -1) {
            membersArray.splice(membersArray.indexOf(id), 1);
            if (thisGroup) {
                setGroupMemberModel(thisGroup, id, '');
                setGroupMemberProfile(thisGroup, id, '');
                setMemberChattinessOverride(thisGroup, id, null);
            }
        }
    } else {
        if (!membersArray.includes(id)) {
            membersArray.unshift(id);
        }
    }

    if (openGroupId) {
        await unshallowGroupMembers(openGroupId);
        await editGroup(openGroupId, false, false);
        updateGroupAvatar(thisGroup);
        if (!isDelete) noteLateGroupMember(openGroupId, id);
        if (openGroupId === selected_group) refreshGroupHeardBadges();
    } else {
        markGroupSaveDirty();
    }

    printGroupCandidates();
    printGroupMembers();

    // Refresh the tag filters for both lists to reflect any new tags
    printTagFilters(tag_filter_type.group_candidates_list);
    printTagFilters(tag_filter_type.group_members_list);

    const groupHasMembers = openGroupId
        ? (thisGroup?.members?.length ?? 0) > 0
        : newGroupMembers.length > 0;
    $('#rm_group_submit').prop('disabled', !groupHasMembers);
}

/**
 * Reorders a group member up or down.
 * @param {string} groupId Group ID
 * @param {JQuery<HTMLElement>} groupMember Group member element
 * @param {string} direction Direction to move the member ('up' or 'down')
 * @returns {Promise<void>} Promise that resolves when the member has been reordered
 */
async function reorderGroupMember(groupId, groupMember, direction) {
    const id = groupMember.data('id');
    const thisGroup = groups.find((x) => x.id == groupId);
    const memberArray = thisGroup?.members ?? newGroupMembers;

    const indexOf = memberArray.indexOf(id);
    if (direction == 'down') {
        const next = memberArray[indexOf + 1];
        if (next) {
            memberArray[indexOf + 1] = memberArray[indexOf];
            memberArray[indexOf] = next;
        }
    }
    if (direction == 'up') {
        const prev = memberArray[indexOf - 1];
        if (prev) {
            memberArray[indexOf - 1] = memberArray[indexOf];
            memberArray[indexOf] = prev;
        }
    }

    await saveGroupMemberOrder(groupId, thisGroup);
}

/**
 * Redraws the cast and saves a changed member order. Move up, Move down and dragging all save through here.
 * @param {string} groupId Group ID
 * @param {Group|undefined} thisGroup Open group, or undefined while creating one
 */
async function saveGroupMemberOrder(groupId, thisGroup) {
    printGroupMembers();

    // Existing groups need to modify members list
    if (openGroupId) {
        await editGroup(groupId, false, false);
        updateGroupAvatar(thisGroup);
    }
}

/**
 * Puts the dragged rows of the visible page in their new order. Only the places those members held change,
 * so members on other pages keep theirs.
 * @param {string[]} members Whole member order
 * @param {string[]} visibleOrder Avatars of the visible rows, top to bottom, after the drop
 * @returns {string[]} New member order
 */
function reorderVisibleGroupMembers(members, visibleOrder) {
    const visible = visibleOrder.filter(avatar => members.includes(avatar));
    const places = visible.map(avatar => members.indexOf(avatar)).sort((a, b) => a - b);
    const result = [...members];
    places.forEach((place, index) => {
        result[place] = visible[index];
    });
    return result;
}

async function onGroupRosterSortStop() {
    const thisGroup = openGroupId ? groups.find((x) => x.id == openGroupId) : undefined;
    const memberArray = thisGroup?.members ?? newGroupMembers;
    const visibleOrder = $('#rm_group_chats_block #rm_group_members > .sb-cast-row').toArray().map(row => String($(row).data('id') ?? ''));
    const reordered = reorderVisibleGroupMembers(memberArray, visibleOrder);
    if (reordered.every((avatar, index) => avatar === memberArray[index])) {
        return;
    }
    memberArray.splice(0, memberArray.length, ...reordered);
    await saveGroupMemberOrder(openGroupId, thisGroup);
    await eventSource.emit(event_types.GROUP_UPDATED);
}

function initGroupRosterSortable() {
    const list = $('#rm_group_chats_block #rm_group_members');
    if (!list.length || typeof list.sortable !== 'function') {
        return;
    }
    if (!list.hasClass('ui-sortable')) {
        list.sortable({
            items: '> .sb-cast-row',
            handle: '.sb-cast-grip',
            // The grip is a button for keyboards and screen readers; jQuery UI cancels drags that start on buttons by default.
            cancel: 'input, textarea, select, option',
            axis: 'y',
            tolerance: 'pointer',
            placeholder: 'sb-cast-placeholder',
            forcePlaceholderSize: true,
            delay: getSortableDelay(),
            stop: () => void onGroupRosterSortStop(),
        });
    }
    // A search shows the cast in match order, not speaking order, so dragging waits until it is cleared.
    list.sortable('option', 'disabled', Boolean($('#rm_group_members_filter').val()));
}

async function onGroupActivationStrategyInput(e) {
    const strategy = Number(e.target.value);
    const group = openGroupId && groups.find((x) => x.id == openGroupId);
    syncGroupListRotateBlock(strategy);
    syncGroupDirectorProfileBlock(
        strategy,
        group ? group.director_profile : $('#rm_group_director_profile').val(),
        group ? group.director_timeout : $('#rm_group_director_timeout').val(),
    );
    if (group) {
        group.activation_strategy = strategy;
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupListRotateInput() {
    const group = openGroupId && groups.find((x) => x.id == openGroupId);
    if (group) {
        group.list_rotate = Boolean($(this).prop('checked'));
        await editGroup(openGroupId, false, false);
    }
}

/**
 * Ticks the reply order card that matches the hidden strategy select, which stays the source of truth.
 */
function syncGroupReplyOrderCards() {
    const strategy = String($('#rm_group_activation_strategy').val() ?? '');
    $('#rm_group_reply_order_cards .sb-group-order-input').each(function () {
        $(this).prop('checked', $(this).val() === strategy);
    });
}

/**
 * A card was chosen (click or arrow keys, which native radios handle): set the select and tell its listeners.
 */
function onGroupReplyOrderChange() {
    const select = document.getElementById('rm_group_activation_strategy');
    const strategy = String($(this).val());
    if (!(select instanceof HTMLSelectElement) || !select.querySelector(`option[value="${strategy}"]`)) {
        return;
    }
    if (select.value !== strategy) {
        select.value = strategy;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    syncGroupReplyOrderCards();
}

function syncGroupListRotateBlock(strategy) {
    $('#rm_group_list_rotate_block').toggleClass('displayNone', Number(strategy) !== group_activation_strategy.LIST);
}

function syncGroupGreetingMode(mode) {
    const value = mode === 'group' ? 'group' : 'member';
    $('#rm_group_greeting_mode [data-greeting-mode]').each(function () {
        $(this).attr('aria-pressed', String($(this).attr('data-greeting-mode') === value));
    });
    $('#rm_group_greeting').toggleClass('displayNone', value !== 'group');
    $('#rm_group_greeting_member_hint').toggleClass('displayNone', value === 'group');
}

async function onGroupGreetingModeClick() {
    const mode = $(this).attr('data-greeting-mode') === 'group' ? 'group' : 'member';
    syncGroupGreetingMode(mode);
    const group = openGroupId && groups.find((x) => x.id == openGroupId);
    if (group && getGroupGreetingMode(group) !== mode) {
        group.greeting_mode = mode;
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupOpeningTextInput() {
    const group = openGroupId && groups.find((x) => x.id == openGroupId);
    if (group) {
        group[this.id === 'rm_group_greeting' ? 'greeting' : 'scenario'] = String($(this).val());
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupDirectorProfileInput(e) {
    const group = openGroupId && groups.find((x) => x.id == openGroupId);
    if (group) {
        group.director_profile = String(e.target.value || '');
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupDirectorTimeoutInput(e) {
    const seconds = getGroupDirectorTimeoutSeconds({ director_timeout: e.target.value });
    $(e.target).val(seconds);
    const group = openGroupId && groups.find((x) => x.id == openGroupId);
    if (group && group.director_timeout !== seconds) {
        group.director_timeout = seconds;
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupTalkBurstInput(e) {
    const count = getGroupTalkBurstCount({ talk_burst: e.target.value });
    $(e.target).val(count);
    const group = openGroupId && groups.find((x) => x.id == openGroupId);
    if (group && group.talk_burst !== count) {
        group.talk_burst = count;
        await editGroup(openGroupId, false, false);
    }
}

async function populateGroupDirectorProfiles(selectedId = '') {
    const select = $('#rm_group_director_profile');
    if (!select.length) {
        return;
    }
    let profiles = [];
    try {
        const { ConnectionManagerRequestService } = await import('./extensions/shared.js');
        profiles = ConnectionManagerRequestService.getSupportedProfiles();
    } catch {
        profiles = [];
    }
    const selected = String(selectedId || '');
    select.empty().append($('<option value=""></option>').text(t`Current chat model`));
    for (const profile of profiles) {
        // A profile name is data; the captions around it are built with t.
        select.append($('<option></option>').val(profile.id).text(profile.name || profile.id).attr('data-i18n-ignore', ''));
    }
    if (selected && !profiles.some(profile => profile.id === selected)) {
        select.append($('<option></option>').val(selected).text(t`Missing profile (uses the chat model)`));
    }
    select.val(selected);
}

function syncGroupDirectorProfileBlock(strategy, profileId = '', timeoutSeconds = undefined) {
    const isDirector = Number(strategy) === group_activation_strategy.DIRECTOR;
    $('#rm_group_director_profile_block').toggleClass('displayNone', !isDirector);
    $('#rm_group_director_timeout_block').toggleClass('displayNone', !isDirector);
    $('#rm_group_director_timeout').val(getGroupDirectorTimeoutSeconds({ director_timeout: timeoutSeconds }));
    if (isDirector) {
        void populateGroupDirectorProfiles(profileId);
    }
}

async function onGroupGenerationModeInput(e) {
    if (openGroupId) {
        let _thisGroup = groups.find((x) => x.id == openGroupId);
        _thisGroup.generation_mode = Number(e.target.value);
        await editGroup(openGroupId, false, false);

        toggleHiddenControls(_thisGroup);
    }
}

async function onGroupGenerationModeTemplateInput(e) {
    if (openGroupId) {
        let _thisGroup = groups.find((x) => x.id == openGroupId);
        const prop = $(e.target).attr('setting');
        _thisGroup[prop] = String(e.target.value);
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupNameInput() {
    if (openGroupId) {
        let _thisGroup = groups.find((x) => x.id == openGroupId);
        _thisGroup.name = $(this).val();
        $('#rm_button_selected_ch').children('h2').text(_thisGroup.name);
        await editGroup(openGroupId, false);
    }
}

async function renameOpenGroup() {
    if (menu_type !== 'group_edit' || !openGroupId) {
        return;
    }

    const group = groups.find((x) => x.id == openGroupId);
    if (!group) {
        return;
    }

    const newName = await callGenericPopup('<h3>' + t`New name:` + '</h3>', POPUP_TYPE.INPUT, group.name);
    if (!newName || newName === group.name) {
        return;
    }

    group.name = String(newName);
    $('#rm_group_chat_name').val(group.name);
    $('#rm_button_selected_ch').children('h2').text(group.name);
    await editGroup(openGroupId, true, true);
}

const neconyanShell = /** @type {any} */ (globalThis.NeconyanShell || {});
globalThis.NeconyanShell = Object.assign(neconyanShell, {
    renameOpenGroup,
});

/**
 * Checks if a character with the given avatar ID is a member of the group.
 * @param {Group} group Group object
 * @param {string} avatarId Avatar ID to check
 * @returns {boolean} True if the avatar is a member of the group, false otherwise
 */
function isGroupMember(group, avatarId) {
    if (group && Array.isArray(group.members)) {
        return group.members.includes(avatarId);
    } else {
        return newGroupMembers.includes(avatarId);
    }
}

/**
 * Gets group characters based on filters.
 * @param {object} param
 * @param {boolean} [param.doFilter=false] Whether to apply filters
 * @param {boolean} [param.onlyMembers=false] Whether to include only group members
 * @returns {Array<{item: Character, id: number, type: string}>} Array of group character objects
 */
function getGroupCharacters({ doFilter = false, onlyMembers = false } = {}) {
    function applyFilterAndSort(results, filter, filterSelector) {
        let filtered = results;
        if (doFilter) {
            filtered = filter.applyFilters(filtered);
        }
        const useFilterOrder = doFilter && !!$(filterSelector).val();
        sortEntitiesList(filtered, useFilterOrder, filter);
        filter.clearFuzzySearchCaches();
        return filtered;
    }

    function handleMembers(results, thisGroup) {
        const membersArray = thisGroup?.members ?? newGroupMembers;

        // Create index map for O(1) lookups in member sort function
        // (separate from characterIndexMap which maps character objects to their array indices)
        const memberIndexMap = new Map(membersArray.map((avatar, index) => [avatar, index]));

        function sortMembersFn(a, b) {
            const aIndex = memberIndexMap.get(a.item.avatar) ?? -1;
            const bIndex = memberIndexMap.get(b.item.avatar) ?? -1;
            return aIndex - bIndex;
        }

        // Apply manual member sort before filter and sort
        let filtered = results;
        if (doFilter) {
            filtered = groupMembersFilter.applyFilters(filtered);
        }
        filtered.sort(sortMembersFn);

        // Apply conditional filter-based sort and cleanup
        const useFilterOrder = doFilter && !!$('#rm_group_members_filter').val();
        if (useFilterOrder) {
            sortEntitiesList(filtered, useFilterOrder, groupMembersFilter);
        }
        groupMembersFilter.clearFuzzySearchCaches();
        return filtered;
    }

    const thisGroup = openGroupId && groups.find((x) => x.id == openGroupId);

    // Create index map for O(1) lookups when mapping characters to their array indices
    // (separate from memberIndexMap used later for sorting members by their group order)
    const characterIndexMap = new Map(characters.map((char, index) => [char, index]));

    const results = characters
        .filter((x) => isGroupMember(thisGroup, x.avatar) == onlyMembers)
        .map((x) => ({ item: x, id: characterIndexMap.get(x), type: 'character' }));

    // Early return for candidates (non-members)
    if (!onlyMembers) {
        return applyFilterAndSort(results, groupCandidatesFilter, '#rm_group_filter');
    }

    // Handle members with manual sort capability
    return handleMembers(results, thisGroup);
}

function printGroupCandidates() {
    const storageKey = 'GroupCandidates_PerPage';
    const pageSize = Number(accountStorage.getItem(storageKey)) || 5;
    const sizeChangerOptions = [5, 10, 25, 50, 100, 200, 500, 1000];
    const entities = getGroupCharacters({ doFilter: true, onlyMembers: false });
    const sourceCount = getGroupCharacters({ doFilter: false, onlyMembers: false }).length;
    $('#rm_group_add_members_pagination').pagination({
        dataSource: entities,
        pageRange: 1,
        position: 'top',
        showPageNumbers: false,
        prevText: '<',
        nextText: '>',
        formatNavigator: PAGINATION_TEMPLATE,
        formatSizeChanger: renderPaginationDropdown(pageSize, sizeChangerOptions),
        showNavigator: true,
        showSizeChanger: true,
        pageSize,
        afterSizeSelectorChange: function (e, size) {
            accountStorage.setItem(storageKey, e.target.value);
            paginationDropdownChangeHandler(e, size);
        },
        callback: function (data) {
            $('#rm_group_add_members').empty();
            if (!data.length) {
                $('#rm_group_add_members').append($('<div>', {
                    class: 'sb-group-empty',
                    text: sourceCount > 0 && $('#rm_group_filter').val() ? t`No matches` : t`No characters available`,
                }));
            }
            for (const i of data) {
                $('#rm_group_add_members').append(getGroupCharacterBlock(i.item));
            }
            $('#rm_group_add_members_pagination').prop('hidden', entities.length <= pageSize);
            localizePagination($('#rm_group_add_members_pagination'));
        },
    });
}

function printGroupMembers() {
    const storageKey = 'GroupMembers_PerPage';
    $('#rm_group_members_hint').toggleClass('displayNone', !openGroupId);
    $('.rm_group_members_pagination').each(function () {
        let that = this;
        const pageSize = Number(accountStorage.getItem(storageKey)) || 25;
        const sizeChangerOptions = [5, 10, 25, 50, 100, 200, 500, 1000];
        const entities = getGroupCharacters({ doFilter: true, onlyMembers: true });
        const sourceCount = getGroupCharacters({ doFilter: false, onlyMembers: true }).length;
        $(this).pagination({
            dataSource: entities,
            pageRange: 1,
            position: 'top',
            showPageNumbers: false,
            prevText: '<',
            nextText: '>',
            formatNavigator: PAGINATION_TEMPLATE,
            showNavigator: true,
            showSizeChanger: true,
            formatSizeChanger: renderPaginationDropdown(pageSize, sizeChangerOptions),
            pageSize,
            afterSizeSelectorChange: function (e, size) {
                accountStorage.setItem(storageKey, e.target.value);
                paginationDropdownChangeHandler(e, size);
            },
            callback: function (data) {
                $('.rm_group_members').empty();
                if (!data.length) {
                    $('.rm_group_members').append($('<div>', {
                        class: 'sb-group-empty',
                        text: sourceCount > 0 && $('#rm_group_members_filter').val() ? t`No matches` : t`Group has no members yet`,
                    }));
                }
                for (const i of data) {
                    $('.rm_group_members').append(getGroupRosterBlock(i.item));
                }
                $(that).prop('hidden', entities.length <= pageSize);
                localizePagination($(that));
                initGroupRosterSortable();
            },
        });
    });
}

/**
 * Creates a jQuery element representing a group character block.
 * @param {Character} character Character object
 * @returns {JQuery<HTMLElement>} jQuery element representing the group character block
 */
function getGroupCharacterBlock(character) {
    const avatar = getThumbnailUrlForViewport('avatar', character.avatar);
    const template = $('#group_member_template .group_member').clone();
    const isFav = !!character.fav || character.fav == 'true';
    template.data('id', character.avatar);
    template.find('.avatar img').attr({ 'src': avatar, 'title': character.avatar });
    template.find('.ch_name').text(character.name);
    template.attr('data-chid', characters.indexOf(character));
    template.find('.ch_fav').val(String(isFav));
    template.toggleClass('is_fav', isFav);

    const auxFieldName = power_user.aux_field || 'character_version';
    const auxFieldValue = (character.data && character.data[auxFieldName]) || '';
    if (auxFieldValue) {
        template.find('.character_version').text(auxFieldValue);
    } else {
        template.find('.character_version').hide();
    }

    // Display inline tags
    const tagsElement = template.find('.tags');
    printTagList(tagsElement, { forEntityOrKey: characters.indexOf(character), tagOptions: { isCharacterList: true } });

    return template;
}

/** The cast row whose details are open; one at a time, kept across redraws. */
let expandedRosterAvatar = '';
let rosterDetailsId = 0;

const toPercent = value => Math.round(Number(value) * 100);

/**
 * The muted line under a cast member's name: role, chattiness and connection.
 * @param {Group|undefined} group Open group, or undefined while creating one
 * @param {Character} character Member card
 * @returns {string}
 */
function getRosterMetaLine(group, character) {
    const avatar = character.avatar;
    const chattiness = toPercent(getMemberChattiness(group, avatar, character, talkativeness_default));
    const overridden = getMemberChattinessOverride(group, avatar) !== null;
    return [
        getGroupMemberRole(group, character) === 'narrator' ? t`Narrator` : '',
        overridden ? t`Chattiness ${chattiness}% (this group)` : t`Chattiness ${chattiness}%`,
        group ? getRosterConnectionLabel(getGroupMemberConnectionChoice(group, avatar)) : '',
    ].filter(Boolean).join(' · ');
}

/**
 * The member's Connection choice, read from their saved profile or typed model and the profiles saved now.
 * @param {Group} group Open group
 * @param {string} avatarId Member avatar
 * @returns {ReturnType<typeof describeMemberConnection>}
 */
function getGroupMemberConnectionChoice(group, avatarId) {
    return describeMemberConnection({
        profileId: getGroupMemberProfile(group, avatarId),
        model: getGroupMemberModel(group, avatarId),
        profiles: extension_settings.connectionManager?.profiles,
        disabled: extension_settings.disabledExtensions?.includes('connection-manager') === true,
        mainApi: main_api,
        apiMap: CONNECT_API_MAP,
    });
}

function getRosterConnectionLabel(choice) {
    return choice.state === 'missing' ? t`Missing profile` : choice.label;
}

/** Choices that stop the member's turn with an error rather than use the chat's connection. */
const BLOCKED_CONNECTION_STATES = new Set(['missing', 'disabled', 'chat-api', 'text-on-chat', 'chat-on-text', 'incomplete']);

function getRosterConnectionHint(state) {
    switch (state) {
        case 'empty': return t`Save a connection profile in Connection Manager to give this member their own model.`;
        case 'profile': return t`This member's replies use this profile's API, model and key. The prompt follows the chat.`;
        case 'typed': return t`This member uses this model on the chat's connection. Pick a profile to replace it.`;
        case 'missing': return t`This profile no longer exists, so this member's turns stop with an error. Pick another profile or the chat's connection.`;
        case 'disabled': return t`Connection Manager is turned off, so this member's turns stop with an error. Turn it on or pick the chat's connection.`;
        case 'chat-api': return t`Member profiles need the chat on Chat Completion or Text Completion. Switch the chat's API or pick the chat's connection.`;
        case 'text-on-chat': return t`This Text Completion profile can't send a Chat Completion chat's prompt, so this member's turns stop with an error. Pick a Chat Completion profile or switch the chat's API.`;
        case 'chat-on-text': return t`This Chat Completion profile can't send a Text Completion chat's prompt, so this member's turns stop with an error. Pick a Text Completion profile or switch the chat's API.`;
        case 'incomplete': return t`This profile has no model or server address saved, so this member's turns stop with an error. Finish it in Connection Manager or pick another profile.`;
        default: return t`This member replies through the same API and model as the chat.`;
    }
}

/**
 * Fills a cast row's Connection picker: the chat's connection, saved profiles by kind, and a typed model or missing profile as-is.
 * @param {JQuery<HTMLElement>} row Cast row
 * @param {Group|undefined} group Open group, or undefined while creating one
 * @param {Character} character Member card
 */
function renderGroupMemberConnection(row, group, character) {
    const select = row.find('.group_member_connection_select');
    if (!select.length || !group) {
        return;
    }

    const choice = getGroupMemberConnectionChoice(group, character.avatar);
    // A profile name or typed model is data; the captions around it are built with t.
    const option = (value, text) => $('<option></option>').val(value).text(text).attr('data-i18n-ignore', '');
    const options = [$('<option value=""></option>').text(t`Use the chat's connection`)];
    if (choice.value === 'model') {
        options.push(option('model', t`Typed model: ${choice.label}`));
    }
    const listed = [...choice.chat, ...choice.text].some(profile => `profile:${profile.id}` === choice.value);
    if (choice.value.startsWith('profile:') && !listed) {
        options.push(option(choice.value, getRosterConnectionLabel(choice)));
    }
    for (const [label, profiles] of [[t`Chat Completion profiles`, choice.chat], [t`Text Completion profiles`, choice.text]]) {
        if (profiles.length) {
            options.push($('<optgroup></optgroup>').attr('label', label).append(profiles.map(profile => option(`profile:${profile.id}`, profile.name))));
        }
    }
    const blocked = BLOCKED_CONNECTION_STATES.has(choice.state);
    select.empty().append(options).val(choice.value).toggleClass('is-blocked', blocked).attr('aria-invalid', String(blocked));
    row.find('.sb-cast-connection-hint').text(getRosterConnectionHint(choice.state)).toggleClass('is-blocked', blocked);
}

function getRosterChattinessHint(group, character) {
    const card = toPercent(getMemberChattiness(null, character.avatar, character, talkativeness_default));
    const source = getMemberChattinessOverride(group, character.avatar) === null ? t`Using the card value.` : t`Card value is ${card}%.`;
    return [source, t`Used by Natural order.`].join(' ');
}

/**
 * Refreshes the parts of a cast row that change while it is open, so a slider being dragged keeps its focus.
 * @param {JQuery<HTMLElement>} row Cast row
 * @param {Group|undefined} group Open group, or undefined while creating one
 * @param {Character} character Member card
 */
function syncGroupRosterRow(row, group, character) {
    const avatar = character.avatar;
    const name = getCharacterChatName(character) || character.name;
    const chattiness = toPercent(getMemberChattiness(group, avatar, character, talkativeness_default));
    const muted = isGroupMemberDisabled(avatar);
    const role = getGroupMemberRole(group, character);
    row.toggleClass('disabled', muted);
    row.find('.sb-cast-meta-line').text(getRosterMetaLine(group, character));
    row.find('.sb-cast-chattiness-bar > i').css('width', `${chattiness}%`);
    row.find('.sb-cast-mute').attr('aria-pressed', String(muted))
        .attr('title', muted ? t`Enable automatic replies from this character` : t`Temporarily disable automatic replies from this character`)
        .find('span').text(muted ? translate('Muted', 'scoped.group.member_muted') : translate('Mute', 'scoped.group.mute_member'));
    row.find('.sb-cast-chattiness-hint').text(getRosterChattinessHint(group, character));
    row.find('.sb-cast-reset').prop('disabled', getMemberChattinessOverride(group, avatar) === null);
    row.find('.sb-cast-segmented [data-role]').each(function () {
        $(this).attr('aria-pressed', String($(this).attr('data-role') === role));
    });
    row.find('.sb-cast-segmented').attr('aria-label', t`Role for ${name}`);
}

function setGroupRosterRowExpanded(row, expanded) {
    row.toggleClass('is-expanded', expanded);
    row.find('.sb-cast-details').toggleClass('displayNone', !expanded);
    row.find('[data-action="details"]').attr('aria-expanded', String(expanded));
    row.find('.sb-cast-chevron > i').toggleClass('fa-chevron-down', !expanded).toggleClass('fa-chevron-up', expanded);
}

/**
 * Creates a cast row: drag handle, avatar, name with role, chattiness and connection, Mute, and a details section.
 * @param {Character} character Member card
 * @returns {JQuery<HTMLElement>}
 */
function getGroupRosterBlock(character) {
    const template = $('#group_roster_member_template .group_member').clone();
    const thisGroup = openGroupId ? groups.find((x) => x.id == openGroupId) : undefined;
    const name = getCharacterChatName(character) || character.name;
    const isFav = !!character.fav || character.fav == 'true';
    const detailsId = `sb_cast_details_${++rosterDetailsId}`;
    const detailsLabel = formatLocaleSlots(translate('Details for ${0}', 'scoped.group.details_for'), name);
    template.data('id', character.avatar);
    template.attr('data-chid', characters.indexOf(character));
    template.toggleClass('is_fav', isFav);
    template.find('.avatar img').attr({ 'src': getThumbnailUrlForViewport('avatar', character.avatar), 'title': character.avatar });
    template.find('.ch_name').text(character.name);
    template.find('.sb-cast-grip').attr('aria-label', t`Drag ${name} to reorder`);
    template.find('.sb-cast-chevron').attr({ 'aria-label': detailsLabel, 'title': detailsLabel });
    template.find('.sb-cast-details').attr('id', detailsId);
    template.find('[data-action="details"]').attr('aria-controls', detailsId);
    template.find('.sb-cast-role-label').attr('id', `${detailsId}_role`);
    template.find('.sb-cast-segmented').attr('aria-labelledby', `${detailsId}_role`);
    template.find('.sb-cast-connection-label').attr('for', `${detailsId}_connection`);
    template.find('.group_member_connection_select').attr({ 'id': `${detailsId}_connection`, 'aria-describedby': `${detailsId}_connection_hint` });
    template.find('.sb-cast-connection-hint').attr('id', `${detailsId}_connection_hint`);

    const queuePosition = groupChatQueueOrder.get(character.avatar);
    if (queuePosition) {
        template.find('.queue_position').text(queuePosition);
        template.toggleClass('is_queued', queuePosition > 1);
        template.toggleClass('is_active', queuePosition === 1);
    }

    // Chattiness, role, connection and Mute belong to a saved group; a group being created only orders its cast.
    template.find('.sb-cast-group-only, .sb-cast-mute').toggleClass('displayNone', !thisGroup);
    renderGroupMemberConnection(template, thisGroup, character);
    const chattiness = toPercent(getMemberChattiness(thisGroup, character.avatar, character, talkativeness_default));
    template.find('.sb-cast-chattiness').val(chattiness).attr('aria-valuetext', `${chattiness}%`);
    syncGroupRosterRow(template, thisGroup, character);
    setGroupRosterRowExpanded(template, expandedRosterAvatar === character.avatar);
    return template;
}

function getRosterRowContext(element) {
    const row = $(element).closest('.sb-cast-row');
    const avatar = String(row.data('id') ?? '');
    const character = characters.find(x => x.avatar === avatar);
    const group = openGroupId ? groups.find(x => x.id === openGroupId) : undefined;
    return { row, avatar, character, group };
}

function onGroupRosterChattinessInput() {
    const { row, avatar, character, group } = getRosterRowContext(this);
    if (!group || !character) {
        return;
    }
    const value = Number($(this).val());
    setMemberChattinessOverride(group, avatar, value / 100);
    $(this).attr('aria-valuetext', `${value}%`);
    syncGroupRosterRow(row, group, character);
}

async function onGroupRosterChattinessChange() {
    onGroupRosterChattinessInput.call(this);
    if (getRosterRowContext(this).group) {
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupRosterGripKeydown(event) {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) {
        return;
    }
    event.preventDefault();
    const { row } = getRosterRowContext(this);
    const avatar = String(row.data('id') ?? '');
    await reorderGroupMember(openGroupId, row, event.key === 'ArrowUp' ? 'up' : 'down');
    await eventSource.emit(event_types.GROUP_UPDATED);
    $('#rm_group_chats_block #rm_group_members > .sb-cast-row').filter((_, element) => $(element).data('id') === avatar).find('.sb-cast-grip').trigger('focus');
}

/**
 * Checks if a group member is disabled.
 * @param {string} avatarId Avatar ID of the group member
 * @returns {boolean} True if the group member is disabled, false otherwise
 */
function isGroupMemberDisabled(avatarId) {
    const thisGroup = openGroupId && groups.find((x) => x.id == openGroupId);
    return Boolean(thisGroup && thisGroup.disabled_members.includes(avatarId));
}

async function onDeleteGroupClick() {
    if (!openGroupId) {
        toastr.warning(t`Currently no group selected.`);
        return;
    }
    if (is_group_generating) {
        toastr.warning(t`Not so fast! Wait for the characters to stop typing before deleting the group.`);
        return;
    }

    const id = openGroupId;
    const move = await confirmDelete({
        today: () => Popup.show.confirm(t`Delete the group?`, '<p>' + t`This will also delete all your chats with that group. To delete a single conversation, choose 'Manage chat files' in the menu at the lower left.` + '</p>'),
        ask: { title: t`Move this group to the Litterbox?`, lines: [t`Its chats go with it.`], count: 2, gone: { kind: 'group', label: groups.find(group => group.id == id)?.name } },
    });
    if (move) {
        const deleted = await deleteGroup(id, move).catch(error => console.error('Group could not be deleted', error));
        if (!deleted) {
            toastr.error(t`Could not delete the group. Try again in a moment.`, t`Group not deleted`);
            return;
        }
        await move.offerUndo();
    }
}

async function onFavoriteGroupClick() {
    updateFavButtonState(!fav_grp_checked);
    if (openGroupId) {
        let _thisGroup = groups.find((x) => x.id == openGroupId);
        _thisGroup.fav = fav_grp_checked;
        await editGroup(openGroupId, false, false);
        favsToHotswap();
    }
}

async function onGroupSelfResponsesClick() {
    if (openGroupId) {
        let _thisGroup = groups.find((x) => x.id == openGroupId);
        const value = $(this).prop('checked');
        _thisGroup.allow_self_responses = value;
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupKeepOwnLinesClick() {
    if (openGroupId) {
        const _thisGroup = groups.find((x) => x.id == openGroupId);
        _thisGroup.keep_own_lines = Boolean($(this).prop('checked'));
        await editGroup(openGroupId, false, false);
    }
}

async function onGroupHearReplyTargetClick() {
    if (openGroupId) {
        const _thisGroup = groups.find((x) => x.id == openGroupId);
        _thisGroup.hear_reply_target = Boolean($(this).prop('checked'));
        await editGroup(openGroupId, false, false);
    }
}

async function onHideMutedSpritesClick(value) {
    if (openGroupId) {
        let _thisGroup = groups.find((x) => x.id == openGroupId);
        _thisGroup.hideMutedSprites = value;
        console.log(`_thisGroup.hideMutedSprites = ${_thisGroup.hideMutedSprites}`);
        await editGroup(openGroupId, false, false);
        await eventSource.emit(event_types.GROUP_UPDATED);
    }
}

/**
 * Toggles the visibility of hidden controls based on the group's generation mode.
 * @param {Group} group Group object
 * @param {number|null} generationMode Generation mode, or null to use the group's current generation mode
 */
function toggleHiddenControls(group, generationMode = null) {
    const isJoin = [group_generation_mode.APPEND, group_generation_mode.APPEND_DISABLED].includes(generationMode ?? group?.generation_mode);
    $('#rm_group_generation_mode_join_prefix').parent().toggleClass('displayNone', !isJoin);
    $('#rm_group_generation_mode_join_suffix').parent().toggleClass('displayNone', !isJoin);

    if (!CSS.supports('field-sizing', 'content')) {
        initScrollHeight($('#rm_group_generation_mode_join_prefix'));
        initScrollHeight($('#rm_group_generation_mode_join_suffix'));
    }
}

const GROUP_EDITOR_TABS = Object.freeze(['cast', 'turns', 'opening', 'fine']);
/** The editor tab last chosen this session; a group being created always starts on Cast. */
let groupEditorTab = 'cast';

/**
 * Shows one editor tab panel and marks its tab selected; the other tabs leave the Tab order (roving focus).
 * @param {string} tab 'cast', 'turns', 'opening' or 'fine'
 * @param {{ focus?: boolean }} [options]
 */
function selectGroupEditorTab(tab, { focus = false } = {}) {
    const value = GROUP_EDITOR_TABS.includes(tab) ? tab : 'cast';
    groupEditorTab = value;
    $('#rm_group_editor_tabs [role="tab"]').each(function () {
        const selected = $(this).attr('data-tab') === value;
        $(this).attr({ 'aria-selected': String(selected), 'tabindex': selected ? '0' : '-1' });
        if (selected && focus) this.focus();
    });
    $('#rm_group_chats_block .sb-group-editor-panel').each(function () {
        $(this).toggleClass('displayNone', $(this).attr('data-tab') !== value);
    });
}

function onGroupEditorTabKeydown(event) {
    const index = GROUP_EDITOR_TABS.indexOf(String($(this).attr('data-tab')));
    const last = GROUP_EDITOR_TABS.length - 1;
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: last }[event.key];
    if (next === undefined || index === -1) {
        return;
    }
    event.preventDefault();
    selectGroupEditorTab(GROUP_EDITOR_TABS[(next + GROUP_EDITOR_TABS.length) % GROUP_EDITOR_TABS.length], { focus: true });
}

function ensureGroupEditorLayout() {
    const block = document.getElementById('rm_group_chats_block');
    if (!(block instanceof HTMLElement)) {
        return;
    }

    const commitBar = document.getElementById('sb_group_commit_bar');
    const submitButton = document.getElementById('rm_group_submit');
    const commitActions = commitBar?.querySelector('.sb-group-commit-actions');
    if (submitButton instanceof HTMLElement && commitActions instanceof HTMLElement && submitButton.parentElement !== commitActions) {
        commitActions.append(submitButton);
    }
}

/**
 * Opens a group creation/editing right menu.
 * @param {string|null} groupId ID of the group to select or null if creating a new group
 * @param {boolean} skipAnimation If true, skips the animation when selecting the group
 */
function select_group_chats(groupId, skipAnimation) {
    ensureGroupEditorLayout();
    openGroupId = groupId;
    newGroupMembers = [];
    const group = openGroupId && groups.find((x) => x.id == openGroupId);
    const groupName = group?.name ?? '';
    const replyStrategy = group ? getGroupActivationStrategy(group) : group_activation_strategy.DIRECTOR;
    const generationMode = Number(group?.generation_mode ?? group_generation_mode.SWAP);

    setMenuType(group ? 'group_edit' : 'group_create');
    selectGroupEditorTab(group ? groupEditorTab : 'cast');
    $('#group_avatar_preview').empty().append(getGroupAvatar(group));
    $('#rm_group_restore_avatar').toggle(!!group && isValidImageUrl(group.avatar_url));
    $('#rm_group_filter').val('').trigger('input');
    $('#rm_group_members_filter').val('').trigger('input');
    $('#rm_group_activation_strategy').val(replyStrategy);
    $(`#rm_group_activation_strategy option[value="${replyStrategy}"]`).prop('selected', true);
    syncGroupDirectorProfileBlock(replyStrategy, group?.director_profile, group?.director_timeout);
    syncGroupListRotateBlock(replyStrategy);
    syncGroupReplyOrderCards();
    syncGroupGreetingMode(getGroupGreetingMode(group));
    $('#rm_group_greeting').val(typeof group?.greeting === 'string' ? group.greeting : '');
    $('#rm_group_scenario_text').val(typeof group?.scenario === 'string' ? group.scenario : '');
    // New groups carry List order on from the last speaker; groups saved before the option keep today's order.
    $('#rm_group_list_rotate').prop('checked', group ? isListRotateEnabled(group) : true);
    $('#rm_group_talk_burst').val(Math.min(8, Math.max(1, Math.round(Number(group?.talk_burst)) || 3)));
    $('#rm_group_generation_mode').val(generationMode);
    $(`#rm_group_generation_mode option[value="${generationMode}"]`).prop('selected', true);
    $('#rm_group_chat_name').val(groupName);

    if (!skipAnimation) {
        selectRightMenuWithAnimation('rm_group_chats_block');
    }

    // render tags
    applyTagsOnGroupSelect(groupId);

    // render characters list
    printGroupCandidates();
    printGroupMembers();

    const groupHasMembers = openGroupId
        ? Array.isArray(group?.members) && group.members.length > 0
        : newGroupMembers.length > 0;
    $('#rm_group_submit').prop('disabled', !groupHasMembers);
    $('#rm_group_allow_self_responses').prop('checked', group && group.allow_self_responses);
    $('#rm_group_keep_own_lines').prop('checked', group?.keep_own_lines !== false);
    $('#rm_group_hear_reply_target').prop('checked', isHearReplyTargetEnabled(group));
    $('#rm_group_ensemble_replies').prop('checked', group?.ensemble_replies === true);
    $('#rm_group_hidemutedsprites').prop('checked', group && group.hideMutedSprites);
    $('#rm_group_generation_mode_join_prefix').val(group?.generation_mode_join_prefix ?? '').attr('setting', 'generation_mode_join_prefix');
    $('#rm_group_generation_mode_join_suffix').val(group?.generation_mode_join_suffix ?? '').attr('setting', 'generation_mode_join_suffix');
    toggleHiddenControls(group, generationMode);

    // bottom buttons
    // Toggle a class instead of .show()/.hide(): jQuery's .show() can write an inline
    // `display: block` that overrides the editor's flex centring and pins the icons to the top.
    $('#rm_group_submit').toggleClass('displayNone', Boolean(openGroupId));
    $('#rm_group_delete, #rm_group_scenario, #group_open_media_overrides, #renameGroupButton, #group_chat_lorebook_link').css('display', '').toggleClass('displayNone', !openGroupId);
    if (openGroupId) {
        $('#sb_group_cancel').show().find('span').text(t`Back to groups`);
        $('#sb_group_cancel').attr('aria-label', t`Back to groups`);
        $('#group-metadata-controls .chat_lorebook_button').removeClass('disabled').prop('disabled', false);
        const isMediaAllowed = isExternalMediaAllowed();
        $('#group_media_allowed_icon').toggle(isMediaAllowed);
        $('#group_media_forbidden_icon').toggle(!isMediaAllowed);
    } else {
        $('#sb_group_cancel').show().find('span').text(t`Cancel`);
        $('#sb_group_cancel').attr('aria-label', t`Cancel`);
        const addMembersDrawer = document.getElementById('groupAddMemberListToggle')?.closest('.inline-drawer');
        if (addMembersDrawer instanceof HTMLElement) {
            toggleDrawer(addMembersDrawer, true);
        }
        $('#group-metadata-controls .chat_lorebook_button').addClass('disabled').prop('disabled', true);
    }

    updateFavButtonState(group?.fav ?? false);

    // top bar
    $('#rm_button_selected_ch').children('h2').text(group ? groupName : t`Create group`);

    // Toggle textbox sizes, as input events have not fired here
    if (!CSS.supports('field-sizing', 'content')) {
        $('#rm_group_chats_block .autoSetHeight').each(element => {
            resetScrollHeight(element);
        });
    }

    hideMutedSprites = group?.hideMutedSprites ?? false;
    $('#rm_group_hidemutedsprites').prop('checked', hideMutedSprites);

    setGroupSaveStatus(openGroupId ? groupSaveStates.get(openGroupId)?.status ?? 'saved' : 'draft', openGroupId);
    updateGroupSpeakerControls();
    eventSource.emit('groupSelected', { detail: { id: openGroupId, group: group } });
}

/**
 * Handles the upload and processing of a group avatar.
 * The selected image is read, cropped using a popup, processed into a thumbnail,
 * and then uploaded to the server.
 *
 * @param {Event} event - The event triggered by selecting a file input, containing the image file to upload.
 *
 * @returns {Promise<void>} - A promise that resolves when the processing and upload is complete.
 */
async function uploadGroupAvatar(event) {
    if (!(event.target instanceof HTMLInputElement) || !event.target.files.length) {
        return;
    }

    const file = event.target.files[0];

    if (!file) {
        return;
    }

    const result = await getBase64Async(file);

    $('#dialogue_popup').addClass('large_dialogue_popup wide_dialogue_popup');

    const croppedImage = await callGenericPopup('Set the crop position of the avatar image', POPUP_TYPE.CROP, '', { cropImage: result });

    if (!croppedImage) {
        return;
    }

    let thumbnail = await createThumbnail(String(croppedImage), 200, 300);
    //remove data:image/whatever;base64
    thumbnail = thumbnail.replace(/^data:image\/[a-z]+;base64,/, '');
    let _thisGroup = groups.find((x) => x.id == openGroupId);
    // filename should be group id + human readable timestamp
    const filename = _thisGroup ? `${_thisGroup.id}_${humanizedDateTime()}` : humanizedDateTime();
    let thumbnailUrl = await saveBase64AsFile(thumbnail, String(openGroupId ?? ''), filename, 'jpg');
    if (!openGroupId) {
        $('#group_avatar_preview img').attr('src', thumbnailUrl);
        $('#rm_group_restore_avatar').show();
        return;
    }

    _thisGroup.avatar_url = thumbnailUrl;
    $('#group_avatar_preview').empty().append(getGroupAvatar(_thisGroup));
    $('#rm_group_restore_avatar').show();
    await editGroup(openGroupId, true, true);
}

async function restoreGroupAvatar() {
    const confirm = await Popup.show.confirm('Are you sure you want to restore the group avatar?', 'Your custom image will be deleted, and a collage will be used instead.');
    if (!confirm) {
        return;
    }

    if (!openGroupId) {
        $('#group_avatar_preview img').attr('src', default_avatar);
        $('#rm_group_restore_avatar').hide();
        return;
    }

    let _thisGroup = groups.find((x) => x.id == openGroupId);
    _thisGroup.avatar_url = '';
    $('#group_avatar_preview').empty().append(getGroupAvatar(_thisGroup));
    $('#rm_group_restore_avatar').hide();
    await editGroup(openGroupId, true, true);
}

async function onGroupActionClick(event) {
    event.stopPropagation();
    const action = $(this).data('action');
    const member = $(this).closest('.group_member');

    if (action === 'details') {
        const avatar = String(member.data('id') ?? '');
        const expanded = !member.hasClass('is-expanded');
        $('#rm_group_chats_block #rm_group_members > .sb-cast-row.is-expanded').not(member).each(function () {
            setGroupRosterRowExpanded($(this), false);
        });
        expandedRosterAvatar = expanded ? avatar : '';
        const { group, character } = getRosterRowContext(member);
        if (expanded && character) {
            // Profiles or the chat's API may have changed since the cast was drawn.
            renderGroupMemberConnection(member, group, character);
        }
        setGroupRosterRowExpanded(member, expanded);
        return;
    }

    if (action === 'mute') {
        const muted = !member.hasClass('disabled');
        const { avatar, character, group } = getRosterRowContext(this);
        if (!group) {
            return;
        }
        const index = group.disabled_members.indexOf(avatar);
        if (muted && index === -1) group.disabled_members.push(avatar);
        if (!muted && index !== -1) group.disabled_members.splice(index, 1);
        if (character) syncGroupRosterRow(member, group, character);
        await editGroup(openGroupId, false, false);
    }

    if (action === 'chattiness-reset' || action === 'role') {
        const { avatar, character, group } = getRosterRowContext(this);
        if (!group || !character) {
            return;
        }
        if (action === 'chattiness-reset') {
            setMemberChattinessOverride(group, avatar, null);
            const chattiness = toPercent(getMemberChattiness(group, avatar, character, talkativeness_default));
            member.find('.sb-cast-chattiness').val(chattiness).attr('aria-valuetext', `${chattiness}%`);
        } else {
            group.member_roles = { ...group.member_roles, [avatar]: $(this).attr('data-role') === 'narrator' ? 'narrator' : 'character' };
        }
        syncGroupRosterRow(member, group, character);
        await editGroup(openGroupId, false, false);
    }

    if (action === 'remove') {
        await modifyGroupMember(openGroupId, member, true);
    }

    if (action === 'add') {
        await modifyGroupMember(openGroupId, member, false);
    }

    if (action === 'up' || action === 'down') {
        await reorderGroupMember(openGroupId, member, action);
    }

    if (action === 'view') {
        await openCharacterDefinition(member);
    }

    if (action === 'speak') {
        const chid = Number(member.attr('data-chid'));
        if (Number.isInteger(chid)) {
            Generate('normal', { force_chid: chid });
        }
    }

    await eventSource.emit(event_types.GROUP_UPDATED);
}

function isMobileGroupCandidateRowTap(event) {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    if (!target || target.closest('.right_menu_button, input, button, select, textarea, a')) {
        return false;
    }

    return globalThis.NeconyanShell?.isMobileViewport?.() ?? Boolean(globalThis.matchMedia?.('(max-width: 768px)')?.matches);
}

async function onGroupCandidateRowClick(event) {
    if (!isMobileGroupCandidateRowTap(event)) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    await modifyGroupMember(openGroupId, $(this), false);
    await eventSource.emit(event_types.GROUP_UPDATED);
}

function updateFavButtonState(state) {
    fav_grp_checked = state;
    $('#rm_group_fav').val(String(fav_grp_checked));
    $('#group_favorite_button').toggleClass('fav_on', fav_grp_checked);
    $('#group_favorite_button').toggleClass('fav_off', !fav_grp_checked);
}

/**
 * Opens a group chat by its ID and updates the UI accordingly.
 * @param {string} groupId ID of the group to open
 * @param {object} options Open options
 * @param {boolean} [options.switchMenu=true] Whether to switch the right menu to the group editor
 * @param {string} [options.chatId] Chat to open when the group was not open yet; defaults to the one opened last
 * @returns {Promise<boolean|null>} true when the group opened; false when it was refused before
 * anything changed; null when the open started but did not finish (a newer open won, or the reason
 * was already shown to the user)
 */
export async function openGroupById(groupId, { switchMenu = true, chatId = '' } = {}) {
    if (!groups.find(x => x.id === groupId)) {
        console.log('Group not found', groupId);
        return false;
    }

    if (is_send_press || is_group_generating) {
        return false;
    }

    if (switchMenu) {
        select_group_chats(groupId, false);
    }

    if (selected_group === groupId) {
        syncCharacterMenuActiveEntity();
        await scrollReopenedChatToBottom();
        return true;
    }

    const request = claimChatOpenRequest(chatId ? { group: groupId, chat: chatId } : { group: groupId });
    if (!await flushPendingChatSavesForNavigation()) {
        return false;
    }
    if (!request.isLatest()) {
        return null;
    }

    groupChatQueueOrder = new Map();
    setCharacterId(undefined);
    setCharacterName('');
    resetSelectedGroup();
    await clearChat({ clearData: true });
    if (!request.isLatest()) {
        return null;
    }
    cancelTtsPlay();
    selected_group = groupId;
    setEditedMessageId(undefined);
    updateChatMetadata({}, true);
    const generation = getChatGeneration();
    // An older open of this group that never finished must not decide which chat opens now.
    endGroupChatOpening(groupId, openingGroupChats.get(groupId), false);
    const listed = groups.find(x => x.id === groupId);
    const opening = chatId && listed?.chat_id !== chatId && listed?.chats?.includes(chatId)
        ? beginGroupChatOpening(listed, chatId)
        : null;
    const rollback = () => {
        endGroupChatOpening(groupId, opening, false);
        if (selected_group === groupId && getChatGeneration() === generation + 1) {
            resetSelectedGroup();
        }
        syncCharacterMenuActiveEntity();
    };
    let opened;
    try {
        opened = await getGroupChat(groupId, false, { switchMenu });
    } catch (error) {
        rollback();
        throw error;
    }
    if (!opened) {
        rollback();
        return null;
    }
    syncCharacterMenuActiveEntity();
    if (opening) {
        endGroupChatOpening(groupId, opening, true);
        await recordOpenedGroupChat(groupId);
        if (!request.isLatest()) {
            return null;
        }
    }
    return true;
}

/**
 * Saves the chat just opened as the group's last one. The chat is on screen by now, so a failed save is
 * reported as what it is and not as a chat that did not open.
 * @param {string} groupId Group ID
 */
async function recordOpenedGroupChat(groupId) {
    try {
        await editGroup(groupId, true, false);
    } catch (error) {
        console.error('Could not save the opened chat as the last one of this group.', error);
        toastr.warning(t`This chat is open, but it could not be saved as the last one you opened here.`);
    }
}

/**
 * Peeks the character definition from a group member element.
 * @param {JQuery<HTMLElement>} characterSelect Character select element
 * @returns {Promise<void>}
 */
async function openCharacterDefinition(characterSelect) {
    if (is_group_generating) {
        toastr.warning(t`Can't peek a character while group reply is being generated`);
        console.warn('Can\'t peek a character def while group reply is being generated');
        return;
    }

    const chid = characterSelect.attr('data-chid');

    if (chid === null || chid === undefined) {
        return;
    }

    if (await flushCharacterSaveDebounced() === false) {
        return;
    }
    await unshallowCharacter(chid);
    setCharacterId(chid);
    select_selected_character(chid);
    // Gentle nudge to recalculate tokens
    RA_CountCharTokens();
    // Do a little tomfoolery to spoof the tag selector
    applyTagsOnCharacterSelect.call(characterSelect);
}

function filterGroupMembers() {
    const searchValue = String($(this).val()).toLowerCase();
    groupCandidatesFilter.setFilterData(FILTER_TYPES.SEARCH, searchValue);
}

function filterGroupMemberList() {
    const searchValue = String($(this).val()).toLowerCase();
    groupMembersFilter.setFilterData(FILTER_TYPES.SEARCH, searchValue);
}


function getSelectedGroupMemberAvatars() {
    if (openGroupId) {
        return groups.find(x => x.id === openGroupId)?.members ?? [];
    }

    return newGroupMembers;
}

function getGroupMemberSignature(members) {
    return [...new Set(Array.isArray(members) ? members : [])].sort().join('|');
}

function findGroupByMembers(members) {
    const signature = getGroupMemberSignature(members);
    if (!signature) {
        return null;
    }

    return groups.find(group => getGroupMemberSignature(group.members) === signature) || null;
}

async function createQuickGroupFromSelectedMembers() {
    const members = getSelectedGroupMemberAvatars().filter(onlyUnique);
    if (members.length === 0) {
        toastr.warning(t`Select at least one character first.`);
        return;
    }

    const existingGroup = !openGroupId ? findGroupByMembers(members) : null;
    if (existingGroup) {
        await createNewGroupChat(existingGroup.id);
        toastr.info(t`Opened a new chat branch for the existing group.`);
        return;
    }

    if (openGroupId) {
        await createNewGroupChat(openGroupId);
        toastr.info(t`Opened a new chat branch for this group.`);
        return;
    }

    const names = members
        .map(avatar => characters.find(character => character.avatar === avatar)?.name)
        .filter(Boolean);
    const defaultName = names.length ? t`Group: ${names.join(', ')}` : t`New Group`;
    const groupName = await Popup.show.input(t`Create Group Chat`, t`Name this group chat:`, defaultName);
    if (groupName === null) {
        return;
    }

    $('#rm_group_chat_name').val(String(groupName || defaultName));
    await createGroup();
}

async function onGroupMemberConnectionChange() {
    const { row, avatar, character, group } = getRosterRowContext(this);
    const value = String($(this).val() ?? '');
    // A typed model is kept until the member gets a profile or the chat's connection.
    if (!group || !character || value === 'model') {
        return;
    }

    setGroupMemberProfile(group, avatar, value.startsWith('profile:') ? value.slice('profile:'.length) : '');
    if (!value) {
        setGroupMemberModel(group, avatar, '');
    }
    renderGroupMemberConnection(row, group, character);
    syncGroupRosterRow(row, group, character);
    await editGroup(openGroupId, false, false);
}

async function createGroup() {
    let name = $('#rm_group_chat_name').val().toString();
    let allowSelfResponses = !!$('#rm_group_allow_self_responses').prop('checked');
    const keepOwnLines = $('#rm_group_keep_own_lines').prop('checked') !== false;
    const hearReplyTarget = $('#rm_group_hear_reply_target').prop('checked') !== false;
    const activationStrategy = getGroupActivationStrategy({ activation_strategy: $('#rm_group_activation_strategy').find(':selected').val() });
    let generationMode = Number($('#rm_group_generation_mode').find(':selected').val()) ?? group_generation_mode.SWAP;
    const directorProfile = String($('#rm_group_director_profile').val() || '');
    const directorTimeout = getGroupDirectorTimeoutSeconds({ director_timeout: $('#rm_group_director_timeout').val() });
    const talkBurst = getGroupTalkBurstCount({ talk_burst: $('#rm_group_talk_burst').val() });
    const listRotate = $('#rm_group_list_rotate').prop('checked') !== false;
    const greetingMode = $('#rm_group_greeting_mode [data-greeting-mode="group"]').attr('aria-pressed') === 'true' ? 'group' : 'member';
    const members = newGroupMembers.filter(onlyUnique);
    if (members.length === 0) {
        $('#rm_group_submit').prop('disabled', true);
        toastr.warning(t`Add at least one character before creating a group.`);
        return false;
    }
    const existingGroup = findGroupByMembers(members);
    if (existingGroup) {
        await createNewGroupChat(existingGroup.id);
        toastr.info(t`Opened a new chat branch for the existing group.`);
        return;
    }

    const memberNames = characters.filter(x => members.includes(x.avatar)).map(x => x.name).join(', ');

    if (!name) {
        name = t`Group: ${memberNames}`;
    }

    const avatarUrl = $('#group_avatar_preview img').attr('src');

    /** @type {Omit<Group, 'id'>} */
    const groupCreateModel = {
        name: name,
        members: members,
        avatar_url: isValidImageUrl(avatarUrl) ? avatarUrl : default_avatar,
        allow_self_responses: allowSelfResponses,
        keep_own_lines: keepOwnLines,
        hear_reply_target: hearReplyTarget,
        ensemble_replies: $('#rm_group_ensemble_replies').prop('checked') === true,
        hideMutedSprites: hideMutedSprites,
        activation_strategy: activationStrategy,
        director_profile: directorProfile,
        director_timeout: directorTimeout,
        talk_burst: talkBurst,
        list_rotate: listRotate,
        greeting_mode: greetingMode,
        greeting: String($('#rm_group_greeting').val() ?? ''),
        scenario: String($('#rm_group_scenario_text').val() ?? ''),
        generation_mode: generationMode,
        disabled_members: [],
        [GROUP_MEMBER_MODELS_KEY]: {},
        [GROUP_MEMBER_PROFILES_KEY]: {},
        fav: fav_grp_checked,
        // The first open creates the chat; a preallocated ID would refer to a missing file.
        chat_id: '',
        chats: [],
        conversation_settings: {},
    };

    const createGroupResponse = await sendRoleplayLifecycle('/api/groups/create', groupCreateModel, uuidv4(),
        (body, signal) => fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body, signal }));

    if (createGroupResponse.ok) {
        newGroupMembers = [];
        const data = await createGroupResponse.json();
        createTagMapFromList('#groupTagList', data.id);
        await getCharacters();
        select_rm_info('group_create', data.id);
        globalThis.NeconyanShell?.openTab?.('characters', 'groups');
        return true;
    }

    toastr.error(t`Could not create the group. Try again.`);
    return false;
}

/**
 * Creates a new group chat within the specified group.
 * @param {string} groupId Group ID
 * @param {object} [options] Creation options
 * @param {boolean} [options.chatAlreadyPrepared=false] Whether the caller already flushed saves and cleared the current chat.
 * @returns {Promise<void>} Promise that resolves when the new group chat is created
 */
export async function createNewGroupChat(groupId, { chatAlreadyPrepared = false } = {}) {
    let group = groups.find(x => x.id === groupId);

    if (!group) {
        return;
    }

    if (!chatAlreadyPrepared) {
        if (!await flushPendingChatSavesForNavigation()) {
            return;
        }

        await clearChat({ clearData: true });
        // A group list reload while the old chat closed swaps in a fresh copy of this group.
        const groupName = String(group.name || groupId);
        group = groups.find(x => x.id === groupId);
        if (!group) {
            await reportVanishedGroupOpen(groupId, groupName);
            return;
        }
    }

    const newChatName = humanizedDateTime();
    group.chats = Array.isArray(group.chats) ? group.chats : [];
    group.chats.push(newChatName);
    group.chat_id = newChatName;
    updateChatMetadata({ integrity: uuidv4() }, true);

    await editGroup(group.id, true, false);
    await getGroupChat(group.id, false, { newlyCreated: true });
}

/**
 * Retrieves past chats for a specified group.
 * @param {string} groupId Group ID
 * @returns {Promise<Array<import('../../src/endpoints/chats.js').ChatInfo>>} Array of past chats
 */
export async function getGroupPastChats(groupId) {
    const group = groups.find(x => x.id === groupId);

    if (!group) {
        return [];
    }

    const chats = [];

    try {
        for (const chatId of group.chats) {
            const response = await fetch('/api/chats/group/info', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ id: chatId }),
            });
            if (response.ok) {
                const data = await response.json();
                chats.push(data);
            }
        }
    } catch (err) {
        console.error(err);
    }
    return chats;
}

/**
 * Opens a specific group chat for the specified group by its ID.
 * @param {string} groupId Group ID
 * @param {string} chatId Chat ID
 * @returns {Promise<void>}
 */
export async function openGroupChat(groupId, chatId) {
    let group = groups.find(x => x.id === groupId);

    if (!group || !group.chats.includes(chatId)) {
        return;
    }

    // Opening or closing another chat while this one waits wins; do not reopen this one over it. An older open
    // that gives up meanwhile and puts the group back does not count: this chat was asked for after it.
    const wasSelected = selected_group === groupId;
    const superseded = () => wasSelected && selected_group !== groupId;
    const request = claimChatOpenRequest({ group: groupId, chat: chatId });
    if (!await flushPendingChatSavesForNavigation() || !request.isLatest()) {
        return;
    }

    await clearChat({ clearData: true });
    if (!request.isLatest()) return;
    // A group list reload while the old chat closed swaps in a fresh copy of this group.
    const groupName = String(group.name || groupId);
    group = groups.find(x => x.id === groupId);
    if (!group || !group.chats?.includes(chatId)) {
        await reportVanishedGroupOpen(groupId, groupName, group ? chatId : '');
        return;
    }
    const opening = beginGroupChatOpening(group, chatId);
    if (selected_group !== groupId) {
        // An older open changed the selection while this one waited, or a chat list drawn for this group was
        // tapped after another open; this chat was asked for last.
        setCharacterId(undefined);
        setCharacterName('');
        selected_group = groupId;
        syncCharacterMenuActiveEntity();
    }
    updateChatMetadata({}, true);

    const generation = getChatGeneration();
    const rollback = () => {
        endGroupChatOpening(groupId, opening, false);
        if (superseded()) return;
        if (selected_group === groupId && getChatGeneration() === generation + 1) {
            resetSelectedGroup();
            syncCharacterMenuActiveEntity();
        }
    };
    let opened;
    try {
        opened = await getGroupChat(groupId);
    } catch (error) {
        rollback();
        throw error;
    }
    if (!opened) {
        rollback();
        return;
    }
    endGroupChatOpening(groupId, opening, true);
    if (superseded()) return;
    await recordOpenedGroupChat(groupId);
}

/**
 * Renames a group chat within the specified group.
 * @param {string} groupId Group ID
 * @param {string} oldChatId Old chat ID
 * @param {string} newChatId New chat ID
 * @returns {Promise<void>} Promise that resolves when the group chat is renamed
 */
export async function renameGroupChat(groupId, oldChatId, newChatId) {
    const group = groups.find(x => x.id === groupId);

    if (!group || !group.chats.includes(oldChatId)) {
        throw new Error(formatLocaleSlots(uiText('Group chat ${0} is not registered in group ${1}.'), String(oldChatId), String(groupId)));
    }

    const previousChatId = group.chat_id;
    const previousChats = [...group.chats];

    if (group.chat_id === oldChatId) {
        group.chat_id = newChatId;
    }

    group.chats.splice(group.chats.indexOf(oldChatId), 1);
    group.chats.push(newChatId);

    try {
        await editGroup(groupId, true, false);
    } catch (error) {
        group.chat_id = previousChatId;
        group.chats = previousChats;
        throw error;
    }
}

/**
 * Deletes a group chat by its name. A chat that is on screen is closed, so its messages never stay under another chat's name.
 * @param {string} groupId Group ID
 * @param {string} chatName Name of the chat to delete
 * @returns {Promise<boolean>} Whether the chat was deleted
 */
export async function deleteGroupChatByName(groupId, chatName, { move = null } = {}) {
    const group = groups.find(x => x.id === groupId);
    if (!group || !group.chats.includes(chatName)) {
        return false;
    }

    const isOnScreen = () => selected_group === groupId && groups.find(x => x.id === groupId)?.chat_id === chatName;
    if (isOnScreen() && !await prepareOpenChatForDeletion()) {
        return false;
    }

    const chatIndex = group.chats.indexOf(chatName);
    group.chats.splice(chatIndex, 1);
    const keepChat = (error, response) => {
        if (!group.chats.includes(chatName)) {
            group.chats.splice(Math.min(chatIndex, group.chats.length), 0, chatName);
        }
        toastr.error(deletionSaveFailureMessage(saveFailureKind(error, response)), t`Group chat could not be deleted`);
        console.error('Group chat could not be deleted', error ?? response);
    };

    let response;
    try {
        response = await sendDelete(move, extra => sendRoleplayLifecycle('/api/chats/group/delete', { id: chatName, group_id: groupId, ...extra }, uuidv4(),
            (body, signal) => fetch('/api/chats/group/delete', { method: 'POST', headers: getRequestHeaders(), body, signal })));
    } catch (error) {
        keepChat(error, null);
        throw error;
    }

    if (!response.ok) {
        keepChat(null, response);
        return false;
    }

    if (isOnScreen()) {
        await leaveCurrentChat();
    }

    // The list may have been reloaded meanwhile.
    const live = groups.find(x => x.id === groupId) ?? group;
    live.chats = live.chats.filter(name => name !== chatName);
    // If the deleted chat was the current chat, switch to the last chat in the group
    if (live.chat_id === chatName) {
        live.chat_id = live.chats.length ? live.chats[live.chats.length - 1] : humanizedDateTime();
    }

    await editGroup(groupId, true, true);
    await eventSource.emit(event_types.GROUP_CHAT_DELETED, chatName);
    return true;
}

/**
 * Deletes a group chat by name.
 * @param {string} groupId The ID of the group containing the chat to delete.
 * @param {string} chatId The id/name of the chat to delete.
 * @param {object} [options={}] Options for the deletion.
 * @param {boolean} [options.jumpToNewChat=true] Whether to jump to a new chat after deletion (existing one, or create a new one if none exists)
 * @param {object|null} [options.move=null] What confirmDelete answered, when the user was asked
 * @returns {Promise<boolean|undefined>} Whether the chat was deleted
 */
export async function deleteGroupChat(groupId, chatId, { jumpToNewChat = true, move = null } = {}) {
    const group = groups.find(x => x.id === groupId);

    if (!group || !group.chats.includes(chatId)) {
        return;
    }

    // The latest edits go into the kept copy, and no late save reaches a chat that is gone. A save that fails does not stop the delete.
    if (selected_group === groupId && group.chat_id === chatId) await flushPendingChatSavesForNavigation();

    let response = null;
    try {
        response = await sendDelete(move, extra => sendRoleplayLifecycle('/api/chats/group/delete', { id: chatId, group_id: groupId, ...extra }, uuidv4(),
            (body, signal) => fetch('/api/chats/group/delete', { method: 'POST', headers: getRequestHeaders(), body, signal })));
    } catch (error) {
        toastr.error(deletionSaveFailureMessage(saveFailureKind(error, null)), t`Group chat could not be deleted`);
        throw error;
    }

    if (!response.ok) {
        toastr.error(deletionSaveFailureMessage(saveFailureKind(null, response)), t`Group chat could not be deleted`);
        return false;
    }

    // Only a chat the server really removed leaves the list and the screen.
    const chatIndex = group.chats.indexOf(chatId);
    if (chatIndex !== -1) group.chats.splice(chatIndex, 1);
    if (group.chat_id === chatId) {
        group.chat_id = '';
        updateChatMetadata({}, true);
    }

    if (jumpToNewChat) {
        if (group.chats.length) {
            await openGroupChat(groupId, group.chats[group.chats.length - 1]);
        } else {
            await createNewGroupChat(groupId);
        }
    }

    await eventSource.emit(event_types.GROUP_CHAT_DELETED, chatId);
    return true;
}

/**
 * Imports a group chat from a file and adds it to the group.
 * @param {FormData} formData Form data to send to the server
 * @param {object} [options={}] Options for the import
 * @param {boolean} [options.refresh] Whether to refresh the group chat list after import
 * @returns {Promise<string[]>} List of imported file names
 */
export function applyGroupImportResult(target, result) {
    const group = groups.find(item => item.id === target.groupId);
    if (group !== target.group || selected_group !== target.groupId || roleplayAccountStamp() !== target.stamp) return false;
    const unchanged = JSON.stringify(snapshotGroupMetadata(group)) === JSON.stringify(target.contents);
    group.chats = [...new Set([...(group.chats ?? []), ...result.fileNames])];
    const applied = groupBackgroundState.get(group);
    if (applied) applied.contents.chats = [...new Set([...(applied.contents.chats ?? []), ...result.fileNames])];
    const saveState = groupSaveStates.get(target.groupId);
    if (unchanged && (!saveState || saveState.status === 'saved') && saveState?.revision === target.revision
        && groupReadEvidence.get(group) === target.readEvidence
        && groupBackgroundState.get(group) === target.backgroundState) {
        const evidence = { account: target.stamp.account, source: result.roleplay.group.source };
        const locator = { kind: 'group', groupId: target.groupId };
        if (rememberRoleplayRead(locator, { ...evidence, locator })) {
            groupReadEvidence.set(group, evidence);
            groupBackgroundState.set(group, { evidence, contents: snapshotGroupMetadata(group), failed: false });
            return true;
        }
    }
    return false;
}

export async function importGroupChat(formData, options = {}) {
    const target = options.target ?? await captureGroupImportTarget();
    return sendChatImport(formData, { ...options, target, group: true });
}

/**
 * Saves the current group chat as a bookmark chat.
 * @param {string} groupId Group ID
 * @param {string} name Name of the chat to save
 * @param {ChatMetadata?} metadata New metadata to save with the chat
 * @param {number|undefined} mesId Optional message ID to trim the chat up to
 * @param {ChatMessage[]|undefined} chatData Optional chat snapshot to save instead of the current in-memory chat
 * @param {{throwOnError?: boolean}} [options] Additional save options
 * @returns {Promise<boolean>} Promise that resolves to whether the group chat was saved
 */
export async function saveGroupBookmarkChat(groupId, name, metadata, mesId, chatData = undefined, { throwOnError = false, createOnly = false } = {}) {
    const group = groups.find(x => x.id === groupId);

    if (!group) {
        return false;
    }

    /** @type {ChatHeader} */
    const chatHeader = {
        chat_metadata: { ...chat_metadata, ...(metadata || {}) },
        user_name: 'unused',
        character_name: 'unused',
    };

    /** @type {ChatMessage[]} */
    const trimmedChat = Array.isArray(chatData)
        ? chatData
        : (mesId !== undefined && mesId >= 0 && mesId < chat.length)
            ? chat.slice(0, Number(mesId) + 1)
            : chat;

    ensureMewmoryMessageIds(trimmedChat, uuidv4);

    let token;
    try {
        token = beginRoleplaySave({ group: true, chat: name }, { operationKey: uuidv4(), create: true });
        const payload = { id: name, chat: [chatHeader, ...trimmedChat] };
        let response = await saveRoleplayChatRequest(token, payload);
        if (!createOnly && !response.ok && response.data?.error === 'integrity' && response.data.roleplay?.source) {
            const confirmation = await Popup.show.input(t`A chat with this name already exists.`, t`Enter OVERWRITE to replace it.`, '');
            if (confirmation === 'OVERWRITE') {
                confirmRoleplayOverwrite(token, uuidv4());
                response = await saveRoleplayChatRequest(token, payload);
            }
        }
        if (!response.ok) throw Object.assign(new Error('Group chat could not be saved'), { status: response.status, data: response.data });
        if (!group.chats.includes(name)) group.chats.push(name);
        await editGroup(groupId, true, false, token.owner);
        return true;
    } catch (error) {
        toastr.error(settingsSaveFailureMessage(saveFailureKind(error)), t`Group chat could not be saved`);
        console.error('Group chat could not be saved', error);
        if (throwOnError) {
            throw error;
        }
        return false;
    } finally {
        await finishRoleplaySave(token);
    }
}

function doCurMemberListPopout() {
    //repurposes the zoomed avatar template to server as a floating group member list
    if ($('#groupMemberListPopout').length === 0) {
        console.debug('did not see popout yet, creating');
        const memberListClone = $(this).parent().parent().find('.inline-drawer-content').html();
        const template = $('#zoomed_avatar_template').html();
        const controlBarHtml = `<div class="panelControlBar flex-container">
        <div id="groupMemberListPopoutheader" class="fa-solid fa-grip drag-grabber hoverglow"></div>
        <div id="groupMemberListPopoutClose" class="fa-solid fa-circle-xmark hoverglow"></div>
    </div>`;
        const newElement = $(template);

        newElement.attr('id', 'groupMemberListPopout')
            .removeClass('zoomed_avatar')
            .addClass('draggable')
            .empty()
            .append(controlBarHtml)
            .append(memberListClone);

        // Remove pagination from popout
        newElement.find('.group_pagination').empty();

        $('#movingDivs').append(newElement);
        loadMovingUIState();
        $('#groupMemberListPopout').fadeIn(animation_duration);
        dragElement(newElement);
        $('#groupMemberListPopoutClose').off('click').on('click', function () {
            $('#groupMemberListPopout').fadeOut(animation_duration, () => { $('#groupMemberListPopout').remove(); });
        });

        // Re-add pagination not working in popout
        printGroupMembers();
    } else {
        console.debug('saw existing popout, removing');
        $('#groupMemberListPopout').fadeOut(animation_duration, () => { $('#groupMemberListPopout').remove(); });
    }
}

jQuery(() => {
    ensureGroupEditorLayout();
    initGroupSpeakerControls();
    if (!CSS.supports('field-sizing', 'content')) {
        $(document).on('input', '#rm_group_chats_block .autoSetHeight', function () {
            resetScrollHeight($(this));
        });
    }

    $(document).on('click', '.group_select', async function (event) {
        const actionButton = $(event.target).closest('[data-entity-action]');
        if (actionButton.length) {
            event.preventDefault();
            event.stopImmediatePropagation();

            const groupId = $(this).attr('data-chid') || $(this).attr('data-grid');
            const action = actionButton.attr('data-entity-action');
            if (!groupId || !['open-chat', 'edit-group'].includes(action)) {
                return;
            }

            const didOpenGroup = await openGroupById(groupId, { switchMenu: false });
            if (!didOpenGroup) {
                return;
            }

            if (action === 'open-chat') {
                globalThis.NeconyanShell?.closeWorkspace?.();
            } else {
                globalThis.NeconyanShell?.openTab?.('characters', 'editor');
            }
            return;
        }

        const isCharactersBlockClick = $(this).closest('#rm_print_characters_block').length > 0;
        const shouldCloseCharacterMenu = isCharactersBlockClick && (globalThis.NeconyanShell?.isMobileViewport?.() ?? true);
        const groupId = $(this).attr('data-chid') || $(this).attr('data-grid');
        // Neconyan: drawer selection flashes Editor instead of opening it.
        const didOpenGroup = await openGroupById(groupId, { switchMenu: false });
        if (didOpenGroup && isCharactersBlockClick) {
            pulseSelectedEntityCard(this);
            globalThis.NeconyanShell?.highlightCharacterEditorTab?.();
        }
        if (shouldCloseCharacterMenu) {
            globalThis.NeconyanShell?.closeCharacters?.();
        }
    });
    $('#rm_group_filter').on('input', filterGroupMembers);
    $('#rm_group_members_filter').on('input', filterGroupMemberList);
    $('#rm_group_members_filter').on('input', initGroupRosterSortable);
    $('#rm_group_submit').on('click', createGroup);
    $('#sb_group_cancel').on('click', () => {
        globalThis.NeconyanShell?.openTab?.('characters', 'groups');
    });
    $('#rm_group_quick_create').on('click', createQuickGroupFromSelectedMembers);
    $('#rm_group_scenario').on('click', setCharacterSettingsOverrides);
    $('#rm_group_hidemutedsprites').on('input', function () {
        const value = $(this).prop('checked');
        hideMutedSprites = value;
        onHideMutedSpritesClick(value);
    });
    $('#groupCurrentMemberPopoutButton').on('click', doCurMemberListPopout);
    $('#rm_group_chat_name').on('input', onGroupNameInput);
    $('#rm_button_selected_ch h2').on('click', async function (event) {
        if (menu_type !== 'group_edit' || !openGroupId) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        await renameOpenGroup();
    });
    $('#rm_group_delete').off().on('click', onDeleteGroupClick);
    $('#group_favorite_button').on('click', onFavoriteGroupClick);
    $('#rm_group_allow_self_responses').on('input', onGroupSelfResponsesClick);
    $('#rm_group_keep_own_lines').on('input', onGroupKeepOwnLinesClick);
    $('#rm_group_hear_reply_target').on('input', onGroupHearReplyTargetClick);
    $('#rm_group_ensemble_replies').on('input', async function () {
        const group = groups.find(item => item.id === openGroupId);
        if (group) {
            group.ensemble_replies = Boolean($(this).prop('checked'));
            await editGroup(openGroupId, false, false);
        }
    });
    $('#rm_group_activation_strategy').on('change', onGroupActivationStrategyInput);
    $('#rm_group_activation_strategy').on('change', syncGroupReplyOrderCards);
    $('#rm_group_reply_order_cards').on('change', '.sb-group-order-input', onGroupReplyOrderChange);
    $('#rm_group_director_profile').on('change', onGroupDirectorProfileInput);
    $('#rm_group_director_timeout').on('change', onGroupDirectorTimeoutInput);
    $('#rm_group_talk_burst').on('change', onGroupTalkBurstInput);
    $('#rm_group_list_rotate').on('input', onGroupListRotateInput);
    $('#rm_group_editor_tabs').on('click', '[role="tab"]', function () {
        selectGroupEditorTab(String($(this).attr('data-tab')));
    });
    $('#rm_group_editor_tabs').on('keydown', '[role="tab"]', onGroupEditorTabKeydown);
    $('#rm_group_greeting_mode').on('click', '[data-greeting-mode]', onGroupGreetingModeClick);
    $('#rm_group_greeting, #rm_group_scenario_text').on('input', onGroupOpeningTextInput);
    $('#rm_group_generation_mode').on('change', onGroupGenerationModeInput);
    $('#rm_group_generation_mode_join_prefix').on('input', onGroupGenerationModeTemplateInput);
    $('#rm_group_generation_mode_join_suffix').on('input', onGroupGenerationModeTemplateInput);
    $('#group_avatar_button').on('input', uploadGroupAvatar);
    $('#rm_group_restore_avatar').on('click', restoreGroupAvatar);
    $(document).on('click', '.group_member .right_menu_button, .sb-cast-row button[data-action]', onGroupActionClick);
    $(document).on('input', '#rm_group_chats_block .sb-cast-chattiness', onGroupRosterChattinessInput);
    $(document).on('change', '#rm_group_chats_block .sb-cast-chattiness', onGroupRosterChattinessChange);
    $(document).on('keydown', '#rm_group_chats_block .sb-cast-grip', onGroupRosterGripKeydown);
    $(document).on('click', '#rm_group_add_members .group_member', onGroupCandidateRowClick);
    $(document).on('change', '.group_member_connection_select', onGroupMemberConnectionChange);
    eventSource.on(event_types.CHAT_CHANGED, updateGroupSpeakerControls);
    eventSource.on(event_types.GROUP_UPDATED, updateGroupSpeakerControls);
});
