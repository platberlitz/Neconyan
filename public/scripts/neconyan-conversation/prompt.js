import { browserPromptMediaContext, promptAttachmentHash, validatePromptImageCopies } from '../prompt-media-client.js';
import { getCharacterChatName } from '../character-names.js';
import { projectConversationImageInput } from './prompt-media.js';
import { composeConversationPromptMessages } from './prompt-messages.js';
import { composeConversationSystemPrompt } from './prompt-system.js';
import { user_avatar } from '../personas.js';
import { power_user } from '../power-user.js';
import {
    MEMORY_SUMMARY_MIN_MESSAGES,
    TRANSCRIPT_MESSAGE_LIMIT,
} from './constants.js';
import {
    getActiveConversationBranch,
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationThreadKey,
    getCurrentCharAvatar,
    getCurrentCharName,
    parsePositiveInt,
} from './context.js';
import { captureConversationTextBinding } from './generation.js';
import { requestConversationBinding } from './bindings.js';
import { observeJob } from '../jobs.js';
import { refreshConversationStore } from './store-sync.js';
import { createConversationSubmissionKey } from './message-identity-utils.js';
import { getCharacterAuthorNote, getCharacterForAvatar, getConversationParticipants } from './media.js';
import {
    composeConversationPersonaDescription,
    getAvailabilityCopy,
    getConversationPersonaName,
    getUserPersonaStatus,
    getUserStatus,
} from './personas.js';
import { getCurrentActivityFromSchedule, getStoredSchedule } from './schedule.js';
import { formatPromptText } from './shared-helpers.js';
import {
    getConversationGroupMemorySummaries,
    getConversationMemorySummary,
    getConversationSoloMemorySummary,
    getSettings,
} from './settings-store.js';
import { memorySummaryBusyAvatars } from './state.js';
import {
    getConversationFileAttachments,
    getConversationMediaAttachments,
} from './thread-store.js';
import {
    getFetchableConversationImagePath,
    getSafeConversationMediaUrl,
    isConversationExternalMediaAllowed,
    isExternalHttpMediaUrl,
    isSafeConversationDataImageUrl,
} from './media-url-policy.js';

export function isConversationMediaExternalAllowed() {
    const avatar = getCurrentCharAvatar();
    const entityId = (avatar && getConversationGroupIdForAvatar(avatar)) || avatar;
    return isConversationExternalMediaAllowed(power_user, entityId);
}

export function formatConversationFileSize(size) {
    const bytes = Number(size);
    if (!Number.isFinite(bytes) || bytes <= 0) {
        return '';
    }

    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }

    const precision = value >= 10 || unitIndex === 0 ? 0 : 1;
    return `${value.toFixed(precision)} ${units[unitIndex]}`;
}

export function renderConversationAttachments(container, message) {
    const media = getConversationMediaAttachments(message);
    const files = getConversationFileAttachments(message);
    if (!media.length && !files.length) {
        return;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'sb-conversation-attachments';
    const allowExternal = isConversationMediaExternalAllowed();

    media.forEach((attachment) => {
        const title = String(attachment.title || '').trim();
        const type = String(attachment.type || 'image');
        const url = getSafeConversationMediaUrl(attachment.url, {
            allowExternal,
            kind: type === 'video' || type === 'audio' ? 'media' : 'image',
        });
        if (!url) {
            return;
        }

        const figure = document.createElement('figure');
        figure.className = 'sb-conversation-media-attachment';

        if (type === 'video') {
            const video = document.createElement('video');
            video.src = url;
            video.controls = true;
            video.preload = 'metadata';
            video.title = title;
            figure.appendChild(video);
        } else if (type === 'audio') {
            const audio = document.createElement('audio');
            audio.src = url;
            audio.controls = true;
            audio.preload = 'metadata';
            audio.title = title;
            figure.appendChild(audio);
        } else {
            const img = document.createElement('img');
            img.src = url;
            img.alt = title || 'Uploaded image';
            img.loading = 'lazy';
            figure.appendChild(img);
        }

        if (title) {
            const caption = document.createElement('figcaption');
            caption.textContent = title;
            figure.appendChild(caption);
        }

        wrapper.appendChild(figure);
    });

    files.forEach((file) => {
        const url = getSafeConversationMediaUrl(file.url, { allowExternal, kind: 'file' });
        if (!url) {
            return;
        }
        const link = document.createElement('a');
        link.className = 'sb-conversation-file-attachment';
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.download = file.name || '';

        const icon = document.createElement('span');
        icon.className = 'fa-solid fa-file-lines';
        icon.setAttribute('aria-hidden', 'true');

        const copy = document.createElement('span');
        copy.className = 'sb-conversation-file-copy';
        const name = document.createElement('span');
        name.className = 'sb-conversation-file-name';
        name.textContent = file.name || 'Attached file';
        const size = document.createElement('span');
        size.className = 'sb-conversation-file-size';
        size.textContent = formatConversationFileSize(file.size);
        copy.append(name, size);

        link.append(icon, copy);
        wrapper.appendChild(link);
    });

    if (wrapper.childElementCount) {
        container.appendChild(wrapper);
    }
}

function getConversationLocalTimeContext(now = new Date()) {
    const resolvedTimeZone = (() => {
        try {
            return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        } catch {
            return '';
        }
    })();
    const dateTimeLabel = (() => {
        try {
            return now.toLocaleString([], {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                timeZoneName: 'short',
            });
        } catch {
            return now.toString();
        }
    })();

    return [
        `Current device time context: ${dateTimeLabel}.`,
        resolvedTimeZone ? `Timezone: ${resolvedTimeZone}.` : '',
        'Use this as the user\'s current computer/phone time for day of week, time of day, dates, timezones, reminders, scheduling, and natural chat timing.',
    ].filter(Boolean).join(' ');
}

export function formatConversationTranscript(messages) {
    messages = projectConversationImageInput(messages, browserPromptMediaContext(getActiveConversationBranch(getCurrentCharAvatar(), { create: false }) ?? {}, { chatScope: 'branch' }), { hash: promptAttachmentHash });
    return messages
        .slice(-TRANSCRIPT_MESSAGE_LIMIT)
        .map(message => {
            const parts = [
                formatPromptText(message.mes, 1800),
                message.promptAttachmentSummary,
            ].filter(Boolean);
            return parts.length ? `${message.name || 'Speaker'}: ${parts.join(' ')}` : '';
        })
        .filter(Boolean)
        .join('\n');
}

export async function convertImageUrlToBase64(imageUrl) {
    if (typeof imageUrl !== 'string' || !imageUrl) {
        return '';
    }
    if (/^data:/i.test(imageUrl)) {
        return isSafeConversationDataImageUrl(imageUrl) ? imageUrl.trim() : '';
    }

    const localPath = getFetchableConversationImagePath(imageUrl);
    const external = !localPath && isExternalHttpMediaUrl(imageUrl);
    if (!localPath && !(external && isConversationMediaExternalAllowed())) {
        return '';
    }

    try {
        const response = await fetch(localPath || imageUrl, {
            method: 'GET',
            cache: 'force-cache',
            ...(external ? { credentials: 'omit' } : {}),
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch image: status ${response.status}`);
        }
        const contentType = String(response.headers?.get?.('content-type') || '').trim().toLowerCase();
        if (!contentType.startsWith('image/') || contentType.startsWith('image/svg')) {
            throw new Error(`Refusing non-image response: ${contentType || 'unknown type'}`);
        }
        const blob = await response.blob();
        return await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    } catch (error) {
        console.error('Conversation Mode: failed to convert image to base64', error);
        return external ? imageUrl : '';
    }
}

export async function convertImageUrlsToBase64(imageUrls, concurrency = 3, { beforeRead } = {}) {
    const urls = Array.isArray(imageUrls) ? imageUrls : [];
    if (!urls.length) {
        return [];
    }

    const results = new Array(urls.length).fill('');
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(parsePositiveInt(concurrency, 3, 1), urls.length));
    const workers = Array.from({ length: workerCount }, async () => {
        while (nextIndex < urls.length) {
            const index = nextIndex;
            nextIndex += 1;
            await beforeRead?.(index);
            results[index] = await convertImageUrlToBase64(urls[index]);
        }
    });

    await Promise.all(workers);
    return results;
}

export async function buildConversationPromptMessages(messages, directive, speakerName = getCurrentCharName(), { groupId = '', personaId = getConversationPersonaId() } = {}) {
    return composeConversationPromptMessages(messages, directive, speakerName, {
        groupId,
        userName: getConversationPersonaName(personaId, 'User'),
        convertImages: (urls, options) => convertImageUrlsToBase64(urls, 3, options), validateImages: validatePromptImageCopies, mediaPolicy: browserPromptMediaContext(getActiveConversationBranch(getCurrentCharAvatar(), { create: false }) ?? {}, { chatScope: 'branch' }), hash: promptAttachmentHash,
    });
}

export async function updateConversationMemorySummary(avatar = getCurrentCharAvatar(), { branchId = '', force = false, groupId = getConversationGroupIdForAvatar(avatar), notify = false, personaId = getConversationPersonaId() } = {}) {
    const memoryKey = `${getConversationThreadKey(avatar, groupId, { personaId })}:${branchId}`;
    if (!avatar || !memoryKey || memorySummaryBusyAvatars.has(memoryKey)) {
        return false;
    }

    memorySummaryBusyAvatars.add(memoryKey);
    try {
        const { account, scope, bindingRequest } = await captureConversationTextBinding({ avatar, branchId, groupId, personaId });
        const response = await requestConversationBinding('summary/submit', { ...scope, bindingRequest,
            submissionKey: createConversationSubmissionKey(), force, acknowledgement: bindingRequest.acknowledgement }, account);
        if (!response.job) {
            if (notify) toastr.info(`Memory appears after at least ${MEMORY_SUMMARY_MIN_MESSAGES} messages, or when there is enough chat to summarise.`);
            return false;
        }
        const completed = await new Promise(resolve => observeJob(response.job.id, { account,
            onSnapshot: () => refreshConversationStore(account),
            onDone: job => resolve(job.state === 'completed'),
            onStop: reason => { if (reason !== 'done') resolve(false); },
        }));
        if (notify && completed) toastr.success('Conversation memory refreshed.');
        return completed;
    } catch (error) {
        console.warn('Conversation Mode: memory summary update failed', error);
        if (notify) {
            toastr.warning('Conversation memory could not be refreshed. Try again.');
        }
    } finally {
        memorySummaryBusyAvatars.delete(memoryKey);
    }

    return false;
}

/**
 * Ask the server to scan the Lorebook Override book against these messages, or with no override the speaking
 * card's linked lorebooks. `linkedBooks` lists the card's links; with no override and no links there is nothing
 * to scan, so no request is made. A failed request returns null, which leaves the prompt with at most the focus
 * sentence rather than blocking the reply.
 */
export async function fetchConversationLorebook(settings, avatar, messages, { personaId = getConversationPersonaId(), account, maxContext, linkedBooks = [] } = {}) {
    const name = String(settings?.lorebook_override || '').trim();
    if (!name && !(Array.isArray(linkedBooks) && linkedBooks.length && avatar)) return null;
    try {
        const { lorebook } = await requestConversationBinding('lorebook/scan', {
            name, avatar, userName: getConversationPersonaName(personaId, 'User'), maxContext,
            messages: (messages || []).map(message => ({ name: message.name, mes: message.mes })),
        }, account);
        return lorebook ?? null;
    } catch {
        return null;
    }
}

export function buildConversationSystemPrompt(settings, avatar = getCurrentCharAvatar(), { threadAvatar = avatar, branchId = '', groupId = getConversationGroupIdForAvatar(threadAvatar), personaId = getConversationPersonaId(), lorebook = null } = {}) {
    const character = getCharacterForAvatar(avatar);
    const charName = getCharacterChatName(character) || getCurrentCharName();
    const userName = getConversationPersonaName(personaId, 'User');
    const threadSettings = threadAvatar === avatar ? settings : getSettings(threadAvatar, { groupId, personaId });
    const threadCharacter = threadAvatar !== avatar ? getCharacterForAvatar(threadAvatar) : null;
    const partners = getConversationParticipants(threadAvatar, threadSettings, { branchId, groupId, personaId }).filter(participant => participant?.avatar && participant.avatar !== avatar);
    const partnerNames = partners.map(participant => getCharacterChatName(participant)).filter(Boolean);
    const gamesBranch = getActiveConversationBranch(threadAvatar, { branchId, create: false, groupId, personaId });
    const savedGames = gamesBranch?.games;
    const now = new Date();
    const personaContext = composeConversationPersonaDescription(personaId || user_avatar, {
        avatar: threadAvatar,
        groupId,
        personaId,
    }).trim() || (personaId === getConversationPersonaId() ? String(power_user?.persona_description ?? '').trim() : '');
    const schedule = getStoredSchedule(avatar, { personaId });
    let lifeContext = '';
    if (schedule) {
        const current = getCurrentActivityFromSchedule(schedule, avatar, now, { personaId });
        const timeLabel = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        lifeContext = `Current life context: It is ${timeLabel} for ${charName}, who is currently ${current.activity} (status: ${current.status}). Let this naturally color your availability, mood, and what you mention. Stay in this moment of your day.`;
    }
    const promptContext = {
        settings, character, charName, userName, groupId, partnerNames, threadCharacter, personaContext, lifeContext, lorebook,
        timeContext: getConversationLocalTimeContext(now),
        authorNote: settings.authors_note || getCharacterAuthorNote(avatar),
        availability: getAvailabilityCopy(getUserStatus()).label.toLowerCase(),
        personaStatus: getUserPersonaStatus(),
        memorySummary: getConversationMemorySummary(threadAvatar, { branchId, groupId, personaId }),
        soloMemory: settings.include_related_memory && groupId ? getConversationSoloMemorySummary(avatar, { personaId }) : null,
        groupMemories: settings.include_related_memory && !groupId ? getConversationGroupMemorySummaries(avatar, { max: 4, personaId }) : [],
    };
    const compose = gamesContext => composeConversationSystemPrompt({ ...promptContext, gamesContext });
    if (!savedGames || typeof savedGames !== 'object' || Object.keys(savedGames).length === 0) {
        return compose('');
    }
    // Freeze the saved game before the import can yield. A move made while the
    // module loads must not pair a newer board with the captured prompt state.
    const gamesSnapshot = typeof structuredClone === 'function'
        ? structuredClone(savedGames)
        : JSON.parse(JSON.stringify(savedGames));
    // The games rules are only needed while a saved game exists. Loading them
    // here keeps a game-free startup free of the board and puzzle modules.
    return import('./games/prompt-context.js')
        .then(({ buildConversationGamesContext }) => compose(buildConversationGamesContext(gamesSnapshot, {
            charName, palNames: [charName, ...partnerNames], userName,
        })));
}
