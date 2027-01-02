import { promptAttachmentHash } from '../prompt-media-client.js';
import { conversationImageOrigin, imageInputIssueDetail, isImageInputIssue } from '../prompt-media-policy.js';
import { getRequestHeaders, is_send_press } from '../../script.js';
import { isChatNavigationBlocked } from '../chat-navigation-flight.js';
import { holdSend, mayStartReply } from '../startup-gate.js';
import { t, translate } from '../i18n.js';
import { formatLocaleSlots } from '../localization-format.js';
import { shownError } from '../shown-error.js';
import { uiText } from '../ui-text.js';
import { getCurrentUserHandle } from '../user.js';
import { unconfirmedReplyNotice } from '../roleplay-reply-notice.js';
import { LOST_ANSWER_DELAYS, unconfirmedSubmissionError, waitForLostAnswer } from '../submission-outcome.js';
import { MEDIA_DISPLAY } from '../constants.js';
import {
    CHROME_IDS,
    CONVERSATION_ATTACHMENT_ALLOWED_EXTENSIONS,
    CONVERSATION_ATTACHMENT_MAX_BYTES,
    CONVERSATION_ATTACHMENT_MAX_FILES,
    SAFE_TOAST_OPTIONS,
} from './constants.js';
import {
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationThreadStore,
    getCurrentCharAvatar,
} from './context.js';
import { awaitReply } from './awaited-replies.js';
import { createConversationMessageAnchors, createConversationSubmissionKey, getConversationMessageRevision } from './message-identity-utils.js';
import { observeNativeConversationJob } from './native-jobs.js';
import { preflightConversationBinding } from './bindings.js';
import { getConversationPersonaName, getConversationScenarioAvatar } from './personas.js';
import { formatConversationFileSize } from './prompt.js';
import { scheduleInterfaceRefresh } from './render-scheduler.js';
import { escapeHtmlText } from './render-utils.js';
import { getSettings, saveSettings } from './settings-store.js';
import { formatPromptText } from './shared-helpers.js';
import { conversationState } from './state.js';
import { assertConversationAccount, flushConversationStore, refreshConversationStore } from './store-sync.js';
import {
    getConversationAttachmentSummary,
    getConversationFileAttachments,
    getConversationMediaAttachments,
    getConversationThread,
} from './thread-store.js';
import { clearConversationReplyTarget, getActiveConversationReplyTarget } from './timeline-render.js';
import { moveConversationTimelineWindowToLatest } from './timeline-window.js';
import { handleConversationSlashAction } from './timeline-slash-commands.js';
import { splitChatroomMessages } from './typing.js';

export function buildConversationUserMessageExtra(replyTarget = null, { personaId, avatar, groupId } = {}) {
    const scenarioAvatar = getConversationScenarioAvatar(personaId, { avatar, groupId });
    return {
        conversation_mode_user: true,
        ...(replyTarget ? { conversation_reply_to: replyTarget } : {}),
        ...(scenarioAvatar ? { scenario_avatar: scenarioAvatar } : {}),
    };
}

export function getConversationPendingFiles() {
    const fileInput = document.getElementById(CHROME_IDS.fileInput);
    if (!(fileInput instanceof HTMLInputElement) || !fileInput.files?.length) {
        return [];
    }

    return Array.from(fileInput.files);
}

export function getConversationFileExtension(file) {
    const name = String(file?.name || '').toLowerCase();
    const dotIndex = name.lastIndexOf('.');
    return dotIndex >= 0 ? name.slice(dotIndex) : '';
}

export function isConversationAttachmentAllowed(file) {
    const mime = String(file?.type || '').toLowerCase();
    if (mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/')) {
        return true;
    }

    return CONVERSATION_ATTACHMENT_ALLOWED_EXTENSIONS.includes(getConversationFileExtension(file));
}

export function warnConversationAttachment(message) {
    globalThis.toastr?.warning?.(message, '', SAFE_TOAST_OPTIONS);
}

export function getValidatedConversationPendingFiles({ notify = false } = {}) {
    const files = getConversationPendingFiles();
    if (!files.length) {
        return files;
    }

    if (files.length > CONVERSATION_ATTACHMENT_MAX_FILES) {
        if (notify) {
            warnConversationAttachment(`Attach up to ${CONVERSATION_ATTACHMENT_MAX_FILES} files per Conversation message.`);
        }
        return null;
    }

    const oversized = files.find(file => Number(file?.size || 0) > CONVERSATION_ATTACHMENT_MAX_BYTES);
    if (oversized) {
        if (notify) {
            warnConversationAttachment(t`${oversized.name || t`Attachment`} is over ${formatConversationFileSize(CONVERSATION_ATTACHMENT_MAX_BYTES)}.`);
        }
        return null;
    }

    const blocked = files.find(file => !isConversationAttachmentAllowed(file));
    if (blocked) {
        if (notify) {
            warnConversationAttachment(t`${blocked.name || t`Attachment`} is not a supported Conversation attachment type.`);
        }
        return null;
    }

    return files;
}

export function updateConversationAttachmentPreview() {
    const preview = document.getElementById(CHROME_IDS.attachmentPreview);
    if (!(preview instanceof HTMLElement)) {
        return;
    }

    const files = getConversationPendingFiles();
    if (!files.length) {
        preview.hidden = true;
        preview.textContent = '';
        return;
    }

    const fileRows = files.slice(0, 4).map((file) => {
        const size = formatConversationFileSize(file.size);
        return `<span class="sb-conversation-attachment-pill"><i class="fa-solid fa-paperclip" aria-hidden="true"></i><span>${escapeHtmlText(file.name)}</span>${size ? `<small>${escapeHtmlText(size)}</small>` : ''}</span>`;
    });
    if (files.length > 4) {
        fileRows.push(`<span class="sb-conversation-attachment-pill">${escapeHtmlText(formatLocaleSlots(translate('+${0} more', 'scoped.conversation.files_more'), files.length - 4))}</span>`);
    }

    preview.innerHTML = `
        <div class="sb-conversation-attachment-list">${fileRows.join('')}</div>
        <button type="button" class="menu_button menu_button_icon" data-sb-conversation-action="clear-attachments" title="Clear attachments" aria-label="Clear attachments">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
    `;
    preview.hidden = false;
}

export function clearConversationAttachmentInput() {
    const fileInput = document.getElementById(CHROME_IDS.fileInput);
    if (fileInput instanceof HTMLInputElement) {
        fileInput.value = '';
    }
    updateConversationAttachmentPreview();
}

export function addConversationFilesToInput(files) {
    const fileInput = document.getElementById(CHROME_IDS.fileInput);
    if (!(fileInput instanceof HTMLInputElement) || !files?.length) {
        return;
    }

    const transfer = typeof DataTransfer === 'function' ? new DataTransfer() : null;
    const previousTransfer = typeof DataTransfer === 'function' ? new DataTransfer() : null;
    if (!transfer || !previousTransfer) {
        return;
    }

    for (const file of Array.from(fileInput.files || [])) {
        previousTransfer.items.add(file);
        transfer.items.add(file);
    }
    for (const file of files) {
        transfer.items.add(file);
    }

    fileInput.files = transfer.files;
    if (getValidatedConversationPendingFiles({ notify: true })) {
        updateConversationAttachmentPreview();
    } else {
        fileInput.files = previousTransfer.files;
        updateConversationAttachmentPreview();
    }
}

export async function populateConversationUserAttachments(messageInput, account = getCurrentUserHandle()) {
    assertConversationAccount(account);
    const pendingFiles = getValidatedConversationPendingFiles();
    if (!pendingFiles?.length) {
        return;
    }

    const { populateFileAttachment } = await import('../chats.js');
    // Conversation clears its own file input after the send is accepted; do not
    // let the shared helper reset the Roleplay attachment form here.
    await populateFileAttachment(messageInput, CHROME_IDS.fileInput, { resetForm: false, account });
    assertConversationAccount(account);
    if (getConversationMediaAttachments(messageInput).length) {
        messageInput.extra.media_display = MEDIA_DISPLAY.LIST;
        messageInput.extra.inline_image = true;
    }
}

export async function buildConversationAttachmentPromptContext(messageInput, visibleText) {
    const summary = getConversationAttachmentSummary(messageInput);
    if (!summary) {
        return '';
    }

    const parts = [summary];
    if (getConversationFileAttachments(messageInput).length) {
        try {
            const { appendFileContent } = await import('../chats.js');
            const promptMessage = {
                ...messageInput,
                extra: { ...messageInput.extra },
            };
            const filePromptText = await appendFileContent(promptMessage, visibleText || '');
            const cleanPromptText = formatPromptText(filePromptText, 2800);
            const cleanVisibleText = formatPromptText(visibleText || '', 2800);
            if (cleanPromptText && cleanPromptText !== cleanVisibleText) {
                parts.push(`Attached file text: ${cleanPromptText}`);
            }
        } catch (error) {
            console.warn('Conversation Mode: could not read attachment text for prompt context', error);
        }
    }

    const context = parts.join('\n');
    messageInput.extra.conversation_attachment_context_provenance = { version: 1,
        source_hash: promptAttachmentHash([context, messageInput.extra.media ?? [], messageInput.extra.files ?? []]),
        file_text: parts.slice(1).join('\n') };
    return context;
}

export function focusConversationInput() {
    const input = document.getElementById(CHROME_IDS.input);
    if (input instanceof HTMLTextAreaElement && !input.disabled) {
        input.focus({ preventScroll: true });
    }
}

/** Identifies the conversation that the message box belongs to. */
function getConversationPlace() {
    const avatar = getCurrentCharAvatar();
    if (!avatar) return '';
    const groupId = getConversationGroupIdForAvatar(avatar);
    const branchId = getConversationThreadStore(avatar, { groupId, personaId: getConversationPersonaId() })?.activeBranchId;
    return [avatar, groupId, branchId].join('/');
}

export async function submitConversationInput() {
    if (holdSend(CHROME_IDS.send, CHROME_IDS.input, getConversationPlace)) return;
    if (isChatNavigationBlocked()) return;
    const account = getCurrentUserHandle();
    if (is_send_press || conversationState.conversationUploadActive) {
        return;
    }

    const input = document.getElementById(CHROME_IDS.input);
    if (!(input instanceof HTMLTextAreaElement)) {
        return;
    }

    const avatar = getCurrentCharAvatar();
    if (!avatar) {
        return;
    }

    const groupId = getConversationGroupIdForAvatar(avatar);
    const personaId = getConversationPersonaId();
    const threadStore = getConversationThreadStore(avatar, { groupId, personaId });
    const branchId = threadStore?.activeBranchId || '';
    const settings = getSettings(avatar, { groupId, personaId });
    const text = input.value.trim();
    const pendingFiles = getValidatedConversationPendingFiles({ notify: true });
    if (!pendingFiles) {
        return;
    }

    // A blank composer with no files only means "force a reply" when there is
    // already a user message to answer.
    if (!text && !pendingFiles.length) {
        const branchMessages = getConversationThread(avatar, { branchId, create: false, groupId, personaId }) || [];
        const lastUser = [...branchMessages].reverse().find(message => message?.role === 'user');
        if (!lastUser) {
            return;
        }
        await submitAcceptedReply({ avatar, branchId, groupId, personaId, account, force: true, triggers: [lastUser] });
        return;
    }

    if (!settings.enabled) {
        settings.enabled = true;
        saveSettings(avatar, settings, { groupId, personaId });
    }

    if (text.startsWith('/') && !pendingFiles.length) {
        const handled = await handleConversationSlashAction(text, { avatar, branchId, settings, groupId, personaId });
        if (handled) {
            if (handled.clearDraft !== false) clearConversationComposer(input, text);
            return;
        }
    }

    await submitAcceptedSend({ avatar, branchId, groupId, personaId, text, input, account });
}

/** A stable identity for the currently selected files, used to tell a retry
 *  apart from newly picked files. */
function getPendingFileSignature() {
    return getConversationPendingFiles()
        .map(file => [file?.name || '', file?.size ?? 0, file?.lastModified ?? 0].join(':'))
        .join('|');
}

/** The browser's timezone, so an interactive reply is not scheduled as UTC. */
function getDeviceTimeZone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

/** Clear the exact draft that was submitted, leaving anything the user typed or
 *  selected since. Attachments picked while acceptance was in flight survive. */
function clearConversationComposer(input, submittedText = null, { hadAttachments = false, fileSignature = '' } = {}) {
    if (submittedText !== null && input.value.trim() !== submittedText) {
        return;
    }
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (hadAttachments && getPendingFileSignature() === fileSignature) {
        clearConversationAttachmentInput();
    }
}

function buildConversationReplyReference(target) {
    if (!target) {
        return null;
    }
    const reference = { ...target };
    delete reference.avatar;
    delete reference.branchId;
    delete reference.groupId;
    delete reference.personaId;
    return reference;
}

function getBranchRecord(avatar, branchId, { groupId, personaId }) {
    const threadStore = getConversationThreadStore(avatar, { create: false, groupId, personaId });
    return threadStore?.branches?.[branchId] || null;
}

/**
 * An image refusal gets the one actionable notice (showImageChoiceNotice in prompt-media-ui.js) instead of a generic toast.
 * @param {unknown} error
 * @param {object} [origin] The thread and branch the request was for, read when it started (conversationImageOrigin)
 * @returns {boolean} True when the error was an image refusal and the notice was raised.
 */
function raiseImageRefusalNotice(error, origin) {
    if (!isImageInputIssue(error)) return false;
    globalThis.dispatchEvent(new CustomEvent('neconyan:image-input-refused', { detail: imageInputIssueDetail(error, origin) }));
    return true;
}

/** The thread and branch this request is for, read from the branch it started on, before anything is awaited. */
function requestRefusalOrigin({ avatar, branchId, groupId, personaId, branch, account }) {
    return conversationImageOrigin({ avatar, groupId, personaId, branchId, lifetimeSeed: branch?.lifetimeSeed, createdAt: branch?.createdAt }, account);
}

/** Send new composer content: the server appends the user bubbles itself. */
async function submitAcceptedSend({ avatar, branchId, groupId, personaId, text, input, account }) {
    if (conversationState.conversationUploadActive) {
        return;
    }
    const branch = getBranchRecord(avatar, branchId, { groupId, personaId });
    if (!branch) {
        toastr.warning('The Conversation thread is no longer available.');
        return;
    }
    const origin = requestRefusalOrigin({ avatar, branchId, groupId, personaId, branch, account });

    const userName = getConversationPersonaName(personaId, 'You');
    const replyTarget = getActiveConversationReplyTarget(avatar, { branchId, groupId, personaId });
    const replyReference = buildConversationReplyReference(replyTarget);
    const replyTargetAnchor = resolveReplyTargetAnchor(replyTarget, branch.messages);
    if (replyTarget?.messageId && !replyTargetAnchor) {
        toastr.warning('The message you replied to is no longer available.');
        return;
    }

    const pendingFiles = getValidatedConversationPendingFiles({ notify: true });
    if (!pendingFiles) {
        return;
    }
    const fileSignature = getPendingFileSignature();
    const branchCreatedAt = String(branch.createdAt ?? '');
    const draftSignature = JSON.stringify([account, 'send', avatar, groupId, personaId, branchId, branchCreatedAt, text, fileSignature, replyTargetAnchor?.messageId || '', replyTargetAnchor?.revision || '']);

    // Guard before the async upload so a second tap cannot submit the same draft
    // twice while the first upload is still in flight. Repaint at once so Send
    // shows as busy: otherwise it looks ready while the tap would be ignored.
    conversationState.conversationUploadActive = true;
    scheduleInterfaceRefresh({ syncControls: false });
    try {
        let payload;
        if (pendingSubmission && pendingSubmission.draftSignature === draftSignature) {
            // A prior attempt with this exact draft failed uncertainly: replay the
            // frozen request (and its uploaded attachment URLs) rather than
            // re-uploading the files under a new key.
            payload = pendingSubmission.payload;
        } else {
            const bindingRequest = await preflightConversationBinding({
                target: { avatar, groupId, personaId, branchId }, branchCreatedAt, replyTarget: replyTargetAnchor,
                messages: [{ mes: text }],
            }, account);
            const messages = [];
            const scenarioAvatarContext = { personaId, avatar, groupId };
            if (pendingFiles.length) {
                const messageInput = { role: 'user', name: userName, mes: text, extra: buildConversationUserMessageExtra(replyReference, scenarioAvatarContext) };
                await populateConversationUserAttachments(messageInput, account);
                if (!String(messageInput.mes || '').trim() && !getConversationMediaAttachments(messageInput).length && !getConversationFileAttachments(messageInput).length) {
                    toastr.warning('No attachments were added. Try a different file.');
                    return;
                }
                const attachmentContext = await buildConversationAttachmentPromptContext(messageInput, text);
                if (attachmentContext) {
                    messageInput.extra.conversation_attachment_context = attachmentContext;
                }
                messages.push({ mes: String(messageInput.mes || ''), extra: messageInput.extra });
            } else {
                let includeReplyTarget = true;
                for (const messageText of splitChatroomMessages(text)) {
                    messages.push({ mes: messageText, extra: buildConversationUserMessageExtra(includeReplyTarget ? replyReference : null, scenarioAvatarContext) });
                    includeReplyTarget = false;
                }
            }
            payload = {
                mode: 'send',
                target: { avatar, groupId, personaId, branchId },
                messages,
                replyTarget: replyTargetAnchor,
                branchCreatedAt,
                timeZone: getDeviceTimeZone(),
                bindingRequest,
            };
            payload.submissionKey = resolveSubmissionKey(payload, account);
        }

        const accepted = await acceptConversationSubmission(payload, { draftSignature, account, origin });
        if (!accepted) {
            return;
        }
        try {
            await refreshConversationStore(account);
        } catch {
            // The acceptance is durable; observation retries the authoritative
            // read rather than the user resending and duplicating the message.
        }
        if (account !== getCurrentUserHandle()) return;
        moveConversationTimelineWindowToLatest(conversationState);
        scheduleInterfaceRefresh({ syncControls: false });
        clearConversationComposer(input, text, { hadAttachments: pendingFiles.length > 0, fileSignature });
        pendingSubmission = null;
        if (replyTargetAnchor && getActiveConversationReplyTarget(avatar, { branchId, groupId, personaId })?.messageId === replyTargetAnchor.messageId) {
            clearConversationReplyTarget();
        }
        observeNativeConversationJob(accepted.job.id, account);
    } catch (error) {
        console.warn('Conversation reply not sent:', error);
        if (!raiseImageRefusalNotice(error, origin)) toastr.error(escapeHtmlText(error.message || 'The saved connection could not be used.'), 'Reply not sent');
    } finally {
        conversationState.conversationUploadActive = false;
        // Clear the busy flag even on the failure paths, then repaint so Send is
        // re-enabled instead of staying disabled after a rejected submission.
        scheduleInterfaceRefresh({ syncControls: true });
    }
}

/** Ask for a reply to messages the browser already saved (force response, branch-from-message). */
export async function submitAcceptedReply({ avatar, branchId, groupId, personaId, force, triggers, submissionKey = '', account = getCurrentUserHandle() }) {
    if (conversationState.conversationUploadActive) {
        return;
    }
    const allowed = mayStartReply(getConversationPlace);
    if (allowed !== true && (!await allowed || conversationState.conversationUploadActive || getCurrentUserHandle() !== account)) return;
    const branch = getBranchRecord(avatar, branchId, { groupId, personaId });
    if (!branch) {
        return;
    }
    const origin = requestRefusalOrigin({ avatar, branchId, groupId, personaId, branch, account });
    const triggerMessages = (Array.isArray(triggers) ? triggers : []).filter(message => message?.id);
    // A forced reply may answer an empty thread; a plain reply needs a source.
    if (!triggerMessages.length && !force) {
        return;
    }
    const replyTargetAnchor = resolveReplyTargetAnchor(
        getActiveConversationReplyTarget(avatar, { branchId, groupId, personaId }) || replyTargetFromTriggers(triggerMessages, branch.messages),
        branch.messages,
    );
    let payload = {
        mode: 'reply',
        target: { avatar, groupId, personaId, branchId },
        triggers: createConversationMessageAnchors(triggerMessages),
        replyTarget: replyTargetAnchor,
        branchCreatedAt: String(branch.createdAt ?? ''),
        force: Boolean(force),
        timeZone: getDeviceTimeZone(),
    };
    const draftSignature = JSON.stringify([account, payload]);
    conversationState.conversationUploadActive = true;
    scheduleInterfaceRefresh({ syncControls: false });
    try {
        if (pendingSubmission?.account === account && pendingSubmission.draftSignature === draftSignature) {
            payload = pendingSubmission.payload;
        } else {
            payload.bindingRequest = await preflightConversationBinding(payload, account);
            payload.submissionKey = submissionKey || resolveSubmissionKey(payload, account);
        }
        const accepted = await acceptConversationSubmission(payload, { account, draftSignature, origin });
        if (accepted) {
            pendingSubmission = null;
            try {
                await refreshConversationStore(account);
            } catch {
                // The acceptance is durable; observation retries the read.
            }
            if (account !== getCurrentUserHandle()) return;
            scheduleInterfaceRefresh({ syncControls: false });
            observeNativeConversationJob(accepted.job.id, account);
        }
    } catch (error) {
        console.warn('Conversation reply not sent:', error);
        if (!raiseImageRefusalNotice(error, origin)) toastr.error(escapeHtmlText(error.message || 'The saved connection could not be used.'), 'Reply not sent');
    } finally {
        conversationState.conversationUploadActive = false;
        // Clear the busy flag even on the failure paths, then repaint so Send is
        // re-enabled instead of staying disabled after a rejected submission.
        scheduleInterfaceRefresh({ syncControls: true });
    }
}

function replyTargetFromTriggers(triggerMessages, messages) {
    const lastUser = [...triggerMessages].reverse().find(message => message?.role === 'user');
    const messageId = String(lastUser?.extra?.conversation_reply_to?.messageId || '').trim();
    return messageId ? { messageId } : null;
}

function resolveReplyTargetAnchor(replyTarget, messages) {
    const messageId = String(replyTarget?.messageId || '').trim();
    if (!messageId) {
        return null;
    }
    const targetMessage = (Array.isArray(messages) ? messages : []).find(message => String(message?.id || '') === messageId);
    return targetMessage ? { messageId, revision: getConversationMessageRevision(targetMessage) } : null;
}

let pendingSubmission = null;

/** Reuse the key of a submission whose response was lost, so a retry cannot duplicate it. */
function resolveSubmissionKey(payload, account) {
    const signature = JSON.stringify([payload.mode, payload.target, payload.branchCreatedAt, payload.messages, payload.triggers, payload.replyTarget, payload.force, payload.timeZone, payload.bindingRequest]);
    if (pendingSubmission && pendingSubmission.account === account && pendingSubmission.signature === signature) {
        return pendingSubmission.key;
    }
    return createConversationSubmissionKey();
}

async function acceptConversationSubmission(payload, meta = {}) {
    const { account = getCurrentUserHandle() } = meta;
    const signature = JSON.stringify([payload.mode, payload.target, payload.branchCreatedAt, payload.messages, payload.triggers, payload.replyTarget, payload.force, payload.timeZone, payload.bindingRequest]);
    let flushed = false;
    let flushError = null;
    try {
        flushed = await flushConversationStore(account);
    } catch (error) {
        flushed = false;
        flushError = error;
    }
    if (!flushed) {
        console.warn('Conversation reply not sent: changes could not be saved first.', flushError || '');
        toastr.error('Conversation changes could not be saved. Check your connection to Neconyan and try again.', 'Reply not sent');
        return null;
    }
    try {
        const accepted = await postConversationSubmissionAnswered(payload, account);
        if (!accepted?.job || accepted.inputDurable !== true) {
            console.warn('Conversation reply not accepted by the server:', accepted);
            toastr.warning('The Conversation reply was not accepted. Try again.', 'Reply not sent');
            return null;
        }
        // Noted before anything else is waited for, so a phone locked straight after Send still tells a failure later.
        awaitReply(accepted.job.id, account);
        return accepted;
    } catch (error) {
        // An uncertain failure may have been accepted already, so keep the exact
        // request (and its key and uploaded payload); the next identical send
        // replays rather than duplicates.
        const alreadyUncertain = pendingSubmission?.account === account && pendingSubmission?.key === payload.submissionKey;
        pendingSubmission = !alreadyUncertain && error.status >= 400 && error.status < 500 ? null
            : { key: payload.submissionKey, signature, payload, account, draftSignature: meta.draftSignature || '' };
        console.warn('Conversation reply submission failed:', error);
        if (raiseImageRefusalNotice(error, meta.origin)) return null;
        // A request Neconyan could not confirm is not a refusal: the server may be writing the reply.
        const unconfirmed = unconfirmedReplyNotice(error);
        if (unconfirmed) {
            toastr.error(escapeHtmlText(unconfirmed.message), unconfirmed.title);
            return null;
        }
        // The server's sentence, never the bare code it can send instead; the console line above has both.
        const reason = [error?.body?.message, error?.message].find(text => /\s/.test(String(text ?? '').trim()));
        const detail = shownError(reason || uiText('The Conversation reply could not be sent.'));
        toastr.error(escapeHtmlText(detail), 'Reply not sent');
        return null;
    }
}

async function postConversationSubmission(payload, account) {
    if (account !== getCurrentUserHandle()) throw new Error('account_changed');
    const response = await fetch('/api/neconyan-conversation/reply/submit', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json', 'X-Neconyan-Account': account },
        body: JSON.stringify(payload),
    });
    const text = await response.text();
    if (account !== getCurrentUserHandle()) throw new Error('account_changed');
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    if (!response.ok) {
        const error = new Error(body?.error || formatLocaleSlots(uiText('Conversation submit failed with ${0}.'), response.status));
        error.status = response.status;
        error.body = body;
        throw error;
    }
    return body;
}

/**
 * Post a submission until the server answers it. A phone that suspends the page
 * while the request is in flight rejects the fetch although the server may have
 * taken the work, so a request that got no HTTP answer is sent again exactly as
 * it was: at once, then one and two seconds on. The server accepts a key once,
 * so the same request cannot add the message or pay for the reply twice. Any
 * answer the server gives is its final decision, apart from a rate limit on a
 * repeat, which says nothing about whether the first request arrived. Only a
 * request the server could not be asked about at all ends as
 * SUBMISSION_UNCONFIRMED, which no caller may report as not sent.
 */
async function postConversationSubmissionAnswered(payload, account) {
    let lastFailure = null;
    for (let attempt = 0; ; attempt++) {
        // The first request goes now; each one after a lost answer waits as the shared schedule says.
        if (attempt) await waitForLostAnswer(LOST_ANSWER_DELAYS[attempt - 1]);
        if (account !== getCurrentUserHandle()) throw new Error('account_changed');
        try {
            const accepted = await postConversationSubmission(payload, account);
            if (accepted?.job) return accepted;
            lastFailure = new Error(uiText('The Conversation reply gave an unreadable answer.'));
        } catch (error) {
            const rateLimitedRepeat = attempt > 0 && error?.status === 429;
            if (!rateLimitedRepeat && (error?.message === 'account_changed' || Number.isInteger(error?.status))) throw error;
            lastFailure = error;
        }
        if (attempt >= LOST_ANSWER_DELAYS.length) {
            throw unconfirmedSubmissionError(payload.submissionKey, lastFailure?.message || 'The Conversation reply gave an unreadable answer.');
        }
    }
}

if (typeof window !== 'undefined') {
    window.addEventListener('sb:queue-conversation-reply', (event) => {
        const detail = event?.detail || {};
        const avatar = String(detail.avatar || '').trim();
        if (!avatar) {
            return;
        }

        const personaId = String(detail.personaId || getConversationPersonaId()).trim();
        const groupId = detail.groupId || '';
        const threadStore = getConversationThreadStore(avatar, { create: false, groupId, personaId });
        const branchId = String(detail.branchId || threadStore?.activeBranchId || '').trim();
        if (!branchId) {
            return;
        }
        const messageIds = Array.isArray(detail.messageIds) ? detail.messageIds.filter(Boolean).map(String) : [];
        const messages = getConversationThread(avatar, { branchId, create: false, groupId, personaId }) || [];
        const triggers = messageIds.map(messageId => messages.find(message => String(message?.id || '') === messageId)).filter(Boolean);
        if (messageIds.length && triggers.length !== messageIds.length) {
            toastr.warning('A message this reply depends on is no longer available.');
            return;
        }
        void submitAcceptedReply({
            avatar,
            branchId,
            groupId,
            personaId,
            force: Boolean(detail.force),
            triggers,
            submissionKey: String(detail.submissionKey || '').trim(),
            account: detail.account,
        });
    });
}
