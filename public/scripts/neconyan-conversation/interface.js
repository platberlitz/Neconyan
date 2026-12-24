import { online_status } from '../../script.js';
import { getCurrentLocale, t, translate } from '../i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { foldSearchText } from '../util/fuzzy-search.js';
import { adoptLoadedImages, collectLoadedImages } from '../loaded-images.js';
import { imageInputIssueDetail, isImageInputIssue } from '../prompt-media-policy.js';
import { setConversationInterfaceActive } from './chrome.js';
import { CHROME_IDS, DEFAULT_BRANCH_ID, DEFAULT_SETTINGS, SETTINGS_FIELDS } from './constants.js';
import {
    getConversationBranches,
    getConversationGroupById,
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationThreadStore,
    getCurrentCharacter,
    getCurrentCharAvatar,
    getCurrentCharName,
    getIdleActionFromSettings,
    parsePositiveInt,
    saveGroupConversationSettings,
} from './context.js';
import { conversationRequestOrigin, submitConversationRewrite } from './generation.js';
import { getConversationDisplayLabel, getConversationParticipants, getEffectiveConversationStatus, renderConversationParticipantStack } from './media.js';
import {
    clearUnreadCount,
    getBadgeLabel,
    getUnreadCount,
    isConversationActiveThread,
    updateConversationNotificationIndicators,
} from './notifications.js';
import { getConversationRailItems } from './pals-rail.js';
import { getAvailabilityCopy, getConnectionProfiles } from './personas.js';
import { markConversationBranchRead } from './presentation.js';
import { readChimingPartnersFromList, readWeeklyScheduleFromEditor, updateUserFooter } from './pickers.js';
import { clamp, getConversationReplyMaxTokens, getCurrentActivityFromSchedule, getStoredSchedule } from './schedule.js';
import { getSettings, saveSettings } from './settings-store.js';
import { conversationState } from './state.js';
import { getConversationThread, isConversationPreviewValue } from './thread-store.js';
import { renderConversationTimeline, updateConversationNotificationSettingsVisibility } from './timeline-render.js';
import { getActiveTypingParticipants, getLastConversationPreview, isLastConversationPreviewValue, updateLastPreviewFromConversation } from './typing.js';
import { registerConversationRenderer, scheduleInterfaceRefresh, scheduleTimelineRender } from './render-scheduler.js';
import { hashConversationRenderFingerprint, setUserTextSlot } from './render-utils.js';

function buildBranchListFingerprint(characterStore, activeBranchId) {
    return Object.entries(characterStore?.branches || {})
        .map(([id, branch]) => [
            branch?.id || id,
            branch?.name || '',
            branch?.preview || '',
            isConversationPreviewValue(branch) ? '1' : '0',
            branch?.updatedAt || '',
            branch?.unread || 0,
            (branch?.id || id) === activeBranchId ? '1' : '0',
        ].join('\u001f'))
        .join('\u001e');
}

function buildPalsRailFingerprint(pals) {
    const personaId = getConversationPersonaId();
    const parts = [String(pals.length), personaId, conversationState.conversationSelectedAvatar || '', conversationState.conversationSelectedGroupId || ''];
    for (const { character, index, settings, groupId, group } of pals) {
        const avatar = character?.avatar || '';
        const unreadCount = getUnreadCount(avatar, { groupId, personaId });
        const characterStore = getConversationThreadStore(avatar, { create: false, groupId, personaId });
        const activeBranchId = characterStore?.activeBranchId || DEFAULT_BRANCH_ID;
        const participants = getConversationParticipants(avatar, settings, { groupId })
            .map((participant) => {
                const participantSettings = participant?.avatar === avatar ? settings : getSettings(participant?.avatar, { groupId });
                return `${participant?.avatar || ''}:${participant?.name || ''}:${getEffectiveConversationStatus(participant?.avatar, participantSettings)}`;
            })
            .join(',');
        const branches = buildBranchListFingerprint(characterStore, activeBranchId);
        const displayLabel = getConversationDisplayLabel(avatar, settings, { groupId });

        parts.push([
            avatar,
            index,
            character?.name || '',
            groupId || '',
            group?.name || '',
            settings?.enabled ? '1' : '0',
            settings?.availability || '',
            settings?.multi_char_names || '',
            displayLabel.text,
            displayLabel.source,
            getLastConversationPreview(avatar, { groupId, personaId }),
            isLastConversationPreviewValue(avatar, { groupId, personaId }) ? '1' : '0',
            unreadCount,
            isConversationActiveThread(avatar, groupId, { personaId }) ? '1' : '0',
            activeBranchId,
            participants,
            branches,
        ].join('\u001f'));
    }

    return hashConversationRenderFingerprint(parts.join('\u001e'));
}

function buildHeaderParticipantsFingerprint(participants, { groupId = '', status = 'online', interactive = false } = {}) {
    const participantParts = (Array.isArray(participants) ? participants : []).map(participant => [
        participant?.avatar || '',
        participant?.name || '',
        participant?.avatar ? getEffectiveConversationStatus(participant.avatar, getSettings(participant.avatar, { groupId })) : status,
    ].join('\u001f'));

    return hashConversationRenderFingerprint([
        groupId || '',
        status || '',
        interactive ? '1' : '0',
        participantParts.join('\u001e'),
    ].join('\u001f'));
}

function renderHeaderParticipantStack(container, participants, options = {}) {
    if (!(container instanceof HTMLElement)) {
        return;
    }

    const fingerprint = buildHeaderParticipantsFingerprint(participants, {
        groupId: options.groupId,
        status: options.status,
        interactive: typeof options.onAvatarClick === 'function' || Boolean(options.zoomable),
    });
    if (container.dataset.sbConversationFingerprint === fingerprint) {
        return;
    }

    container.dataset.sbConversationFingerprint = fingerprint;
    renderConversationParticipantStack(container, participants, options);
}

function hasValidConversationConnectionProfile(settings) {
    const profileName = String(settings?.connection_profile || '').trim();
    return Boolean(profileName && globalThis.SillyTavern?.getContext?.()?.ConnectionManagerRequestService
        && getConnectionProfiles().some(profile => profile?.id && profile.name === profileName));
}

function updateConversationConnectionNotice(settings, avatar) {
    const notice = document.querySelector(`#${CHROME_IDS.header} [data-sb-conversation-connection-notice]`);
    if (!(notice instanceof HTMLElement)) {
        return;
    }

    const disconnected = Boolean(avatar)
        && online_status === 'no_connection'
        && !hasValidConversationConnectionProfile(settings);
    notice.hidden = !disconnected;
    notice.dataset.connectionState = disconnected ? 'disconnected' : 'ready';
}

export function filterConversationPals() {
    const query = foldSearchText(document.getElementById('sb_conversation_pals_search')?.value).trim();
    const pals = document.querySelectorAll(`#${CHROME_IDS.palsList} .sb-conversation-pal`);
    let visible = 0;
    pals.forEach(pal => {
        const matches = foldSearchText(pal.querySelector('.sb-conversation-pal-name')?.textContent).includes(query);
        (pal.closest('.sb-conversation-pal-row') || pal).classList.toggle('sb-conversation-hidden', !matches);
        if (matches) visible++;
    });
    const empty = document.getElementById('sb_conversation_pals_filter_empty');
    if (empty) empty.hidden = !query || visible > 0;
    const invitation = document.querySelector(`#${CHROME_IDS.palsList} > .sb-conversation-empty`);
    if (invitation) invitation.hidden = Boolean(query);
}

export function renderPalsRail() {
    const list = document.getElementById(CHROME_IDS.palsList);
    if (!(list instanceof HTMLElement)) {
        return;
    }

    const pals = getConversationRailItems();
    const personaId = getConversationPersonaId();
    const fingerprint = buildPalsRailFingerprint(pals);
    if (fingerprint === conversationState.lastPalsRailFingerprint && list.dataset.sbConversationFingerprint === fingerprint) {
        return;
    }

    conversationState.lastPalsRailFingerprint = fingerprint;
    list.dataset.sbConversationFingerprint = fingerprint;
    // A new message changes each row's preview, so the rail redraws; its portraits keep their loaded pictures.
    const keptImages = collectLoadedImages(list);
    list.textContent = '';

    if (!pals.length) {
        const empty = document.createElement('div');
        empty.className = 'sb-conversation-empty';
        empty.innerHTML = '<img class="sb-conversation-empty-illustration" src="/img/neconyan/sleepy-chat.webp" alt="" width="536" height="436" aria-hidden="true" loading="lazy" decoding="async"><span>Choose Solo chat to invite a character.</span>';
        list.appendChild(empty);
        adoptLoadedImages(list, keptImages);
        filterConversationPals();
        updateConversationNotificationIndicators();
        return;
    }

    for (const { character, index, settings, groupId, group } of pals) {
        const unreadCount = getUnreadCount(character.avatar, { groupId, personaId });
        const row = document.createElement('div');
        row.className = 'sb-conversation-pal-row';
        row.dataset.groupId = groupId || '';

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sb-conversation-pal';
        button.dataset.characterIndex = String(index);
        button.dataset.avatar = character.avatar;
        button.dataset.groupId = groupId || '';
        button.dataset.unread = String(unreadCount > 0);
        button.setAttribute('aria-current', String(isConversationActiveThread(character.avatar, groupId, { personaId })));
        button.innerHTML = `
            <span class="sb-conversation-pal-avatar"></span>
            <span class="sb-conversation-pal-copy">
                <span class="sb-conversation-pal-name-row"><span class="sb-conversation-pal-name"></span><span class="sb-conversation-pal-kind"></span></span>
                <span class="sb-conversation-pal-preview"></span>
            </span>
            <span class="sb-conversation-pal-unread" aria-hidden="true"></span>
        `;

        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'sb-conversation-pal-delete fa-solid fa-trash-can';
        deleteButton.dataset.sbConversationAction = 'delete-dm';
        deleteButton.dataset.avatar = character.avatar;
        deleteButton.dataset.groupId = groupId || '';
        // Preserve names when the localiser revisits translated captions.
        const deleteName = character.name || translate('Character');
        const deleteGroupName = group?.name || translate('Group DM');
        const deleteTitle = groupId
            ? t`Delete group DM '${deleteGroupName}'`
            : t`Delete solo DM history with ${deleteName}`;
        deleteButton.title = deleteTitle;
        deleteButton.setAttribute('aria-label', deleteTitle);
        deleteButton.setAttribute('data-i18n-ignore', '');

        const avatarStack = button.querySelector('.sb-conversation-pal-avatar');
        const name = button.querySelector('.sb-conversation-pal-name');
        const kind = button.querySelector('.sb-conversation-pal-kind');
        const preview = button.querySelector('.sb-conversation-pal-preview');
        const unreadBadge = button.querySelector('.sb-conversation-pal-unread');

        renderConversationParticipantStack(avatarStack, getConversationParticipants(character.avatar, settings, { groupId }), {
            status: getEffectiveConversationStatus(character.avatar, settings),
            max: 3,
        });
        // A name or preview a person wrote is marked so the localiser leaves it as written; the built-in fallbacks are not, so they translate.
        if (name instanceof HTMLElement) {
            const displayLabel = groupId ? getConversationDisplayLabel(character.avatar, settings, { groupId }) : null;
            name.textContent = displayLabel ? displayLabel.text : character.name || 'Character';
            setUserTextSlot(name, displayLabel ? displayLabel.isValue : Boolean(character.name));
        }
        if (kind instanceof HTMLElement) {
            kind.textContent = groupId ? (group?.name || 'Group DM') : 'Solo';
            setUserTextSlot(kind, Boolean(groupId && group?.name));
        }
        if (preview instanceof HTMLElement) {
            preview.textContent = getLastConversationPreview(character.avatar, { groupId, personaId });
            setUserTextSlot(preview, isLastConversationPreviewValue(character.avatar, { groupId, personaId }));
        }
        if (unreadBadge instanceof HTMLElement) {
            unreadBadge.textContent = getBadgeLabel(unreadCount);
            unreadBadge.hidden = unreadCount <= 0;
        }

        const characterStore = getConversationThreadStore(character.avatar, { create: false, groupId, personaId });
        const activeBranchId = characterStore?.activeBranchId || DEFAULT_BRANCH_ID;
        const branchList = document.createElement('div');
        branchList.className = 'sb-conversation-branch-list';
        for (const branch of getConversationBranches(character.avatar, { groupId })) {
            // The default branch is called 'Main' by the app, so that name translates (in the row and in the captions); any other stored name shows as stored.
            const appNamedMain = branch.id === DEFAULT_BRANCH_ID && branch.name === 'Main';
            const captionName = appNamedMain ? translate('Main') : (branch.name || 'conversation');
            const branchRow = document.createElement('div');
            branchRow.className = 'sb-conversation-branch-row';
            branchRow.dataset.active = String(branch.id === activeBranchId);
            branchRow.dataset.unread = String(branch.unread > 0);

            const branchButton = document.createElement('button');
            branchButton.type = 'button';
            branchButton.className = 'sb-conversation-branch-button';
            branchButton.dataset.sbConversationAction = 'select-branch';
            branchButton.dataset.avatar = character.avatar;
            branchButton.dataset.groupId = groupId || '';
            branchButton.dataset.branchId = branch.id;
            branchButton.dataset.unread = String(branch.unread > 0);
            branchButton.innerHTML = '<span class="sb-conversation-branch-name"></span><span class="sb-conversation-branch-preview"></span><span class="sb-conversation-branch-unread" aria-hidden="true"></span>';
            const branchName = branchButton.querySelector('.sb-conversation-branch-name');
            const branchPreview = branchButton.querySelector('.sb-conversation-branch-preview');
            const branchUnread = branchButton.querySelector('.sb-conversation-branch-unread');
            if (branchName instanceof HTMLElement) {
                branchName.textContent = appNamedMain ? translate('Main') : (branch.name || translate('Conversation'));
                setUserTextSlot(branchName, Boolean(branch.name) && !appNamedMain);
            }
            if (branchPreview instanceof HTMLElement) {
                const isValue = isConversationPreviewValue(branch);
                branchPreview.textContent = isValue ? branch.preview : translate(branch.preview || 'Conversation ready');
                setUserTextSlot(branchPreview, isValue);
            }
            if (branchUnread instanceof HTMLElement) {
                branchUnread.textContent = getBadgeLabel(branch.unread);
                branchUnread.hidden = branch.unread <= 0;
            }
            if (branch.unread > 0) {
                const unreadName = appNamedMain ? translate('Main') : (branch.name || t`Conversation`);
                branchButton.setAttribute('aria-label', formatLocaleSlots(translate('${0}, ${1} unread', 'scoped.conversation.branch_unread'), unreadName, branch.unread));
                // The label holds a name, so the localiser must not read it again; the texts inside are translated above.
                branchButton.setAttribute('data-i18n-ignore', '');
            }

            const renameBranch = document.createElement('button');
            renameBranch.type = 'button';
            renameBranch.className = 'sb-conversation-branch-action fa-solid fa-pen';
            renameBranch.dataset.sbConversationAction = 'rename-branch';
            renameBranch.dataset.avatar = character.avatar;
            renameBranch.dataset.groupId = groupId || '';
            renameBranch.dataset.branchId = branch.id;
            renameBranch.title = t`Rename ${captionName}`;
            renameBranch.setAttribute('aria-label', renameBranch.title);
            renameBranch.setAttribute('data-i18n-ignore', '');

            const deleteBranch = document.createElement('button');
            deleteBranch.type = 'button';
            deleteBranch.className = 'sb-conversation-branch-action fa-solid fa-trash-can';
            deleteBranch.dataset.sbConversationAction = 'delete-branch';
            deleteBranch.dataset.avatar = character.avatar;
            deleteBranch.dataset.groupId = groupId || '';
            deleteBranch.dataset.branchId = branch.id;
            deleteBranch.title = t`Delete ${captionName}`;
            deleteBranch.setAttribute('aria-label', deleteBranch.title);
            deleteBranch.setAttribute('data-i18n-ignore', '');

            branchRow.append(branchButton, renameBranch, deleteBranch);
            branchList.appendChild(branchRow);
        }

        const newBranch = document.createElement('button');
        newBranch.type = 'button';
        newBranch.className = 'sb-conversation-new-branch';
        newBranch.dataset.sbConversationAction = 'new-branch';
        newBranch.dataset.avatar = character.avatar;
        newBranch.dataset.groupId = groupId || '';
        newBranch.innerHTML = '<i class="fa-solid fa-plus" aria-hidden="true"></i><span>New branch</span>';
        branchList.appendChild(newBranch);

        row.append(button, deleteButton, branchList);
        list.appendChild(row);
    }
    adoptLoadedImages(list, keptImages);
    filterConversationPals();
    updateConversationNotificationIndicators();
}

export function updateConversationHeader(settings = getSettings()) {
    const character = getCurrentCharacter();
    const avatar = getCurrentCharAvatar();
    const personaId = getConversationPersonaId();
    const groupId = getConversationGroupIdForAvatar(avatar);
    const stage = document.getElementById(CHROME_IDS.stage);
    const name = document.querySelector(`#${CHROME_IDS.header} [data-sb-conversation-name]`);
    const status = document.querySelector(`#${CHROME_IDS.header} [data-sb-conversation-status]`);
    const participantsContainer = document.querySelector(`#${CHROME_IDS.header} [data-sb-conversation-participants]`);
    const addMemberButton = document.querySelector(`#${CHROME_IDS.header} [data-sb-conversation-action="open-add-member"]`);
    const statusCopy = getAvailabilityCopy(settings.availability);
    const schedule = avatar ? getStoredSchedule(avatar, { personaId }) : null;
    const current = schedule ? getCurrentActivityFromSchedule(schedule, avatar, new Date(), { personaId }) : null;
    const effectiveStatus = current ? current.status : settings.availability;
    updateConversationConnectionNotice(settings, character ? avatar : null);

    if (!avatar || !character) {
        const unavailableGroup = conversationState.conversationUnavailableGroupId
            ? getConversationGroupById(conversationState.conversationUnavailableGroupId)
            : null;
        if (stage instanceof HTMLElement) {
            stage.dataset.ambientStatus = 'offline';
        }
        if (addMemberButton instanceof HTMLButtonElement) {
            addMemberButton.hidden = true;
        }
        renderHeaderParticipantStack(participantsContainer, [], { status: 'offline' });
        const kicker = document.querySelector(`#${CHROME_IDS.header} .sb-conversation-header-kicker`);
        if (kicker) {
            kicker.textContent = 'Conversation';
            kicker.dataset.sbBranch = 'false';
            setUserTextSlot(kicker, false);
        }
        if (name instanceof HTMLElement) {
            name.textContent = unavailableGroup?.name || 'Conversation';
            setUserTextSlot(name, Boolean(unavailableGroup?.name));
        }
        if (status instanceof HTMLElement) {
            status.textContent = unavailableGroup
                ? 'No eligible Conversation members are available in this group yet.'
                : 'Pick or start a DM from the Pals rail.';
        }
        return;
    }

    if (stage instanceof HTMLElement) {
        stage.dataset.ambientStatus = String(effectiveStatus || settings.availability || 'online');
    }

    const participants = getConversationParticipants(avatar, settings, { groupId });
    const partnerCount = Math.max(0, participants.length - 1);
    if (addMemberButton instanceof HTMLButtonElement) {
        addMemberButton.hidden = !conversationState.conversationWorkspaceOpen;
        const selectedGroup = conversationState.conversationSelectedGroupId ? getConversationGroupById(conversationState.conversationSelectedGroupId) : null;
        const editMembers = selectedGroup?.is_conversation_group === true;
        const label = editMembers ? t`Edit group DM members` : (selectedGroup ? t`Add member to group Conversation` : t`Add member to this DM`);
        addMemberButton.title = label;
        addMemberButton.setAttribute('aria-label', label);
        const addLabel = addMemberButton.querySelector('[data-sb-member-label="add"]');
        const editLabel = addMemberButton.querySelector('[data-sb-member-label="edit"]');
        if (addLabel instanceof HTMLElement) addLabel.hidden = editMembers;
        if (editLabel instanceof HTMLElement) editLabel.hidden = !editMembers;
        const icon = addMemberButton.querySelector('i');
        if (icon instanceof HTMLElement) {
            icon.classList.toggle('fa-user-group', editMembers);
            icon.classList.toggle('fa-user-plus', !editMembers);
        }
    }
    renderHeaderParticipantStack(participantsContainer, participants, {
        status: effectiveStatus,
        groupId,
        zoomable: true,
    });
    if (name instanceof HTMLElement) {
        const branchLabel = getConversationDisplayLabel(avatar, settings);
        const identityName = groupId ? getConversationGroupById(groupId)?.name : character.name;
        const identityLabel = identityName || branchLabel.text;
        name.textContent = identityLabel;
        setUserTextSlot(name, Boolean(identityName) || branchLabel.isValue);
        const kicker = document.querySelector(`#${CHROME_IDS.header} .sb-conversation-header-kicker`);
        if (kicker) {
            const showsBranch = branchLabel.text !== identityLabel;
            kicker.textContent = showsBranch ? branchLabel.text : 'Conversation';
            kicker.dataset.sbBranch = String(showsBranch);
            setUserTextSlot(kicker, showsBranch && branchLabel.isValue);
        }
    }
    if (status instanceof HTMLElement) {
        const typingParticipants = getActiveTypingParticipants(avatar, { groupId, personaId });
        if (typingParticipants.length) {
            const typingNames = typingParticipants.map(participant => participant?.name || t`Character`);
            if (typingNames.length > 2) {
                status.textContent = 'Several people are typing...';
            } else if (typingNames.length > 1) {
                status.textContent = formatLocaleSlots(translate('${0} are writing...', 'scoped.conversation.names_writing'), typingNames.join(', '));
            } else {
                status.textContent = formatLocaleSlots(translate('${0} is writing...', 'scoped.conversation.name_writing'), typingNames[0]);
            }
        } else if (current) {
            const currentCopy = getAvailabilityCopy(current.status);
            // Only the app's own stand-in activity translates; a scheduled one is the person's or the character's text.
            const activity = current.source === 'default' ? translate('free time', 'scoped.conversation.free_time') : current.activity;
            const delayedNotice = ['dnd', 'offline'].includes(current.status) ? ` · ${translate('replies may be delayed', 'scoped.conversation.replies_delayed')}` : '';
            const partnerNotice = partnerCount ? ` · ${formatInterfaceCount('conversation_pals', partnerCount, { translate, getCurrentLocale })}` : '';
            status.textContent = `${translate(currentCopy.label)} · ${activity}${delayedNotice}${partnerNotice}`;
        } else {
            const partnerNotice = partnerCount ? ` ${formatInterfaceCount('conversation_pals_sentence', partnerCount, { translate, getCurrentLocale })}` : '';
            status.textContent = `${formatLocaleSlots(translate('Availability: ${0}', 'scoped.conversation.availability'), translate(statusCopy.label))}${partnerNotice}`;
        }
    }
}

export function syncConversationToolsVisibility() {
    const tools = document.getElementById(CHROME_IDS.tools);
    const toggleBtn = document.getElementById('sb_conversation_toggle_tools');
    if (tools instanceof HTMLElement) {
        const visible = localStorage.getItem('sb_conv_tools_visible') === 'true';
        if (visible) {
            tools.classList.add('visible');
            tools.style.setProperty('display', 'grid', 'important');
            if (toggleBtn) {
                toggleBtn.classList.add('active');
            }
        } else {
            tools.classList.remove('visible');
            tools.style.setProperty('display', 'none', 'important');
            if (toggleBtn) {
                toggleBtn.classList.remove('active');
            }
        }
    }
}

export function updateConversationChrome(settings = getSettings()) {
    updateConversationHeader(settings);
    renderPalsRail();
}

export function refreshConversationInterface({ syncControls = false } = {}) {
    const avatar = getCurrentCharAvatar();
    const personaId = getConversationPersonaId();
    const groupId = getConversationGroupIdForAvatar(avatar);
    const settings = getSettings(avatar, { groupId, personaId });
    const active = Boolean(conversationState.conversationWorkspaceOpen);

    setConversationInterfaceActive(active);

    if (syncControls && avatar) {
        applySettingsToPanel(settings);
    }

    if (active) {
        if (avatar) {
            const branchId = getConversationThreadStore(avatar, { create: false, groupId, personaId })?.activeBranchId || '';
            clearUnreadCount(avatar, { branchId, groupId, personaId });
            if (document.visibilityState === 'visible') void markConversationBranchRead(avatar, { branchId, groupId, personaId });
            updateLastPreviewFromConversation(avatar, { groupId, personaId });
        }
        renderConversationTimeline();
        updateConversationChrome(settings);
        updateUserFooter();
        syncConversationToolsVisibility();

        const input = document.getElementById(CHROME_IDS.input);
        const send = document.getElementById(CHROME_IDS.send);
        const unavailableGroup = conversationState.conversationUnavailableGroupId
            ? getConversationGroupById(conversationState.conversationUnavailableGroupId)
            : null;
        if (input instanceof HTMLTextAreaElement) {
            input.disabled = !avatar;
            input.placeholder = avatar
                ? translate('Type your message...')
                : unavailableGroup
                    ? translate('This group has no eligible Conversation members yet...')
                    : translate('Pick or start a DM from the Pals rail...');
        }
        if (send instanceof HTMLButtonElement) {
            // An accepted send is still in flight: keep the button disabled even
            // though a refresh would otherwise re-enable it.
            send.disabled = !avatar || conversationState.conversationUploadActive;
        }
    }

    updateProsePolisherButtonVisibility();
}

export function readSettingsFromPanel(avatar, { groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const settings = getSettings(avatar, { groupId, personaId });

    for (const field of SETTINGS_FIELDS) {
        const element = document.getElementById(field.id);
        if (!(element instanceof HTMLElement)) {
            continue;
        }

        if (field.prop === 'checked') {
            settings[field.key] = Boolean(element.checked);
        } else if (field.type === 'number') {
            const parsed = parsePositiveInt(element.value, field.fallback, field.min);
            settings[field.key] = typeof field.max === 'number' ? clamp(parsed, field.min, field.max) : parsed;
        } else {
            settings[field.key] = element.value ?? '';
        }
    }

    return settings;
}

export function saveCurrentPanelSettings(options = {}) {
    const avatar = options?.avatar || getCurrentCharAvatar();
    if (!avatar) {
        return;
    }

    const groupId = Object.prototype.hasOwnProperty.call(options, 'groupId') ? options.groupId || '' : getConversationGroupIdForAvatar(avatar);
    const personaId = options?.personaId || getConversationPersonaId();

    // Sync dynamic editor state into hidden backing inputs before reading
    const weeklyInput = document.getElementById('sb_conv_weekly_schedule');
    if (weeklyInput instanceof HTMLInputElement) {
        weeklyInput.value = readWeeklyScheduleFromEditor();
    }
    const chimingInput = document.getElementById('sb_conv_multi_char_names');
    // An owned group's list is a read-only summary: the stored multi_char_names stays as applySettingsToPanel wrote it.
    if (chimingInput instanceof HTMLInputElement && document.getElementById('sb_conv_chiming_partner_list')?.dataset.sbMemberSummary !== 'true') {
        chimingInput.value = readChimingPartnersFromList();
    }

    const settings = readSettingsFromPanel(avatar, { groupId, personaId });
    settings.idle_action = getIdleActionFromSettings(settings);
    settings.reply_max_tokens = getConversationReplyMaxTokens(settings);
    settings.auto_chat_names = settings.multi_char_names;
    if (groupId) {
        saveGroupConversationSettings(groupId, settings, { personaId });
    }
    saveSettings(avatar, settings, { groupId, personaId });
    if (personaId === getConversationPersonaId()) {
        scheduleInterfaceRefresh({ syncControls: false });
    }
    updateGroupMembersVisibility();
}

export function applySettingsToPanel(settings) {
    for (const field of SETTINGS_FIELDS) {
        const element = document.getElementById(field.id);
        if (!(element instanceof HTMLElement)) {
            continue;
        }

        if (field.prop === 'checked') {
            element.checked = Boolean(settings[field.key]);
        } else {
            element.value = settings[field.key] ?? '';
        }
    }
    updateGroupMembersVisibility();
    updateConversationNotificationSettingsVisibility();
}

export function updateGroupMembersVisibility() {
    const checkbox = document.getElementById('sb_conv_multi_char');
    const wrapper = document.getElementById('sb_conv_group_members_wrapper');
    if (checkbox instanceof HTMLInputElement && wrapper instanceof HTMLElement) {
        wrapper.hidden = !checkbox.checked;
    }
}

export function loadCurrentPanelSettings() {
    const avatar = getCurrentCharAvatar();
    const personaId = getConversationPersonaId();

    if (!avatar) {
        applySettingsToPanel(DEFAULT_SETTINGS);
        scheduleInterfaceRefresh({ syncControls: false });
        return;
    }

    const groupId = getConversationGroupIdForAvatar(avatar);
    const settings = getSettings(avatar, { groupId, personaId });
    applySettingsToPanel(settings);
    scheduleInterfaceRefresh({ syncControls: false });
}

export function updateProsePolisherButtonVisibility() {
    const button = document.getElementById('sb_prose_polisher_but');
    if (button instanceof HTMLElement) {
        button.classList.add('displayNone');
        button.hidden = true;
    }
}

export async function handleCharacterMessagePolish(messageId, buttonElement) {
    const avatar = getCurrentCharAvatar();
    if (!avatar) return;

    const personaId = getConversationPersonaId();
    const groupId = getConversationGroupIdForAvatar(avatar);
    const branchId = getConversationThreadStore(avatar, { create: false, groupId, personaId })?.activeBranchId || '';
    if (!branchId) {
        return;
    }
    // The thread and branch this polish is for, read now. A refusal that arrives after the person has moved on still belongs to it.
    const origin = conversationRequestOrigin({ avatar, groupId, personaId, branchId });
    const thread = getConversationThread(avatar, { branchId, create: false, groupId, personaId });
    const msg = thread.find(m => String(m.id) === String(messageId));
    if (!msg || !msg.mes) {
        return;
    }
    if (buttonElement instanceof HTMLElement) {
        buttonElement.classList.remove('fa-wand-magic-sparkles');
        buttonElement.classList.add('fa-spinner', 'fa-spin');
    }

    try {
        const charName = msg.name || getCurrentCharName();
        const systemPrompt = `You are an editor for ${charName}'s messages. Polish ${charName}'s reply in this instant messaging chatroom to make it more expressive, fitting for their personality, and natural. Correct any structural awkwardness while preserving the exact meaning, spelling quirks, and intent of the original text. Output only the polished reply without formatting prefixes or labels.`;
        const prompt = `Polish this message text:\n"${msg.mes}"`;
        const outcome = await submitConversationRewrite('polish', String(msg.id), {
            prompt,
            systemPrompt,
            responseLength: 300,
            trimNames: true,
            scope: { avatar, branchId, groupId, personaId, messages: [msg] },
        });
        if (!outcome) {
            globalThis.toastr?.info?.('The polished reply is still being written on the server. It appears here when it is saved.');
            return;
        }
        if (isConversationActiveThread(avatar, groupId, { branchId, personaId })) {
            scheduleTimelineRender();
        }
        globalThis.toastr?.success?.('Reply rewritten.');
    } catch (error) {
        console.error('Character prose polishing error:', error);
        // An image refusal gets the one actionable notice (showImageChoiceNotice in prompt-media-ui.js) instead of this toast.
        if (isImageInputIssue(error)) {
            globalThis.dispatchEvent(new CustomEvent('neconyan:image-input-refused', { detail: imageInputIssueDetail(error, origin) }));
            return;
        }
        const detail = String(error?.message || '').trim();
        globalThis.toastr?.error?.(detail.startsWith('Could not') ? detail : `Could not rewrite the reply. ${detail || 'Try again.'}`);
    } finally {
        if (buttonElement instanceof HTMLElement) {
            buttonElement.classList.remove('fa-spinner', 'fa-spin');
            buttonElement.classList.add('fa-wand-magic-sparkles');
        }
    }
}

registerConversationRenderer('palsRail', renderPalsRail);
registerConversationRenderer('interface', refreshConversationInterface);
