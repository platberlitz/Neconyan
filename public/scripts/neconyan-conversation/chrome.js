import { animation_duration, characters } from '../../script.js';
import { debounce_timeout } from '../constants.js';
import { loadStylesheetAsync } from '../dynamic-styles.js';
import { t } from '../i18n.js';
import { isIOSWebKitPlatform } from '../mobile-send-button.js';
import { getUserAvatar } from '../personas.js';
import { normalizeScenarioAvatar } from '../persona-appendix-avatar.js';
import { loadMovingUIState, power_user } from '../power-user.js';
import { dragElement, shouldSendOnEnter } from '../RossAscends-mods.js';
import { shownError } from '../shown-error.js';
import { withThumbnailVersion } from '../thumbnail-versions.js';
import { debounce } from '../utils.js';
import { addConversationFilesToInput, clearConversationAttachmentInput, submitAcceptedReply, submitConversationInput, updateConversationAttachmentPreview } from './attachments.js';
import { CHROME_IDS, DEFAULT_GROUNDED_DIALOGUE_RULES, DEFAULT_CHATROOM_PROMPT, SAFE_TOAST_OPTIONS } from './constants.js';
import {
    createConversationBranchForAvatar,
    deleteConversationBranch,
    getConversationBranches,
    getActiveConversationBranch,
    getConversationGroupById,
    getConversationGroupIdForAvatar,
    getConversationGroupThreadAnchor,
    getConversationPersonaId,
    getConversationStore,
    getConversationThreadStore,
    getCurrentCharacter,
    getCurrentCharAvatar,
    getRoleplayCurrentCharacter,
    isAvatarInConversationGroup,
    isConversationThreadKeyForPersona,
    parseConversationThreadKey,
    parsePositiveInt,
    renameConversationBranch,
    setActiveConversationBranch,
} from './context.js';
import { editConversationMessage } from './generation.js';
import {
    computeConversationGroupMemberEdit,
    describeConversationGroupMemberError,
    isConversationGroupMemberActive,
    pickConversationGroupFollowTarget,
    resolveConversationGroupOpenTarget,
} from './group-member-edits.js';
import {
    applySettingsToPanel,
    handleCharacterMessagePolish,
    saveCurrentPanelSettings,
    syncConversationToolsVisibility,
    updateConversationChrome,
    updateConversationHeader,
    filterConversationPals,
} from './interface.js';
import { getCharacterForAvatar } from './media.js';
import { clearAllConversationUnreadCounts, getActiveConversationThreadKey, isConversationActiveThread } from './notifications.js';
import { getConversationPals, getConversationRailItems, getCurrentGroupConversationMembers } from './pals-rail.js';
import { switchConversationPersona } from './persona-switch.js';
import { markConversationBranchRead } from './presentation.js';
import { editUserPersonaStatus, setActiveConversationPersonaAppendixIds, setUserStatus } from './personas.js';
import {
    addWeeklyScheduleRow,
    buildConversationGroupName,
    handleCreateConversationGroupFromPicker,
    hideConversationStartPicker,
    openAddMemberPicker,
    renderConversationPersonaPicker,
    toggleAddDmPicker,
    toggleConversationGroupPicker,
    togglePersonaPicker,
    toggleUserStatusPicker,
    updateUserFooter,
} from './pickers.js';
import { scheduleInterfaceRefresh, schedulePalsRailRender, scheduleTimelineRender } from './render-scheduler.js';
import { generateCharacterSchedule } from './schedule.js';
import {
    clearConversationMemoryFromPanel,
    closeConversationSettings,
    closePalsRail,
    forceCreateMemoryFromPanel,
    openConversationSettings,
    openScheduleEditorModal,
    refreshConversationMemoryFromPanel,
    renderConversationMemoryPanel,
    renderScheduleDisplay,
    togglePalsRail,
} from './settings-panel.js';
import { getSettings, saveSettings } from './settings-store.js';
import { conversationState } from './state.js';
import { isDeletedConversationThread } from './store-sync-utils.js';
import { getConversationThread, updateLastUserActivity } from './thread-store.js';
import {
    branchConversationFromMessage,
    clearConversationReplyTarget,
    copyConversationMessage,
    deleteConversationMessage,
    generateConversationSelfieFromMessageCommand,
    ensureConversationChrome,
    moveConversationTimelineWindowToLatest,
    navigateConversationTimelineWindow,
    quickConversationReminder,
    quickConversationSelfie,
    quickConversationSummarize,
    reactConversationMessage,
    regenerateConversationMessage,
    replyToConversationMessage,
    setConversationTimelineChannel,
    speakConversationMessage,
    toggleConversationMessagePin,
    updateConversationNotificationSettingsVisibility,
    updateConversationSearchQuery,
} from './timeline-render.js';
import { noteHomePersonaChoice } from '../scratchpad/home-persona.js';

const CONVERSATION_STYLESHEET_HREF = 'css/neconyan-conversation.css';
const CONVERSATION_STYLESHEET_ID = 'sb-conversation-css';

export function ensureConversationStylesheet() {
    if (conversationState.conversationCssLoaded) {
        return;
    }

    conversationState.conversationCssLoaded = true;
    loadStylesheetAsync(CONVERSATION_STYLESHEET_HREF, { id: CONVERSATION_STYLESHEET_ID })
        .then(() => {
            if (conversationState.conversationWorkspaceOpen) {
                conversationState.timelineBottomScrollPending = true;
                scheduleTimelineRender();
            }
        })
        .catch(error => {
            conversationState.conversationCssLoaded = false;
            console.warn('Conversation Mode: stylesheet failed to load', error);
        });
}

function requestConversationRuntimeStart() {
    window.dispatchEvent(new CustomEvent('sb:conversation-runtime-needed'));
}

function getConversationToolsVisible() {
    try {
        return localStorage.getItem('sb_conv_tools_visible') === 'true';
    } catch {
        return false;
    }
}

function setConversationToolsVisible(visible) {
    try {
        localStorage.setItem('sb_conv_tools_visible', String(visible));
    } catch {
        // Ignore storage write failures in Safari Private Browsing.
    }
}

function closeGroundedDialogueRulesEditor(overlay, previouslyFocusedElement) {
    overlay.remove();
    if (previouslyFocusedElement instanceof HTMLElement) {
        previouslyFocusedElement.focus({ preventScroll: true });
    }
}

function openGroundedDialogueRulesEditor() {
    const backingInput = document.getElementById('sb_conv_grounded_dialogue_rules');
    if (!(backingInput instanceof HTMLTextAreaElement)) {
        toastr.warning('Open Conversation settings before editing Grounded Dialogue Rules.');
        return;
    }

    const previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = document.createElement('div');
    overlay.id = 'sb_conversation_grounded_rules_modal';
    overlay.className = 'sb-conversation-schedule-modal-overlay';
    overlay.style.cssText = `
        position: fixed;
        inset: 0;
        z-index: 9999;
        display: grid;
        place-items: center;
        padding: max(12px, env(safe-area-inset-top)) 12px max(12px, env(safe-area-inset-bottom));
        background: rgba(0, 0, 0, 0.7);
        box-sizing: border-box;
    `;

    const modal = document.createElement('div');
    modal.className = 'sb-conversation-schedule-modal';
    modal.style.cssText = `
        display: flex;
        flex-direction: column;
        gap: 12px;
        inline-size: min(720px, calc(100vw - 24px));
        max-block-size: min(78vh, 760px);
        padding: 16px;
        border: 1px solid color-mix(in srgb, var(--sb-shell-border, #666) 70%, transparent);
        border-radius: var(--sb-radius-lg, 16px);
        background: var(--SmartThemeBlurTintColor, var(--SmartThemeBodyColor));
        color: var(--SmartThemeBodyColorContrast);
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
    `;

    const header = document.createElement('div');
    header.className = 'sb-conversation-field-row';
    header.style.cssText = 'align-items: center; justify-content: space-between; gap: 10px;';

    const title = document.createElement('div');
    title.innerHTML = '<div class="sb-conversation-settings-kicker">Global prompt style</div><div class="sb-conversation-settings-title">Grounded Dialogue Rules</div>';
    header.appendChild(title);

    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'menu_button menu_button_icon';
    closeButton.title = 'Close editor';
    closeButton.setAttribute('aria-label', 'Close Grounded Dialogue Rules editor');
    closeButton.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    header.appendChild(closeButton);

    const hint = document.createElement('p');
    hint.className = 'sb-conversation-field-hint';
    hint.textContent = 'This global block is added to Conversation Mode prompts only when the Grounded Dialogue Rules toggle is on.';

    const editor = document.createElement('textarea');
    editor.className = 'text_pole textarea_compact wide100p';
    editor.rows = 18;
    editor.value = backingInput.value || DEFAULT_GROUNDED_DIALOGUE_RULES;
    editor.style.cssText = 'min-block-size: 340px; resize: vertical; font-family: var(--monoFontFamily, monospace);';

    const actions = document.createElement('div');
    actions.className = 'sb-conversation-field-row';
    actions.style.cssText = 'justify-content: flex-end; gap: 8px;';

    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.className = 'menu_button';
    resetButton.textContent = 'Reset';

    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'menu_button';
    cancelButton.textContent = 'Cancel';

    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'menu_button';
    saveButton.textContent = 'Save Rules';

    actions.append(resetButton, cancelButton, saveButton);
    modal.append(header, hint, editor, actions);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const closeEditor = () => closeGroundedDialogueRulesEditor(overlay, previouslyFocusedElement);
    closeButton.addEventListener('click', closeEditor);
    cancelButton.addEventListener('click', closeEditor);
    resetButton.addEventListener('click', () => {
        editor.value = DEFAULT_GROUNDED_DIALOGUE_RULES;
        editor.focus({ preventScroll: true });
    });
    saveButton.addEventListener('click', () => {
        backingInput.value = editor.value;
        backingInput.dispatchEvent(new Event('input', { bubbles: true }));
        saveCurrentPanelSettings();
        toastr.success('Grounded Dialogue Rules updated.');
        closeEditor();
    });
    overlay.addEventListener('click', (event) => {
        if (event.target === overlay) {
            closeEditor();
        }
    });
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeEditor();
        }
    });

    requestAnimationFrame(() => editor.focus({ preventScroll: true }));
}

function focusConversationInput({ skipIOS = false } = {}) {
    if (typeof power_user !== 'undefined' && power_user?.auto_focus_chat_input === false) {
        return;
    }
    if (skipIOS && isIOSWebKitPlatform()) {
        return;
    }

    const input = document.getElementById(CHROME_IDS.input);
    if (input instanceof HTMLTextAreaElement) {
        input.focus({ preventScroll: true });
    }
}

function getConversationFullAvatarUrl(file, type) {
    if (!file || file === 'none') {
        return '';
    }

    if (type === 'persona') {
        return normalizeScenarioAvatar(file) || withThumbnailVersion('persona', file, getUserAvatar(file));
    }

    return withThumbnailVersion('avatar', file, `/characters/${encodeURIComponent(file)}`);
}

function getConversationZoomedAvatarElement(avatarKey) {
    return $('.zoomed_avatar').filter(function () {
        return $(this).attr('forChar') === avatarKey;
    });
}

function removeConversationZoomedAvatar($avatar) {
    $avatar.fadeOut(animation_duration, () => {
        $avatar.remove();
    });
}

function showConversationZoomedAvatar(target) {
    const file = target.dataset.avatarFile || '';
    const type = target.dataset.avatarType || 'avatar';
    const avatarSrc = getConversationFullAvatarUrl(file, type);
    if (!avatarSrc) {
        return;
    }

    const avatarKey = `${type}:${file}`;
    const existingAvatar = getConversationZoomedAvatarElement(avatarKey);
    if (existingAvatar.length) {
        removeConversationZoomedAvatar(existingAvatar);
        return;
    }

    if (!power_user.movingUI) {
        $('.zoomed_avatar').each(function () {
            const currentForChar = $(this).attr('forChar');
            if (currentForChar && currentForChar !== avatarKey) {
                $(this).remove();
            }
        });
    }

    const template = $('#zoomed_avatar_template').html();
    if (!template) {
        return;
    }

    const safeId = avatarKey.replace(/[^\w-]/g, '_');
    const newElement = $(template);
    newElement.attr('forChar', avatarKey);
    newElement.attr('id', `zoomFor_${safeId}`);
    newElement.addClass('draggable');
    newElement.find('.drag-grabber').attr('id', `zoomFor_${safeId}header`);

    const zoomedAvatarImgElement = newElement.find('.zoomed_avatar_img');
    zoomedAvatarImgElement.attr('src', avatarSrc);
    zoomedAvatarImgElement.attr('data-izoomify-url', avatarSrc);
    zoomedAvatarImgElement.on('dragstart', (event) => {
        event.preventDefault();
        return false;
    });

    newElement.on('click touchend', '.dragClose', (event) => {
        event.preventDefault();
        event.stopPropagation();
        removeConversationZoomedAvatar(newElement);
    });

    $('body').append(newElement);
    newElement.fadeIn(animation_duration);
    loadMovingUIState();
    newElement.css('display', 'flex');
    dragElement(newElement);

    if (power_user.zoomed_avatar_magnification) {
        newElement.find('.zoomed_avatar_container').izoomify();
    }
}

function resolveConversationOpenTarget(avatar, { groupId = null, personaId = getConversationPersonaId(), savedOnly = false } = {}) {
    const requestedGroupId = groupId ? String(groupId).trim() : '';
    const character = avatar ? getCharacterForAvatar(avatar) : null;
    const characterAvatar = character?.avatar || '';
    if (!requestedGroupId) {
        return { valid: true, character, avatar: characterAvatar || null, groupId: null };
    }

    const group = getConversationGroupById(requestedGroupId, { personaId });
    if (!group) {
        return { valid: false, character: null, avatar: null, groupId: null };
    }

    const isActive = Boolean(characterAvatar) && isConversationGroupMemberActive(group, characterAvatar);
    const anchor = !isActive && !savedOnly
        ? getConversationGroupThreadAnchor(group, { personaId })
        : null;
    const resolved = resolveConversationGroupOpenTarget({
        avatar: characterAvatar,
        groupId: requestedGroupId,
        hasCharacterCard: Boolean(characterAvatar),
        group,
        anchorAvatar: anchor?.avatar || '',
        savedOnly,
    });
    if (!resolved.valid || !resolved.avatar) {
        return { valid: false, character: null, avatar: null, groupId: null };
    }

    const resolvedCharacter = resolved.avatar === characterAvatar
        ? character
        : (anchor?.character || getCharacterForAvatar(resolved.avatar));
    if (!resolvedCharacter?.avatar) {
        return { valid: false, character: null, avatar: null, groupId: null };
    }

    return {
        valid: true,
        character: resolvedCharacter,
        avatar: resolvedCharacter.avatar,
        groupId: resolved.groupId,
    };
}

export async function selectConversationThread(avatar, { branchId = '', groupId = null, personaId = getConversationPersonaId(), showToast = false, savedOnly = false, expectedNavigationId = '', navigationGuard = () => true } = {}) {
    const requestedGroupId = groupId ? String(groupId).trim() : '';
    if (!avatar && !requestedGroupId) {
        return false;
    }

    if (!navigationGuard()) return false;
    const targetPersonaId = personaId || getConversationPersonaId();
    const resolvedBeforeSwitch = resolveConversationOpenTarget(avatar, {
        groupId: requestedGroupId || null,
        personaId: targetPersonaId,
        savedOnly,
    });
    if (!resolvedBeforeSwitch.valid) {
        return false;
    }
    if (branchId && resolvedBeforeSwitch.avatar) {
        const requestedBranch = getActiveConversationBranch(resolvedBeforeSwitch.avatar, {
            branchId: String(branchId),
            groupId: resolvedBeforeSwitch.groupId,
            personaId: targetPersonaId,
            create: false,
        });
        if (!requestedBranch) {
            return false;
        }
    }
    if (savedOnly) {
        const branch = resolvedBeforeSwitch.avatar
            ? getActiveConversationBranch(resolvedBeforeSwitch.avatar, {
                branchId,
                groupId: resolvedBeforeSwitch.groupId,
                personaId: targetPersonaId,
                create: false,
            })
            : null;
        if (!resolvedBeforeSwitch.avatar || !branch?.navigationId || (expectedNavigationId && branch.navigationId !== expectedNavigationId)) return false;
        // Persona events must not refresh the old workspace under the new persona.
        conversationState.conversationWorkspaceOpen = false;
    }
    if (personaId && !await switchConversationPersona(personaId, { readOnlyRoute: savedOnly, navigationGuard, automatic: true })) {
        return false;
    }

    if (!navigationGuard()) return false;
    return openConversationWorkspaceForAvatar(requestedGroupId ? resolvedBeforeSwitch.avatar : avatar, {
        branchId,
        groupId: resolvedBeforeSwitch.groupId,
        showToast,
        savedOnly,
        expectedNavigationId,
    });
}

function closeConversationMessageActionBar(actionBar, { restoreFocus = false } = {}) {
    if (!(actionBar instanceof HTMLElement) || actionBar.hidden) return;
    const focusInside = actionBar.contains(document.activeElement);
    actionBar.classList.remove('open');
    actionBar.hidden = true;
    const trigger = actionBar.parentElement?.querySelector('.sb-conversation-more-actions');
    trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus || focusInside) trigger?.focus({ preventScroll: true });
}

function closeAllConversationMessageActionBars(options = {}) {
    document.querySelectorAll('.sb-conversation-message-actions.open')
        .forEach(actionBar => closeConversationMessageActionBar(actionBar, options));
}

function toggleConversationMessageActionBar(actionBar, trigger) {
    if (!(actionBar instanceof HTMLElement) || !(trigger instanceof HTMLElement)) return;
    const isOpen = !actionBar.hidden;
    closeAllConversationMessageActionBars();
    if (isOpen) return;
    actionBar.hidden = false;
    actionBar.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
}

/** Leave the open thread because it was deleted: open the next DM in the rail, or close the workspace when there is none. */
function leaveDeletedConversationThread(avatar, groupId) {
    const remainingPals = getConversationRailItems()
        .filter(item => !(item.character.avatar === avatar && item.groupId === groupId));
    if (remainingPals.length > 0) {
        const nextPal = remainingPals[0];
        openConversationWorkspaceForAvatar(nextPal.character.avatar, { groupId: nextPal.groupId || null, showToast: false });
        scheduleInterfaceRefresh({ syncControls: true });
    } else {
        conversationState.conversationWorkspaceOpen = false;
        emitConversationWorkspaceStateChange();
        scheduleInterfaceRefresh({ syncControls: false });
    }
}

/**
 * The page's store changed under it (a refresh, or a delete it ran itself). Whatever it holds open for a DM that is gone must not
 * outlive the DM: a settings drawer is closed without saving (saving would write the deleted DM's settings back), and the open
 * thread is left.
 */
function reconcileDeletedConversationThread(detail) {
    const drawer = document.getElementById(CHROME_IDS.settingsDrawer);
    if (drawer instanceof HTMLElement && drawer.hidden === false) {
        const drawerGroupId = drawer.dataset.conversationGroupId || '';
        // The drawer's own identity, never getConversationThreadKey: a deleted group falls back to the anchor's solo key there.
        const drawerThreadGone = drawerGroupId
            ? Array.isArray(detail?.groupIds) && detail.groupIds.includes(drawerGroupId)
            : (Array.isArray(detail?.threadKeys) ? detail.threadKeys : []).some(key => {
                const parsed = parseConversationThreadKey(key);
                return !parsed.groupId && parsed.avatar === drawer.dataset.conversationAvatar
                    && getConversationPersonaId(parsed.personaId) === getConversationPersonaId(drawer.dataset.conversationPersonaId || '');
            });
        if (drawerThreadGone) {
            closeConversationSettings(null, { save: false });
        }
    }
    const groupId = conversationState.conversationSelectedGroupId || '';
    if (isDeletedConversationThread(detail, { activeKey: getActiveConversationThreadKey(), groupId })) {
        leaveDeletedConversationThread(getCurrentCharAvatar(), groupId);
    } else {
        followConversationGroupMemberEdit(detail);
    }
    schedulePalsRailRender();
}

/**
 * After a member edit reached this page (its own edit or a refresh): a drawer or an open workspace that shows a pal who left, or whose group
 * key was removed, follows the group to its holder. It runs inside the refresh event itself, before any other listener or timer, so nothing
 * writes into the removed pal's own DM first. The drawer keeps its unsaved values: they are saved to the group at the holder.
 */
function followConversationGroupMemberEdit(detail) {
    const removedTargets = (Array.isArray(detail?.threadKeys) ? detail.threadKeys : []).map(key => parseConversationThreadKey(key));
    const decide = (avatar, groupId, personaId) => {
        const group = groupId ? getConversationGroupById(groupId, { personaId }) : null;
        const anchor = group ? getConversationGroupThreadAnchor(group, { personaId }) : null;
        return pickConversationGroupFollowTarget({ avatar, groupId, personaId, group, anchorAvatar: anchor?.avatar || '', removedTargets });
    };
    const drawer = document.getElementById(CHROME_IDS.settingsDrawer);
    if (drawer instanceof HTMLElement && drawer.hidden === false && drawer.dataset.conversationGroupId) {
        const groupId = drawer.dataset.conversationGroupId;
        const personaId = drawer.dataset.conversationPersonaId || getConversationPersonaId();
        const decision = decide(drawer.dataset.conversationAvatar || '', groupId, personaId);
        if (decision.follow) {
            if (decision.avatar) closeConversationSettings({ avatar: decision.avatar, groupId, personaId });
            else closeConversationSettings(null, { save: false });
        }
    }
    const groupId = conversationState.conversationSelectedGroupId || '';
    if (conversationState.conversationWorkspaceOpen && groupId) {
        const decision = decide(getCurrentCharAvatar(), groupId, getConversationPersonaId());
        if (decision.follow && decision.avatar) {
            openConversationWorkspaceForAvatar(decision.avatar, { groupId, showToast: false });
        } else if (decision.follow) {
            leaveDeletedConversationThread(getCurrentCharAvatar(), groupId);
        }
    }
}

/** 'Save members': send the difference from what the editor was drawn with, then close it and say what happened. */
async function saveConversationGroupMembersFromPicker(button) {
    const picker = document.getElementById('sb_conversation_add_dm_picker');
    if (!(picker instanceof HTMLElement) || !picker.dataset.editGroupId) return;
    const read = (name, fallback) => {
        try { return JSON.parse(picker.dataset[name] || ''); } catch { return fallback; }
    };
    const groupId = picker.dataset.editGroupId;
    const edit = computeConversationGroupMemberEdit({
        members: read('baseMembers', []),
        disabled: read('baseDisabled', []),
        name: picker.dataset.baseName || '',
        selected: read('selectedMembers', []),
        visible: read('visibleMembers', []),
        autoName: buildConversationGroupName,
    });
    if (edit.tooFew || edit.unchanged) return;
    if (button instanceof HTMLButtonElement) button.disabled = true;
    const edits = await import('./dm-edits.js');
    try {
        const reply = await edits.updateConversationGroupMembers({ groupId, add: edit.add, remove: edit.remove, rename: edit.rename });
        hideConversationStartPicker();
        schedulePalsRailRender();
        toastr.success(edits.getConversationGroupMemberToast({ kind: 'saved', groupName: reply?.group?.name }), '', SAFE_TOAST_OPTIONS);
    } catch (error) {
        toastr.error(edits.getConversationGroupMemberToast({ kind: describeConversationGroupMemberError(error) }), '', SAFE_TOAST_OPTIONS);
        if (button instanceof HTMLButtonElement && button.isConnected) button.disabled = false;
    }
}

export function bindConversationChromeControls(sheld) {
    if (sheld.dataset.sbConversationChromeBound === 'true') {
        return;
    }

    sheld.dataset.sbConversationChromeBound = 'true';
    window.addEventListener('neconyan:conversation-store-refreshed', event => reconcileDeletedConversationThread(event.detail));
    document.addEventListener('click', event => {
        if (!(event.target instanceof Element) || !event.target.closest('.sb-conversation-message-actions, .sb-conversation-more-actions')) {
            closeAllConversationMessageActionBars();
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        const actions = document.querySelector('.sb-conversation-message-actions.open');
        const drawer = document.getElementById(CHROME_IDS.settingsDrawer);
        const pals = document.getElementById(CHROME_IDS.palsRail);
        const visible = element => element?.getClientRects().length && getComputedStyle(element).visibility === 'visible';
        if ([...document.querySelectorAll('#sb_conversation_schedule_modal, #sb_conversation_grounded_rules_modal, dialog[open]')].some(visible)) return;
        if (visible(actions)) {
            closeAllConversationMessageActionBars({ restoreFocus: true });
        } else if (drawer?.hidden === false && visible(drawer)) {
            closeConversationSettings();
            document.querySelector(`#${CHROME_IDS.header} [data-sb-conversation-action="open-settings"]`)?.focus();
        } else if (pals?.dataset.open === 'true' && visible(pals)) {
            closePalsRail();
            document.getElementById(CHROME_IDS.palsToggle)?.focus();
        } else {
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);
    sheld.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') {
            return;
        }

        const target = event.target instanceof Element ? event.target.closest('[data-sb-conversation-action="zoom-avatar"]') : null;
        if (!(target instanceof HTMLElement)) {
            return;
        }

        event.preventDefault();
        target.click();
    });

    sheld.addEventListener('click', async (event) => {
        const target = event.target instanceof Element ? event.target.closest('[data-sb-conversation-action], .sb-conversation-pal, .sb-conversation-more-actions') : null;

        if (!(target instanceof HTMLElement)) return;
        if (target.dataset.sbConversationAction === 'toggle-message-actions') {
            const bubble = target.closest('.sb-conversation-message-bubble');
            toggleConversationMessageActionBar(bubble?.querySelector('.sb-conversation-message-actions'), target);
            return;
        }
        const actionBar = target.closest('.sb-conversation-message-actions');
        if (actionBar) closeConversationMessageActionBar(actionBar);

        if (target.classList.contains('sb-conversation-pal')) {
            const avatar = target.dataset.avatar || characters[parsePositiveInt(target.dataset.characterIndex, -1, 0)]?.avatar;
            const groupId = target.dataset.groupId || '';
            if (avatar) {
                closePalsRail();
                await selectConversationThread(avatar, {
                    groupId: groupId || null,
                    showToast: false,
                });
            }
            return;
        }

        switch (target.dataset.sbConversationAction) {
            case 'open-connections': {
                const connect = document.getElementById('neconyan_connect_button');
                if (connect) connect.click();
                else window.NeconyanShell?.openTab?.('left', 'api');
                break;
            }
            case 'zoom-avatar':
                event.preventDefault();
                event.stopPropagation();
                showConversationZoomedAvatar(target);
                break;
            case 'toggle-tools': {
                const currentVisible = getConversationToolsVisible();
                setConversationToolsVisible(!currentVisible);
                syncConversationToolsVisibility();
                break;
            }
            case 'toggle-pals':
                togglePalsRail();
                break;
            case 'close-pals':
                closePalsRail();
                break;
            case 'open-settings':
                openConversationSettings();
                break;
            case 'close-settings':
                closeConversationSettings();
                break;
            case 'polish-character-message':
                await handleCharacterMessagePolish(target.dataset.messageId, target);
                break;
            case 'open-add-member':
                // DM settings and Pals never show together: close the drawer (saving it as closing always does), then draw the editor fresh from the current store.
                closeConversationSettings();
                hideConversationStartPicker();
                openAddMemberPicker();
                break;
            case 'save-conversation-group-members':
                await saveConversationGroupMembersFromPicker(target);
                break;
            case 'open-add-dm':
                toggleAddDmPicker();
                break;
            case 'open-new-group-chat':
                toggleConversationGroupPicker();
                break;
            case 'mark-all-read': {
                const { cleared, removedLegacy } = clearAllConversationUnreadCounts();
                for (const [key, thread] of Object.entries(getConversationStore().characters || {})) {
                    if (!isConversationThreadKeyForPersona(key)) continue;
                    const { avatar, groupId, personaId } = parseConversationThreadKey(key);
                    for (const branchId of Object.keys(thread?.branches || {})) {
                        await markConversationBranchRead(avatar, { branchId, groupId, personaId });
                    }
                }
                schedulePalsRailRender();
                if (cleared > 0 || removedLegacy > 0) {
                    toastr.success('Marked all Conversation pings as read.');
                } else {
                    toastr.info('No Conversation pings to clear.');
                }
                break;
            }
            case 'create-conversation-group':
                await handleCreateConversationGroupFromPicker();
                break;
            case 'cancel-conversation-group':
                hideConversationStartPicker();
                break;
            case 'attach-file': {
                const fileInput = document.getElementById(CHROME_IDS.fileInput);
                if (fileInput instanceof HTMLInputElement) {
                    fileInput.click();
                }
                break;
            }
            case 'clear-attachments':
                clearConversationAttachmentInput();
                break;
            case 'clear-reply-target':
                clearConversationReplyTarget();
                break;
            case 'create-memory':
                await forceCreateMemoryFromPanel();
                break;
            case 'refresh-memory':
                await refreshConversationMemoryFromPanel();
                break;
            case 'clear-memory':
                clearConversationMemoryFromPanel();
                break;
            case 'stop-image-generation':
                conversationState.imageGenerationAbortController?.abort?.();
                conversationState.imageGenerationActive = false;
                conversationState.imageGenerationAbortController = null;
                scheduleTimelineRender();
                toastr.info('Image generation stopped.');
                break;
            case 'add-character-dm': {
                const index = parsePositiveInt(target.dataset.characterIndex, -1, 0);
                if (index >= 0) {
                    const char = characters[index];
                    if (char?.avatar) {
                        if (isIOSWebKitPlatform()) {
                            focusConversationInput();
                        }

                        const charSettings = getSettings(char.avatar, { groupId: '' });
                        charSettings.enabled = true;
                        saveSettings(char.avatar, charSettings, { groupId: '' });
                        document.getElementById('sb_conversation_add_dm_picker')?.setAttribute('hidden', '');
                        closePalsRail();
                        await selectConversationThread(char.avatar, {
                            groupId: null,
                            showToast: false,
                        });
                        schedulePalsRailRender();
                        setTimeout(() => {
                            focusConversationInput({ skipIOS: true });
                        }, 100);
                    }
                }
                break;
            }
            case 'select-branch': {
                const avatar = target.dataset.avatar;
                const groupId = target.dataset.groupId || '';
                const branchId = target.dataset.branchId;
                if (avatar && branchId) {
                    setActiveConversationBranch(avatar, branchId, { groupId });
                    openConversationWorkspaceForAvatar(avatar, {
                        groupId: groupId || null,
                        showToast: false,
                    });
                    scheduleInterfaceRefresh({ syncControls: false });
                    renderConversationMemoryPanel();
                    focusConversationInput();
                }
                break;
            }
            case 'new-branch': {
                const avatar = target.dataset.avatar;
                const groupId = target.dataset.groupId || '';
                const character = getCharacterForAvatar(avatar);
                if (!avatar) {
                    break;
                }
                const fallbackName = `Chat ${getConversationBranches(avatar, { groupId }).length + 1}`;
                const name = globalThis.prompt?.(character?.name
                    ? t`Name this Conversation branch for ${character.name}` : t`Name this Conversation branch for this character`, fallbackName) || fallbackName;
                createConversationBranchForAvatar(avatar, name, { groupId });
                openConversationWorkspaceForAvatar(avatar, {
                    groupId: groupId || null,
                    showToast: false,
                });
                scheduleInterfaceRefresh({ syncControls: false });
                renderConversationMemoryPanel();
                focusConversationInput();
                break;
            }
            case 'rename-branch': {
                const avatar = target.dataset.avatar;
                const groupId = target.dataset.groupId || '';
                const branchId = target.dataset.branchId;
                const branch = getConversationBranches(avatar, { groupId }).find(item => item.id === branchId);
                if (avatar && branchId && branch) {
                    const name = globalThis.prompt?.(t`Rename Conversation branch`, branch.name || 'Conversation');
                    if (name?.trim()) {
                        renameConversationBranch(avatar, branchId, name, { groupId });
                        schedulePalsRailRender();
                        if (isConversationActiveThread(avatar, groupId)) {
                            updateConversationHeader(getSettings(avatar, { groupId }));
                            renderConversationMemoryPanel();
                        }
                    }
                }
                break;
            }
            case 'delete-branch': {
                const avatar = target.dataset.avatar;
                const groupId = target.dataset.groupId || '';
                const branchId = target.dataset.branchId;
                const branch = getConversationBranches(avatar, { groupId }).find(item => item.id === branchId);
                if (avatar && branchId && branch) {
                    const confirmed = typeof globalThis.confirm === 'function'
                        ? globalThis.confirm(t`Delete the "${branch.name || 'Conversation'}" branch? This cannot be undone.`)
                        : true;
                    if (confirmed) {
                        deleteConversationBranch(avatar, branchId, { groupId });
                        if (isConversationActiveThread(avatar, groupId)) {
                            scheduleInterfaceRefresh({ syncControls: false });
                            renderConversationMemoryPanel();
                        } else {
                            schedulePalsRailRender();
                        }
                    }
                }
                break;
            }
            case 'delete-dm': {
                const avatar = target.dataset.avatar;
                const groupId = target.dataset.groupId || '';
                if (!avatar) {
                    break;
                }
                // The server deletes the DM and the page adopts its answer; the page leaves the thread when the answer arrives.
                const edits = await import('./dm-edits.js');
                const copy = edits.getConversationDmDeleteCopy({ avatar, groupId });
                const { confirmDelete } = await import('../litterbox-policy.js');
                const move = await confirmDelete({
                    today: () => (typeof globalThis.confirm === 'function' ? globalThis.confirm(copy.confirm) : true),
                    ask: copy.ask,
                });
                if (!move) {
                    break;
                }
                try {
                    if (!await edits.deleteConversationDm({ avatar, groupId, move })) break;
                } catch (error) {
                    console.error('Conversation Mode: the DM could not be deleted', error);
                    toastr.error(copy.failed);
                    break;
                }
                schedulePalsRailRender();
                if (!await move.offerUndo()) toastr.success(copy.success, '', SAFE_TOAST_OPTIONS);
                break;
            }
            case 'new-chat': {
                const avatar = getCurrentCharAvatar();
                if (!avatar) {
                    toastr.warning('Pick a DM first.');
                    break;
                }
                const groupId = getConversationGroupIdForAvatar(avatar);
                createConversationBranchForAvatar(avatar, `Chat ${getConversationBranches(avatar, { groupId }).length + 1}`, { groupId });
                updateLastUserActivity(avatar, { groupId });
                scheduleInterfaceRefresh({ syncControls: false });
                renderConversationMemoryPanel();
                toastr.success('New Conversation branch started.');
                break;
            }
            case 'edit-message':
                editConversationMessage(target.dataset.messageId);
                break;
            case 'reply-message':
                replyToConversationMessage(target.dataset.messageId);
                break;
            case 'copy-message':
                await copyConversationMessage(target.dataset.messageId);
                break;
            case 'speak-message':
                await speakConversationMessage(target.dataset.messageId);
                break;
            case 'toggle-message-pin':
                toggleConversationMessagePin(target.dataset.messageId);
                break;
            case 'react-message':
                reactConversationMessage(target.dataset.messageId, target.dataset.reaction);
                break;
            case 'branch-from-message':
                await branchConversationFromMessage(target.dataset.messageId);
                break;
            case 'regenerate-message':
                await regenerateConversationMessage(target.dataset.messageId);
                break;
            case 'delete-message': {
                const confirmed = typeof globalThis.confirm === 'function'
                    ? globalThis.confirm(t`Delete this Conversation message?`)
                    : true;
                if (confirmed) {
                    deleteConversationMessage(target.dataset.messageId);
                }
                break;
            }
            case 'quick-selfie':
                await quickConversationSelfie();
                break;
            case 'generate-selfie-command':
                await generateConversationSelfieFromMessageCommand(target.dataset.messageId, target.dataset.selfieIndex);
                break;
            case 'quick-remind':
                await quickConversationReminder();
                break;
            case 'quick-summarize':
                await quickConversationSummarize();
                break;
            case 'scratchpad': {
                const { openScratchpad } = await import('../scratchpad/index.js');
                await openScratchpad();
                break;
            }
            case 'games': {
                const { openGames } = await import('./games/index.js');
                await openGames();
                break;
            }
            case 'force-response': {
                const avatar = getCurrentCharAvatar();
                if (avatar) {
                    const groupId = conversationState.conversationSelectedGroupId || '';
                    const personaId = getConversationPersonaId();
                    const threadStore = getConversationThreadStore(avatar, { create: false, groupId, personaId });
                    const branchId = threadStore?.activeBranchId || '';
                    const messages = getConversationThread(avatar, { branchId, create: false, groupId, personaId }) || [];
                    const lastUser = [...messages].reverse().find(message => message?.role === 'user');
                    await submitAcceptedReply({ avatar, branchId, groupId, personaId, force: true, triggers: lastUser ? [lastUser] : [] });
                }
                break;
            }
            case 'set-channel':
                setConversationTimelineChannel(target.dataset.channel);
                break;
            case 'timeline-older':
                navigateConversationTimelineWindow('older');
                break;
            case 'timeline-newer':
                navigateConversationTimelineWindow('newer');
                break;
            case 'timeline-latest':
                navigateConversationTimelineWindow('latest');
                break;
            case 'weekly-add':
                addWeeklyScheduleRow();
                break;
            case 'edit-schedule': {
                const avatar = getCurrentCharAvatar();
                if (avatar || getCurrentGroupConversationMembers().length) {
                    openScheduleEditorModal(avatar);
                }
                break;
            }
            case 'reset-prompt': {
                const area = document.getElementById('sb_conv_chatroom_prompt');
                if (area instanceof HTMLTextAreaElement) {
                    area.value = DEFAULT_CHATROOM_PROMPT;
                    area.dispatchEvent(new Event('input', { bubbles: true }));
                    toastr.success('Conversation instructions reset.');
                }
                break;
            }
            case 'edit-grounded-dialogue-rules':
                openGroundedDialogueRulesEditor();
                break;
            case 'weekly-remove': {
                const row = target.closest('.sb-conversation-weekly-row');
                if (row instanceof HTMLElement) {
                    row.remove();
                    saveCurrentPanelSettings();
                }
                break;
            }
            case 'set-user-status': {
                const status = target.dataset.status;
                if (status) {
                    setUserStatus(status);
                    updateUserFooter();
                    document.getElementById(CHROME_IDS.userStatusPicker)?.setAttribute('hidden', '');
                }
                break;
            }
            case 'open-user-status-picker':
                toggleUserStatusPicker();
                break;
            case 'edit-user-persona-status':
                editUserPersonaStatus();
                break;
            case 'open-persona-picker':
                togglePersonaPicker();
                break;
            case 'pick-persona': {
                const avatarId = target.dataset.personaAvatar;
                if (avatarId) {
                    noteHomePersonaChoice(avatarId);
                    if (!await switchConversationPersona(avatarId)) {
                        break;
                    }
                    updateUserFooter();
                    const picker = document.getElementById(CHROME_IDS.personaPicker);
                    if (picker instanceof HTMLElement) {
                        renderConversationPersonaPicker(picker);
                    }
                }
                break;
            }
            case 'generate-schedule': {
                if (conversationState.scheduleGenerationBusy) {
                    break;
                }
                const character = getCurrentCharacter();
                const genAvatar = getCurrentCharAvatar();
                if (!character || !genAvatar) {
                    toastr.warning('No character selected.');
                    break;
                }
                conversationState.scheduleGenerationBusy = true;
                const genBtn = target;
                const personaId = getConversationPersonaId();
                genBtn.setAttribute('disabled', '');
                toastr.info(`Generating schedule for ${character.name}…`, '', SAFE_TOAST_OPTIONS);
                try {
                    const groupId = getConversationGroupIdForAvatar(genAvatar);
                    const schedule = await generateCharacterSchedule(character, { groupId, personaId });
                    if (schedule) {
                        const genSettings = getSettings(genAvatar, { groupId, personaId });
                        if (isConversationActiveThread(genAvatar, groupId, { personaId })) {
                            applySettingsToPanel(genSettings);
                            renderScheduleDisplay();
                            updateConversationChrome(genSettings);
                        }
                        toastr.success(`Schedule generated for ${character.name}.`, '', SAFE_TOAST_OPTIONS);
                    } else {
                        toastr.warning('The schedule came back empty. Try again.');
                    }
                } catch (err) {
                    if (err?.pending) {
                        toastr.info('The schedule is still being written on the server. It appears here when it is saved.');
                    } else {
                        console.error('Schedule generation error:', err);
                        toastr.error(t`Could not make the schedule. ${err?.message ? shownError(err) : ''}`.trim(), '', SAFE_TOAST_OPTIONS);
                    }
                } finally {
                    conversationState.scheduleGenerationBusy = false;
                    genBtn.removeAttribute('disabled');
                }
                break;
            }
            default:
                break;
        }
    });

    const form = document.getElementById(CHROME_IDS.form);
    if (form instanceof HTMLFormElement && form.dataset.sbConversationBound !== 'true') {
        form.dataset.sbConversationBound = 'true';
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            void submitConversationInput();
        });
    }

    const input = document.getElementById(CHROME_IDS.input);
    if (input instanceof HTMLTextAreaElement && input.dataset.sbConversationBound !== 'true') {
        input.dataset.sbConversationBound = 'true';
        input.addEventListener('keydown', (event) => {
            if (event.isComposing || event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || !shouldSendOnEnter()) {
                return;
            }

            event.preventDefault();
            void submitConversationInput();
        });
        let pendingInputHeightFrame = 0;
        input.addEventListener('input', () => {
            if (pendingInputHeightFrame) {
                cancelAnimationFrame(pendingInputHeightFrame);
            }
            pendingInputHeightFrame = requestAnimationFrame(() => {
                pendingInputHeightFrame = 0;
                if (!input.isConnected) {
                    return;
                }
                input.style.height = 'auto';
                input.style.height = `${input.scrollHeight}px`;
            });
        });
        input.addEventListener('paste', (event) => {
            const files = Array.from(event.clipboardData?.files || []);
            if (!files.length) {
                return;
            }

            event.preventDefault();
            addConversationFilesToInput(files);
        });
    }

    const fileInput = document.getElementById(CHROME_IDS.fileInput);
    if (fileInput instanceof HTMLInputElement && fileInput.dataset.sbConversationBound !== 'true') {
        fileInput.dataset.sbConversationBound = 'true';
        fileInput.addEventListener('change', updateConversationAttachmentPreview);
    }

    const drawer = document.getElementById(CHROME_IDS.settingsDrawer);
    if (drawer instanceof HTMLElement && drawer.dataset.sbConversationBound !== 'true') {
        drawer.dataset.sbConversationBound = 'true';
        drawer.addEventListener('change', saveCurrentPanelSettings);
    }

    const notificationMuted = document.getElementById('sb_conv_notifications_muted');
    if (notificationMuted instanceof HTMLInputElement && notificationMuted.dataset.sbConversationBound !== 'true') {
        notificationMuted.dataset.sbConversationBound = 'true';
        notificationMuted.addEventListener('change', updateConversationNotificationSettingsVisibility);
    }

    const searchInput = document.getElementById(CHROME_IDS.search);
    if (searchInput instanceof HTMLInputElement && searchInput.dataset.sbConversationBound !== 'true') {
        searchInput.dataset.sbConversationBound = 'true';
        const debouncedSearch = debounce(() => updateConversationSearchQuery(searchInput.value), debounce_timeout.short);
        searchInput.addEventListener('input', debouncedSearch);
    }

    const stage = document.getElementById(CHROME_IDS.stage);
    if (stage instanceof HTMLElement && stage.dataset.sbConversationDropBound !== 'true') {
        stage.dataset.sbConversationDropBound = 'true';
        const stopDrag = () => {
            stage.dataset.dragging = 'false';
            const dropHint = document.getElementById(CHROME_IDS.dropHint);
            if (dropHint instanceof HTMLElement) {
                dropHint.hidden = true;
            }
        };

        stage.addEventListener('dragover', (event) => {
            event.preventDefault();
            stage.dataset.dragging = 'true';
            const dropHint = document.getElementById(CHROME_IDS.dropHint);
            if (dropHint instanceof HTMLElement) {
                dropHint.hidden = false;
            }
        });
        stage.addEventListener('dragleave', stopDrag);
        stage.addEventListener('drop', (event) => {
            event.preventDefault();
            stopDrag();
            const files = Array.from(event.dataTransfer?.files || []);
            if (files.length) {
                addConversationFilesToInput(files);
            }
        });
    }

    const backdrop = document.getElementById(CHROME_IDS.settingsBackdrop);
    if (backdrop instanceof HTMLElement && backdrop.dataset.sbConversationBound !== 'true') {
        backdrop.dataset.sbConversationBound = 'true';
        backdrop.addEventListener('click', () => {
            closeConversationSettings();
            closePalsRail();
        });
    }

    const palsSearch = document.getElementById('sb_conversation_pals_search');
    if (palsSearch instanceof HTMLInputElement && palsSearch.dataset.sbConversationBound !== 'true') {
        palsSearch.dataset.sbConversationBound = 'true';
        const debouncedPalsFilter = debounce(filterConversationPals, debounce_timeout.short);
        palsSearch.addEventListener('input', debouncedPalsFilter);
    }

    const personaPicker = document.getElementById(CHROME_IDS.personaPicker);
    if (personaPicker instanceof HTMLElement && personaPicker.dataset.sbConversationAppendicesBound !== 'true') {
        personaPicker.dataset.sbConversationAppendicesBound = 'true';
        personaPicker.addEventListener('change', (event) => {
            const checkbox = event.target instanceof Element
                ? event.target.closest('.sb-conversation-persona-note-checkbox')
                : null;
            if (!(checkbox instanceof HTMLInputElement)) {
                return;
            }

            const avatarId = checkbox.dataset.personaAvatar;
            if (!avatarId) {
                return;
            }

            const selectedIds = Array.from(personaPicker.querySelectorAll('.sb-conversation-persona-note-checkbox'))
                .filter(input => input instanceof HTMLInputElement && input.dataset.personaAvatar === avatarId && input.checked)
                .map(input => input.value);
            const threadAvatar = getCurrentCharAvatar();
            setActiveConversationPersonaAppendixIds(avatarId, selectedIds, {
                avatar: threadAvatar,
                groupId: getConversationGroupIdForAvatar(threadAvatar),
                personaId: avatarId,
            });
            renderConversationPersonaPicker(personaPicker);
            updateUserFooter();
        });
    }
}

export function getDefaultConversationAvatar() {
    if (conversationState.conversationSelectedAvatar && getCharacterForAvatar(conversationState.conversationSelectedAvatar)) {
        return conversationState.conversationSelectedAvatar;
    }

    const pal = getConversationPals().find(item => item.character?.avatar);
    if (pal?.character?.avatar) {
        return pal.character.avatar;
    }

    const currentAvatar = getRoleplayCurrentCharacter()?.avatar;
    if (currentAvatar) {
        return currentAvatar;
    }

    return (Array.isArray(characters) ? characters : []).find(character => character?.avatar)?.avatar || null;
}

function emitConversationWorkspaceStateChange() {
    window.dispatchEvent(new CustomEvent('sb:conversation-workspace-state-changed', {
        detail: {
            open: Boolean(conversationState.conversationWorkspaceOpen),
        },
    }));
}

export function openConversationWorkspaceForAvatar(avatar, { branchId = '', groupId = null, showToast = true, enable = false, savedOnly = false, expectedNavigationId = '' } = {}) {
    const resolved = resolveConversationOpenTarget(avatar, { groupId, savedOnly });
    if (!resolved.valid) return false;
    const character = resolved.character;
    const targetAvatar = resolved.avatar;
    const targetGroupId = resolved.groupId;
    if (expectedNavigationId && getActiveConversationBranch(targetAvatar, { branchId, groupId: targetGroupId, create: false })?.navigationId !== expectedNavigationId) return false;
    if (savedOnly && (!targetAvatar || (groupId && !targetGroupId) || !getSettings(targetAvatar, { groupId: targetGroupId }).enabled)) return false;
    if (branchId && targetAvatar && !getConversationBranches(targetAvatar, { groupId: targetGroupId }).some(branch => branch.id === String(branchId))) {
        return false;
    }
    closeConversationSettings();
    const threadChanged = conversationState.conversationSelectedAvatar !== targetAvatar || conversationState.conversationSelectedGroupId !== targetGroupId;
    conversationState.conversationWorkspaceOpen = true;
    conversationState.conversationSelectedAvatar = targetAvatar;
    conversationState.conversationSelectedGroupId = targetGroupId;
    conversationState.conversationUnavailableGroupId = null;
    if (threadChanged) {
        conversationState.conversationTimelineChannel = 'main';
        conversationState.conversationTimelineSearchQuery = '';
    }
    moveConversationTimelineWindowToLatest();
    ensureConversationStylesheet();

    if (!targetAvatar) {
        emitConversationWorkspaceStateChange();
        scheduleInterfaceRefresh({ syncControls: false });
        if (typeof power_user === 'undefined' || power_user?.auto_focus_chat_input !== false) {
            setTimeout(() => {
                if (typeof power_user === 'undefined' || power_user?.auto_focus_chat_input !== false) {
                    document.getElementById(CHROME_IDS.input)?.focus?.({ preventScroll: true });
                }
            }, 100);
        }
        // Opening without a character is valid on a fresh install; a missing requested character is not.
        return !avatar;
    }

    if (branchId) {
        setActiveConversationBranch(targetAvatar, String(branchId), { groupId: targetGroupId, persist: !savedOnly });
    }

    const settings = getSettings(targetAvatar, { groupId: targetGroupId });
    const wasEnabled = Boolean(settings.enabled);
    if (enable && !settings.enabled) {
        settings.enabled = true;
        saveSettings(targetAvatar, settings, { groupId: targetGroupId });
    }
    emitConversationWorkspaceStateChange();
    if (!savedOnly) requestConversationRuntimeStart();
    applySettingsToPanel(settings);
    scheduleInterfaceRefresh({ syncControls: true });
    if (showToast && enable && !wasEnabled) {
        toastr.info(`Conversation Mode activated for ${character.name || 'Character'}.`, '', SAFE_TOAST_OPTIONS);
    }
    if (!savedOnly && (typeof power_user === 'undefined' || power_user?.auto_focus_chat_input !== false)) setTimeout(() => {
        if (typeof power_user === 'undefined' || power_user?.auto_focus_chat_input !== false) {
            document.getElementById(CHROME_IDS.input)?.focus?.({ preventScroll: true });
        }
    }, 100);
    return true;
}

export function openConversationWorkspaceFromWelcome() {
    const avatar = getDefaultConversationAvatar();
    const selectedGroupId = conversationState.conversationSelectedGroupId || '';
    const groupId = selectedGroupId && avatar && isAvatarInConversationGroup(avatar, selectedGroupId) ? selectedGroupId : null;
    if (!openConversationWorkspaceForAvatar(avatar, { groupId, showToast: false })) {
        toastr.warning('Pick or import a character before opening Conversation Mode.');
        return false;
    }

    return true;
}

export function getRoleplayAvatarForWelcome() {
    return conversationState.conversationSelectedAvatar || getRoleplayCurrentCharacter()?.avatar || null;
}

export function disableConversationModeForCurrentCharacter({ focusRoleplay = true } = {}) {
    const avatar = getCurrentCharAvatar();
    const personaId = getConversationPersonaId();
    const groupId = getConversationGroupIdForAvatar(avatar);
    closeConversationSettings({ avatar, groupId, personaId });
    conversationState.conversationWorkspaceOpen = false;
    conversationState.conversationSelectedAvatar = null;
    conversationState.conversationSelectedGroupId = null;
    conversationState.conversationUnavailableGroupId = null;
    conversationState.conversationTimelineChannel = 'main';
    conversationState.conversationTimelineSearchQuery = '';
    emitConversationWorkspaceStateChange();
    scheduleInterfaceRefresh({ syncControls: false });
    if (focusRoleplay && (typeof power_user === 'undefined' || power_user?.auto_focus_chat_input !== false)) {
        document.getElementById('send_textarea')?.focus?.({ preventScroll: false });
    }
}

export function setConversationInterfaceActive(active) {
    document.body.classList.toggle('neconyan-conversation-active', Boolean(active));
    const chrome = active ? ensureConversationChrome() : { sheld: document.getElementById('sheld') };
    if (!(chrome?.sheld instanceof HTMLElement)) {
        return;
    }

    if (!active) {
        closeAllConversationMessageActionBars();
        chrome.sheld.removeAttribute('data-sb-conversation-mode');
        closeConversationSettings();
        closePalsRail();
        for (const id of [CHROME_IDS.header, CHROME_IDS.stage, CHROME_IDS.palsRail]) {
            const element = document.getElementById(id);
            if (element instanceof HTMLElement) {
                element.hidden = true;
            }
        }
        const timeline = document.getElementById(CHROME_IDS.timeline);
        if (timeline instanceof HTMLElement) {
            // Mobile Safari keeps hidden DOM expensive; rebuild the timeline lazily on next open.
            timeline.replaceChildren();
            timeline.removeAttribute('data-sb-conversation-fingerprint');
            conversationState.lastTimelineFingerprint = '';
            conversationState.lastRenderedAvatar = null;
            conversationState.lastRenderedThreadKey = '';
            conversationState.lastRenderedMessageCount = 0;
            conversationState.timelineBottomScrollPending = false;
        }
        return;
    }

    chrome.sheld.dataset.sbConversationMode = 'on';
    for (const id of [CHROME_IDS.header, CHROME_IDS.stage, CHROME_IDS.palsRail]) {
        const element = document.getElementById(id);
        if (element instanceof HTMLElement) {
            element.hidden = false;
        }
    }
    updateUserFooter();
}
