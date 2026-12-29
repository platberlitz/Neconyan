import { buildAssistantKnowledge, getAssistantKnowledgeBudget, isNeconyanAssistant } from '../neconyan-assistant-knowledge.js';
import { getCurrentUserHandle } from '../user.js';
import { localizeMessage, t } from '../i18n.js';
import { conversationImageOrigin, imageInputIssueDetail, isImageInputIssue } from '../prompt-media-policy.js';
import { preflightConversationBinding, requestConversationBinding } from './bindings.js';
import { CONVERSATION_ERROR_DETAIL_MAX_LENGTH, SAFE_TOAST_OPTIONS } from './constants.js';
import { getConversationGroupIdForAvatar, getConversationPersonaId, getConversationThreadStore, getCurrentCharAvatar } from './context.js';
import { getConversationThread, updateConversationThreadMessage } from './thread-store.js';
import { createConversationMessageAnchors, createConversationSubmissionKey } from './message-identity-utils.js';
import { cancelNativeConversationJob, waitForNativeConversationJob } from './native-jobs.js';
import { scheduleTimelineRender } from './render-scheduler.js';
import { conversationState } from './state.js';
import { syncConversationHistoryButtonsForEditState } from './timeline-window.js';
import { uiText } from '../ui-text.js';

let activeConversationEditor = null;

export {
    extractCharacterReplyCommandParts,
    getCharacterReplyCommandMetadata,
    normalizeConversationOutputText,
    parseCommandArgs,
} from './generation-utils.js';

/** Capture the saved connection before preparation; a rejected profile never falls back. */
export async function captureConversationTextBinding(providedScope = {}, options) {
    const account = getCurrentUserHandle();
    const avatar = providedScope.avatar || getCurrentCharAvatar();
    const groupId = providedScope.groupId ?? getConversationGroupIdForAvatar(avatar);
    const personaId = providedScope.personaId ?? getConversationPersonaId();
    const thread = getConversationThreadStore(avatar, { create: true, groupId, personaId });
    const branchId = providedScope.branchId || thread?.activeBranchId;
    const scope = { target: { avatar, groupId, personaId, branchId }, branchCreatedAt: String(thread?.branches?.[branchId]?.createdAt ?? ''),
        speakerAvatar: providedScope.speakerAvatar || avatar,
        triggers: createConversationMessageAnchors(providedScope.messages || thread?.branches?.[branchId]?.messages || []) };
    const { sha256 } = await import('../../lib.js');
    scope.triggers = scope.triggers.map(({ messageId, revision }) => ({ messageId, revisionHash: sha256(revision) }));
    return { account, scope, bindingRequest: await preflightConversationBinding({ ...scope, bindingOnly: !options, ...(options ? { options } : {}) }, account) };
}

async function addAssistantKnowledge(requestOptions, scope, bindingRequest, assistantContext) {
    if (!isNeconyanAssistant(assistantContext?.character)) return;
    const limit = bindingRequest.contextLimits?.[scope.speakerAvatar || scope.target.avatar];
    const knowledge = await buildAssistantKnowledge({ ...assistantContext,
        maxTokens: limit ? getAssistantKnowledgeBudget(limit - Number(requestOptions.responseLength || 0)) : 2048 });
    requestOptions.systemPrompt = [requestOptions.systemPrompt, knowledge.text].filter(Boolean).join('\n\n');
}

/**
 * The error for a Conversation job that did not complete. An image refusal (code ROLEPLAY_IMAGE_INPUT) keeps its code, status and
 * imageIssue, so the reporter can raise the one notice (D11); any other failure is a plain error with the job's message, as before.
 * @param {{error?: {message?: string, code?: string, status?: number, imageIssue?: object}}} job
 * @param {string} fallback Words for a job that carries no message
 * @returns {Error}
 */
function conversationJobError(job, fallback) {
    const failure = job.error;
    const error = new Error(failure?.message || fallback);
    if (failure?.code !== 'ROLEPLAY_IMAGE_INPUT') return error;
    return Object.assign(error, { code: failure.code, ...(typeof failure.status === 'number' ? { status: failure.status } : {}),
        ...(failure.imageIssue !== null && typeof failure.imageIssue === 'object' ? { imageIssue: failure.imageIssue } : {}) });
}

function getDeviceTimeZone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

/**
 * Submit a regeneration or polish as a server job. The server keeps the paid
 * text, writes it into the message and applies any commands in one save, and
 * leaves the original reply untouched when the message changed meanwhile.
 * The saved store is read back before this resolves.
 * @returns {Promise<{ messageId: string, job: object } | null>} null when the page stopped watching.
 */
export async function submitConversationRewrite(mode, messageId, options, assistantContext = null) {
    const { scope: providedScope, bindingContext, ...requestOptions } = options;
    const { account, scope, bindingRequest } = bindingContext || await captureConversationTextBinding(providedScope, requestOptions);
    await addAssistantKnowledge(requestOptions, scope, bindingRequest, assistantContext);
    const response = await requestConversationBinding('rewrite/submit', { ...scope, bindingRequest, options: requestOptions,
        mode, messageId, submissionKey: createConversationSubmissionKey(mode), acknowledgement: bindingRequest.acknowledgement,
        timeZone: getDeviceTimeZone() }, account);
    if (!response?.job?.id) throw new Error(uiText('The server did not accept the rewrite.'));
    const job = await waitForNativeConversationJob(response.job.id, account);
    if (!job) return null;
    if (job.state !== 'completed') throw conversationJobError(job, uiText('The rewrite did not finish.'));
    return { messageId, job };
}

/**
 * Submit a manual selfie as a server job. The server writes the image prompt,
 * renders the picture, writes the caption and posts it, so closing the page
 * does not lose a picture that was already paid for.
 * @returns {Promise<object|null>} the finished job, or null when the page stopped watching.
 */
export async function submitConversationSelfie({ avatar, speakerAvatar = avatar, branchId = '', groupId = '', personaId = '', context = '', sourceMessageId = '' } = {}) {
    const { account, scope, bindingRequest } = await captureConversationTextBinding({ avatar, speakerAvatar, branchId, groupId, personaId });
    const response = await requestConversationBinding('selfie/submit', { ...scope, bindingRequest,
        context: String(context || '').trim(), ...(sourceMessageId ? { sourceMessageId: String(sourceMessageId) } : {}),
        submissionKey: createConversationSubmissionKey('selfie'), acknowledgement: bindingRequest.acknowledgement }, account);
    if (!response?.job?.id) throw new Error(uiText('The server did not accept the selfie.'));
    // The pending image bubble's Stop button cancels the server job; anything
    // already posted stays.
    const pending = { abort: () => cancelNativeConversationJob(response.job.id).catch(() => {}) };
    conversationState.imageGenerationActive = true;
    conversationState.imageGenerationAbortController = pending;
    scheduleTimelineRender();
    try {
        const job = await waitForNativeConversationJob(response.job.id, account);
        if (!job) return null;
        if (job.state === 'cancelled') return job;
        if (job.state !== 'completed') throw conversationJobError(job, uiText('The selfie did not finish.'));
        return job;
    } finally {
        if (conversationState.imageGenerationAbortController === pending) {
            conversationState.imageGenerationActive = false;
            conversationState.imageGenerationAbortController = null;
            scheduleTimelineRender();
        }
    }
}

/**
 * The origin of a request for a thread (see conversationImageOrigin): the character, group, persona and branch it names, or the ones open now when it names
 * none, with that branch's lifetimeSeed and createdAt and the signed-in account. Read when the request starts, before anything is awaited.
 */
export function conversationRequestOrigin({ avatar: named, branchId = '', groupId, personaId } = {}) {
    const avatar = named || getCurrentCharAvatar();
    const group = groupId ?? getConversationGroupIdForAvatar(avatar), persona = personaId ?? getConversationPersonaId();
    const thread = getConversationThreadStore(avatar, { create: false, groupId: group, personaId: persona });
    const id = branchId || thread?.activeBranchId;
    return conversationImageOrigin({ avatar, groupId: group, personaId: persona, branchId: id,
        lifetimeSeed: thread?.branches?.[id]?.lifetimeSeed, createdAt: thread?.branches?.[id]?.createdAt }, getCurrentUserHandle());
}

/** Run a manual selfie from a button or command and say how it went. */
export async function requestConversationSelfie(options) {
    // The thread this selfie is for, read before anything is awaited, with the same defaults the request itself uses. A refusal that
    // arrives after the person has moved on still belongs to this thread.
    const origin = conversationRequestOrigin(options);
    try {
        const job = await submitConversationSelfie(options);
        if (!job) {
            globalThis.toastr?.info?.('The selfie is still being made on the server. It appears here when it is posted.', '', SAFE_TOAST_OPTIONS);
        }
        return true;
    } catch (error) {
        reportConversationGenerationError('selfie', error, { level: 'warning', origin });
        return false;
    }
}

export function editConversationMessage(messageId) {
    const avatar = getCurrentCharAvatar();
    const groupId = getConversationGroupIdForAvatar(avatar);
    const personaId = getConversationPersonaId();
    const normalizedMessageId = String(messageId || '');
    const message = getConversationThread(avatar, { create: false, groupId, personaId })
        .find(item => String(item.id || '') === normalizedMessageId);
    if (!avatar || !message) {
        return;
    }

    const messageElement = Array.from(document.querySelectorAll('.sb-conversation-message'))
        .find(element => element.dataset.messageId === normalizedMessageId);
    if (!messageElement) {
        return;
    }

    const textElement = messageElement.querySelector('.sb-conversation-message-text');
    if (!textElement) {
        return;
    }

    if (activeConversationEditor?.messageElement === messageElement) {
        return;
    }

    if (activeConversationEditor && !activeConversationEditor.requestClose()) {
        return;
    }

    const originalTextElement = textElement.cloneNode(true);

    const textarea = document.createElement('textarea');
    textarea.className = 'sb-conversation-message-edit-textarea';
    textarea.value = message.mes;

    const buttonContainer = document.createElement('div');
    buttonContainer.className = 'sb-conversation-message-edit-buttons';

    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'menu_button sb-conversation-message-edit-control sb-conversation-message-edit-save fa-solid fa-check';
    saveButton.title = t`Save message changes`;
    saveButton.setAttribute('aria-label', saveButton.title);

    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'menu_button sb-conversation-message-edit-control sb-conversation-message-edit-cancel fa-solid fa-xmark';
    cancelButton.title = t`Discard message changes`;
    cancelButton.setAttribute('aria-label', cancelButton.title);

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'menu_button sb-conversation-message-edit-control sb-conversation-message-edit-delete fa-solid fa-trash-can';
    deleteButton.title = t`Delete message`;
    deleteButton.setAttribute('aria-label', deleteButton.title);
    deleteButton.dataset.sbConversationAction = 'delete-message';
    deleteButton.dataset.messageId = message.id;

    buttonContainer.append(saveButton, cancelButton, deleteButton);

    textElement.textContent = '';
    textElement.append(textarea, buttonContainer);
    messageElement.classList.add('is-editing');
    messageElement.querySelector('.sb-conversation-message-actions')?.classList.remove('open');
    syncConversationHistoryButtonsForEditState(messageElement.parentElement);

    const closeEditor = () => {
        if (textElement.isConnected) {
            textElement.replaceWith(originalTextElement);
        }
        messageElement.classList.remove('is-editing');
        messageElement.querySelector('.sb-conversation-message-actions')?.classList.remove('open');
        syncConversationHistoryButtonsForEditState(messageElement.parentElement);
        if (activeConversationEditor?.messageElement === messageElement) {
            activeConversationEditor = null;
        }
    };

    // Switching editors drops whatever is in the textarea, so confirm first when it differs
    // from the stored message. Falls through when no confirm() exists (non-browser hosts).
    const requestClose = () => {
        if (textarea.value !== message.mes
            && typeof globalThis.confirm === 'function'
            && !globalThis.confirm(t`Discard unsaved changes to the message being edited?`)) {
            return false;
        }

        closeEditor();
        return true;
    };

    activeConversationEditor = { messageElement, requestClose };

    saveButton.onclick = () => {
        const value = textarea.value;
        closeEditor();
        // A blanked textarea is not an edit: the delete control is the only way to drop a message.
        if (value.trim() && value !== message.mes) {
            updateConversationThreadMessage(avatar, message.id, value, null, { groupId, personaId });
        }
    };

    cancelButton.onclick = closeEditor;

    textarea.onkeydown = (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            saveButton.click();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            cancelButton.click();
        }
    };

    textarea.focus({ preventScroll: true });
}

export function getConversationErrorDetail(error, { localize = false } = {}) {
    let detail = '';
    if (typeof error === 'string') {
        detail = error;
    } else if (error?.message) {
        detail = error.message;
    } else if (error?.response) {
        detail = error.response;
    } else if (error?.error?.message) {
        detail = error.error.message;
    } else if (error?.error) {
        detail = error.error;
    } else if (error) {
        try {
            detail = JSON.stringify(error);
        } catch {
            detail = String(error);
        }
    }

    const text = String(detail || '')
        .replace(/\s+/g, ' ')
        .trim();
    // An error whose text this feature already put into the reader's language is shown as given: no second lookup, no limit.
    if (error?.localized === true) return text;
    // Look up the whole text, so a message longer than the limit still finds its key. A message the dictionary knows
    // is shown whole; any other text (server, provider or browser wording) keeps the limit, as before.
    const localized = localize ? localizeMessage(text) : text;
    return localized !== text ? localized : text.slice(0, CONVERSATION_ERROR_DETAIL_MAX_LENGTH);
}

export function reportConversationGenerationError(context, error, { toast = true, level = 'error', origin = undefined } = {}) {
    const detail = getConversationErrorDetail(error);
    const label = context ? `Conversation ${context}` : 'Conversation generation';
    const log = level === 'warning' ? console.warn : console.error;
    log(`${label} failed${detail ? `: ${detail}` : ''}`, error);

    if (!toast) {
        return;
    }

    // An image refusal gets the one actionable notice (showImageChoiceNotice in prompt-media-ui.js) instead of this generic toast.
    if (isImageInputIssue(error)) {
        globalThis.dispatchEvent(new CustomEvent('neconyan:image-input-refused', { detail: imageInputIssueDetail(error, origin) }));
        return;
    }

    // Whole sentences for the translator, built with t: on screen the shorter key 'Conversation ${0}' would capture the
    // English text. The inserted detail is already in the reader's language where the dictionary knows it.
    const shown = getConversationErrorDetail(error, { localize: true });
    let message;
    if (context === 'selfie') {
        message = shown ? t`Conversation selfie failed: ${shown}` : t`Conversation selfie failed. Check the browser console for details.`;
    } else if (context === 'regenerate') {
        message = shown ? t`Conversation regenerate failed: ${shown}` : t`Conversation regenerate failed. Check the browser console for details.`;
    } else {
        message = `${label} failed${detail ? `: ${detail}` : '. Check the browser console for details.'}`;
    }
    const shownToast = level === 'warning'
        ? globalThis.toastr?.warning?.(message, '', SAFE_TOAST_OPTIONS)
        : globalThis.toastr?.error?.(message, '', SAFE_TOAST_OPTIONS);
    // The run-time localiser must not look the text up again.
    if (error?.localized === true) shownToast?.find?.('.toast-message').attr('data-i18n-ignore', '');
}
