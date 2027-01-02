import { renderGenerationOutcome } from '../generation-outcome-ui.js';
import { getCharacterChatName } from '../character-names.js';
import { normalizeScenarioAvatar } from '../persona-appendix-avatar.js';
import {
    characters,
    default_user_avatar,
    getOneCharacter,
    getThumbnailUrlForViewport,
    messageFormatting,
    name1,
} from '../../script.js';
import { localizeMessage, t, translate } from '../i18n.js';
import { isLowMemoryModeActive, subscribeLowMemoryState } from '../low-memory-mode.js';
import { user_avatar } from '../personas.js';
import { updateMessageTokenCounts } from '../message-token-counts.js';
import { prefersReducedUiMotion, revealUi } from '../ui-motion.js';
import { mayStartReply } from '../startup-gate.js';
import { getCurrentUserHandle } from '../user.js';
import { conversationImageOrigin } from '../prompt-media-policy.js';
import { timestampToMoment } from '../utils.js';
import { world_info, world_names } from '../world-info.js';
import { listLorebookLinks } from '../lorebook-links.js';
import {
    CHROME_IDS,
    CONVERSATION_ATTACHMENT_ACCEPT,
    CONVERSATION_REACTION_LABELS,
    CONVERSATION_TIMELINE_CHANNELS,
    DEFAULT_AUTO_CHAT_COOLDOWN,
    SAFE_TOAST_OPTIONS,
    SELFIE_COMMAND_RE,
} from './constants.js';
import { getCharacterSearchText, isConversationGroupSpeakerEligible } from './partners-utils.js';
import { truncateConversationReplyPreview } from './preview-utils.js';
import {
    createConversationBranch,
    getActiveConversationBranch,
    getConversationGroupById,
    getConversationBranches,
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationThreadStore,
    getCurrentCharAvatar,
    getCurrentCharName,
    persistConversationStore,
} from './context.js';
import { captureConversationTextBinding, reportConversationGenerationError, requestConversationSelfie, submitConversationRewrite } from './generation.js';
import { createConversationSubmissionKey } from './message-identity-utils.js';
import { getCharacterForAvatar, getConversationParticipants, getEffectiveConversationStatus } from './media.js';
import { dressSleeper } from '../neconyan-sleeper-coats.js';
import { keepLoadedImages } from '../loaded-images.js';
import { createChatReaderChangeQueue } from '../chat-render-lifecycle/reader-change-queue.js';
import { getConversationMessageAvatar, getConversationMessageReceipt } from './pals-rail.js';
import { escapeRegExp, getCharacterMentionHandles, parseAvatarList } from './partners.js';
import { getConnectionProfiles } from './personas.js';
import { buildConversationPromptMessages, buildConversationSystemPrompt, fetchConversationLorebook, renderConversationAttachments } from './prompt.js';
import { getConversationMediaSettings, getSafeConversationMediaUrl, isConversationExternalMediaAllowed } from './media-url-policy.js';
import { stripForeignPortraitUrls, strictReplySanitizerOverrides } from './reply-sanitizer.js';
import { registerConversationRenderer, scheduleInterfaceRefresh, schedulePalsRailRender, scheduleTimelineRender } from './render-scheduler.js';
import { escapeHtmlAttribute, escapeHtmlText, getConversationMessageExtraFingerprint, hashConversationRenderFingerprint } from './render-utils.js';
import { getConversationReplyMaxTokens } from './schedule.js';
import { getSettings } from './settings-store.js';
import { assertConversationAccount, flushConversationStore } from './store-sync.js';
import {
    beginConversationGenerationOperation,
    conversationState,
    endConversationGenerationOperation,
    regenerationBusyKeys,
} from './state.js';
import { getConversationTimelineMessages } from './timeline-search.js';
import {
    buildConversationTimelineWindowIdentity,
    CONVERSATION_TIMELINE_NEAR_BOTTOM_PX,
    CONVERSATION_TIMELINE_SCROLL_QUIET_MS,
    CONVERSATION_TIMELINE_SCROLL_SETTLE_MAX_WAIT_MS,
    createConversationTimelineScrollMotion,
    moveConversationTimelineWindowToLatest as resetTimelineWindowToLatest,
    pageConversationTimelineWindow,
    selectConversationTimelineWindow,
} from './timeline-window.js';
import { narrateConversationMessage } from './tts.js';
import {
    addConversationReminder,
    buildConversationMessageReplyReference,
    getConversationAttachmentSummary,
    getConversationSeenAt,
    getConversationMessagePreviewText,
    getConversationThread,
    saveConversationThread,
} from './thread-store.js';
import { getActiveTypingParticipants, getPrimaryTypingParticipant, updateLastPreviewFromConversation, withTypingParticipant } from './typing.js';

export { escapeHtmlAttribute, escapeHtmlText } from './render-utils.js';
export { getConversationTimelineMessages } from './timeline-search.js';
export {
    appendConversationOocNote,
    handleConversationSlashAction,
    parseConversationReminderArgs,
    parseConversationSlashCommand,
    quickConversationSummarize,
} from './timeline-slash-commands.js';

function getConversationRenderBranchId(avatar, groupId, personaId) {
    const store = getConversationThreadStore(avatar, { create: false, groupId, personaId });
    return String(store?.activeBranchId || getActiveConversationBranch(avatar, { create: false, groupId, personaId })?.id || '');
}

function buildConversationRenderThreadKey(avatar, groupId, branchId, personaId) {
    return [personaId || '', avatar || '', groupId || '', branchId || ''].join('\u001f');
}

subscribeLowMemoryState(() => {
    if (
        conversationState.conversationWorkspaceOpen
        && typeof document !== 'undefined'
        && !document.querySelector?.('#sb_conversation_timeline .sb-conversation-message.is-editing')
    ) {
        scheduleTimelineRender();
    }
});

function buildTimelineFingerprint({ avatar, groupId, branchId, personaId, settings, allMessages, messages, windowDescriptor }) {
    const activeTyping = getActiveTypingParticipants(avatar, { branchId, groupId, personaId });
    const statusAvatars = new Set([avatar]);
    for (const participant of activeTyping) {
        if (participant?.avatar) {
            statusAvatars.add(participant.avatar);
        }
    }

    const messageParts = messages.map((message) => {
        const speakerAvatar = message?.role === 'partner' ? message.extra?.partner_avatar : avatar;
        if (speakerAvatar && message?.role !== 'user' && message?.role !== 'system') {
            statusAvatars.add(speakerAvatar);
        }

        return [
            message?.id || '',
            message?.role || '',
            message?.name || '',
            message?.send_date || '',
            message?.created_at || '',
            message?.mes || '',
            getConversationMessageExtraFingerprint(message),
        ].join('\u001f');
    });

    const typingPart = activeTyping
        .map(participant => JSON.stringify([participant?.avatar, participant?.name, participant?.token_count, participant?.reasoning_tokens, participant?.text]))
        .join(',');
    const statusPart = Array.from(statusAvatars)
        .filter(Boolean)
        .map(statusAvatar => `${statusAvatar}:${getEffectiveConversationStatus(statusAvatar, getSettings(statusAvatar, { groupId, personaId }))}`)
        .join(',');
    const settingsPart = [
        settings?.editable_messages ? '1' : '0',
        settings?.prose_polisher ? '1' : '0',
        settings?.streaming ? '1' : '0',
    ].join(':');
    const windowPart = [
        windowDescriptor?.identityKey || '',
        windowDescriptor?.followingLatest === false ? 'history' : 'latest',
        windowDescriptor?.startIndex ?? 0,
        windowDescriptor?.endIndex ?? messages.length,
        windowDescriptor?.windowSize ?? messages.length,
        windowDescriptor?.hasOlder ? '1' : '0',
        windowDescriptor?.hasNewer ? '1' : '0',
    ].join(':');

    const stableFingerprint = hashConversationRenderFingerprint([
        personaId || '',
        avatar || '',
        groupId || '',
        branchId || '',
        conversationState.conversationTimelineChannel || '',
        conversationState.conversationTimelineSearchQuery || '',
        allMessages.length,
        messages.length,
        windowPart,
        conversationState.generationActive ? '1' : '0',
        conversationState.imageGenerationActive ? '1' : '0',
        getConversationSeenAt(avatar, { groupId, personaId }),
        settingsPart,
        statusPart,
        messageParts.join('\u001e'),
    ].join('\u001d'));
    // Streamed text is painted in place by syncTimelineTransientNodes, so it
    // gets its own hash rather than forcing a full timeline rebuild.
    const typingFingerprint = hashConversationRenderFingerprint([stableFingerprint, typingPart].join('\u001d'));
    return { stableFingerprint, typingFingerprint };
}

function buildConversationMessageFingerprint(message, { avatar, groupId, personaId, settings }) {
    const speakerAvatar = message?.role === 'partner' ? message.extra?.partner_avatar : avatar;
    const speakerStatus = speakerAvatar && message?.role !== 'user' && message?.role !== 'system'
        ? getEffectiveConversationStatus(speakerAvatar, getSettings(speakerAvatar, { groupId, personaId }))
        : '';

    return hashConversationRenderFingerprint([
        message?.id || '',
        message?.role || '',
        message?.name || '',
        message?.send_date || '',
        message?.created_at || '',
        message?.mes || '',
        personaId || '',
        getConversationMessageExtraFingerprint(message),
        getConversationMessageReceipt(message, avatar, { groupId, personaId }),
        getConversationMessageAvatar(message, avatar),
        settings?.editable_messages ? '1' : '0',
        settings?.prose_polisher ? '1' : '0',
        speakerStatus,
    ].join('\u001f'));
}

function getConversationSelfieCommandRequests(message) {
    if (!message || ['user', 'system'].includes(message.role || '')) {
        return [];
    }

    const requests = [];
    const addRequest = (context) => {
        const text = String(context || '').trim();
        if (!requests.some(request => request.context === text)) {
            requests.push({ context: text });
        }
    };

    const storedRequests = message.extra?.conversation_commands?.selfieRequests;
    if (Array.isArray(storedRequests)) {
        storedRequests.forEach(addRequest);
    }

    const text = String(message.mes || '');
    SELFIE_COMMAND_RE.lastIndex = 0;
    let match;
    while ((match = SELFIE_COMMAND_RE.exec(text)) !== null) {
        addRequest(match[1]);
    }
    SELFIE_COMMAND_RE.lastIndex = 0;

    return requests;
}

function createConversationSelfieCommandActions(message) {
    const requests = getConversationSelfieCommandRequests(message);
    if (!requests.length) {
        return null;
    }

    const actions = document.createElement('div');
    actions.className = 'sb-conversation-selfie-actions';
    requests.forEach((request, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sb-conversation-selfie-action';
        button.dataset.sbConversationAction = 'generate-selfie-command';
        button.dataset.messageId = message.id;
        button.dataset.selfieIndex = String(index);
        button.title = request.context ? t`Generate selfie: ${request.context}` : t`Generate selfie with Quick Image Gen`;
        button.setAttribute('aria-label', button.title);
        button.innerHTML = `<i class="fa-solid fa-camera" aria-hidden="true"></i><span>${escapeHtmlText(t`Generate selfie`)}</span>`;
        actions.appendChild(button);
    });

    return actions;
}

function getConversationReplyReferencePreview(reference) {
    if (!reference || typeof reference !== 'object' || !String(reference.messageId || '').trim()) {
        return '';
    }

    return truncateConversationReplyPreview(reference.text || reference.attachmentSummary);
}

function createConversationReplyReferenceElement(reference, className) {
    const previewText = getConversationReplyReferencePreview(reference);
    if (!previewText) {
        return null;
    }

    const wrapper = document.createElement('div');
    wrapper.className = className;

    const name = document.createElement('span');
    name.className = 'sb-conversation-reply-name';
    name.textContent = reference?.name || t`Speaker`;

    const text = document.createElement('span');
    text.className = 'sb-conversation-reply-text';
    text.textContent = previewText;

    wrapper.append(name, text);
    return wrapper;
}

export function getActiveConversationReplyTarget(avatar = getCurrentCharAvatar(), { branchId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const target = conversationState.conversationReplyTarget;
    const threadStore = getConversationThreadStore(avatar, { create: false, groupId, personaId });
    const resolvedBranchId = branchId || threadStore?.activeBranchId || '';
    if (!target) {
        return null;
    }
    if (
        target.avatar !== avatar
        || String(target.groupId || '') !== String(groupId || '')
        || String(target.personaId || '') !== String(personaId || '')
        || String(target.branchId || '') !== String(resolvedBranchId)
    ) {
        conversationState.conversationReplyTarget = null;
        return null;
    }

    return target;
}

export function renderConversationComposerReplyPreview() {
    const preview = document.getElementById(CHROME_IDS.replyPreview);
    if (!(preview instanceof HTMLElement)) {
        return;
    }

    const target = getActiveConversationReplyTarget();
    preview.textContent = '';
    if (!target) {
        preview.hidden = true;
        return;
    }

    const reference = createConversationReplyReferenceElement(target, 'sb-conversation-composer-reply-card');
    if (!reference) {
        preview.hidden = true;
        return;
    }

    const label = document.createElement('span');
    label.className = 'sb-conversation-reply-label';
    label.textContent = 'Replying to';

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'sb-conversation-reply-cancel fa-solid fa-xmark';
    cancel.dataset.sbConversationAction = 'clear-reply-target';
    cancel.title = 'Cancel reply';
    cancel.setAttribute('aria-label', 'Cancel reply');

    reference.prepend(label);
    preview.append(reference, cancel);
    preview.hidden = false;
}

export function clearConversationReplyTarget() {
    conversationState.conversationReplyTarget = null;
    renderConversationComposerReplyPreview();
}

/** The sender name to show. A saved name shows as saved, except on the app's own status notice. */
function getConversationMessageShownName(message) {
    if (message.extra?.conversation_mode_notice) return translate('Status', 'scoped.conversation.notice_status');
    return message.name || (message.role === 'user' ? name1 || translate('You', 'scoped.conversation.you') : getCurrentCharName());
}

function createConversationMessageElement(message, { avatar, groupId, settings, index, fingerprint }) {
    const item = document.createElement('article');
    item.className = 'sb-conversation-message';
    item.dataset.role = message.role || 'character';
    item.dataset.messageId = message.id;
    item.dataset.pinned = String(Boolean(message.extra?.conversation_pinned));
    item.dataset.sbConversationMessageFingerprint = fingerprint;

    const avatarWrap = document.createElement('div');
    avatarWrap.className = 'sb-conversation-message-avatar';
    const messageAvatar = message.role === 'user'
        ? normalizeScenarioAvatar(message.extra?.scenario_avatar) || user_avatar
        : message.role === 'partner' || message.role === 'system'
            ? message.extra?.partner_avatar || avatar
            : avatar;
    if (messageAvatar) {
        avatarWrap.dataset.sbConversationAction = 'zoom-avatar';
        avatarWrap.dataset.avatarFile = messageAvatar;
        avatarWrap.dataset.avatarType = message.role === 'user' ? 'persona' : 'avatar';
        avatarWrap.tabIndex = 0;
        avatarWrap.role = 'button';
        avatarWrap.setAttribute('aria-label', t`Show full picture for ${getConversationMessageShownName(message)}`);
    }
    const image = document.createElement('img');
    image.alt = '';
    image.decoding = 'async';
    image.loading = index > 8 ? 'lazy' : 'eager';
    image.src = getConversationMessageAvatar(message, avatar);
    avatarWrap.appendChild(image);

    if (messageAvatar && message.role !== 'user' && message.role !== 'system') {
        const statusDot = document.createElement('span');
        statusDot.className = 'sb-conversation-status-dot';
        statusDot.dataset.status = getEffectiveConversationStatus(messageAvatar, getSettings(messageAvatar, { groupId }));
        statusDot.setAttribute('aria-hidden', 'true');
        avatarWrap.appendChild(statusDot);
    }

    const bubble = document.createElement('div');
    bubble.className = 'sb-conversation-message-bubble';
    if (message.role !== 'system') {
        const sleeper = document.createElement('img');
        sleeper.className = 'neconyan-message-sleeper';
        dressSleeper(sleeper, message.role === 'user');
        sleeper.width = 384;
        sleeper.height = 308;
        sleeper.alt = '';
        sleeper.draggable = false;
        sleeper.setAttribute('role', 'button');
        sleeper.tabIndex = 0;
        sleeper.title = t`Pet sleeping cat`;
        sleeper.setAttribute('aria-label', sleeper.title);
        bubble.appendChild(sleeper);
    }

    const meta = document.createElement('div');
    meta.className = 'sb-conversation-message-meta';
    const name = document.createElement('span');
    name.className = 'sb-conversation-message-name';
    name.textContent = getConversationMessageShownName(message);
    const time = document.createElement('time');
    time.className = 'sb-conversation-message-time';
    const sentAt = timestampToMoment(message.send_date);
    time.textContent = sentAt.isValid() ? sentAt.format('LT') : String(message.send_date || '');
    if (sentAt.isValid()) {
        time.dateTime = sentAt.toISOString();
        time.title = sentAt.format('LLLL');
    }
    meta.append(name, time);
    if (message.role === 'character' || message.role === 'partner') updateMessageTokenCounts(meta, message.extra);

    const receiptText = getConversationMessageReceipt(message, avatar, { groupId });
    if (receiptText) {
        const receipt = document.createElement('span');
        receipt.className = 'sb-conversation-message-receipt';
        receipt.textContent = receiptText;
        meta.appendChild(receipt);
    }

    const actionBar = document.createElement('span');
    actionBar.className = 'sb-conversation-message-actions';
    const actionBarId = `sb_conversation_message_actions_${String(message.id || index).replace(/[^a-zA-Z0-9_-]/g, '_')}_${index}`;
    actionBar.id = actionBarId;
    actionBar.hidden = true;

    const moreActions = document.createElement('button');
    moreActions.type = 'button';
    moreActions.className = 'sb-conversation-more-actions';
    moreActions.innerHTML = `<i class="fa-solid fa-ellipsis" aria-hidden="true"></i><span>${escapeHtmlText(t`More actions`)}</span>`;
    moreActions.dataset.sbConversationAction = 'toggle-message-actions';
    moreActions.dataset.messageId = message.id;
    moreActions.title = t`More actions`;
    moreActions.setAttribute('aria-label', moreActions.title);
    moreActions.setAttribute('aria-expanded', 'false');
    moreActions.setAttribute('aria-controls', actionBarId);
    if (settings.editable_messages) {
        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'sb-conversation-message-action sb-conversation-message-edit fa-solid fa-pencil';
        editButton.title = t`Edit Conversation message`;
        editButton.setAttribute('aria-label', editButton.title);
        editButton.dataset.sbConversationAction = 'edit-message';
        editButton.dataset.messageId = message.id;
        editButton.innerHTML = `<span class="sb-conversation-action-label">${escapeHtmlText(t`Edit`)}</span>`;
        actionBar.appendChild(editButton);
    }

    if (settings.prose_polisher && message.role !== 'user') {
        const polishButton = document.createElement('button');
        polishButton.type = 'button';
        polishButton.className = 'sb-conversation-message-action sb-conversation-message-polish fa-solid fa-wand-magic-sparkles';
        polishButton.title = t`Rewrite reply with AI`;
        polishButton.setAttribute('aria-label', polishButton.title);
        polishButton.dataset.sbConversationAction = 'polish-character-message';
        polishButton.dataset.messageId = message.id;
        polishButton.innerHTML = `<span class="sb-conversation-action-label">${escapeHtmlText(polishButton.title)}</span>`;
        actionBar.appendChild(polishButton);
    }

    const messageActions = [
        { action: 'reply-message', icon: 'fa-reply', label: t`Reply` },
        { action: 'copy-message', icon: 'fa-copy', label: t`Copy message` },
        { action: 'toggle-message-pin', icon: 'fa-thumbtack', label: message.extra?.conversation_pinned ? t`Unpin message` : t`Pin message` },
        { action: 'branch-from-message', icon: 'fa-code-branch', label: t`Branch from here` },
    ];
    if (!['user', 'system'].includes(message.role || '')) {
        messageActions.push({ action: 'speak-message', icon: 'fa-volume-high', label: t`Speak` });
        messageActions.push({ action: 'regenerate-message', icon: 'fa-rotate-right', label: t`Regenerate message` });
    }
    messageActions.push({ action: 'delete-message', icon: 'fa-trash-can', label: t`Delete message` });
    for (const messageAction of messageActions) {
        const actionButton = document.createElement('button');
        actionButton.type = 'button';
        actionButton.className = `sb-conversation-message-action fa-solid ${messageAction.icon}`;
        actionButton.title = messageAction.label;
        actionButton.setAttribute('aria-label', messageAction.label);
        actionButton.dataset.sbConversationAction = messageAction.action;
        actionButton.dataset.messageId = message.id;
        actionButton.innerHTML = `<span class="sb-conversation-action-label">${escapeHtmlText(messageAction.label)}</span>`;
        actionBar.appendChild(actionButton);
    }
    for (const reaction of Object.keys(CONVERSATION_REACTION_LABELS)) {
        const reactionButton = document.createElement('button');
        reactionButton.type = 'button';
        reactionButton.className = 'sb-conversation-reaction-button';
        reactionButton.textContent = normalizeConversationReactionLabel(reaction);
        reactionButton.dataset.sbConversationAction = 'react-message';
        reactionButton.dataset.messageId = message.id;
        reactionButton.dataset.reaction = reaction;
        actionBar.appendChild(reactionButton);
    }


    const text = document.createElement('div');
    text.className = 'sb-conversation-message-text';
    if (message.mes) {
        // The delay notice is the app's own sentence: saved and sent to the model in English, shown translated.
        const shownText = message.extra?.conversation_mode_notice ? localizeMessage(message.mes) : message.mes;
        text.innerHTML = messageFormatting(shownText, message.name, false, message.role === 'user', -1, strictReplySanitizerOverrides(), false);
        stripForeignPortraitUrls(text);
        highlightConversationMentions(text, avatar);
    }

    const replyReference = createConversationReplyReferenceElement(
        message.extra?.conversation_reply_to,
        'sb-conversation-message-reply-preview',
    );

    const imageUrl = getSafeConversationMediaUrl(message.extra?.image_url, {
        allowExternal: isConversationExternalMediaAllowed(
            getConversationMediaSettings(),
            groupId || avatar,
        ),
        kind: 'image',
    });
    if (imageUrl) {
        const figure = document.createElement('figure');
        figure.className = 'sb-conversation-image-preview';
        const img = document.createElement('img');
        img.src = imageUrl;
        img.alt = message.extra?.image_prompt || t`Generated image`;
        img.loading = 'lazy';
        figure.appendChild(img);
        text.appendChild(figure);
    }

    renderConversationAttachments(text, message);

    const selfieActions = createConversationSelfieCommandActions(message);
    if (selfieActions) {
        text.appendChild(selfieActions);
    }

    const activeReactions = Object.entries(message.extra?.conversation_reactions || {})
        .filter(([, count]) => Number(count) > 0);
    if (activeReactions.length) {
        const reactions = document.createElement('div');
        reactions.className = 'sb-conversation-message-reactions';
        for (const [reaction, count] of activeReactions) {
            const chip = document.createElement('span');
            chip.className = 'sb-conversation-message-reaction-chip';
            chip.textContent = `${normalizeConversationReactionLabel(reaction)} ${count}`;
            reactions.appendChild(chip);
        }
        text.appendChild(reactions);
    }

    // The three dots ride on the name row so they line up with the sender name.
    meta.appendChild(moreActions);
    if (replyReference) {
        bubble.append(meta, replyReference, text, actionBar);
    } else {
        bubble.append(meta, text, actionBar);
    }
    item.append(avatarWrap, bubble);
    renderGenerationOutcome(item, message);
    return item;
}

function removeTimelineTransientNodes(timeline) {
    timeline.querySelectorAll('.sb-conversation-thread-empty').forEach(node => node.remove());
}

/** Keep live bubbles attached while text and counts change, including their animated dots. */
function syncTimelineTransientNodes(timeline, participants, { avatar, groupId, branchId, personaId, settings, followingLatest }) {
    const existing = new Map(Array.from(timeline.querySelectorAll('.sb-conversation-typing-indicator, .sb-conversation-image-pending'))
        .map(node => [node.dataset.sbTransientKey, node]));
    const rows = [];
    const several = participants.length > 2 && !participants.some(participant => participant.token_count !== undefined);
    if (followingLatest) {
        if (several) {
            rows.push({ key: 'several', avatar: participants[0]?.avatar, name: t`Several people`, role: 'partner', several: true });
        } else {
            participants.forEach(participant => {
                const typingAvatar = participant?.avatar || avatar;
                rows.push({ key: `typing:${typingAvatar}`, avatar: typingAvatar,
                    name: participant?.name || getCurrentCharName(), role: typingAvatar !== avatar ? 'partner' : 'character', participant });
            });
        }
        if (conversationState.imageGenerationActive) {
            const participant = getPrimaryTypingParticipant(avatar, { branchId, groupId, personaId });
            const imageAvatar = participant?.avatar || avatar;
            rows.push({ key: 'image', avatar: imageAvatar, name: t`Image generation`,
                role: participant && imageAvatar !== avatar ? 'partner' : 'character', image: true });
        }
    }
    for (const [key, node] of existing) {
        if (!rows.some(row => row.key === key)) node.remove();
    }
    let previous = Array.from(timeline.children).filter(node => !node.classList.contains('sb-conversation-typing-indicator')
        && !node.classList.contains('sb-conversation-image-pending')).at(-1) || null;
    for (const row of rows) {
        let item = existing.get(row.key);
        if (!item) {
            item = document.createElement('div');
            item.className = `sb-conversation-message ${row.image ? 'sb-conversation-image-pending' : 'sb-conversation-typing-indicator'}`;
            item.dataset.sbTransientKey = row.key;
            item.innerHTML = `<div class="sb-conversation-message-avatar"><img alt="" decoding="async"></div>
                <div class="sb-conversation-message-bubble"><div class="sb-conversation-message-meta"><span class="sb-conversation-message-name"></span>${row.image
        ? `<button type="button" class="sb-conversation-stop-image" data-sb-conversation-action="stop-image-generation">${escapeHtmlText(t`Stop`)}</button>` : ''}</div>
                <div class="sb-conversation-message-text sb-conversation-typing-dots"><span></span><span></span><span></span></div></div>`;
            if (row.several) {
                const text = item.querySelector('.sb-conversation-message-text');
                text.className = 'sb-conversation-message-text';
                text.style.cssText = 'font-style: italic; opacity: 0.8; display: flex; align-items: center; gap: 8px;';
                text.innerHTML = `<span>${escapeHtmlText(t`Several people are typing`)}</span><span class="sb-conversation-typing-dots"><span></span><span></span><span></span></span>`;
            }
        }
        if (item.dataset.role !== row.role) item.dataset.role = row.role;
        const image = item.querySelector('img');
        const src = getThumbnailUrlForViewport('avatar', row.avatar) || default_user_avatar;
        if (image.getAttribute('src') !== src) image.setAttribute('src', src);
        const name = item.querySelector('.sb-conversation-message-name');
        if (name.textContent !== row.name) name.textContent = row.name;
        if (row.participant) {
            const meta = item.querySelector('.sb-conversation-message-meta');
            if (row.participant.token_count !== undefined) updateMessageTokenCounts(meta, row.participant, { pending: true });
            else meta.querySelector('.nn-message-token-counts')?.remove();
            const text = item.querySelector('.sb-conversation-message-text');
            const live = Boolean(settings.streaming && row.participant.text);
            if (live) {
                if (!text.classList.contains('sb-conversation-live-text')) text.className = 'sb-conversation-message-text sb-conversation-live-text';
                if (text.textContent !== row.participant.text) text.textContent = row.participant.text;
            } else if (!text.classList.contains('sb-conversation-typing-dots')) {
                text.className = 'sb-conversation-message-text sb-conversation-typing-dots';
                text.innerHTML = '<span></span><span></span><span></span>';
            }
        }
        placeTimelineChildAfter(timeline, item, previous);
        previous = item;
    }
}

function requestConversationFrame(callback) {
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(callback);
        return;
    }

    setTimeout(callback, 0);
}

let timelineBottomScrollToken = 0;
let pendingTimelinePagingAnchor = null;

export function cancelConversationTimelineBottomScroll() {
    timelineBottomScrollToken++;
    conversationState.timelineBottomScrollPending = false;
}

function clearTimelineAnchorPadding(timeline) {
    if (timeline?.style) {
        timeline.style.paddingTop = '';
        timeline.style.paddingBottom = '';
    }
}

function scrollConversationTimelineToBottom(timeline) {
    clearTimelineAnchorPadding(timeline);
    setTimelineScrollTop(timeline, Math.max(0, timeline.scrollHeight - timeline.clientHeight));
}

function setTimelineScrollTop(timeline, scrollTop) {
    if (Math.abs((Number(timeline.scrollTop) || 0) - scrollTop) < 0.5) {
        return;
    }
    timeline.scrollTop = scrollTop;
    timelineScrollMotion.noteProgrammaticScroll(timeline.scrollTop);
}

const timelineScrollMotion = createConversationTimelineScrollMotion();

// iOS drops scrollTop writes made while a finger is dragging or momentum is still
// running, so a reader-anchor correction written mid-gesture silently fails and the
// words the reader is on stay shifted. Hold those corrections until the touch scroll
// stops, then write them (retrying a dropped write), the same way the Roleplay chat
// reader-change-queue does. Bottom-follow and paging keep their own deliberate writes.
let timelineReaderScrollElement = null;

function runWhenTimelineTouchScrollStops(callback) {
    const startedAt = Date.now();
    const attempt = () => {
        if (!timelineScrollMotion.isTouchScrollInMotion() || Date.now() - startedAt >= CONVERSATION_TIMELINE_SCROLL_SETTLE_MAX_WAIT_MS) {
            callback();
            return;
        }
        setTimeout(attempt, CONVERSATION_TIMELINE_SCROLL_QUIET_MS);
    };
    setTimeout(attempt, CONVERSATION_TIMELINE_SCROLL_QUIET_MS);
}

function noteTimelineReaderShiftApplied() {
    if (timelineReaderScrollElement) {
        timelineScrollMotion.noteProgrammaticScroll(timelineReaderScrollElement.scrollTop);
    }
}

const timelineReaderChangeQueue = createChatReaderChangeQueue({
    isTouchScrollInMotion: () => timelineScrollMotion.isTouchScrollInMotion(),
    runWhenTouchScrollStops: runWhenTimelineTouchScrollStops,
    getScrollElement: () => timelineReaderScrollElement,
    getGeneration: () => conversationState.lastRenderedThreadKey || '',
    onShiftApplied: noteTimelineReaderShiftApplied,
});

function shiftTimelineReaderPlace(delta) {
    if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) {
        return;
    }
    const applyNow = !timelineScrollMotion.isTouchScrollInMotion();
    timelineReaderChangeQueue.shift(delta);
    if (applyNow) {
        noteTimelineReaderShiftApplied();
    }
}

let timelineWindowTouchListenersBound = false;
const trackedTimelineTouchTargets = new Map();

function clearTrackedTimelineTouchTargets() {
    for (const [target, onEnd] of trackedTimelineTouchTargets) {
        target.removeEventListener('touchend', onEnd);
        target.removeEventListener('touchcancel', onEnd);
    }
    trackedTimelineTouchTargets.clear();
}

function releaseTimelineTouch(event) {
    if (event?.touches?.length > 0) return;
    clearTrackedTimelineTouchTargets();
    if (!timelineScrollMotion.isTouchActive()) return;
    timelineScrollMotion.noteInput(event?.type || 'touchend', { touches: 0 });
}

function trackTimelineTouchTarget(target, timeline) {
    if (typeof target?.addEventListener !== 'function' || target === timeline || target === window) return;
    if (trackedTimelineTouchTargets.has(target)) return;
    const onEnd = event => releaseTimelineTouch(event);
    trackedTimelineTouchTargets.set(target, onEnd);
    // If a touched transient node (such as a typing row) is removed before
    // touchend, the browser dispatches touchend only to that detached target.
    target.addEventListener('touchend', onEnd, { passive: true });
    target.addEventListener('touchcancel', onEnd, { passive: true });
}

function bindConversationTimelineScrollTracking(timeline) {
    if (!timeline?.dataset || timeline.dataset.sbConversationScrollBound) {
        return;
    }
    timeline.dataset.sbConversationScrollBound = 'true';
    for (const event of ['touchstart', 'wheel', 'pointerdown', 'keydown']) {
        timeline.addEventListener?.(event, cancelConversationTimelineBottomScroll, { passive: true });
    }
    const noteInput = event => {
        const touches = event.touches?.length || 0;
        timelineScrollMotion.noteInput(event.type, { touches, pointerType: event.pointerType });
        if (event.type === 'touchstart') {
            trackTimelineTouchTarget(event.target, timeline);
        } else if ((event.type === 'touchend' || event.type === 'touchcancel') && touches === 0) {
            clearTrackedTimelineTouchTargets();
        }
    };
    for (const event of ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'wheel', 'pointerdown', 'keydown']) {
        timeline.addEventListener?.(event, noteInput, { passive: true, capture: true });
    }
    if (!timelineWindowTouchListenersBound && typeof window !== 'undefined') {
        timelineWindowTouchListenersBound = true;
        window.addEventListener('touchend', releaseTimelineTouch, { passive: true, capture: true });
        window.addEventListener('touchcancel', releaseTimelineTouch, { passive: true, capture: true });
        const resetTouchOnHide = () => {
            clearTrackedTimelineTouchTargets();
            timelineScrollMotion.clearTouch();
        };
        document?.addEventListener?.('visibilitychange', () => {
            if (document.hidden) resetTouchOnHide();
        });
        window.addEventListener('pagehide', resetTouchOnHide);
    }
    timeline.addEventListener?.('scroll', () => timelineScrollMotion.noteScroll(readTimelineScrollPosition(timeline)), { passive: true });
}

function readTimelineScrollPosition(timeline) {
    return { scrollTop: timeline.scrollTop, scrollHeight: timeline.scrollHeight, clientHeight: timeline.clientHeight };
}

function getTimelineDistanceFromBottom(timeline) {
    return timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
}

/**
 * Pins the timeline to its newest message. Pins wait while the reader is
 * scrolling (finger down or momentum), then resume only if they are still
 * near the bottom and have not scrolled up; `force` is for explicit requests
 * such as opening a thread or choosing Latest.
 */
function anchorConversationTimelineToBottom(timeline, renderThreadKey, { force = false } = {}) {
    bindConversationTimelineScrollTracking(timeline);

    const token = ++timelineBottomScrollToken;
    const startedAt = Date.now();
    let settleQueued = false;
    const canFollow = () => token === timelineBottomScrollToken
        && timeline.isConnected
        && conversationState.lastRenderedThreadKey === renderThreadKey
        && conversationState.timelineWindowDescriptor?.followingLatest !== false;
    const resumeWhenSettled = () => {
        if (settleQueued) {
            return;
        }
        settleQueued = true;
        const attempt = () => {
            if (!canFollow()) {
                return;
            }
            timelineScrollMotion.samplePosition(readTimelineScrollPosition(timeline));
            if (timelineScrollMotion.isInMotion()) {
                if (Date.now() - startedAt < CONVERSATION_TIMELINE_SCROLL_SETTLE_MAX_WAIT_MS) {
                    setTimeout(attempt, CONVERSATION_TIMELINE_SCROLL_QUIET_MS);
                }
                return;
            }
            if (force || (!timelineScrollMotion.isDetached() && getTimelineDistanceFromBottom(timeline) <= CONVERSATION_TIMELINE_NEAR_BOTTOM_PX)) {
                scrollConversationTimelineToBottom(timeline);
                requestConversationFrame(() => {
                    if (canFollow() && !timelineScrollMotion.isInMotion()) scrollConversationTimelineToBottom(timeline);
                });
            }
        };
        setTimeout(attempt, CONVERSATION_TIMELINE_SCROLL_QUIET_MS);
    };
    const applyScroll = () => {
        if (!canFollow()) {
            return false;
        }
        timelineScrollMotion.samplePosition(readTimelineScrollPosition(timeline));
        // A forced scroll (the reader opened the thread or pressed Latest) goes now.
        if (!force && timelineScrollMotion.isInMotion()) {
            resumeWhenSettled();
            return false;
        }
        if (!force && timelineScrollMotion.isDetached()) {
            return false;
        }

        scrollConversationTimelineToBottom(timeline);
        return true;
    };

    if (!applyScroll() && (settleQueued || (!force && timelineScrollMotion.isDetached()))) {
        return;
    }
    requestConversationFrame(() => {
        if (!applyScroll()) {
            return;
        }

        requestConversationFrame(applyScroll);
    });
    setTimeout(applyScroll, 75);
    setTimeout(applyScroll, 250);
}

/** The first message rows on screen, so a redraw can put the reader's place back. */
function captureTimelineReaderAnchor(timeline) {
    if (!(timeline instanceof HTMLElement)) {
        return null;
    }
    const nodes = getPersistedConversationMessageNodes(timeline);
    const bottomOf = (node, offset) => {
        const height = typeof node.getBoundingClientRect === 'function'
            ? node.getBoundingClientRect().height
            : node.offsetHeight;
        return offset + (Number.isFinite(height) ? height : 0);
    };
    let low = 0;
    let high = nodes.length - 1;
    let first = nodes.length;
    while (low <= high) {
        const middle = (low + high) >> 1;
        const offset = getTimelineNodeViewportOffset(timeline, nodes[middle]);
        if (Number.isFinite(offset) && bottomOf(nodes[middle], offset) > 0) {
            first = middle;
            high = middle - 1;
        } else {
            low = middle + 1;
        }
    }
    const candidates = [];
    for (const node of nodes.slice(first, first + 3)) {
        const messageId = String(node.dataset.messageId || '');
        const viewportOffset = getTimelineNodeViewportOffset(timeline, node);
        if (messageId && Number.isFinite(viewportOffset)) {
            candidates.push({ messageId, viewportOffset });
        }
    }
    return candidates.length ? { candidates } : null;
}

function restoreTimelineReaderAnchor(timeline, anchor) {
    if (!anchor?.candidates?.length || !(timeline instanceof HTMLElement)) {
        return false;
    }
    timelineReaderScrollElement = timeline;
    const nodesById = new Map(getPersistedConversationMessageNodes(timeline).map(node => [String(node.dataset.messageId || ''), node]));
    for (const candidate of anchor.candidates) {
        const node = nodesById.get(candidate.messageId);
        const offset = node ? getTimelineNodeViewportOffset(timeline, node) : null;
        if (!Number.isFinite(offset)) {
            continue;
        }
        const current = Number(timeline.scrollTop) || 0;
        shiftTimelineReaderPlace(Math.max(0, current + offset - candidate.viewportOffset) - current);
        return true;
    }
    return false;
}

function isPersistedConversationMessageNode(node) {
    return node instanceof HTMLElement
        && Boolean(node.classList?.contains('sb-conversation-message'))
        && Boolean(node.dataset?.messageId)
        && !node.classList.contains('sb-conversation-typing-indicator')
        && !node.classList.contains('sb-conversation-image-pending');
}

function getPersistedConversationMessageNodes(timeline) {
    return Array.from(timeline?.children || []).filter(isPersistedConversationMessageNode);
}

function hasActiveTimelineMessageEdit(timeline) {
    if (!(timeline instanceof HTMLElement)) {
        return false;
    }
    return getPersistedConversationMessageNodes(timeline).some(node => node.classList.contains('is-editing'));
}

export function syncConversationTimelineHistoryControlsDisabledState(timeline = document.getElementById(CHROME_IDS.timeline)) {
    if (!(timeline instanceof HTMLElement)) {
        return;
    }
    const disabled = hasActiveTimelineMessageEdit(timeline);
    timeline.querySelectorAll('.sb-conversation-history-button').forEach((button) => {
        if (button instanceof HTMLElement) {
            if (button.disabled !== disabled) button.disabled = disabled;
            if (button.getAttribute('aria-disabled') !== String(disabled)) button.setAttribute('aria-disabled', String(disabled));
        }
    });
}

function getTimelineNodeViewportOffset(timeline, node) {
    if (!(timeline instanceof HTMLElement) || !(node instanceof HTMLElement)) {
        return null;
    }
    if (typeof node.getBoundingClientRect === 'function' && typeof timeline.getBoundingClientRect === 'function') {
        const nodeRect = node.getBoundingClientRect();
        const timelineRect = timeline.getBoundingClientRect();
        if (
            Number.isFinite(nodeRect?.top)
            && Number.isFinite(timelineRect?.top)
            && (nodeRect.top !== 0 || timelineRect.top !== 0 || !Number.isFinite(node.offsetTop))
        ) {
            return nodeRect.top - timelineRect.top;
        }
    }
    if (Number.isFinite(node.offsetTop)) {
        return node.offsetTop - (Number(timeline.scrollTop) || 0);
    }
    return null;
}

function captureTimelinePagingAnchor(timeline, direction, currentDescriptor) {
    if (!(timeline instanceof HTMLElement) || (direction !== 'older' && direction !== 'newer')) {
        return null;
    }
    const nodes = getPersistedConversationMessageNodes(timeline);
    if (!nodes.length) {
        return null;
    }
    const targetId = direction === 'older'
        ? currentDescriptor?.startMessageId
        : currentDescriptor?.endMessageId;
    const anchorNode = (targetId && nodes.find(node => String(node.dataset.messageId || '') === targetId))
        || (direction === 'older' ? nodes[0] : nodes.at(-1));
    if (!anchorNode) {
        return null;
    }
    const messageId = String(anchorNode.dataset.messageId || '');
    const viewportOffset = getTimelineNodeViewportOffset(timeline, anchorNode);
    if (!messageId || !Number.isFinite(viewportOffset)) {
        return null;
    }
    return { messageId, viewportOffset };
}

function applyTimelinePagingAnchorOnce(timeline, anchor) {
    const targetNode = getPersistedConversationMessageNodes(timeline).find(
        node => String(node.dataset.messageId || '') === anchor.messageId,
    );
    if (!targetNode) {
        return false;
    }
    const currentOffset = getTimelineNodeViewportOffset(timeline, targetNode);
    if (!Number.isFinite(currentOffset)) {
        return false;
    }
    const desiredScrollTop = (Number(timeline.scrollTop) || 0) + (currentOffset - anchor.viewportOffset);
    if (desiredScrollTop < 0 && timeline.style && typeof targetNode.getBoundingClientRect === 'function') {
        timeline.scrollTop = 0;
        const offsetAtTop = getTimelineNodeViewportOffset(timeline, targetNode);
        if (Number.isFinite(offsetAtTop) && offsetAtTop < anchor.viewportOffset) {
            const basePaddingTop = typeof getComputedStyle === 'function'
                ? (parseFloat(getComputedStyle(timeline).paddingTop) || 0)
                : 0;
            const nextPaddingTop = basePaddingTop + (anchor.viewportOffset - offsetAtTop);
            timeline.style.paddingTop = `${nextPaddingTop}px`;
            const afterPaddingOffset = getTimelineNodeViewportOffset(timeline, targetNode);
            if (Number.isFinite(afterPaddingOffset) && Math.abs(afterPaddingOffset - anchor.viewportOffset) > 0.1) {
                timeline.style.paddingTop = `${Math.max(0, nextPaddingTop + (anchor.viewportOffset - afterPaddingOffset))}px`;
            }
        }
        return true;
    }
    timeline.scrollTop = Math.max(0, desiredScrollTop);
    if (timeline.style && typeof targetNode.getBoundingClientRect === 'function') {
        const settledOffset = getTimelineNodeViewportOffset(timeline, targetNode);
        if (Number.isFinite(settledOffset) && settledOffset > anchor.viewportOffset + 0.5) {
            const basePaddingBottom = typeof getComputedStyle === 'function'
                ? (parseFloat(getComputedStyle(timeline).paddingBottom) || 0)
                : 0;
            timeline.style.paddingBottom = `${Math.ceil(basePaddingBottom + settledOffset - anchor.viewportOffset + 16)}px`;
        }
        const adjustedOffset = getTimelineNodeViewportOffset(timeline, targetNode);
        if (Number.isFinite(adjustedOffset) && Math.abs(adjustedOffset - anchor.viewportOffset) > 0.1) {
            timeline.scrollTop = Math.max(0, timeline.scrollTop + (adjustedOffset - anchor.viewportOffset));
        }
    }
    return true;
}

function restoreTimelinePagingAnchor(timeline, anchor) {
    if (!anchor || !(timeline instanceof HTMLElement)) {
        return false;
    }
    clearTimelineAnchorPadding(timeline);
    const applied = applyTimelinePagingAnchorOnce(timeline, anchor);
    if (applied) {
        const token = timelineBottomScrollToken;
        requestConversationFrame(() => {
            if (token === timelineBottomScrollToken && timeline.isConnected) {
                applyTimelinePagingAnchorOnce(timeline, anchor);
            }
        });
    }
    return applied;
}

function placeTimelineChildAfter(timeline, node, previousNode) {
    const referenceNode = previousNode ? previousNode.nextSibling : timeline.firstChild;
    if (node !== referenceNode) {
        timeline.insertBefore(node, referenceNode);
    }
}

function findTimelineHistoryControl(timeline, navKind) {
    return Array.from(timeline?.children || []).find(
        node => node instanceof HTMLElement && node.dataset?.sbConversationHistoryNav === navKind,
    ) || null;
}

function createTimelineHistoryControlButton(action, labelText, i18nKey) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button sb-conversation-selfie-action sb-conversation-history-button';
    button.dataset.sbConversationAction = action;
    button.setAttribute('data-i18n', i18nKey);
    button.textContent = labelText;
    return button;
}

function syncConversationTimelineHistoryControls(timeline, windowDescriptor) {
    const existingOlder = findTimelineHistoryControl(timeline, 'older');
    if (windowDescriptor?.hasOlder) {
        const olderControl = existingOlder || (() => {
            const container = document.createElement('div');
            container.className = 'sb-conversation-selfie-actions char-button-group-utility sb-conversation-history-controls sb-conversation-history-controls-top';
            container.dataset.sbConversationHistoryNav = 'older';
            container.appendChild(createTimelineHistoryControlButton('timeline-older', t`Older messages`, 'Older messages'));
            return container;
        })();
        placeTimelineChildAfter(timeline, olderControl, null);
    } else if (existingOlder) {
        existingOlder.remove();
    }

    const existingNewer = findTimelineHistoryControl(timeline, 'newer');
    if (windowDescriptor?.hasNewer) {
        const newerControl = existingNewer || (() => {
            const container = document.createElement('div');
            container.className = 'sb-conversation-selfie-actions char-button-group-utility sb-conversation-history-controls sb-conversation-history-controls-bottom';
            container.dataset.sbConversationHistoryNav = 'newer';
            container.appendChild(createTimelineHistoryControlButton('timeline-newer', t`Newer messages`, 'Newer messages'));
            container.appendChild(createTimelineHistoryControlButton('timeline-latest', t`Latest messages`, 'Latest messages'));
            return container;
        })();
        const previous = Array.from(timeline.children).filter(node => node !== newerControl).at(-1) || null;
        placeTimelineChildAfter(timeline, newerControl, previous);
    } else if (existingNewer) {
        existingNewer.remove();
    }
    syncConversationTimelineHistoryControlsDisabledState(timeline);
}

function reconcileConversationMessageNodes(timeline, messages, { avatar, groupId, personaId, settings, windowDescriptor }) {
    syncConversationTimelineHistoryControls(timeline, windowDescriptor);

    const retainedIds = new Set(messages.map(message => String(message?.id || '')));
    const existingNodes = new Map();
    getPersistedConversationMessageNodes(timeline).forEach((node) => {
        const messageId = String(node.dataset.messageId || '');
        if (!retainedIds.has(messageId)) {
            node.remove();
            return;
        }
        existingNodes.set(messageId, node);
    });

    let previousNode = findTimelineHistoryControl(timeline, 'older');
    messages.forEach((message, index) => {
        const messageId = String(message?.id || '');
        const fingerprint = buildConversationMessageFingerprint(message, { avatar, groupId, personaId, settings });
        const currentNode = existingNodes.get(messageId) || null;
        const isEditing = Boolean(currentNode?.classList.contains('is-editing'));
        let nextNode = currentNode;
        if (!nextNode || (!isEditing && nextNode.dataset.sbConversationMessageFingerprint !== fingerprint)) {
            nextNode = createConversationMessageElement(message, { avatar, groupId, settings, index, fingerprint });
            if (currentNode) {
                // A receipt or status change redraws the message; its avatar, cat and pictures stay loaded.
                keepLoadedImages(currentNode, nextNode);
                currentNode.replaceWith(nextNode);
            }
        }

        existingNodes.delete(messageId);
        placeTimelineChildAfter(timeline, nextNode, previousNode);
        previousNode = nextNode;
    });

    existingNodes.forEach(node => node.remove());

    markConversationMessageRuns(timeline, messages);
    syncConversationTimelineHistoryControls(timeline, windowDescriptor);
}

const CONVERSATION_RUN_GAP_MS = 10 * 60 * 1000;

function getConversationRunSender(message) {
    if (!message || message.role === 'system') return '';
    const partner = message.role === 'partner' ? String(message.extra?.partner_avatar || '') : '';
    return `${message.role || 'character'}\u0000${message.name || ''}\u0000${partner}`;
}

function getConversationDayLabel(sentAt) {
    const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.round((startOfDay(new Date()) - startOfDay(sentAt.toDate())) / 86_400_000);
    if (days === 0) return t`Today`;
    if (days === 1) return t`Yesterday`;
    if (days > 1 && days < 7) return sentAt.format('dddd');
    return sentAt.format('LL');
}

/**
 * Tags each message with its place in a run of messages from the same sender,
 * and the first message of each day with a day label, so the stylesheet can
 * group bubbles the way messaging apps do.
 */
export function markConversationMessageRuns(timeline, messages) {
    const nodes = getPersistedConversationMessageNodes(timeline).slice(0, messages.length);
    const moments = messages.map(message => timestampToMoment(message?.send_date));
    const joinsPrevious = messages.map((message, index) => {
        if (index === 0) return false;
        const sender = getConversationRunSender(message);
        if (!sender || sender !== getConversationRunSender(messages[index - 1])) return false;
        const current = moments[index];
        const previous = moments[index - 1];
        if (!current?.isValid?.() || !previous?.isValid?.()) return true;
        return current.isSame(previous, 'day') && Math.abs(current.diff(previous)) < CONVERSATION_RUN_GAP_MS;
    });

    nodes.forEach((node, index) => {
        if (!(node instanceof HTMLElement)) return;
        const startsRun = !joinsPrevious[index];
        const endsRun = !joinsPrevious[index + 1];
        const run = startsRun && endsRun ? 'single' : startsRun ? 'start' : endsRun ? 'end' : 'middle';
        if (node.dataset.sbRun !== run) node.dataset.sbRun = run;

        const sentAt = moments[index];
        const previous = moments[index - 1];
        const newDay = sentAt?.isValid?.() && (index === 0 || !previous?.isValid?.() || !sentAt.isSame(previous, 'day'));
        if (newDay) {
            const label = getConversationDayLabel(sentAt);
            if (node.dataset.sbDayLabel !== label) node.dataset.sbDayLabel = label;
        } else {
            delete node.dataset.sbDayLabel;
        }
    });
}

export function moveConversationTimelineWindowToLatest(state = conversationState) {
    resetTimelineWindowToLatest(state);
}

export function navigateConversationTimelineWindow(direction = 'latest') {
    const timeline = document.getElementById(CHROME_IDS.timeline);
    const avatar = getCurrentCharAvatar();
    if (!avatar) {
        return null;
    }
    if (timeline instanceof HTMLElement && hasActiveTimelineMessageEdit(timeline)) {
        syncConversationTimelineHistoryControlsDisabledState(timeline);
        return conversationState.timelineWindowDescriptor;
    }
    const groupId = getConversationGroupIdForAvatar(avatar);
    const personaId = getConversationPersonaId();
    const branchId = getConversationRenderBranchId(avatar, groupId, personaId);
    const account = getCurrentUserHandle();
    const identityKey = buildConversationTimelineWindowIdentity({
        account,
        personaId,
        avatar,
        groupId,
        branchId,
        channel: conversationState.conversationTimelineChannel,
        query: conversationState.conversationTimelineSearchQuery,
    });
    const allMessages = getConversationThread(avatar, { groupId, personaId });
    const filteredMessages = getConversationTimelineMessages(allMessages);
    pendingTimelinePagingAnchor = captureTimelinePagingAnchor(
        timeline,
        direction,
        conversationState.timelineWindowDescriptor,
    );

    const { descriptor } = pageConversationTimelineWindow(
        filteredMessages,
        conversationState.timelineWindowDescriptor,
        direction,
        {
            identityKey,
            lowMemoryActive: isLowMemoryModeActive(),
        },
    );
    conversationState.timelineWindowDescriptor = descriptor;

    if (direction === 'latest') {
        conversationState.timelineBottomScrollPending = true;
    } else {
        cancelConversationTimelineBottomScroll();
    }

    renderConversationTimeline();
    return descriptor;
}

const REPLY_BUBBLE_INTERVAL_MS = 400;
// Catch up immediately after a long absence instead of replaying a backlog.
const MAX_LIVE_REPLY_BUBBLES = 10;
let nextBubbleAt = 0;
let bubbleTimer;

// A refresh can bring several lines. Insert them separately so each gets its
// own sb-message-appear animation, grouping and bottom anchoring.
function paceConversationReplies(timeline, messages, identityKey, following, settings) {
    const previous = conversationState.timelineWindowDescriptor;
    const shown = previous?.endIndex ?? 0;
    const live = following && previous?.followingLatest && previous.identityKey === identityKey
        && timeline.clientHeight > 0 && !document.hidden
        && conversationState.conversationTimelineChannel === 'main' && !conversationState.conversationTimelineSearchQuery
        && shown > 0 && String(messages[shown - 1]?.id) === previous.endMessageId;
    if (!live || messages.length <= shown || messages.length - shown > MAX_LIVE_REPLY_BUBBLES
        || !messages.slice(shown).every(message => message.role === 'character' || message.role === 'partner')
        || settings.reply_delay_multiplier === 0 || prefersReducedUiMotion()) {
        if (!live || messages.length !== shown) nextBubbleAt = 0;
        return messages;
    }

    const now = Date.now();
    const reveal = now >= nextBubbleAt;
    const end = reveal ? shown + 1 : shown;
    if (reveal) nextBubbleAt = now + REPLY_BUBBLE_INTERVAL_MS;
    if (end < messages.length) {
        bubbleTimer = setTimeout(() => {
            if (timeline.isConnected && conversationState.lastRenderedThreadKey) renderConversationTimeline();
        }, nextBubbleAt - now);
    }
    return end < messages.length ? messages.slice(0, end) : messages;
}

export function renderConversationTimeline() {
    clearTimeout(bubbleTimer);
    const timeline = document.getElementById(CHROME_IDS.timeline);
    const avatar = getCurrentCharAvatar();
    const personaId = getConversationPersonaId();
    if (!(timeline instanceof HTMLElement)) {
        return;
    }

    bindConversationTimelineScrollTracking(timeline);
    timelineReaderScrollElement = timeline;
    timelineScrollMotion.samplePosition(readTimelineScrollPosition(timeline));
    const pagingAnchor = pendingTimelinePagingAnchor;
    pendingTimelinePagingAnchor = null;
    const previousScrollTop = timeline.scrollTop;
    const previousScrollBottom = timeline.scrollHeight - previousScrollTop - timeline.clientHeight;
    const previousThreadKey = conversationState.lastRenderedThreadKey || '';

    if (!avatar) {
        const unavailableGroup = conversationState.conversationUnavailableGroupId
            ? getConversationGroupById(conversationState.conversationUnavailableGroupId)
            : null;
        const fingerprint = unavailableGroup ? `no-avatar:${personaId}:${unavailableGroup.id}` : `no-avatar:${personaId}`;
        if (fingerprint === conversationState.lastTimelineFingerprint && timeline.dataset.sbConversationFingerprint === fingerprint) {
            updateConversationToolsState();
            return;
        }

        conversationState.lastTimelineFingerprint = fingerprint;
        conversationState.lastTimelineTypingFingerprint = '';
        timeline.dataset.sbConversationFingerprint = fingerprint;
        timeline.innerHTML = `
            <div class="sb-conversation-thread-empty neconyan-cat-panel">
                <img class="sb-conversation-empty-illustration" src="/img/neconyan/curious-search.webp" alt="" width="536" height="510" aria-hidden="true" loading="lazy" decoding="async">
                <div>
                    <strong>${unavailableGroup ? 'No Conversation members available' : 'Choose a DM to begin'}</strong>
                    <p>${unavailableGroup
        ? escapeHtmlText(unavailableGroup.name
            ? t`${unavailableGroup.name} does not currently have any eligible Conversation members. Add or enable a member, then try again.`
            : t`This group does not currently have any eligible Conversation members. Add or enable a member, then try again.`)
        : 'Use the Pals rail plus button to start messaging a character without opening the character drawer.'}</p>
                </div>
            </div>
        `;
        revealUi(timeline);
        conversationState.lastRenderedAvatar = null;
        conversationState.lastRenderedThreadKey = '';
        conversationState.lastRenderedMessageCount = 0;
        conversationState.timelineWindowDescriptor = null;
        conversationState.timelineBottomScrollPending = false;
        updateConversationToolsState();
        return;
    }

    const groupId = getConversationGroupIdForAvatar(avatar);
    const settings = getSettings(avatar, { groupId, personaId });
    const allMessages = getConversationThread(avatar, { groupId, personaId });
    const filteredMessages = getConversationTimelineMessages(allMessages);
    const branchId = getConversationRenderBranchId(avatar, groupId, personaId);
    const renderThreadKey = buildConversationRenderThreadKey(avatar, groupId, branchId, personaId);
    const windowIdentityKey = buildConversationTimelineWindowIdentity({
        account: getCurrentUserHandle(),
        personaId,
        avatar,
        groupId,
        branchId,
        channel: conversationState.conversationTimelineChannel,
        query: conversationState.conversationTimelineSearchQuery,
    });
    const contextChanged = previousThreadKey !== renderThreadKey;
    const needsBottomScroll = Boolean(conversationState.timelineBottomScrollPending);
    if (contextChanged) {
        timelineReaderChangeQueue.cancel();
    }
    if (contextChanged || needsBottomScroll) {
        timelineScrollMotion.reattach();
    }
    const isNearBottom = previousScrollBottom <= CONVERSATION_TIMELINE_NEAR_BOTTOM_PX && !timelineScrollMotion.isDetached();
    const arrivals = paceConversationReplies(timeline, filteredMessages, windowIdentityKey, !contextChanged && isNearBottom && !pagingAnchor, settings);
    const {
        messages: windowMessages,
        descriptor: windowDescriptor,
    } = selectConversationTimelineWindow(
        arrivals,
        conversationState.timelineWindowDescriptor,
        {
            identityKey: windowIdentityKey,
            lowMemoryActive: isLowMemoryModeActive(),
            preserveStart: !contextChanged && !needsBottomScroll && (!isNearBottom || timelineScrollMotion.isInMotion()),
        },
    );
    conversationState.timelineWindowDescriptor = windowDescriptor;

    const { stableFingerprint, typingFingerprint } = buildTimelineFingerprint({
        avatar,
        groupId,
        branchId,
        personaId,
        settings,
        allMessages,
        messages: windowMessages,
        windowDescriptor,
    });
    const renderedFingerprintMatches = !contextChanged
        && stableFingerprint === conversationState.lastTimelineFingerprint
        && timeline.dataset.sbConversationFingerprint === stableFingerprint;
    if (renderedFingerprintMatches && typingFingerprint !== conversationState.lastTimelineTypingFingerprint) {
        const typingParticipants = getActiveTypingParticipants(avatar, { branchId, groupId, personaId });
        syncTimelineTransientNodes(timeline, typingParticipants, {
            avatar, groupId, branchId, personaId, settings, followingLatest: windowDescriptor.followingLatest,
        });
        conversationState.lastTimelineTypingFingerprint = typingFingerprint;
        updateConversationToolsState();
        syncConversationTimelineHistoryControlsDisabledState(timeline);
        if (pagingAnchor) {
            restoreTimelinePagingAnchor(timeline, pagingAnchor);
        } else if (windowDescriptor.followingLatest && (isNearBottom || needsBottomScroll)) {
            conversationState.timelineBottomScrollPending = false;
            anchorConversationTimelineToBottom(timeline, renderThreadKey, { force: needsBottomScroll });
        } else if (needsBottomScroll) {
            conversationState.timelineBottomScrollPending = false;
        }
        return;
    }
    if (renderedFingerprintMatches && typingFingerprint === conversationState.lastTimelineTypingFingerprint) {
        updateConversationToolsState();
        syncConversationTimelineHistoryControlsDisabledState(timeline);
        if (pagingAnchor) {
            restoreTimelinePagingAnchor(timeline, pagingAnchor);
        } else if (needsBottomScroll && windowDescriptor.followingLatest) {
            conversationState.timelineBottomScrollPending = false;
            anchorConversationTimelineToBottom(timeline, renderThreadKey, { force: true });
        } else if (needsBottomScroll) {
            conversationState.timelineBottomScrollPending = false;
        }
        return;
    }

    const followBottom = windowDescriptor.followingLatest && (contextChanged || isNearBottom || needsBottomScroll);
    const readerAnchor = !pagingAnchor && !followBottom && !contextChanged ? captureTimelineReaderAnchor(timeline) : null;
    conversationState.lastTimelineFingerprint = stableFingerprint;
    conversationState.lastTimelineTypingFingerprint = typingFingerprint;
    timeline.dataset.sbConversationFingerprint = stableFingerprint;
    if (contextChanged) {
        timeline.textContent = '';
        revealUi(timeline);
    } else {
        removeTimelineTransientNodes(timeline);
    }

    const typingParticipants = getActiveTypingParticipants(avatar, { branchId, groupId, personaId });
    if (!allMessages.length && !typingParticipants.length) {
        timeline.textContent = '';
        const empty = document.createElement('div');
        empty.className = 'sb-conversation-thread-empty neconyan-cat-panel';
        empty.innerHTML = `
            <img class="sb-conversation-empty-illustration" src="/img/neconyan/sleepy-chat.webp" alt="" width="536" height="436" aria-hidden="true" loading="lazy" decoding="async">
            <div>
                <strong>A new chat is curling up here</strong>
                <p>Send a message to begin this Conversation.</p>
            </div>
        `;
        timeline.appendChild(empty);
        conversationState.lastRenderedAvatar = avatar;
        conversationState.lastRenderedThreadKey = renderThreadKey;
        conversationState.lastRenderedMessageCount = allMessages.length;
        conversationState.timelineBottomScrollPending = false;
        updateConversationToolsState();
        // Only the empty panel is left, so there is no reading place to keep.
        anchorConversationTimelineToBottom(timeline, renderThreadKey, { force: true });
        return;
    }

    if (!filteredMessages.length && allMessages.length) {
        timeline.textContent = '';
        const empty = document.createElement('div');
        empty.className = 'sb-conversation-thread-empty neconyan-cat-panel';
        empty.innerHTML = `
            <img class="sb-conversation-empty-illustration" src="/img/neconyan/curious-search.webp" alt="" width="536" height="510" aria-hidden="true" loading="lazy" decoding="async">
            <div>
                <strong>No matching messages</strong>
                <p>Clear search or switch back to Main to see the full Conversation.</p>
            </div>
        `;
        timeline.appendChild(empty);
        conversationState.lastRenderedAvatar = avatar;
        conversationState.lastRenderedThreadKey = renderThreadKey;
        conversationState.lastRenderedMessageCount = allMessages.length;
        conversationState.timelineBottomScrollPending = false;
        updateConversationToolsState();
        return;
    }

    reconcileConversationMessageNodes(timeline, windowMessages, {
        avatar,
        groupId,
        personaId,
        settings,
        windowDescriptor,
    });

    syncTimelineTransientNodes(timeline, typingParticipants, {
        avatar, groupId, branchId, personaId, settings, followingLatest: windowDescriptor.followingLatest,
    });

    conversationState.lastRenderedAvatar = avatar;
    conversationState.lastRenderedThreadKey = renderThreadKey;
    conversationState.lastRenderedMessageCount = allMessages.length;
    conversationState.timelineBottomScrollPending = false;
    updateConversationToolsState();
    if (pagingAnchor) {
        if (!restoreTimelinePagingAnchor(timeline, pagingAnchor)) {
            timeline.scrollTop = previousScrollTop;
        }
    } else if (followBottom) {
        anchorConversationTimelineToBottom(timeline, renderThreadKey, { force: contextChanged || needsBottomScroll });
    } else if (!restoreTimelineReaderAnchor(timeline, readerAnchor)) {
        shiftTimelineReaderPlace(previousScrollTop - (Number(timeline.scrollTop) || 0));
    }
}

export function buildLorebookOptions(selected) {
    const options = ['<option value="">Character default (no override)</option>'];
    for (const worldName of (Array.isArray(world_names) ? world_names : [])) {
        const safe = escapeHtmlAttribute(worldName);
        options.push(`<option value="${safe}"${worldName === selected ? ' selected' : ''} data-i18n-ignore>${escapeHtmlText(worldName)}</option>`);
    }
    return options.join('');
}

export function buildConnectionProfileOptions(selected) {
    const options = ['<option value="">Use current connection</option>'];
    for (const profile of getConnectionProfiles()) {
        if (!profile?.name) {
            continue;
        }
        const safe = escapeHtmlAttribute(profile.name);
        options.push(`<option value="${safe}"${profile.name === selected ? ' selected' : ''} data-i18n-ignore>${escapeHtmlText(profile.name)}</option>`);
    }
    return options.join('');
}

export function buildPartnerOptions(selectedNames, emptyText = 'Enable more characters to pick partners.') {
    const selectedSet = new Set(parseAvatarList(selectedNames));
    const currentAvatar = getCurrentCharAvatar();
    const rows = [];
    (Array.isArray(characters) ? characters : []).forEach((character) => {
        if (!character?.avatar || character.avatar === currentAvatar) {
            return;
        }
        const charName = character.name || 'Character';
        const charAvatar = character.avatar;
        const checked = selectedSet.has(charAvatar) ? ' checked' : '';
        const thumbUrl = getThumbnailUrlForViewport('avatar', charAvatar);
        rows.push(`
            <div class="sb-conversation-partner-option" data-char-name="${escapeHtmlAttribute(getCharacterSearchText(character, charName))}">
                <label class="sb-conversation-partner-pick">
                    <input type="checkbox" class="sb-conversation-partner-checkbox" value="${escapeHtmlAttribute(charAvatar)}"${checked} />
                    <img class="sb-conversation-partner-avatar" src="${escapeHtmlAttribute(thumbUrl)}" alt="${escapeHtmlAttribute(charName)}" width="24" height="24" loading="lazy" decoding="async" />
                    <span class="sb-conversation-partner-name"${character.name ? ' translate="no"' : ''}>${escapeHtmlText(charName)}</span>
                </label>
            </div>
        `);
    });
    if (!rows.length) {
        return `<div class="sb-conversation-empty">${escapeHtmlText(emptyText)}</div>`;
    }
    return rows.join('');
}

export function buildChimingPartnerOptions(selectedNames) {
    return buildPartnerOptions(selectedNames, 'Enable more characters to pick chiming partners.');
}

export function setConversationTimelineChannel(channel) {
    conversationState.conversationTimelineChannel = CONVERSATION_TIMELINE_CHANNELS.includes(channel) ? channel : 'main';
    updateConversationToolsState();
    scheduleTimelineRender();
}

export function updateConversationToolsState() {
    renderConversationComposerReplyPreview();

    const tools = document.getElementById(CHROME_IDS.tools);
    if (!(tools instanceof HTMLElement)) {
        return;
    }

    tools.querySelectorAll('[data-channel]').forEach((button) => {
        if (button instanceof HTMLButtonElement) {
            const active = button.dataset.channel === conversationState.conversationTimelineChannel;
            button.setAttribute('aria-pressed', String(active));
            button.dataset.active = String(active);
        }
    });

    const searchInput = document.getElementById(CHROME_IDS.search);
    if (searchInput instanceof HTMLInputElement && searchInput.value !== conversationState.conversationTimelineSearchQuery) {
        searchInput.value = conversationState.conversationTimelineSearchQuery;
    }
}

export function updateConversationSearchQuery(value) {
    conversationState.conversationTimelineSearchQuery = String(value || '').trim();
    scheduleTimelineRender();
}

export function getConversationMessageById(messageId, { avatar = getCurrentCharAvatar(), branchId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    if (!avatar || !messageId) {
        return null;
    }

    const threadStore = getConversationThreadStore(avatar, { create: false, groupId, personaId });
    const resolvedBranchId = branchId || threadStore?.activeBranchId || '';
    const messages = getConversationThread(avatar, { branchId: resolvedBranchId, create: false, groupId, personaId });
    const message = messages.find(item => item.id === messageId);
    return message ? { avatar, branchId: resolvedBranchId, groupId, messages, message, personaId } : null;
}

export function saveConversationMessageThread(context) {
    if (!context?.avatar) {
        return;
    }

    saveConversationThread(context.avatar, context.messages, {
        branchId: context.branchId,
        create: false,
        groupId: context.groupId,
        personaId: context.personaId,
    });
    if (context.messages.length) {
        updateLastPreviewFromConversation(context.avatar, {
            branchId: context.branchId,
            groupId: context.groupId,
            personaId: context.personaId,
        });
    } else {
        const branch = getActiveConversationBranch(context.avatar, {
            branchId: context.branchId,
            create: false,
            groupId: context.groupId,
            personaId: context.personaId,
        });
        if (branch) {
            branch.preview = 'Conversation ready';
            persistConversationStore();
        }
    }
    scheduleTimelineRender();
}

export function replyToConversationMessage(messageId) {
    const context = getConversationMessageById(messageId);
    if (!context || !context.message) {
        return;
    }

    const input = document.getElementById(CHROME_IDS.input);
    if (!(input instanceof HTMLTextAreaElement)) {
        return;
    }

    const reference = buildConversationMessageReplyReference(context.message);
    if (!reference) {
        return;
    }

    conversationState.conversationReplyTarget = {
        ...reference,
        avatar: context.avatar,
        branchId: context.branchId,
        groupId: context.groupId || '',
        personaId: context.personaId,
    };
    renderConversationComposerReplyPreview();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
}

export async function copyConversationMessage(messageId) {
    const context = getConversationMessageById(messageId);
    if (!context) {
        return;
    }

    const payload = context.message.mes || getConversationAttachmentSummary(context.message) || '';
    if (!payload) {
        return;
    }

    try {
        await navigator.clipboard.writeText(payload);
        globalThis.toastr?.success?.('Message copied.');
    } catch {
        globalThis.toastr?.warning?.('Could not copy message text.');
    }
}

export async function speakConversationMessage(messageId) {
    const context = getConversationMessageById(messageId);
    if (!context) {
        return;
    }

    await narrateConversationMessage(context.message, { manual: true, force: true });
}

export function toggleConversationMessagePin(messageId) {
    const context = getConversationMessageById(messageId);
    if (!context) {
        return;
    }

    context.message.extra = { ...context.message.extra, conversation_pinned: !context.message.extra?.conversation_pinned };
    saveConversationMessageThread(context);
}

export function reactConversationMessage(messageId, reaction) {
    const context = getConversationMessageById(messageId);
    if (!context || !reaction) {
        return;
    }

    const reactions = { ...(context.message.extra?.conversation_reactions || {}) };
    reactions[reaction] = reactions[reaction] ? 0 : 1;
    context.message.extra = { ...context.message.extra, conversation_reactions: reactions };
    saveConversationMessageThread(context);
}

export function deleteConversationMessage(messageId) {
    const context = getConversationMessageById(messageId);
    if (!context) {
        return;
    }

    context.messages = context.messages.filter(item => item.id !== messageId);
    saveConversationMessageThread(context);
}

/** With lazy loading the page holds only a summary of each card, so load the speaker's full card before the prompt reads it. */
async function loadConversationSpeakerCard(avatar, account) {
    if (getCharacterForAvatar(avatar)?.shallow) {
        try {
            await getOneCharacter(avatar, { isCurrent: () => account === getCurrentUserHandle() && Boolean(getCharacterForAvatar(avatar)?.shallow) });
        } catch (error) {
            console.warn('Conversation Mode: the character card could not be loaded', error);
        }
    }
    assertConversationAccount(account);
    // The load replaces the list entry. A refused request leaves the summary in place without throwing.
    const card = getCharacterForAvatar(avatar);
    if (!card || card.shallow) throw new Error('The character card could not be reloaded.');
}

function getConversationPlace() {
    const avatar = getCurrentCharAvatar();
    if (!avatar) return '';
    const groupId = getConversationGroupIdForAvatar(avatar);
    const branchId = getConversationThreadStore(avatar, { create: false, groupId, personaId: getConversationPersonaId() })?.activeBranchId;
    return [avatar, groupId, branchId].join('/');
}

export async function regenerateConversationMessage(messageId) {
    const allowed = mayStartReply(getConversationPlace);
    if (allowed !== true && !await allowed) return;
    const context = getConversationMessageById(messageId);
    if (!context || ['user', 'system'].includes(context.message.role || '')) {
        return;
    }

    const index = context.messages.findIndex(item => item.id === messageId);
    if (index < 0) {
        return;
    }

    const speakerAvatar = context.message.extra?.partner_avatar || context.avatar;
    const speakerName = context.message.name || getCharacterChatName(getCharacterForAvatar(speakerAvatar)) || getCurrentCharName();
    // A pal who left the group does not answer again: say how to bring them back and send nothing.
    const group = context.groupId ? getConversationGroupById(context.groupId, { personaId: context.personaId }) : null;
    if (group?.is_conversation_group && !isConversationGroupSpeakerEligible(group, speakerAvatar)) {
        globalThis.toastr?.info?.(t`This message cannot be regenerated because ${speakerName} is no longer in this group DM. Add them back with Edit members to regenerate it.`, '', SAFE_TOAST_OPTIONS);
        return;
    }
    const settings = getSettings(speakerAvatar, { groupId: context.groupId, personaId: context.personaId });
    const operationKey = [context.personaId, context.avatar, context.groupId, context.branchId, messageId].join('\u001f');
    if (regenerationBusyKeys.has(operationKey)) {
        return;
    }

    // The thread and branch this regeneration is for, read now. An image refusal that arrives after the person has moved on still belongs to it.
    const originBranch = getConversationThreadStore(context.avatar, { create: false, groupId: context.groupId, personaId: context.personaId })?.branches?.[context.branchId];
    const origin = conversationImageOrigin({ avatar: context.avatar, groupId: context.groupId, personaId: context.personaId, branchId: context.branchId,
        lifetimeSeed: originBranch?.lifetimeSeed, createdAt: originBranch?.createdAt }, getCurrentUserHandle());
    const sourceMessages = context.messages.slice(0, index + 1);
    const assistantContext = { character: getCharacterForAvatar(speakerAvatar), messages: sourceMessages.slice(0, -1).map(message => ({ role: message.role, mes: message.mes })) };
    const account = getCurrentUserHandle();
    regenerationBusyKeys.add(operationKey);
    const operation = beginConversationGenerationOperation();
    scheduleInterfaceRefresh({ syncControls: false });

    try {
        const bindingContext = await captureConversationTextBinding({ avatar: context.avatar, speakerAvatar, branchId: context.branchId,
            groupId: context.groupId, personaId: context.personaId, messages: sourceMessages });
        const prompt = await buildConversationPromptMessages(
            sourceMessages.slice(0, -1),
            '[System directive: Regenerate the selected Conversation reply. Keep the same speaker, casual DM style, and current context. Output only the replacement message.]',
            speakerName,
            { groupId: context.groupId, personaId: context.personaId },
        );
        // Size the World Info budget from the speaker's real context window, as the server paths do.
        const contextLimit = Number(bindingContext.bindingRequest?.contextLimits?.[speakerAvatar]) - getConversationReplyMaxTokens(settings);
        const speakerCard = getCharacterForAvatar(speakerAvatar) ?? (speakerAvatar ? { avatar: speakerAvatar } : null);
        const linkedBooks = speakerCard
            ? listLorebookLinks({ cards: [speakerCard], charLore: world_info?.charLore ?? [] }).map(link => link.name)
            : [];
        const lorebook = await fetchConversationLorebook(settings, speakerAvatar, sourceMessages.slice(0, -1), {
            personaId: context.personaId, account: getCurrentUserHandle(), maxContext: contextLimit > 0 ? contextLimit : undefined, linkedBooks });
        await loadConversationSpeakerCard(speakerAvatar, account);
        const systemPrompt = await buildConversationSystemPrompt(settings, speakerAvatar, {
            threadAvatar: context.avatar,
            branchId: context.branchId,
            groupId: context.groupId,
            personaId: context.personaId,
            lorebook,
        });
        const outcome = await withTypingParticipant(
            { avatar: speakerAvatar, name: speakerName },
            () => submitConversationRewrite('regenerate', messageId, {
                prompt,
                systemPrompt,
                responseLength: getConversationReplyMaxTokens(settings),
                trimNames: true,
                cacheScope: 'conversation-mode',
                scope: { avatar: context.avatar, speakerAvatar, branchId: context.branchId, groupId: context.groupId, personaId: context.personaId },
                bindingContext,
            }, assistantContext),
            context.avatar,
            { branchId: context.branchId, groupId: context.groupId, personaId: context.personaId },
        );
        if (!outcome) {
            globalThis.toastr?.info?.('The new reply is still being written on the server. It appears here when it is saved.');
            return;
        }
        globalThis.toastr?.success?.('Message regenerated.');
    } catch (error) {
        reportConversationGenerationError('regenerate', error, { level: 'warning', origin });
    } finally {
        regenerationBusyKeys.delete(operationKey);
        endConversationGenerationOperation(operation);
        scheduleInterfaceRefresh({ syncControls: false });
    }
}

export async function branchConversationFromMessage(messageId) {
    const account = getCurrentUserHandle();
    const context = getConversationMessageById(messageId);
    if (!context) {
        return;
    }

    const index = context.messages.findIndex(item => item.id === messageId);
    if (index < 0) {
        return;
    }

    const sourceBranch = getActiveConversationBranch(context.avatar, {
        branchId: context.branchId,
        create: false,
        groupId: context.groupId,
        personaId: context.personaId,
    });
    if (!sourceBranch) {
        return;
    }

    const branch = createConversationBranch(`Branch ${getConversationBranches(context.avatar, { groupId: context.groupId }).length + 1}`);
    branch.messages = context.messages.slice(0, index + 1).map(item => ({ ...item, extra: { ...(item.extra || {}) } }));
    branch.preview = getConversationMessagePreviewText(branch.messages[branch.messages.length - 1]) || 'Conversation ready';
    branch.updatedAt = Date.now();
    if (sourceBranch.memorySummary) {
        branch.memorySummary = sourceBranch.memorySummary;
        branch.memoryMessageCount = sourceBranch.memoryMessageCount;
    }
    const store = getConversationThreadStore(context.avatar, { groupId: context.groupId, personaId: context.personaId });
    if (!store) {
        return;
    }

    store.branches[branch.id] = branch;
    store.activeBranchId = branch.id;
    const group = context.groupId ? getConversationGroupById(context.groupId, { personaId: context.personaId }) : null;
    if (group?.is_conversation_group) {
        group.updatedAt = Date.now();
    }
    persistConversationStore();
    window.dispatchEvent(new CustomEvent('sb:open-conversation-workspace', {
        detail: {
            avatar: context.avatar,
            branchId: branch.id,
            groupId: context.groupId || null,
            personaId: context.personaId,
            showToast: false,
        },
    }));
    scheduleTimelineRender();
    schedulePalsRailRender();

    if (context.message.role !== 'user') {
        return;
    }

    const replyText = String(context.message.mes || '').trim() || getConversationAttachmentSummary(context.message);
    // The new branch must exist on the server before the reply is accepted,
    // because the server captures the branch by its creation identity.
    await flushConversationStore(account);
    if (!replyText) {
        return;
    }
    window.dispatchEvent(new CustomEvent('sb:queue-conversation-reply', {
        detail: {
            avatar: context.avatar,
            branchId: branch.id,
            groupId: context.groupId || null,
            messageIds: [context.message.id],
            personaId: context.personaId,
            text: replyText,
            createdAt: Date.now(),
            force: true,
            submissionKey: createConversationSubmissionKey('branch'),
            account,
        },
    }));
}

export async function quickConversationSelfie() {
    const avatar = getCurrentCharAvatar();
    if (!avatar) {
        globalThis.toastr?.warning?.('Pick a DM first.');
        return;
    }

    const groupId = getConversationGroupIdForAvatar(avatar);
    const personaId = getConversationPersonaId();
    const branchId = getConversationThreadStore(avatar, { create: false, groupId, personaId })?.activeBranchId || '';
    const context = globalThis.prompt?.(t`Describe the selfie context`, 'a casual selfie in the current DM conversation');
    if (typeof context !== 'string') {
        return;
    }

    await requestConversationSelfie({ avatar, branchId, groupId, personaId, context: context.trim() });
}

export async function generateConversationSelfieFromMessageCommand(messageId, selfieIndex = 0) {
    const context = getConversationMessageById(messageId);
    if (!context || !context.message || ['user', 'system'].includes(context.message.role || '')) {
        return;
    }

    const requests = getConversationSelfieCommandRequests(context.message);
    const request = requests[Number(selfieIndex) || 0];
    if (!request) {
        globalThis.toastr?.warning?.('No selfie request found on this message.');
        return;
    }

    const speakerAvatar = context.message.role === 'partner'
        ? context.message.extra?.partner_avatar || context.avatar
        : context.avatar;
    await requestConversationSelfie({
        avatar: context.avatar,
        speakerAvatar,
        branchId: context.branchId,
        groupId: context.groupId,
        personaId: context.personaId,
        context: request.context,
        sourceMessageId: String(context.message.id || ''),
    });
}

export async function quickConversationReminder() {
    const avatar = getCurrentCharAvatar();
    if (!avatar) {
        return;
    }

    const groupId = getConversationGroupIdForAvatar(avatar);
    const personaId = getConversationPersonaId();
    const branchId = getConversationThreadStore(avatar, { create: false, groupId, personaId })?.activeBranchId || '';
    const delay = globalThis.prompt?.(t`When should the reminder fire?`, '1h');
    if (typeof delay !== 'string' || !delay.trim()) {
        return;
    }

    const memo = globalThis.prompt?.(t`Reminder text`, 'Reply to this later');
    if (typeof memo !== 'string') {
        return;
    }

    addConversationReminder(avatar, groupId, delay, memo, { branchId, personaId });
}

export function updateConversationNotificationSettingsVisibility() {
    const muted = document.getElementById('sb_conv_notifications_muted');
    const priority = document.getElementById('sb_conv_notification_priority');
    const shouldDisablePriority = muted instanceof HTMLInputElement && muted.checked;
    if (priority instanceof HTMLSelectElement) {
        priority.disabled = shouldDisablePriority;
    }
}

export function normalizeConversationReactionLabel(reaction) {
    return CONVERSATION_REACTION_LABELS[reaction] || reaction;
}

export function getConversationMentionTargets(avatar = getCurrentCharAvatar()) {
    if (!avatar) {
        return [];
    }

    const groupId = getConversationGroupIdForAvatar(avatar);
    return getConversationParticipants(avatar, getSettings(avatar, { groupId }), { groupId })
        .filter(character => character?.avatar && character.name);
}

export function collectMentionTextNodes(node, nodes = []) {
    if (!node) {
        return nodes;
    }

    if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue?.includes('@')) {
            nodes.push(node);
        }
        return nodes;
    }

    if (node instanceof HTMLElement && node.matches('a, code, pre, .sb-conversation-mention')) {
        return nodes;
    }

    node.childNodes.forEach(child => collectMentionTextNodes(child, nodes));
    return nodes;
}

export function highlightConversationMentions(container, avatar = getCurrentCharAvatar()) {
    if (!(container instanceof HTMLElement)) {
        return;
    }

    const handles = [];
    for (const character of getConversationMentionTargets(avatar)) {
        for (const handle of getCharacterMentionHandles(character)) {
            if (!handles.includes(handle)) {
                handles.push(handle);
            }
        }
    }

    if (!handles.length) {
        return;
    }

    const mentionRe = new RegExp(`(^|[^a-z0-9_])(${handles.sort((left, right) => right.length - left.length).map(escapeRegExp).join('|')})(?=$|[^a-z0-9_])`, 'gi');
    for (const textNode of collectMentionTextNodes(container)) {
        const value = textNode.nodeValue || '';
        mentionRe.lastIndex = 0;
        if (!mentionRe.test(value)) {
            continue;
        }

        mentionRe.lastIndex = 0;
        const fragment = document.createDocumentFragment();
        let lastIndex = 0;
        let match;
        while ((match = mentionRe.exec(value)) !== null) {
            const prefix = match[1] || '';
            const mention = match[2] || '';
            const mentionStart = match.index + prefix.length;
            if (mentionStart > lastIndex) {
                fragment.appendChild(document.createTextNode(value.slice(lastIndex, mentionStart)));
            }

            const tag = document.createElement('span');
            tag.className = 'sb-conversation-mention';
            tag.textContent = mention;
            fragment.appendChild(tag);
            lastIndex = mentionStart + mention.length;
        }

        if (lastIndex < value.length) {
            fragment.appendChild(document.createTextNode(value.slice(lastIndex)));
        }
        textNode.parentNode?.replaceChild(fragment, textNode);
    }
}

export function buildSettingsDrawerHtml() {
    const avatar = getCurrentCharAvatar();
    const groupId = getConversationGroupIdForAvatar(avatar);
    const settings = getSettings(avatar, { groupId });
    const isGroupConversation = Boolean(groupId);
    const drawerTitle = isGroupConversation ? 'Group controls' : 'DM controls';
    const proactiveTitle = isGroupConversation
        ? 'Let group members message you first based on the group schedule and mood'
        : 'Let the character message you first based on their schedule and mood';
    const proactiveLabel = isGroupConversation ? 'Let group members message me first' : 'Let this character message me first';
    const proactiveHint = isGroupConversation
        ? 'These proactive controls apply only to this group Conversation, not solo DMs.'
        : 'Max reply tokens is the generation budget for each Conversation reply. Raise it if messages cut off mid-thought.';
    const relatedMemoryLabel = isGroupConversation ? 'Remember solo DMs in this group DM' : 'Remember group DMs in this solo DM';
    const relatedMemoryHint = isGroupConversation
        ? 'When enabled, this group DM can reference saved memory from this character\'s solo DM.'
        : 'When enabled, this solo DM can reference saved memory from group DMs that include this character.';
    return `
        <div class="sb-conversation-settings-header">
            <div>
                <div class="sb-conversation-settings-kicker">Conversation Mode</div>
                <div class="sb-conversation-settings-title">${drawerTitle}</div>
            </div>
            <button type="button" class="menu_button menu_button_icon" data-sb-conversation-action="close-settings" title="Close Conversation settings" aria-label="Close Conversation settings">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </div>
        <div class="sb-conversation-settings-body">
            <div class="sb-conversation-settings-layout">
                <div class="sb-conversation-settings-mobile-select">
                    <label for="sb_conv_settings_section">Settings section</label>
                    <select id="sb_conv_settings_section" class="text_pole textarea_compact" data-sb-conversation-settings-navigation aria-label="Conversation settings section">
                        <option value="presence">Presence</option>
                        <option value="timing">Timing</option>
                        <option value="memory">Memory</option>
                        <option value="prompt-context">Prompt &amp; context</option>
                        <option value="media-actions">Media &amp; actions</option>
                    </select>
                </div>
                <nav class="sb-conversation-settings-nav" aria-label="Conversation settings sections">
                    <button type="button" data-sb-conversation-settings-section="presence" aria-controls="sb_conv_settings_detail">Presence</button>
                    <button type="button" data-sb-conversation-settings-section="timing" aria-controls="sb_conv_settings_detail">Timing</button>
                    <button type="button" data-sb-conversation-settings-section="memory" aria-controls="sb_conv_settings_detail">Memory</button>
                    <button type="button" data-sb-conversation-settings-section="prompt-context" aria-controls="sb_conv_settings_detail">Prompt &amp; context</button>
                    <button type="button" data-sb-conversation-settings-section="media-actions" aria-controls="sb_conv_settings_detail">Media &amp; actions</button>
                </nav>
                <div id="sb_conv_settings_detail" class="sb-conversation-settings-detail neconyan-cat-panel">
                    <h3 class="sb-conversation-settings-detail-title">Presence</h3>
            <div class="sb-settings-group" data-conversation-settings-section="presence">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-signal" aria-hidden="true"></i><span>Presence & Availability</span></h4>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_availability">Status</label>
                    <select id="sb_conv_availability" class="text_pole textarea_compact wide100p">
                        <option value="online">Online</option>
                        <option value="idle">Idle</option>
                        <option value="dnd">Do Not Disturb</option>
                        <option value="offline">Offline</option>
                    </select>
                </div>
                <div class="sb-conversation-field-stack">
                    <label>User Idle Actions <span class="sb-conversation-setting-scope">Global</span></label>
                    <div class="sb-conversation-idle-actions">
                        <label class="checkbox_label" title="After the user has been quiet, send a check-in tied to the current conversation.">
                            <input id="sb_conv_idle_followup" type="checkbox" />
                            <span>Send auto follow-up</span>
                        </label>
                        <label class="checkbox_label" title="After a longer quiet stretch, start a casual new topic or send an ambient thought.">
                            <input id="sb_conv_idle_spontaneous" type="checkbox" />
                            <span>Spontaneous ping</span>
                        </label>
                    </div>
                    <p class="sb-conversation-field-hint">Follow-ups react to silence in the current thread. Spontaneous pings can start a fresh thought; when both are enabled, pings wait for a longer quiet stretch.</p>
                </div>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_idle_limit">Idle Minimum (minutes)</label>
                    <input id="sb_conv_idle_limit" class="text_pole textarea_compact wide100p" type="number" min="1" max="1440" step="1" value="15" />
                </div>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_offline_message">Offline/DND Auto-responder</label>
                    <input id="sb_conv_offline_message" class="text_pole textarea_compact wide100p" type="text" placeholder="[{{user}} is currently offline. Leave a message!]" />
                </div>
                <div class="sb-conversation-field-stack">
                    <label>DM Notifications</label>
                    <div class="sb-conversation-notification-grid">
                        <label class="checkbox_label" title="Keep unread badges but suppress sounds and popups for this Conversation.">
                            <input id="sb_conv_notifications_muted" type="checkbox" />
                            <span>Mute this DM</span>
                        </label>
                        <label class="sb-conversation-field-stack" for="sb_conv_notification_priority">
                            <span>Priority</span>
                            <select id="sb_conv_notification_priority" class="text_pole textarea_compact wide100p">
                                <option value="normal">Normal</option>
                                <option value="silent">Silent</option>
                                <option value="priority">Priority</option>
                            </select>
                        </label>
                        <label class="sb-conversation-field-stack" for="sb_conv_quiet_hours_start">
                            <span>Quiet start</span>
                            <input id="sb_conv_quiet_hours_start" class="text_pole textarea_compact wide100p sb-conversation-quiet-time-input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="HH:MM" />
                        </label>
                        <label class="sb-conversation-field-stack" for="sb_conv_quiet_hours_end">
                            <span>Quiet end</span>
                            <input id="sb_conv_quiet_hours_end" class="text_pole textarea_compact wide100p sb-conversation-quiet-time-input" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="HH:MM" />
                        </label>
                    </div>
                    <p class="sb-conversation-field-hint">Unread badges still update while muted or inside quiet hours.</p>
                </div>
            </div>
            <div class="sb-settings-group" data-conversation-settings-section="timing">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-calendar-days" aria-hidden="true"></i><span>Character Schedule</span></h4>
                <p class="sb-conversation-field-hint">Auto-generate a weekly schedule using the current active connection profile and selected model. This informs when the character is available to chat.</p>
                <div class="sb-conversation-field-stack">
                    <div class="sb-conversation-field-row" style="gap: 8px;">
                        <button type="button" class="menu_button sb-conversation-generate-schedule" data-sb-conversation-action="generate-schedule" style="flex: 1;">
                            <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i><span>Generate schedule</span>
                        </button>
                        <button type="button" class="menu_button" data-sb-conversation-action="edit-schedule" style="flex: 1;">
                            <i class="fa-solid fa-pencil" aria-hidden="true"></i><span>Edit schedule</span>
                        </button>
                    </div>
                    <div class="sb-conversation-schedule-display" id="sb_conv_schedule_display" aria-live="polite"></div>
                    <input id="sb_conv_auto_schedule" type="hidden" value="${escapeHtmlAttribute(settings.auto_schedule)}" />
                </div>
            </div>
            <div class="sb-settings-group" data-conversation-settings-section="timing">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-comment-dots" aria-hidden="true"></i><span>Proactive Messaging</span></h4>
                <label class="checkbox_label" title="${escapeHtmlAttribute(proactiveTitle)}">
                    <input id="sb_conv_proactive_messaging" type="checkbox" />
                    <span>${proactiveLabel}</span>
                </label>
                <div class="sb-conversation-proactive-inputs">
                    <div class="sb-conversation-field-stack">
                        <label for="sb_conv_inactivity_threshold">Patience (mins)</label>
                        <input id="sb_conv_inactivity_threshold" class="text_pole textarea_compact wide100p" type="number" min="15" max="360" step="5" value="120" />
                    </div>
                    <div class="sb-conversation-field-stack">
                        <label for="sb_conv_max_followups">Max follow-ups</label>
                        <input id="sb_conv_max_followups" class="text_pole textarea_compact wide100p" type="number" min="1" max="3" step="1" value="3" />
                    </div>
                    <div class="sb-conversation-field-stack">
                        <label for="sb_conv_talkativeness">Talkativeness</label>
                        <input id="sb_conv_talkativeness" class="text_pole textarea_compact wide100p" type="number" min="0" max="100" step="5" value="50" />
                    </div>
                    <div class="sb-conversation-field-stack">
                        <label for="sb_conv_reply_delay_multiplier">Reply delay</label>
                        <input id="sb_conv_reply_delay_multiplier" class="text_pole textarea_compact wide100p" type="number" min="0" max="300" step="10" value="100" />
                    </div>
                    <div class="sb-conversation-field-stack">
                        <label for="sb_conv_reply_max_tokens">Max reply tokens</label>
                        <input id="sb_conv_reply_max_tokens" class="text_pole textarea_compact wide100p" type="number" min="64" max="64000" step="64" value="16000" />
                    </div>
                </div>
                <p class="sb-conversation-field-hint">${proactiveHint}</p>
                <label class="checkbox_label" for="sb_conv_streaming">
                    <input id="sb_conv_streaming" type="checkbox" />
                    <span>Streaming</span>
                </label>
                <p class="sb-conversation-field-hint">Show reply text as it arrives. Token counts update either way.</p>
                <div class="sb-conversation-field-row">
                    <label class="checkbox_label" title="Let the character turn [selfie: prompt] into a Quick Image Gen request">
                        <input id="sb_conv_selfie_command_enabled" type="checkbox" />
                        <span>Selfies through Quick Image Gen ([selfie])</span>
                    </label>
                    <label class="checkbox_label" title="Let the character update its current availability/activity through [schedule_update]">
                        <input id="sb_conv_schedule_command_enabled" type="checkbox" />
                        <span>Character status updates ([schedule_update])</span>
                    </label>
                </div>
                <p class="sb-conversation-field-hint">Selfie commands are hidden from the chat and sent as image prompts. Schedule updates let the character adjust what they are doing now.</p>
            </div>
            <div class="sb-settings-group" data-conversation-settings-section="memory">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-brain" aria-hidden="true"></i><span>Chat Memories</span></h4>
                <p class="sb-conversation-field-hint">Persistent notes the LLM writes for continuity. They survive deleted chats and only clear when you use Clear memory.</p>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_memory_summary">Conversation memory</label>
                    <textarea id="sb_conv_memory_summary" class="text_pole textarea_compact wide100p sb-conversation-memory-summary" rows="5" readonly placeholder="No memory summary yet. It appears after enough messages, or you can refresh it manually once this Conversation has chat history."></textarea>
                    <p id="sb_conv_memory_meta" class="sb-conversation-field-hint sb-conversation-memory-meta"></p>
                </div>
                <div class="sb-conversation-field-row sb-conversation-memory-actions">
                    <button type="button" class="menu_button" data-sb-conversation-action="create-memory">
                        <i class="fa-solid fa-plus" aria-hidden="true"></i><span>Create memory</span>
                    </button>
                    <button type="button" class="menu_button" data-sb-conversation-action="refresh-memory">
                        <i class="fa-solid fa-rotate" aria-hidden="true"></i><span>Refresh memory</span>
                    </button>
                    <button type="button" class="menu_button" data-sb-conversation-action="clear-memory">
                        <i class="fa-solid fa-eraser" aria-hidden="true"></i><span>Clear memory</span>
                    </button>
                </div>
                <input id="sb_conv_copy_memory_to_new_branch" type="checkbox" hidden />
                <p class="sb-conversation-field-hint">Memory is kept across new chats and deleted histories until you clear it.</p>
                <label class="checkbox_label" title="Share saved memory summaries between this character's solo and group Conversation threads">
                    <input id="sb_conv_include_related_memory" type="checkbox" />
                    <span>${relatedMemoryLabel}</span>
                </label>
                <p class="sb-conversation-field-hint">${relatedMemoryHint}</p>
            </div>
            <div class="sb-settings-group" data-conversation-settings-section="timing">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-clock" aria-hidden="true"></i><span>Manual Scheduling (optional)</span></h4>
                <p class="sb-conversation-field-hint">Use this for fixed-time check-ins. Weekly slots decide when messages can happen; cooldown prevents repeated sends too close together.</p>
                <div class="sb-conversation-field-row">
                    <label class="checkbox_label" title="Enable autonomous scheduled messages">
                        <input id="sb_conv_auto_message" type="checkbox" />
                        <span>Enable Scheduling</span>
                    </label>
                    <label class="checkbox_label sb-conversation-inline-number" title="Auto-message minimum delay/cooldown in seconds">
                        <span>Cooldown</span>
                        <input id="sb_conv_cooldown" class="text_pole textarea_compact widthUnset" type="number" min="10" max="9999" step="1" value="60" />
                        <span class="auto_mode_delay_unit">secs</span>
                    </label>
                </div>
                <div class="sb-conversation-field-stack">
                    <label>Weekly Schedule</label>
                    <div class="sb-conversation-weekly-schedule" id="sb_conv_weekly_schedule_editor"></div>
                    <button type="button" class="menu_button sb-conversation-weekly-add" data-sb-conversation-action="weekly-add">
                        <i class="fa-solid fa-plus" aria-hidden="true"></i><span>Add weekly slot</span>
                    </button>
                    <input id="sb_conv_weekly_schedule" type="hidden" value="${escapeHtmlAttribute(settings.weekly_schedule)}" />
                </div>
            </div>
            <div class="sb-settings-group" data-conversation-settings-section="prompt-context">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-scroll" aria-hidden="true"></i><span>Prompts & Formats</span></h4>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_chatroom_prompt">Conversation instructions</label>
                    <textarea id="sb_conv_chatroom_prompt" class="text_pole textarea_compact autoSetHeight wide100p" rows="3" placeholder="Write the instructions for this conversation."></textarea>
                    <button type="button" class="menu_button sb-conversation-reset-prompt" data-sb-conversation-action="reset-prompt" style="margin-top: 4px; align-self: flex-start; padding: 4px 8px; font-size: var(--sb-type-meta);">
                        <i class="fa-solid fa-rotate-left" aria-hidden="true"></i><span>Reset to default</span>
                    </button>
                </div>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_custom_instructions">Custom Instructions <span class="sb-conversation-setting-scope">Global</span></label>
                    <textarea id="sb_conv_custom_instructions" class="text_pole textarea_compact autoSetHeight wide100p" rows="3" placeholder="Type any custom instructions or guidelines here..."></textarea>
                    <p class="sb-conversation-field-hint">Applies to every solo and group Conversation DM.</p>
                </div>
                <div class="sb-conversation-field-stack">
                    <div class="sb-conversation-field-row" style="align-items: center; gap: 8px;">
                        <label class="checkbox_label" title="Apply the global Grounded Dialogue Rules block to Conversation Mode prompts." style="flex: 1; min-width: 0;">
                            <input id="sb_conv_grounded_dialogue_rules_enabled" type="checkbox" />
                            <span>Grounded Dialogue Rules <span class="sb-conversation-setting-scope">Global</span></span>
                        </label>
                        <button type="button" class="menu_button menu_button_icon" data-sb-conversation-action="edit-grounded-dialogue-rules" title="Edit Grounded Dialogue Rules" aria-label="Edit Grounded Dialogue Rules">
                            <i class="fa-solid fa-pencil" aria-hidden="true"></i>
                        </button>
                    </div>
                    <textarea id="sb_conv_grounded_dialogue_rules" hidden></textarea>
                    <p class="sb-conversation-field-hint">Optional anti-cliché style guard. Use the pencil to edit the full rules without expanding this drawer.</p>
                </div>
                <label class="checkbox_label" title="Enable additional characters in the chat to chime in">
                    <input id="sb_conv_multi_char" type="checkbox" />
                    <span>Add additional members in the chat</span>
                </label>
                <div id="sb_conv_group_members_wrapper" class="sb-conversation-field-stack">
                    <div class="sb-conversation-field-stack" style="margin: 0; padding: 0;">
                        <label>Group DM Members</label>
                        <p class="sb-conversation-field-hint" id="sb_conv_group_members_hint">Selected characters are considered part of this Conversation thread. Type @Name, such as @Kaveh, to tag them. Autonomous character-to-character chat uses this same group list.</p>
                        <input type="text" id="sb_conv_multi_char_search" class="text_pole textarea_compact wide100p" placeholder="Search group members..." style="margin-bottom: 8px;" />
                        <div class="sb-conversation-partner-list" id="sb_conv_chiming_partner_list">${buildChimingPartnerOptions(settings.multi_char_names)}</div>
                        <input id="sb_conv_multi_char_names" type="hidden" value="${escapeHtmlAttribute(settings.multi_char_names)}" />
                    </div>
                    <label class="checkbox_label" title="Allow enabled characters to chat with each other autonomously in this thread">
                        <input id="sb_conv_auto_character_chat" type="checkbox" />
                        <span>Allow characters to talk to each other</span>
                    </label>
                    <label class="checkbox_label sb-conversation-inline-number" title="Minimum time between autonomous character-to-character messages in this Conversation thread">
                        <span>Character chat cooldown</span>
                        <input id="sb_conv_auto_chat_cooldown" class="text_pole textarea_compact widthUnset" type="number" min="1" max="1440" step="1" value="${DEFAULT_AUTO_CHAT_COOLDOWN}" />
                        <span class="auto_mode_delay_unit">mins</span>
                    </label>
                </div>
                <label class="checkbox_label" title="Allow this character to privately react to the current roleplay or group chat">
                    <input id="sb_conv_roleplay_reactions" type="checkbox" />
                    <span>React to current roleplay</span>
                </label>
            </div>
            <div class="sb-settings-group" data-conversation-settings-section="prompt-context">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-book-atlas" aria-hidden="true"></i><span>Context Overrides</span></h4>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_lorebook_override">Lorebook Override</label>
                    <select id="sb_conv_lorebook_override" class="text_pole textarea_compact wide100p">
                        ${buildLorebookOptions(settings.lorebook_override)}
                    </select>
                </div>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_connection_profile">Connection Profile <span class="sb-conversation-setting-scope">Global</span></label>
                    <select id="sb_conv_connection_profile" class="text_pole textarea_compact wide100p">
                        ${buildConnectionProfileOptions(settings.connection_profile)}
                    </select>
                    <p class="sb-conversation-field-hint">Used for all Conversation Mode generations unless left on the current active connection.</p>
                </div>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_authors_note">Author's Note Override</label>
                    <textarea id="sb_conv_authors_note" class="text_pole textarea_compact autoSetHeight wide100p" rows="2" placeholder="[Author's Note: Keep responses short, direct, and conversational as if chatting in a DM.]"></textarea>
                </div>
            </div>
            <div class="sb-settings-group" data-conversation-settings-section="media-actions">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-image" aria-hidden="true"></i><span>Image Generation</span></h4>
                <label class="checkbox_label" title="Enable in-chat image generation via Quick Image Gen">
                    <input id="sb_conv_image_gen_enabled" type="checkbox" />
                    <span>Enable chatroom image generation (Quick Image Gen)</span>
                </label>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_image_gen_prompt_template">Image Prompt Template</label>
                    <input id="sb_conv_image_gen_prompt_template" type="text" class="text_pole wide100p" placeholder="a photo of {{char}}, {{scene}}" />
                </div>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_image_gen_negative">Negative Prompt</label>
                    <input id="sb_conv_image_gen_negative" type="text" class="text_pole wide100p" placeholder="blurry, distorted" />
                </div>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_image_gen_cooldown">Image Cooldown (minutes)</label>
                    <input id="sb_conv_image_gen_cooldown" type="number" min="0" max="1440" step="1" class="text_pole wide100p" value="10" />
                </div>
                <label class="checkbox_label" title="Character spontaneously generates selfies during the conversation">
                    <input id="sb_conv_spontaneous_selfies" type="checkbox" />
                    <span>Enable Spontaneous Selfies</span>
                </label>
                <div class="sb-conversation-field-stack">
                    <label for="sb_conv_selfie_prompt">Selfie Prompt Template</label>
                    <input id="sb_conv_selfie_prompt" type="text" class="text_pole wide100p" placeholder="raw photo, selfie of {{char}}" />
                </div>
            </div>
            <div class="sb-settings-group" data-conversation-settings-section="media-actions">
                <h4 class="sb-settings-group-title"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i><span>Message actions</span></h4>
                <label class="checkbox_label" title="Show an edit button beside each message">
                    <input id="sb_conv_editable_messages" type="checkbox" />
                    <span>Show edit buttons</span>
                </label>
                <label class="checkbox_label" title="Show a button that uses AI to rewrite a character reply">
                    <input id="sb_conv_prose_polisher" type="checkbox" />
                    <span>Show AI rewrite buttons</span>
                </label>
            </div>
                </div>
            </div>
        </div>
    `;
}

function bindConversationChromeControlsAsync(sheld) {
    void import('./chrome.js')
        .then(({ bindConversationChromeControls }) => bindConversationChromeControls(sheld))
        .catch(error => console.warn('Conversation Mode: could not bind chrome controls', error));
}

export function ensureConversationChrome() {
    const sheld = document.getElementById('sheld');
    const chatElement = document.getElementById('chat');
    if (!(sheld instanceof HTMLElement) || !(chatElement instanceof HTMLElement)) {
        return null;
    }

    let header = document.getElementById(CHROME_IDS.header);
    if (!(header instanceof HTMLElement)) {
        header = document.createElement('div');
        header.id = CHROME_IDS.header;
        header.hidden = true;
        header.innerHTML = `
            <button id="${CHROME_IDS.palsToggle}" type="button" class="menu_button menu_button_icon" data-sb-conversation-action="toggle-pals" title="Pals" aria-label="Pals">
                <i class="fa-solid fa-address-book" aria-hidden="true"></i><span>Pals</span>
                <span class="sb-conversation-pals-toggle-badge" hidden></span>
            </button>
            <div class="sb-conversation-header-avatar" data-sb-conversation-participants></div>
            <div class="sb-conversation-header-copy">
                <div class="sb-conversation-header-kicker">Conversation</div>
                <div class="sb-conversation-header-name" data-sb-conversation-name>Conversation</div>
                <div class="sb-conversation-header-status" data-sb-conversation-status>Available for live DM replies.</div>
                <div class="sb-conversation-connection-notice" data-sb-conversation-connection-notice role="status" hidden>
                    <strong>Model not connected</strong>
                    <span>Replies use the selected Conversation profile when one is set.</span>
                    <button type="button" class="sb-conversation-connection-link" data-sb-conversation-action="open-connections">Open Connections</button>
            </div>
            </div>
            <div class="sb-conversation-header-actions">
                <button type="button" class="menu_button menu_button_icon sb-conversation-header-add-member" data-sb-conversation-action="open-add-member" title="Add member to Conversation" aria-label="Add member to Conversation" hidden>
                    <i class="fa-solid fa-user-plus" aria-hidden="true"></i><span data-sb-member-label="add">Add member</span><span data-sb-member-label="edit" hidden>Edit members</span>
                </button>
                <button type="button" class="menu_button menu_button_icon" data-sb-conversation-action="new-chat" title="New branch" aria-label="New branch">
                    <i class="fa-solid fa-code-branch" aria-hidden="true"></i>
                    <span>New branch</span>
                </button>
                <button type="button" class="menu_button menu_button_icon sb-conversation-header-settings" data-sb-conversation-action="open-settings" title="DM settings" aria-label="DM settings">
                    <i class="fa-solid fa-gear" aria-hidden="true"></i><span>DM settings</span>
                </button>
            </div>
        `;
        sheld.insertBefore(header, chatElement);
    }

    let stage = document.getElementById(CHROME_IDS.stage);
    if (!(stage instanceof HTMLElement)) {
        stage = document.createElement('section');
        stage.id = CHROME_IDS.stage;
        stage.hidden = true;
        stage.setAttribute('aria-label', 'Conversation messages');
        stage.innerHTML = `
            <div id="${CHROME_IDS.timeline}" class="sb-conversation-timeline" role="log" aria-live="polite"></div>
            <div id="${CHROME_IDS.tools}" class="sb-conversation-tools" aria-label="Conversation tools">
                <div class="sb-conversation-channel-tabs" role="tablist" aria-label="Conversation filters">
                    <button type="button" class="sb-conversation-channel-tab" data-sb-conversation-action="set-channel" data-channel="main" aria-pressed="true">Main</button>
                    <button type="button" class="sb-conversation-channel-tab" data-sb-conversation-action="set-channel" data-channel="pinned" aria-pressed="false">Pins</button>
                    <button type="button" class="sb-conversation-channel-tab" data-sb-conversation-action="set-channel" data-channel="selfies" aria-pressed="false">Selfies</button>
                    <button type="button" class="sb-conversation-channel-tab" data-sb-conversation-action="set-channel" data-channel="media" aria-pressed="false">Files</button>
                    <button type="button" class="sb-conversation-channel-tab" data-sb-conversation-action="set-channel" data-channel="ooc" aria-pressed="false">OOC</button>
                    <button type="button" class="sb-conversation-channel-tab" data-sb-conversation-action="set-channel" data-channel="memories" aria-pressed="false">Memories</button>
                </div>
                <div class="sb-conversation-quick-actions" aria-label="Quick actions">
                    <button type="button" class="sb-conversation-tool-button" data-sb-conversation-action="quick-selfie" title="Generate a selfie from the current context">
                        <i class="fa-solid fa-camera" aria-hidden="true"></i><span>Selfie</span>
                    </button>
                    <button type="button" class="sb-conversation-tool-button" data-sb-conversation-action="quick-remind" title="Schedule a reminder in this DM">
                        <i class="fa-solid fa-bell" aria-hidden="true"></i><span>Remind</span>
                    </button>
                    <button type="button" class="sb-conversation-tool-button" data-sb-conversation-action="edit-schedule" title="Edit character schedule">
                        <i class="fa-solid fa-calendar-days" aria-hidden="true"></i><span>Schedule</span>
                    </button>
                    <button type="button" class="sb-conversation-tool-button" data-sb-conversation-action="quick-summarize" title="Refresh Conversation memory">
                        <i class="fa-solid fa-book-open" aria-hidden="true"></i><span>Summarize</span>
                    </button>
                    <button type="button" class="sb-conversation-tool-button" data-sb-conversation-action="force-response" title="Ask for reply even if the character is DND or offline">
                        <i class="fa-solid fa-bolt" aria-hidden="true"></i><span>Ask for reply</span>
                    </button>
                    <button type="button" class="sb-conversation-tool-button" data-sb-conversation-action="scratchpad" title="Plan this chat with Miso, Taro or Nori">
                        <i class="fa-solid fa-clipboard-list" aria-hidden="true"></i><span>Scratchpad</span>
                    </button>
                    <button type="button" class="sb-conversation-tool-button" data-sb-conversation-action="games" title="Play a game with this chat">
                        <i class="fa-solid fa-dice" aria-hidden="true"></i><span>Games</span>
                    </button>
                </div>
                <label class="sb-conversation-search-wrap" for="${CHROME_IDS.search}">
                    <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                    <span class="sr-only">Search Conversation messages</span>
                    <input id="${CHROME_IDS.search}" class="text_pole textarea_compact" type="search" placeholder="Search this DM" autocomplete="off" />
                </label>
            </div>
            <div id="${CHROME_IDS.dropHint}" class="sb-conversation-drop-hint" hidden>Drop files to attach</div>
            <form id="${CHROME_IDS.form}" class="sb-conversation-composer neconyan-cat-panel">
                <label class="sr-only" for="${CHROME_IDS.input}">Conversation message</label>
                <div id="${CHROME_IDS.replyPreview}" class="sb-conversation-reply-preview" hidden></div>
                <textarea id="${CHROME_IDS.input}" class="text_pole" rows="1" placeholder="Type your message..."></textarea>
                <div id="${CHROME_IDS.attachmentPreview}" class="sb-conversation-attachment-preview" hidden></div>
                <div class="sb-conversation-composer-actions">
                    <button id="sb_conversation_toggle_tools" type="button" class="menu_button menu_button_icon" data-sb-conversation-action="toggle-tools" title="Chat tools" aria-label="Chat tools">
                        <i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Chat tools</span>
                    </button>
                    <button id="${CHROME_IDS.attach}" type="button" class="menu_button menu_button_icon" data-sb-conversation-action="attach-file" title="Attach" aria-label="Attach">
                        <i class="fa-solid fa-paperclip" aria-hidden="true"></i><span>Attach</span>
                    </button>
                    <input id="${CHROME_IDS.fileInput}" class="displayNone" type="file" accept="${CONVERSATION_ATTACHMENT_ACCEPT}" multiple aria-label="Conversation attachments" />
                    <button id="${CHROME_IDS.send}" type="submit" class="menu_button menu_button_icon" title="Send" aria-label="Send">
                        <i class="fa-solid fa-paw" aria-hidden="true"></i>
                        <span>Send</span>
                    </button>
                </div>
            </form>
        `;
        sheld.insertBefore(stage, chatElement);
    }

    let palsRail = document.getElementById(CHROME_IDS.palsRail);
    if (!(palsRail instanceof HTMLElement)) {
        palsRail = document.createElement('aside');
        palsRail.id = CHROME_IDS.palsRail;
        palsRail.hidden = true;
        palsRail.setAttribute('aria-label', 'Conversation pals');
        palsRail.innerHTML = `
            <div class="sb-conversation-rail-header" style="position: relative;">
                <div>
                    <div class="sb-conversation-rail-kicker">Pals</div>
                </div>
                <div class="sb-conversation-rail-start-actions">
                    <button type="button" class="menu_button menu_button_icon sb-conversation-rail-new-button" data-sb-conversation-action="open-add-dm" title="Solo chat" aria-label="Solo chat">
                        <i class="fa-solid fa-user-plus" aria-hidden="true"></i><span>Solo chat</span>
                    </button>
                    <button type="button" class="menu_button menu_button_icon sb-conversation-rail-new-button" data-sb-conversation-action="open-new-group-chat" title="Group chat" aria-label="Group chat">
                        <i class="fa-solid fa-user-group" aria-hidden="true"></i><span>Group chat</span>
                    </button>
                    <button type="button" class="menu_button menu_button_icon sb-conversation-rail-new-button" data-sb-conversation-action="mark-all-read" title="Read all" aria-label="Read all">
                        <i class="fa-solid fa-check-double" aria-hidden="true"></i><span>Read all</span>
                    </button>
                    <button type="button" class="menu_button menu_button_icon sb-conversation-rail-close" data-sb-conversation-action="close-pals" title="Close" aria-label="Close">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i><span>Close</span>
                    </button>
                </div>
                <div id="sb_conversation_add_dm_picker" class="sb-conversation-add-dm-picker" style="position: absolute; inset-block-start: calc(100% + 4px); inset-inline-start: 12px; inset-inline-end: 12px; z-index: 95; padding: 10px; border-radius: var(--sb-radius-md); border: 1px solid var(--sb-shell-border); background-color: var(--SmartThemeBlurTintColor); backdrop-filter: blur(12px); box-shadow: 0 4px 20px var(--black50a);" hidden></div>
            </div>
            <div class="sb-conversation-rail-search" style="padding: 0 14px 8px;">
                <input type="text" id="sb_conversation_pals_search" class="text_pole textarea_compact wide100p" placeholder="Search direct messages..." style="font-size: var(--sb-type-meta);" />
            </div>
            <div id="${CHROME_IDS.palsList}" class="sb-conversation-pals-list"></div>
            <div id="sb_conversation_pals_filter_empty" class="sb-conversation-empty sb-conversation-filter-empty" hidden>
                <img class="sb-conversation-empty-illustration" src="/img/neconyan/curious-search.webp" alt="" width="536" height="510" aria-hidden="true" loading="lazy" decoding="async">
                <span>No pals match that search.</span>
            </div>
            <div id="${CHROME_IDS.railFooter}" class="sb-conversation-rail-footer">
                <div class="sb-conversation-rail-footer-avatar" data-sb-conversation-action="open-persona-picker" role="button" tabindex="0" title="Switch persona" aria-label="Switch persona">
                    <img id="sb_conv_footer_persona_avatar" alt="" width="34" height="34" loading="lazy" />
                    <span class="sb-conversation-status-dot sb-conversation-rail-footer-dot" data-status="online" aria-hidden="true"></span>
                    <div id="${CHROME_IDS.personaPicker}" class="sb-conversation-persona-picker" role="listbox" aria-label="Choose persona" hidden></div>
                </div>
                <div class="sb-conversation-rail-footer-copy">
                    <span id="sb_conv_footer_persona_name" class="sb-conversation-rail-footer-name"></span>
                    <span id="sb_conv_footer_user_status" class="sb-conversation-rail-footer-status"></span>
                </div>
                <div class="sb-conversation-rail-footer-actions">
                    <button type="button" class="menu_button menu_button_icon" data-sb-conversation-action="edit-user-persona-status" title="Edit persona status" aria-label="Edit persona status">
                        <i class="fa-solid fa-user-pen" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="menu_button menu_button_icon" data-sb-conversation-action="open-user-status-picker" title="Set your status" aria-label="Set your status" aria-haspopup="listbox">
                        <i class="fa-solid fa-circle-dot" aria-hidden="true"></i>
                    </button>
                    <div id="${CHROME_IDS.userStatusPicker}" class="sb-conversation-status-picker" role="listbox" aria-label="Set your status" hidden>
                        <button type="button" class="sb-conversation-status-option" data-status="online" data-sb-conversation-action="set-user-status" role="option">
                            <span class="sb-conversation-status-dot" data-status="online" aria-hidden="true"></span>Online
                        </button>
                        <button type="button" class="sb-conversation-status-option" data-status="idle" data-sb-conversation-action="set-user-status" role="option">
                            <span class="sb-conversation-status-dot" data-status="idle" aria-hidden="true"></span>Idle
                        </button>
                        <button type="button" class="sb-conversation-status-option" data-status="dnd" data-sb-conversation-action="set-user-status" role="option">
                            <span class="sb-conversation-status-dot" data-status="dnd" aria-hidden="true"></span>Do Not Disturb
                        </button>
                        <button type="button" class="sb-conversation-status-option" data-status="offline" data-sb-conversation-action="set-user-status" role="option">
                            <span class="sb-conversation-status-dot" data-status="offline" aria-hidden="true"></span>Invisible
                        </button>
                    </div>
                </div>
            </div>
        `;
        sheld.insertBefore(palsRail, header);
    }

    let backdrop = document.getElementById(CHROME_IDS.settingsBackdrop);
    if (!(backdrop instanceof HTMLElement)) {
        backdrop = document.createElement('div');
        backdrop.id = CHROME_IDS.settingsBackdrop;
        backdrop.hidden = true;
        sheld.appendChild(backdrop);
    }

    let drawer = document.getElementById(CHROME_IDS.settingsDrawer);
    if (!(drawer instanceof HTMLElement)) {
        drawer = document.createElement('aside');
        drawer.id = CHROME_IDS.settingsDrawer;
        drawer.hidden = true;
        drawer.setAttribute('role', 'dialog');
        drawer.setAttribute('aria-modal', 'true');
        drawer.setAttribute('aria-label', 'Conversation settings');
        drawer.innerHTML = buildSettingsDrawerHtml();
        sheld.appendChild(drawer);
    }

    bindConversationChromeControlsAsync(sheld);
    return { sheld, header, stage, palsRail, backdrop, drawer };
}

registerConversationRenderer('timeline', renderConversationTimeline);
