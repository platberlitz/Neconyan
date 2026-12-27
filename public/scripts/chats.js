// Move chat functions here from script.js (eventually)

import { Popper, css, DOMPurify } from '../lib.js';
import {
    addCopyToCodeBlocks,
    appendMediaToMessage,
    characters,
    chat,
    eventSource,
    event_types,
    getChatGeneration,
    getCurrentChatId,
    getRequestHeaders,
    name2,
    reloadCurrentChat,
    saveSettingsDebounced,
    this_chid,
    saveChatConditional,
    chat_metadata,
    neutralCharacterName,
    updateChatMetadata,
    system_message_types,
    converter,
    substituteParams,
    getSystemMessageByType,
    printMessages,
    clearChat,
    refreshSwipeButtons,
    getMediaIndex,
    getMediaDisplay,
    chatElement,
} from '../script.js';
import { getCurrentUserHandle } from './user.js';
import { detachMessageMedia } from './prompt-media-policy.js';
import { selected_group } from './group-chats.js';
import { power_user } from './power-user.js';
import {
    extractTextFromHTML,
    extractTextFromMarkdown,
    extractTextFromPDF,
    extractTextFromEpub,
    getBase64Async,
    getStringHash,
    humanFileSize,
    saveBase64AsFile,
    extractTextFromOffice,
    download,
    getFileText,
    getFileExtension,
    convertTextToBase64,
    isSameFile,
    escapeHtml,
    cancelDebounce,
    debounce,
} from './utils.js';
import { extension_settings, renderExtensionTemplateAsync, saveMetadataDebounced } from './extensions.js';
import { POPUP_RESULT, POPUP_TYPE, Popup, callGenericPopup } from './popup.js';
import { ScraperManager } from './scrapers.js';
import { DragAndDropHandler } from './dragdrop.js';
import { renderTemplateAsync } from './templates.js';
import { t, translate } from './i18n.js';
import { humanizedDateTime } from './RossAscends-mods.js';
import { accountStorage } from './util/AccountStorage.js';
import { MEDIA_DISPLAY, MEDIA_SOURCE, MEDIA_TYPE, SCROLL_BEHAVIOR, SWIPE_DIRECTION, debounce_timeout } from './constants.js';
import { changeRowsForReader, runWhenScrollSettles } from './chat-render-lifecycle/anchor.js';

/** Hidden rows restyle; keep the row the reader is looking at where it was. */
function changeMessageVisibilityForReader(messageIds, mutate) {
    const chatElement = document.getElementById('chat');
    const rows = chatElement ? messageIds.map(messageId => chatElement.querySelector(`.mes[mesid="${messageId}"]`)).filter(Boolean) : [];
    return changeRowsForReader(chatElement, rows, mutate);
}

/**
 * @typedef {Object} FileAttachment
 * @property {string} url File URL
 * @property {number} size File size
 * @property {string} name File name
 * @property {number} created Timestamp
 * @property {string} [text] File text
 */

/**
 * @typedef {function} ConverterFunction
 * @param {File} file File object
 * @returns {Promise<string>} Converted file text
 */

const fileSizeLimit = 1024 * 1024 * 350; // 350 MB
const ATTACHMENT_SOURCE = {
    GLOBAL: 'global',
    CHARACTER: 'character',
    CHAT: 'chat',
};

/**
 * @type {Record<string, ConverterFunction>} File converters
 */
const converters = {
    'application/pdf': extractTextFromPDF,
    'text/html': extractTextFromHTML,
    'text/markdown': extractTextFromMarkdown,
    'application/epub+zip': extractTextFromEpub,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': extractTextFromOffice,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': extractTextFromOffice,
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': extractTextFromOffice,
    'application/vnd.oasis.opendocument.text': extractTextFromOffice,
    'application/vnd.oasis.opendocument.presentation': extractTextFromOffice,
    'application/vnd.oasis.opendocument.spreadsheet': extractTextFromOffice,
};

/**
 * Finds a matching key in the converters object.
 * @param {string} type MIME type
 * @returns {string} Matching key
 */
function findConverterKey(type) {
    return Object.keys(converters).find((key) => {
        // Match exact type
        if (type === key) {
            return true;
        }

        // Match wildcards
        if (key.endsWith('*')) {
            return type.startsWith(key.substring(0, key.length - 1));
        }

        return false;
    });
}

/**
 * Determines if the file type has a converter function.
 * @param {string} type MIME type
 * @returns {boolean} True if the file type is convertible, false otherwise.
 */
function isConvertible(type) {
    return Boolean(findConverterKey(type));
}

/**
 * Gets the converter function for a file type.
 * @param {string} type MIME type
 * @returns {ConverterFunction} Converter function
 */
function getConverter(type) {
    const key = findConverterKey(type);
    return key && converters[key];
}

const messageVisibilityOperations = new WeakMap();

/**
 * Mark ranges of messages as hidden ("is_system") or not in one saved write.
 * Overlapping ranges are applied once, and a refused save restores every row.
 * @param {Array<[number, number]>} ranges Inclusive start/end message IDs
 * @param {{ unhide?: boolean, nameFitler?: string|null, keepInMewmory?: boolean }} [options]
 * keepInMewmory hides from prompts only; Mewmory still reads the messages.
 * @returns {Promise<boolean>} Whether the change was saved in the original chat.
 */
export async function hideChatMessageRanges(ranges, { unhide = false, nameFitler = null, keepInMewmory = false, deferUntilScrollSettles = false } = {}) {
    if (!Array.isArray(ranges) || !ranges.length) return false;
    const normalized = [];
    for (const range of ranges) {
        const start = Number(range?.[0]);
        const end = range?.[1] === undefined || range?.[1] === null ? start : Number(range[1]);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) return false;
        normalized.push([start, Math.min(end, chat.length - 1)]);
    }
    const hide = !unhide;
    const originId = getCurrentChatId();
    const originMetadata = chat_metadata;
    if (deferUntilScrollSettles) {
        // Wait for touch or momentum scrolling to stop before collapsing rows above the reader.
        let deferred = true;
        const settle = new Promise(resolve => {
            runWhenScrollSettles(() => {
                deferred = false;
                resolve();
            });
        });
        if (deferred) {
            await settle;
            if (getCurrentChatId() !== originId || chat_metadata !== originMetadata) return false;
        }
    }
    const operation = {};
    const changed = new Map();
    const isCurrent = () => getCurrentChatId() === originId && chat_metadata === originMetadata
        && [...changed.values()].every(({ messageId, message }) => chat[messageId] === message);

    const touchedIds = normalized.flatMap(([start, end]) => Array.from({ length: end - start + 1 }, (_, index) => start + index))
        .filter(messageId => chat[messageId] && (!nameFitler || chat[messageId].name === nameFitler));
    changeMessageVisibilityForReader(touchedIds, () => {
        for (const [start, end] of normalized) {
            for (let messageId = start; messageId <= end; messageId++) {
                const message = chat[messageId];
                if (!message) continue;
                if (nameFitler && message.name !== nameFitler) continue;
                if (!changed.has(messageId)) {
                    changed.set(messageId, { messageId, message, previous: message.is_system, previousKeep: message.extra?.mewmoryKeepHidden });
                }
                messageVisibilityOperations.set(message, operation);
                message.is_system = hide;
                if (hide && keepInMewmory) (message.extra ??= {}).mewmoryKeepHidden = true;
                else if (message.extra) delete message.extra.mewmoryKeepHidden;

                // Also toggle "hidden" state for all visible messages
                const messageBlock = $(`.mes[mesid="${messageId}"]`);
                if (!messageBlock.length) continue;
                messageBlock.attr('is_system', String(hide));
            }
        }

        // Reload swipes. Useful when a last message is hidden.
        refreshSwipeButtons();
    });

    let saved = false;
    try {
        saved = (await saveChatConditional()) !== false;
    } catch (error) {
        console.error('Could not save message visibility.', error);
    }
    const sameChat = isCurrent();
    for (const { messageId, message, previous, previousKeep } of changed.values()) {
        if (messageVisibilityOperations.get(message) !== operation) continue;
        messageVisibilityOperations.delete(message);
        if (!saved && message.is_system === hide) {
            message.is_system = previous;
            if (previousKeep) (message.extra ??= {}).mewmoryKeepHidden = true;
            else if (message.extra) {
                delete message.extra.mewmoryKeepHidden;
                if (!Object.keys(message.extra).length) delete message.extra;
            }
            if (sameChat) changeMessageVisibilityForReader([messageId], () => $(`.mes[mesid="${messageId}"]`).attr('is_system', String(Boolean(previous))));
        }
    }
    if (!sameChat) return false;
    if (!saved) {
        refreshSwipeButtons();
        toastr.error(t`The message visibility change could not be saved. Try again.`);
        return false;
    }
    // Neconyan: keep chat listeners in sync after range-hiding messages so the
    // shell and footer controls can refresh immediately.
    await eventSource.emit(event_types.MESSAGE_UPDATED, normalized[0][0]);
    return isCurrent();
}

/**
 * Mark a range of messages as hidden ("is_system") or not.
 * @param {number} start Starting message ID
 * @param {number} end Ending message ID (inclusive)
 * @param {boolean} unhide If true, unhide the messages instead.
 * @param {string} nameFitler Optional name filter
 * @param {{ keepInMewmory?: boolean }} [options] keepInMewmory hides from prompts only; Mewmory still reads the messages.
 * @returns {Promise<boolean>} Whether the change was saved in the original chat.
 */
export async function hideChatMessageRange(start, end, unhide, nameFitler = null, { keepInMewmory = false } = {}) {
    return hideChatMessageRanges([[start, end]], { unhide: Boolean(unhide), nameFitler, keepInMewmory });
}

/**
 * Mark message as hidden (system message).
 * @deprecated Use hideChatMessageRange.
 * @param {number} messageId Message ID
 * @param {JQuery<Element>} _messageBlock Unused
 * @returns {Promise<void>}
 */
export async function hideChatMessage(messageId, _messageBlock) {
    return hideChatMessageRange(messageId, messageId, false);
}

/**
 * Mark message as visible (non-system message).
 * @deprecated Use hideChatMessageRange.
 * @param {number} messageId Message ID
 * @param {JQuery<Element>} _messageBlock Unused
 * @returns {Promise<void>}
 */
export async function unhideChatMessage(messageId, _messageBlock) {
    return hideChatMessageRange(messageId, messageId, true);
}

/**
 * Adds a file attachment to the message.
 * @param {ChatMessage} message Message object
 * @returns {Promise<void>} A promise that resolves when file is uploaded.
 */
export async function populateFileAttachment(message, inputId = 'file_form_input', { resetForm = true, account } = {}) {
    try {
        if (!message) return;
        if (!message.extra || typeof message.extra !== 'object') message.extra = {};
        const fileInput = document.getElementById(inputId);
        if (!(fileInput instanceof HTMLInputElement)) return;

        for (const file of fileInput.files) {
            const slug = getStringHash(file.name);
            const fileNamePrefix = `${Date.now()}_${slug}`;
            const fileBase64 = await getBase64Async(file);
            let base64Data = fileBase64.split(',')[1];
            const extension = getFileExtension(file);

            const mediaType = MEDIA_TYPE.getFromMime(file.type);
            if (mediaType) {
                const imageUrl = await saveBase64AsFile(base64Data, name2, fileNamePrefix, extension, { account });
                if (!Array.isArray(message.extra.media)) {
                    message.extra.media = [];
                }
                /** @type {MediaAttachment} */
                const mediaAttachment = {
                    url: imageUrl,
                    type: mediaType,
                    title: file.name,
                    source: MEDIA_SOURCE.UPLOAD,
                };
                message.extra.media.push(mediaAttachment);
                message.extra.media_index = message.extra.media.length - 1;
                message.extra.inline_image = true;
            } else {
                const uniqueFileName = `${fileNamePrefix}.txt`;

                if (isConvertible(file.type)) {
                    try {
                        const converter = getConverter(file.type);
                        const fileText = await converter(file);
                        base64Data = convertTextToBase64(fileText);
                    } catch (error) {
                        toastr.error(String(error), t`Could not convert file`);
                        console.error('Could not convert file', error);
                    }
                }

                const fileUrl = await uploadFileAttachment(uniqueFileName, base64Data, { account });

                if (!fileUrl) {
                    continue;
                }

                if (!Array.isArray(message.extra.files)) {
                    message.extra.files = [];
                }

                message.extra.files.push({
                    url: fileUrl,
                    size: file.size,
                    name: file.name,
                    created: Date.now(),
                });
            }
        }
    } catch (error) {
        console.error('Could not upload file', error);
        toastr.error(t`Either the file is corrupted or its format is not supported.`, t`Could not upload the file`);
    } finally {
        if (resetForm) {
            $('#file_form').trigger('reset');
        }
    }
}

/**
 * Uploads file to the server.
 * @param {string} fileName
 * @param {string} base64Data
 * @returns {Promise<string>} File URL
 */
export async function uploadFileAttachment(fileName, base64Data, { account } = {}) {
    try {
        const result = await fetch('/api/files/upload', {
            method: 'POST',
            headers: { ...getRequestHeaders(), ...(account === undefined ? {} : { 'X-Neconyan-Account': account }) },
            body: JSON.stringify({
                name: fileName,
                data: base64Data,
            }),
        });

        if (!result.ok) {
            const error = await result.text();
            throw new Error(error);
        }

        const responseData = await result.json();
        return responseData.path;
    } catch (error) {
        toastr.error(error?.message || String(error), t`Could not upload file`);
        console.error('Could not upload file', error);
    }
}

/**
 * Downloads file from the server.
 * @param {string} url File URL
 * @returns {Promise<string>} File text
 */
export async function getFileAttachment(url) {
    try {
        const result = await fetch(url, {
            method: 'GET',
            cache: 'force-cache',
            headers: getRequestHeaders(),
        });

        if (!result.ok) {
            const error = await result.text();
            throw new Error(error);
        }

        const text = await result.text();
        return text;
    } catch (error) {
        toastr.error(error, t`Could not download file`);
        console.error('Could not download file', error);
    }
}

/**
 * Validates file to make sure it is not binary or not image.
 * @param {File} file File object
 * @returns {Promise<boolean>} True if file is valid, false otherwise.
 */
async function validateFile(file) {
    const fileText = await file.text();
    const isMedia = file.type.startsWith('image/') || file.type.startsWith('video/') || file.type.startsWith('audio/');
    const isBinary = /^[\x00-\x08\x0E-\x1F\x7F-\xFF]*$/.test(fileText);

    if (!isMedia && file.size > fileSizeLimit) {
        toastr.error(t`File is too big. Maximum size is ${humanFileSize(fileSizeLimit)}.`);
        return false;
    }

    // If file is binary
    if (isBinary && !isMedia && !isConvertible(file.type)) {
        toastr.error(t`Binary files are not supported. Select a text file or image.`);
        return false;
    }

    return true;
}

export function hasPendingFileAttachment() {
    const fileInput = document.getElementById('file_form_input');
    if (!(fileInput instanceof HTMLInputElement)) return false;
    return fileInput.files.length > 0;
}

let clearAttachmentScope = null;

/**
 * Displays file information in the message sending form.
 * @param {FileList} fileList File object
 * @returns {Promise<void>}
 */
async function onFileAttach(fileList) {
    if (!fileList || fileList.length === 0) return;

    for (const file of fileList) {
        const isValid = await validateFile(file);

        // If file is binary
        if (!isValid) {
            toastr.warning(t`File ${file.name} is not supported.`);
            $('#file_form').trigger('reset');
            return;
        }
    }

    const name = fileList.length === 1 ? fileList[0].name : t`${fileList.length} files selected`;
    const size = [...fileList].reduce((acc, file) => acc + file.size, 0);
    const title = [...fileList].map(x => x.name).join('\n');
    $('#file_form .file_name').text(name).attr('title', title);
    $('#file_form .file_size').text(humanFileSize(size)).attr('title', size);
    $('#file_form').removeClass('displayNone');

    // A refreshed saved tail also emits CHAT_CHANGED. Only an actual navigation or
    // account change owns this pending composer attachment.
    const currentChatId = getCurrentChatId();
    if (currentChatId) {
        clearAttachmentScope?.();
        const generation = getChatGeneration();
        const account = getCurrentUserHandle();
        const reset = () => $('#file_form').trigger('reset');
        const changed = () => {
            if (getChatGeneration() !== generation || getCurrentUserHandle() !== account || getCurrentChatId() !== currentChatId) reset();
        };
        eventSource.on(event_types.CHAT_CHANGED, changed);
        window.addEventListener('neconyan:account-changing', reset);
        clearAttachmentScope = () => {
            eventSource.removeListener(event_types.CHAT_CHANGED, changed);
            window.removeEventListener('neconyan:account-changing', reset);
            clearAttachmentScope = null;
        };
    }
}

/**
 * Deletes file from a message.
 * @param {JQuery<HTMLElement>} messageBlock Message block element
 * @param {number} messageId Message ID
 * @param {number} fileIndex File index
 */
async function deleteMessageFile(messageBlock, messageId, fileIndex) {
    if (isNaN(messageId) || isNaN(fileIndex)) {
        console.warn('Invalid message ID or file index');
        return;
    }

    const confirm = await callGenericPopup('Are you sure you want to delete this file?', POPUP_TYPE.CONFIRM);

    if (confirm !== POPUP_RESULT.AFFIRMATIVE) {
        console.debug('Delete file cancelled');
        return;
    }

    const message = chat[messageId];

    if (!Array.isArray(message?.extra?.files)) {
        console.debug('Message has no files');
        return;
    }

    if (fileIndex < 0 || fileIndex >= message.extra.files.length) {
        console.warn('Invalid file index for message');
        return;
    }

    const url = message.extra.files[fileIndex]?.url;
    message.extra.files.splice(fileIndex, 1);

    await saveChatConditional();
    await deleteFileFromServer(url);

    appendMediaToMessage(message, messageBlock, SCROLL_BEHAVIOR.KEEP);
}

/**
 * Opens file from message in a modal.
 * @param {number} messageId Message ID
 * @param {number} fileIndex File index
 */
async function viewMessageFile(messageId, fileIndex) {
    if (isNaN(messageId) || isNaN(fileIndex)) {
        console.warn('Invalid message ID or file index');
        return;
    }

    const message = chat[messageId];

    if (!Array.isArray(message?.extra?.files)) {
        console.debug('Message has no files');
        return;
    }

    if (fileIndex < 0 || fileIndex >= message.extra.files.length) {
        console.warn('Invalid file index for message');
        return;
    }

    const messageFile = message.extra.files[fileIndex];

    if (!messageFile) {
        console.debug('Message has no file or it is empty');
        return;
    }

    await openFilePopup(messageFile);
}

/**
 * Inserts a file embed into the message.
 * @param {number} messageId
 * @param {JQuery<HTMLElement>} messageBlock
 * @returns {Promise<void>}
 */
function embedMessageFile(messageId, messageBlock) {
    const message = chat[messageId];

    if (!message) {
        console.warn('Failed to find message with id', messageId);
        return;
    }

    $('#embed_file_input')
        .off('change')
        .on('change', parseAndUploadEmbed)
        .trigger('click');

    async function parseAndUploadEmbed(/** @type {JQuery.ChangeEvent} */ e) {
        if (!(e.target instanceof HTMLInputElement)) return;
        if (!e.target.files.length) return;

        for (const file of e.target.files) {
            const isValid = await validateFile(file);

            if (!isValid) {
                toastr.warning(t`File ${file.name} is not supported.`);
                $('#file_form').trigger('reset');
                return;
            }
        }

        await populateFileAttachment(message, 'embed_file_input');
        await eventSource.emit(event_types.MESSAGE_FILE_EMBEDDED, messageId);
        appendMediaToMessage(message, messageBlock, SCROLL_BEHAVIOR.KEEP);
        await saveChatConditional();
    }
}

/**
 * Appends file content to the message text.
 * @param {ChatMessage} message Message object
 * @param {string} messageText Message text
 * @returns {Promise<string>} Message text with file content appended.
 */
export async function appendFileContent(message, messageText) {
    if (!message || !message.extra || typeof message.extra !== 'object') {
        return messageText;
    }
    if (message.extra.fileLength >= 0) {
        delete message.extra.fileLength;
    }
    if (Array.isArray(message.extra?.files) && message.extra.files.length > 0) {
        const fileTexts = [];
        for (const file of message.extra.files) {
            const fileText = file.text || (await getFileAttachment(file.url));
            if (fileText) {
                fileTexts.push(fileText);
            }
        }
        const mergedFileTexts = fileTexts.join('\n\n') + '\n\n';
        message.extra.fileLength = mergedFileTexts.length;
        return mergedFileTexts + messageText;
    }
    return messageText;
}

/**
 * Replaces style tags in the message text with custom tags with encoded content.
 * @param {string} text
 * @returns {string} Encoded message text
 * @copyright https://github.com/kwaroran/risuAI
 */
export function encodeStyleTags(text) {
    const styleRegex = /<style(?:\s[^>]*)?>([\s\S]*?)<\/style\s*>/gi;
    return text.replaceAll(styleRegex, (_, match) => {
        return `<custom-style>${encodeURIComponent(match)}</custom-style>`;
    });
}

export function isExternalMediaUrl(url) {
    const normalized = String(url ?? '').replace(/[\u0000-\u0020]+/g, '').trim();
    if (!normalized || normalized.startsWith('#')) {
        return false;
    }

    const slashNormalized = normalized.replaceAll('\\', '/');
    const lower = slashNormalized.toLowerCase();
    if (lower.startsWith('data:')) {
        return false;
    }

    const baseOrigin = (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null')
        ? window.location.origin
        : 'http://localhost';

    if (lower.startsWith('blob:')) {
        const blobBody = slashNormalized.slice(5);
        return Boolean(blobBody && !blobBody.toLowerCase().startsWith(baseOrigin.toLowerCase()));
    }

    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(slashNormalized) || slashNormalized.startsWith('//')) {
        try {
            const parsed = new URL(slashNormalized, baseOrigin);
            return parsed.origin !== baseOrigin;
        } catch {
            return true;
        }
    }

    const schemeMatch = slashNormalized.match(/^([a-z][a-z0-9+.-]*):/i);
    if (schemeMatch) {
        const scheme = `${schemeMatch[1].toLowerCase()}:`;
        if (scheme === 'data:' || scheme === 'javascript:' || scheme === 'about:') {
            return false;
        }
        try {
            const parsed = new URL(slashNormalized, baseOrigin);
            return parsed.origin !== baseOrigin;
        } catch {
            return true;
        }
    }

    return false;
}

function stripCssCommentsQuoteAware(value) {
    const src = String(value ?? '');
    let out = '';
    let quote = '';
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (quote) {
            out += ch;
            if (ch === '\\' && i + 1 < src.length) {
                out += src[++i];
            } else if (ch === quote) {
                quote = '';
            }
            continue;
        }

        if (ch === '\'' || ch === '"') {
            quote = ch;
            out += ch;
            continue;
        }

        if (ch === '/' && src[i + 1] === '*') {
            const end = src.indexOf('*/', i + 2);
            if (end === -1) {
                break;
            }
            i = end + 1;
            continue;
        }

        out += ch;
    }
    return out;
}

function unescapeCssText(value) {
    return stripCssCommentsQuoteAware(value)
        .replace(/\\([0-9a-fA-F]{1,6})\s?|\\([\s\S])/g, (_, hex, ch) => {
            if (hex) {
                const codePoint = parseInt(hex, 16);
                return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
                    ? String.fromCodePoint(codePoint)
                    : '\ufffd';
            }
            return ch ?? '';
        });
}

function extractCssUrls(value) {
    const source = stripCssCommentsQuoteAware(value);
    const urls = [];

    const readQuoted = (str, startIdx) => {
        const q = str[startIdx];
        let token = '';
        let i = startIdx + 1;
        while (i < str.length) {
            const ch = str[i];
            if (ch === '\\' && i + 1 < str.length) {
                token += ch + str[i + 1];
                i += 2;
                continue;
            }
            if (ch === q) {
                i++;
                break;
            }
            token += ch;
            i++;
        }
        return { value: unescapeCssText(token).trim(), nextIndex: i };
    };

    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (ch === '\'' || ch === '"') {
            const { value: quotedVal, nextIndex } = readQuoted(source, i);
            if (quotedVal) {
                urls.push(quotedVal);
            }
            i = nextIndex - 1;
            continue;
        }

        if (ch === '(') {
            let j = i - 1;
            while (j >= 0 && /\s/.test(source[j])) j--;
            const identEnd = j + 1;
            while (j >= 0 && (/[a-zA-Z0-9_-]/.test(source[j]) || (j > 0 && source[j - 1] === '\\'))) {
                if (j > 0 && source[j - 1] === '\\') j -= 2;
                else j--;
            }
            const rawIdent = source.slice(j + 1, identEnd);
            const fnName = unescapeCssText(rawIdent).toLowerCase();
            if (fnName === 'url' || fnName.endsWith('-url')) {
                let k = i + 1;
                while (k < source.length && /\s/.test(source[k])) k++;
                if (k < source.length && (source[k] === '\'' || source[k] === '"')) {
                    const { value: urlVal, nextIndex } = readQuoted(source, k);
                    if (urlVal) {
                        urls.push(urlVal);
                    }
                    i = nextIndex - 1;
                } else {
                    let rawArg = '';
                    while (k < source.length && source[k] !== ')') {
                        if (source[k] === '\\' && k + 1 < source.length) {
                            rawArg += source[k] + source[k + 1];
                            k += 2;
                            continue;
                        }
                        if (source[k] === '/' && source[k + 1] === '*') {
                            const endComment = source.indexOf('*/', k + 2);
                            if (endComment === -1) {
                                k = source.length;
                                break;
                            }
                            k = endComment + 2;
                            continue;
                        }
                        rawArg += source[k];
                        k++;
                    }
                    const unescapedArg = unescapeCssText(rawArg).trim();
                    if (unescapedArg) {
                        urls.push(unescapedArg);
                    }
                    i = k;
                }
            }
        }
    }

    return urls;
}

export function hasExternalCssUrl(value) {
    const candidates = extractCssUrls(value);
    if (candidates.some(url => isExternalMediaUrl(url))) {
        return true;
    }

    const rawTrimmed = String(value ?? '').trim();
    const isDeclarationLike = /^[a-zA-Z_-][\w-]*\s*:/.test(rawTrimmed);
    const unescaped = unescapeCssText(value).trim();
    if ((!isDeclarationLike && isExternalMediaUrl(unescaped)) || /@import\b/i.test(unescaped)) {
        return true;
    }

    const withoutQuoted = stripCssCommentsQuoteAware(value)
        .replace(/'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"/g, ' ');
    if (/https?:\/\//i.test(unescapeCssText(withoutQuoted))) {
        return true;
    }

    return false;
}

function sanitizeInlineStyleExternalMedia(styleText) {
    const source = stripCssCommentsQuoteAware(styleText);
    const declarations = [];
    let current = '';
    let quote = '';
    let parenDepth = 0;

    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (quote) {
            current += ch;
            if (ch === '\\' && i + 1 < source.length) {
                current += source[++i];
            } else if (ch === quote) {
                quote = '';
            }
            continue;
        }

        if (ch === '"' || ch === '\'') {
            quote = ch;
            current += ch;
            continue;
        }

        if (ch === '(') {
            parenDepth++;
            current += ch;
            continue;
        }

        if (ch === ')' && parenDepth > 0) {
            parenDepth--;
            current += ch;
            continue;
        }

        if (ch === ';' && parenDepth === 0) {
            if (current.trim()) {
                declarations.push(current.trim());
            }
            current = '';
            continue;
        }

        current += ch;
    }

    if (current.trim()) {
        declarations.push(current.trim());
    }

    return declarations
        .filter(decl => !hasExternalCssUrl(decl))
        .join('; ');
}

const DISALLOWED_STYLE_ANCESTOR_SELECTOR = 'svg, math, textarea, title, option, noscript, script, style, iframe, xmp, noembed, noframes';
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

/**
 * Sanitizes custom style tags in the message text to prevent DOM pollution.
 * @param {string} text Message text
 * @param {object} options Options object
 * @param {string} options.prefix Prefix the selectors with this value
 * @param {string} [options.idPrefix] Prefix id selectors with this value (matches DOMPurify SANITIZE_NAMED_PROPS)
 * @returns {string} Sanitized message text
 * @copyright https://github.com/kwaroran/risuAI
 */
export function decodeStyleTags(text, { prefix, idPrefix } = { prefix: '.mes_text ' }) {
    const sourceText = String(text ?? '');
    if (!/<custom-style[\s>]/i.test(sourceText)) {
        return sourceText;
    }

    const mediaAllowed = isExternalMediaAllowed();
    const disallowedAncestorSelector = typeof DISALLOWED_STYLE_ANCESTOR_SELECTOR !== 'undefined'
        ? DISALLOWED_STYLE_ANCESTOR_SELECTOR
        : 'svg, math, textarea, title, option, noscript, script, style, iframe, xmp, noembed, noframes';
    const htmlNamespace = typeof HTML_NAMESPACE !== 'undefined'
        ? HTML_NAMESPACE
        : 'http://www.w3.org/1999/xhtml';

    function unescapeSelectorText(val) {
        if (typeof unescapeCssText === 'function') {
            return unescapeCssText(val);
        }
        return String(val ?? '')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\\([0-9a-fA-F]{1,6})\s?|\\([\s\S])/g, (_, hex, ch) => {
                if (hex) {
                    const codePoint = parseInt(hex, 16);
                    return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
                        ? String.fromCodePoint(codePoint)
                        : '\ufffd';
                }
                return ch ?? '';
            });
    }

    function checkExternalCssUrl(value) {
        if (typeof hasExternalCssUrl === 'function') {
            return hasExternalCssUrl(value);
        }
        const unescaped = unescapeSelectorText(value);
        return unescaped.includes('://') || /(?:^|[^\w-])url\(\s*['"]?\s*\/\//i.test(unescaped) || unescaped.trim().startsWith('//');
    }

    function isImportRule(rule) {
        if (!rule || rule.type === 'import') {
            return true;
        }
        if (Array.isArray(rule.selectors)) {
            return rule.selectors.some(sel => /@import\b/i.test(unescapeSelectorText(sel)));
        }
        return false;
    }

    function stripLeadingImportStatement(selector) {
        const raw = String(selector ?? '');
        if (!/@import\b/i.test(unescapeSelectorText(raw))) {
            return raw;
        }

        let quote = '';
        let parenDepth = 0;
        let lastImportSemicolon = -1;
        for (let i = 0; i < raw.length; i++) {
            const ch = raw[i];
            if (quote) {
                if (ch === '\\' && i + 1 < raw.length) {
                    i++;
                } else if (ch === quote) {
                    quote = '';
                }
                continue;
            }
            if (ch === '\'' || ch === '"') {
                quote = ch;
                continue;
            }
            if (ch === '(') {
                parenDepth++;
                continue;
            }
            if (ch === ')' && parenDepth > 0) {
                parenDepth--;
                continue;
            }
            if (ch === ';' && parenDepth === 0) {
                const candidate = raw.slice(lastImportSemicolon + 1, i);
                if (/@import\b/i.test(unescapeSelectorText(candidate))) {
                    lastImportSemicolon = i;
                }
            }
        }

        if (lastImportSemicolon !== -1) {
            const remainder = raw.slice(lastImportSemicolon + 1).trim();
            return /@import\b/i.test(unescapeSelectorText(remainder)) ? '' : remainder;
        }
        return '';
    }

    function stripTopLevelImportStatements(cssSource) {
        const raw = String(cssSource ?? '');
        let out = '';
        let i = 0;
        while (i < raw.length) {
            if (raw[i] === '\'' || raw[i] === '"') {
                const q = raw[i];
                out += raw[i++];
                while (i < raw.length) {
                    const ch = raw[i++];
                    out += ch;
                    if (ch === '\\' && i < raw.length) {
                        out += raw[i++];
                    } else if (ch === q) {
                        break;
                    }
                }
                continue;
            }
            if (raw[i] === '/' && raw[i + 1] === '*') {
                const end = raw.indexOf('*/', i + 2);
                if (end === -1) break;
                out += raw.slice(i, end + 2);
                i = end + 2;
                continue;
            }
            if (raw[i] === '@') {
                const slice = raw.slice(i, i + 64);
                if (/^@\s*import\b/i.test(unescapeSelectorText(slice))) {
                    let quote = '';
                    let parenDepth = 0;
                    i++;
                    while (i < raw.length) {
                        const ch = raw[i++];
                        if (quote) {
                            if (ch === '\\' && i < raw.length) i++;
                            else if (ch === quote) quote = '';
                            continue;
                        }
                        if (ch === '\'' || ch === '"') {
                            quote = ch;
                            continue;
                        }
                        if (ch === '(') {
                            parenDepth++;
                            continue;
                        }
                        if (ch === ')' && parenDepth > 0) {
                            parenDepth--;
                            continue;
                        }
                        if (parenDepth === 0 && (ch === ';' || ch === '\n')) {
                            break;
                        }
                    }
                    continue;
                }
            }
            out += raw[i++];
        }
        return out;
    }

    const NESTED_SELECTOR_PSEUDOS = new Set(['has', 'not', 'where', 'is', 'matches', 'any', '-webkit-any', '-moz-any']);
    // At-rules that may sit inside a style rule without leaving the parent's scope.
    const NESTED_GROUP_RULE_TYPES = new Set(['media', 'supports', 'container', 'layer', 'starting-style']);
    const CSS_IDENT_PATTERN = '((?:[\\w-]|\\\\[0-9a-fA-F]{1,6}\\s?|\\\\[^\\n0-9a-fA-F])+)';
    const classSelectorRegex = new RegExp(`\\.${CSS_IDENT_PATTERN}`, 'g');
    const idSelectorRegex = new RegExp(`#${CSS_IDENT_PATTERN}`, 'g');
    const idPrefixValue = typeof idPrefix === 'string' ? idPrefix : '';

    function skipQuoted(source, start) {
        const quote = source[start];
        let i = start + 1;
        while (i < source.length) {
            if (source[i] === '\\') {
                i += 2;
                continue;
            }
            if (source[i] === quote) {
                return i + 1;
            }
            i++;
        }
        return source.length;
    }

    function findClosingParen(source, openIndex) {
        let depth = 0;
        for (let i = openIndex; i < source.length; i++) {
            const ch = source[i];
            if (ch === '\\') {
                i++;
            } else if (ch === '"' || ch === '\'') {
                i = skipQuoted(source, i) - 1;
            } else if (ch === '(') {
                depth++;
            } else if (ch === ')') {
                depth--;
                if (depth === 0) {
                    return i;
                }
            }
        }
        return -1;
    }

    // A nested selector stays inside its parent only when '&' leads it or is absent (implicit '& ').
    // '&' inside :has()/:is()/:not()/:where() or after another compound ('body &') selects ancestors.
    function nestedSelectorEscapesScope(selector) {
        const source = String(selector ?? '').trim();
        let depth = 0;
        let seenContent = false;
        for (let i = 0; i < source.length; i++) {
            const ch = source[i];
            if (ch === '\\') {
                i++;
                seenContent = true;
            } else if (ch === '"' || ch === '\'') {
                i = skipQuoted(source, i) - 1;
                seenContent = true;
            } else if (ch === '(' || ch === '[') {
                depth++;
                seenContent = true;
            } else if (ch === ')' || ch === ']') {
                depth = Math.max(0, depth - 1);
            } else if (ch === '&') {
                if (depth > 0 || seenContent) {
                    return true;
                }
                // Only the leading '&' anchors the selector; later ones sit below it.
                return false;
            } else if (!/\s/.test(ch)) {
                seenContent = true;
            }
        }
        return false;
    }

    function sanitizeTopLevelSelector(selector) {
        const cleaned = sanitizeSelector(selector).trim();
        if (!cleaned) {
            return '';
        }
        // '.mes_text + x' and '.mes_text ~ x' would style the host elements beside the message.
        if (prefix && /^[+~]/.test(cleaned)) {
            return '';
        }
        return prefix + cleaned;
    }

    function sanitizeNestedSelector(selector) {
        if (nestedSelectorEscapesScope(selector)) {
            return '';
        }
        return sanitizeSelector(selector).trim();
    }

    function sanitizeRule(rule, nested = false) {
        if (Array.isArray(rule.selectors)) {
            const nextSelectors = [];
            for (let i = 0; i < rule.selectors.length; i++) {
                const cleanedSelector = stripLeadingImportStatement(rule.selectors[i]);
                if (!cleanedSelector) {
                    continue;
                }
                const sanitizedSelector = nested ? sanitizeNestedSelector(cleanedSelector) : sanitizeTopLevelSelector(cleanedSelector);
                if (sanitizedSelector) {
                    nextSelectors.push(sanitizedSelector);
                }
            }
            rule.selectors = nextSelectors;
        }
        if (Array.isArray(rule.declarations)) {
            rule.declarations = sanitizeBlockEntries(rule.declarations, true);
        }
    }

    function sanitizeSelector(selector) {
        const source = String(selector ?? '');
        let output = '';
        let segmentStart = 0;
        let i = 0;
        while (i < source.length) {
            const ch = source[i];
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (ch === '"' || ch === '\'') {
                i = skipQuoted(source, i);
                continue;
            }
            if (ch === ':') {
                const pseudoMatch = /^:([\w-]+)\(/.exec(source.slice(i, i + 32));
                if (pseudoMatch && NESTED_SELECTOR_PSEUDOS.has(pseudoMatch[1].toLowerCase())) {
                    const openIndex = i + pseudoMatch[0].length - 1;
                    const closeIndex = findClosingParen(source, openIndex);
                    const innerEnd = closeIndex === -1 ? source.length : closeIndex;
                    output += sanitizeSimpleSelector(source.slice(segmentStart, i));
                    output += `:${pseudoMatch[1]}(${sanitizeSelector(source.slice(openIndex + 1, innerEnd))})`;
                    i = closeIndex === -1 ? source.length : closeIndex + 1;
                    segmentStart = i;
                    continue;
                }
            }
            i++;
        }
        output += sanitizeSimpleSelector(source.slice(segmentStart));
        return output;
    }

    function sanitizeSimpleSelector(selector) {
        // Split by spaces but preserve complex selectors
        return selector.split(/\s+/).map((part) => {
            // Handle class selectors, but preserve pseudo-classes and other complex parts
            let sanitizedPart = part.replace(classSelectorRegex, (match, className) => {
                // Don't modify if it's already prefixed with 'custom-'
                if (className.startsWith('custom-')) {
                    return match;
                }
                return `.custom-${className}`;
            });
            if (idPrefixValue) {
                sanitizedPart = sanitizedPart.replace(idSelectorRegex, (match, idName) => {
                    return idName.startsWith(idPrefixValue) ? match : `#${idPrefixValue}${idName}`;
                });
            }
            return sanitizedPart;
        }).join(' ');
    }

    function sanitizeGroupRule(group, nested) {
        if (!nested && Array.isArray(group.selectors)) {
            sanitizeRule(group, false);
        } else if (Array.isArray(group.declarations)) {
            group.declarations = sanitizeBlockEntries(group.declarations, true);
        }
        if (Array.isArray(group.keyframes)) {
            for (const keyframe of group.keyframes) {
                if (keyframe && Array.isArray(keyframe.declarations)) {
                    keyframe.declarations = sanitizeBlockEntries(keyframe.declarations, true);
                }
            }
        }
        if (Array.isArray(group.rules)) {
            group.rules = sanitizeBlockEntries(group.rules, nested);
        }
    }

    /**
     * Sanitises the entries of a stylesheet, at-rule or style rule block.
     * @param {object[]} entries Parsed CSS entries
     * @param {boolean} nested True inside a style rule, where nested rules are relative to the parent
     * @returns {object[]} Entries that are kept
     */
    function sanitizeBlockEntries(entries, nested) {
        const kept = [];
        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') {
                continue;
            }
            switch (entry.type) {
                case 'comment':
                    kept.push(entry);
                    break;
                case 'declaration':
                    // Bare declarations in a top-level group rule (such as @scope (body)) style its root.
                    if (!nested) {
                        break;
                    }
                    if (!mediaAllowed && checkExternalCssUrl(entry.value)) {
                        break;
                    }
                    if (idPrefixValue && typeof entry.value === 'string') {
                        entry.value = prefixLocalCssUrlReferences(entry.value, idPrefixValue);
                    }
                    kept.push(entry);
                    break;
                case 'rule':
                    if (isImportRule(entry)) {
                        break;
                    }
                    sanitizeRule(entry, nested);
                    if (Array.isArray(entry.selectors) && entry.selectors.length === 0) {
                        break;
                    }
                    kept.push(entry);
                    break;
                case 'import':
                    break;
                default:
                    // Nested @import, @scope and other at-rules can reach outside the parent rule.
                    if (nested && !NESTED_GROUP_RULE_TYPES.has(entry.type)) {
                        break;
                    }
                    sanitizeGroupRule(entry, nested);
                    if (Array.isArray(entry.rules) && entry.rules.length === 0) {
                        break;
                    }
                    kept.push(entry);
                    break;
            }
        }
        return kept;
    }

    function sanitizeRuleSet(ruleSet) {
        if (Array.isArray(ruleSet.rules)) {
            ruleSet.rules = sanitizeBlockEntries(ruleSet.rules, false);
        }
    }

    function buildSanitizedStyleContent(encodedStyle) {
        let styleCleaned = stripTopLevelImportStatements(decodeURIComponent(encodedStyle).replaceAll(/<br\s*\/?>/gi, ''));
        const ast = css.parse(styleCleaned);
        const sheet = ast?.stylesheet;
        if (sheet) {
            sanitizeRuleSet(ast.stylesheet);
        }
        // A '</' inside a comment or string would end the style element after sanitisation ran.
        return css.stringify(ast).replaceAll('</', '<\\/');
    }

    if (typeof document !== 'undefined' && typeof document?.createElement === 'function') {
        const template = document.createElement('template');
        template.innerHTML = sourceText;
        const root = template.content ?? template;
        const customStyles = Array.from(root.querySelectorAll('custom-style'));
        if (customStyles.length === 0) {
            return sourceText;
        }

        // A log of many cards repeats the same style block, and every redraw would clean each copy again.
        const cleanedStyles = new Map();
        for (const customStyleNode of customStyles) {
            const invalidNamespace = Boolean(customStyleNode.namespaceURI && customStyleNode.namespaceURI !== htmlNamespace);
            const invalidAncestor = typeof customStyleNode.closest === 'function'
                && Boolean(customStyleNode.closest(disallowedAncestorSelector));
            if (invalidNamespace || invalidAncestor) {
                customStyleNode.remove();
                continue;
            }

            try {
                const source = customStyleNode.innerHTML;
                if (!cleanedStyles.has(source)) cleanedStyles.set(source, buildSanitizedStyleContent(source));
                const cssText = cleanedStyles.get(source);
                const styleEl = document.createElement('style');
                styleEl.textContent = cssText;
                customStyleNode.replaceWith(styleEl);
            } catch (error) {
                customStyleNode.replaceWith(document.createTextNode(`CSS ERROR: ${String(error)}`));
            }
        }

        return template.innerHTML;
    }

    const styleDecodeRegex = /<custom-style>(.+?)<\/custom-style>/gms;
    return sourceText.replaceAll(styleDecodeRegex, (_, style) => {
        try {
            return `<style>${buildSanitizedStyleContent(style)}</style>`;
        } catch (error) {
            return `CSS ERROR: ${escapeHtml(String(error))}`;
        }
    });
}

/**
 * Class to manage style preferences for characters.
 */
class StylesPreference {
    /**
     * Creates a new StylesPreference instance.
     * @param {string|null} avatarId - The avatar ID of the character
     */
    constructor(avatarId) {
        this.avatarId = avatarId;
    }

    /**
     * Gets the account storage key for the style preference.
     */
    get key() {
        return `AllowGlobalStyles-${this.avatarId}`;
    }

    /**
     * Checks if a preference exists for this character.
     * @returns {boolean} True if preference exists, false otherwise
     */
    exists() {
        return this.avatarId
            ? accountStorage.getItem(this.key) !== null
            : true; // No character == assume preference is set
    }

    /**
     * Gets the current style preference.
     * @returns {boolean} True if global styles are allowed, false otherwise
     */
    get() {
        return this.avatarId
            ? accountStorage.getItem(this.key) === 'true'
            : false; // Always disabled when creating a new character
    }

    /**
     * Sets the global styles preference.
     * @param {boolean} allowed - Whether global styles are allowed
     */
    set(allowed) {
        if (this.avatarId) {
            accountStorage.setItem(this.key, String(allowed));
        }
    }
}

/**
 * Formats creator notes in the message text.
 * @param {string} text Raw Markdown text
 * @param {string} avatarId Avatar ID
 * @returns {string} Formatted HTML text
 */
export function formatCreatorNotes(text, avatarId) {
    const preference = new StylesPreference(avatarId);
    const sanitizeStyles = !preference.get();
    // Ids in the notes are prefixed (SANITIZE_NAMED_PROPS), so scoped card CSS follows them.
    const decodeStyleParam = sanitizeStyles
        ? { prefix: '#creator_notes_spoiler ', idPrefix: 'user-content-' }
        : { prefix: '' };
    /** @type {DOMPurify.Config} */
    const config = {
        RETURN_DOM: false,
        RETURN_DOM_FRAGMENT: false,
        RETURN_TRUSTED_TYPE: false,
        MESSAGE_SANITIZE: true,
        SANITIZE_NAMED_PROPS: true,
        ADD_TAGS: ['custom-style'],
        FORBID_TAGS: ['style'],
        FORBID_ATTR: ['data-i18n'],
    };

    let html = converter.makeHtml(substituteParams(text));
    html = encodeStyleTags(html);
    html = DOMPurify.sanitize(html, config);
    html = decodeStyleTags(html, decodeStyleParam);

    return html;
}

async function openGlobalStylesPreferenceDialog() {
    if (selected_group) {
        toastr.info(t`To change the global styles preference, please select a character individually.`);
        return;
    }

    const entityId = getCurrentEntityId();
    const preference = new StylesPreference(entityId);
    const currentValue = preference.get();

    const template = $(await renderTemplateAsync('globalStylesPreference'));

    const allowedRadio = template.find('#global_styles_allowed');
    const forbiddenRadio = template.find('#global_styles_forbidden');

    allowedRadio.on('change', () => {
        preference.set(true);
        allowedRadio.prop('checked', true);
        forbiddenRadio.prop('checked', false);
    });

    forbiddenRadio.on('change', () => {
        preference.set(false);
        allowedRadio.prop('checked', false);
        forbiddenRadio.prop('checked', true);
    });

    const currentPreferenceRadio = currentValue ? allowedRadio : forbiddenRadio;
    template.find(currentPreferenceRadio).prop('checked', true);

    await callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: false, large: false });

    // Re-render the notes if the preference changed
    const newValue = preference.get();
    if (newValue !== currentValue) {
        $('#rm_button_selected_ch').trigger('click');
        setGlobalStylesButtonClass(newValue);
    }
}

async function checkForCreatorNotesStyles() {
    // Don't do anything if in group chat or not in a chat
    if (selected_group || this_chid === undefined) {
        return;
    }

    const notes = characters[this_chid].data?.creator_notes || characters[this_chid].creatorcomment;
    const avatarId = characters[this_chid].avatar;
    const styleContents = getStyleContentsFromMarkdown(notes);

    if (!styleContents) {
        setGlobalStylesButtonClass(null);
        return;
    }

    const preference = new StylesPreference(avatarId);
    const hasPreference = preference.exists();
    if (!hasPreference) {
        const template = $(await renderTemplateAsync('globalStylesPopup'));
        template.find('textarea').val(styleContents);
        const confirmResult = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', {
            wide: false,
            large: false,
            okButton: t`Just to Creator's Notes`,
            cancelButton: t`Apply to the entire app`,
        });

        switch (confirmResult) {
            case POPUP_RESULT.AFFIRMATIVE:
                preference.set(false);
                break;
            case POPUP_RESULT.NEGATIVE:
                preference.set(true);
                break;
            case POPUP_RESULT.CANCELLED:
                preference.set(false);
                break;
        }

        $('#rm_button_selected_ch').trigger('click');
    }

    const currentPreference = preference.get();
    setGlobalStylesButtonClass(currentPreference);
}

/**
 * Sets the class of the global styles button based on the state.
 * @param {boolean|null} state State of the button
 */
function setGlobalStylesButtonClass(state) {
    const button = $('#creators_note_styles_button');
    button.toggleClass('empty', state === null);
    button.toggleClass('allowed', state === true);
    button.toggleClass('forbidden', state === false);
}

/**
 * Extracts the contents of all style elements from the Markdown text.
 * @param {string} text Markdown text
 * @returns {string} The joined contents of all style elements
 */
function getStyleContentsFromMarkdown(text) {
    if (!text) {
        return '';
    }

    const html = converter.makeHtml(substituteParams(text));
    const parsedDocument = new DOMParser().parseFromString(html, 'text/html');
    const styleElements = Array.from(parsedDocument.querySelectorAll('style'));
    return styleElements
        .filter(s => s.textContent.trim().length > 0)
        .map(s => s.textContent.trim())
        .join('\n\n');
}

async function openExternalMediaOverridesDialog() {
    const entityId = getCurrentEntityId();

    if (!entityId) {
        toastr.info(t`No character or group selected`);
        return;
    }

    const template = $(await renderTemplateAsync('forbidMedia'));
    template.find('.forbid_media_global_state_forbidden').toggle(power_user.forbid_external_media);
    template.find('.forbid_media_global_state_allowed').toggle(!power_user.forbid_external_media);
    template.find('#forbid_media_global_default')
        .prop('checked', power_user.forbid_external_media)
        .on('input', function () {
            // Use the settings control's existing save and chat-refresh path.
            $('#forbid_external_media').prop('checked', this.checked).trigger('input');
            template.find('.forbid_media_global_state_forbidden').toggle(power_user.forbid_external_media);
            template.find('.forbid_media_global_state_allowed').toggle(!power_user.forbid_external_media);
        });

    if (power_user.external_media_allowed_overrides.includes(entityId)) {
        template.find('#forbid_media_override_allowed').prop('checked', true);
    } else if (power_user.external_media_forbidden_overrides.includes(entityId)) {
        template.find('#forbid_media_override_forbidden').prop('checked', true);
    } else {
        template.find('#forbid_media_override_global').prop('checked', true);
    }

    callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: false, large: false });
}

export function getCurrentEntityId() {
    if (selected_group) {
        return String(selected_group);
    }

    return characters[this_chid]?.avatar ?? null;
}

export function isExternalMediaAllowed() {
    const entityId = getCurrentEntityId();
    if (!entityId) {
        return !power_user.forbid_external_media;
    }

    if (power_user.external_media_allowed_overrides.includes(entityId)) {
        return true;
    }

    if (power_user.external_media_forbidden_overrides.includes(entityId)) {
        return false;
    }

    return !power_user.forbid_external_media;
}

/**
 * Expands the message media attachment.
 * @param {number} messageId Message ID
 * @param {number} mediaIndex Media index
 * @returns {HTMLElement} Enlarged media element
 */
function expandMessageMedia(messageId, mediaIndex) {
    if (isNaN(messageId) || isNaN(mediaIndex)) {
        console.warn('Invalid message ID or media index');
        return;
    }

    /** @type {ChatMessage} */
    const message = chat[messageId];

    if (!Array.isArray(message?.extra?.media) || message.extra.media.length === 0) {
        console.warn('Message has no media to expand');
        return;
    }

    const mediaAttachment = message.extra.media[mediaIndex];
    const title = mediaAttachment.title || message.extra.title || '';

    if (!mediaAttachment) {
        return;
    }

    if (mediaAttachment.type === MEDIA_TYPE.AUDIO) {
        console.warn('Audio media cannot be expanded');
        return;
    }

    /**
     * Gets the media element based on its type.
     * @returns {HTMLElement} Media element
     */
    function getMediaElement() {
        function getImageElement() {
            const img = document.createElement('img');
            img.src = mediaAttachment.url;
            // Neconyan: defer enlarged image decoding to keep large chats responsive.
            img.loading = 'lazy';
            img.decoding = 'async';
            img.classList.add('img_enlarged');
            return img;
        }

        function getVideoElement() {
            const video = document.createElement('video');
            video.src = mediaAttachment.url;
            video.classList.add('img_enlarged');
            video.controls = true;
            video.autoplay = true;
            return video;
        }

        switch (mediaAttachment.type) {
            case MEDIA_TYPE.IMAGE:
                return getImageElement();
            case MEDIA_TYPE.VIDEO:
                return getVideoElement();
        }

        console.warn('Unsupported media type for enlargement:', mediaAttachment.type);
        return getImageElement();
    }

    const mediaElement = getMediaElement();
    const mediaHolder = document.createElement('div');
    mediaHolder.classList.add('img_enlarged_holder');
    mediaHolder.append(mediaElement);
    const mediaContainer = document.createElement('div');
    mediaContainer.classList.add('img_enlarged_container');
    mediaContainer.append(mediaHolder);

    mediaElement.addEventListener('click', event => {
        const shouldZoom = !mediaElement.classList.contains('zoomed') && mediaElement.nodeName === 'IMG';
        mediaElement.classList.toggle('zoomed', shouldZoom);
        event.stopPropagation();
    });

    if (title.trim().length > 0) {
        const mediaTitlePre = document.createElement('pre');
        const mediaTitleCode = document.createElement('code');
        mediaTitleCode.classList.add('img_enlarged_title', 'txt');
        mediaTitleCode.textContent = title;
        mediaTitlePre.append(mediaTitleCode);
        mediaTitleCode.addEventListener('click', event => {
            event.stopPropagation();
        });
        mediaContainer.append(mediaTitlePre);
        addCopyToCodeBlocks(mediaContainer);
    }

    const popup = new Popup(mediaContainer, POPUP_TYPE.DISPLAY, '', { large: true, transparent: true });

    popup.dlg.style.width = 'unset';
    popup.dlg.style.height = 'unset';
    popup.dlg.addEventListener('click', () => {
        popup.completeCancelled();
    });

    popup.show();
    return mediaElement;
}

/**
 * Deletes an image from a message.
 * @param {number} messageId Message ID
 * @param {number} mediaIndex Image index
 * @param {JQuery<HTMLElement>} messageBlock Message block element
 */
async function deleteMessageMedia(messageId, mediaIndex, messageBlock) {
    const message = chat[messageId];
    if (!message || !Array.isArray(message.extra?.media) || !Number.isSafeInteger(mediaIndex)
        || mediaIndex < 0 || mediaIndex >= message.extra.media.length) return;
    const origin = { chat, metadata: chat_metadata, id: getCurrentChatId(), account: getCurrentUserHandle(), swipe: message.swipe_id };
    const fields = ['media', 'media_index', 'media_display', 'inline_image'];
    const pick = extra => Object.fromEntries(fields.filter(key => Object.hasOwn(extra ?? {}, key)).map(key => [key, extra[key]]));
    const before = structuredClone(pick(message.extra));
    const unchanged = () => chat === origin.chat && chat_metadata === origin.metadata && getCurrentChatId() === origin.id
        && getCurrentUserHandle() === origin.account && chat[messageId] === message && message.swipe_id === origin.swipe;
    const apply = (extra, values) => {
        for (const key of fields) {
            if (Object.hasOwn(values, key)) extra[key] = structuredClone(values[key]);
            else delete extra[key];
        }
    };
    // These toasts say their words whole, so their message and title are marked for the run-time localiser to leave alone.
    const final = (shown, parts = '.toast-message, .toast-title') => { shown?.find?.(parts).attr('data-i18n-ignore', ''); };
    const deleteFromServerId = 'delete_media_files_checkbox';
    let deleteFromServer = true;

    const value = await Popup.show.confirm(t`Delete media from message?`, t`This action can't be undone.`, {
        okButton: t`Delete one`,
        cancelButton: false,
        customButtons: [
            {
                text: t`Delete all`,
                appendAtEnd: true,
                result: POPUP_RESULT.CUSTOM1,
            },
            {
                text: t`Cancel`,
                appendAtEnd: true,
                result: POPUP_RESULT.CANCELLED,
            },
        ],
        customInputs: [
            {
                type: 'checkbox',
                label: t`Also delete files from server`,
                id: deleteFromServerId,
                defaultState: true,
            },
        ],
        onClose: (popup) => {
            deleteFromServer = Boolean(popup.inputResults.get(deleteFromServerId) ?? false);
        },
    });

    if (![POPUP_RESULT.AFFIRMATIVE, POPUP_RESULT.CUSTOM1].includes(value)) return;
    if (!unchanged() || JSON.stringify(pick(message.extra)) !== JSON.stringify(before)) {
        final(toastr.info(t`The chat changed before the image was removed, so nothing was removed. Try again.`)); return;
    }
    const swipeExtra = message.swipe_info?.[message.swipe_id]?.extra;
    const swipeBefore = swipeExtra ? structuredClone(pick(swipeExtra)) : null;
    if (swipeBefore?.media && JSON.stringify(swipeBefore) !== JSON.stringify(before)) {
        final(toastr.warning(t`This reply's saved data disagrees about its images, so nothing was removed. Reload the chat, then try again.`)); return;
    }
    const detached = detachMessageMedia(message.extra, mediaIndex, value === POPUP_RESULT.CUSTOM1);
    const after = pick(detached.extra);
    apply(message.extra, after);
    if (swipeExtra) apply(swipeExtra, after);
    try {
        if (!await saveChatConditional()) throw new Error(t`The change could not be saved, so the image was kept.`);
    } catch (error) {
        if (unchanged() && JSON.stringify(pick(message.extra)) === JSON.stringify(after)) {
            apply(message.extra, before);
            if (swipeExtra && JSON.stringify(pick(swipeExtra)) === JSON.stringify(after)) apply(swipeExtra, swipeBefore);
            appendMediaToMessage(message, messageBlock, SCROLL_BEHAVIOR.KEEP);
        }
        // The message may be another error's text, which the localiser still translates, so only the title is marked.
        final(toastr.error(error.message, translate('Image kept', 'scoped.prompt_media.RMV-04'), { escapeHtml: true }), '.toast-title'); return;
    }
    if (!unchanged()) return;
    appendMediaToMessage(message, messageBlock, SCROLL_BEHAVIOR.KEEP);
    if (deleteFromServer) for (const url of new Set(detached.urls)) {
        if (!unchanged()) return;
        try {
            const result = await deleteMediaFromServer(url, true, origin.account);
            if (result === false) throw new Error('Image file retained');
            if (result?.retained) final(toastr.info(t`Image removed from the message. Its compatible copy is kept on the server, because other chats may use it.`));
        } catch {
            final(toastr.warning(t`Image removed from the message, but its file could not be deleted from the server.`));
        }
    }
}

/**
 * Switches the media display mode for a message.
 * @param {number} messageId Message ID
 * @param {JQuery<HTMLElement>} messageBlock Message block element
 * @param {MEDIA_DISPLAY} targetDisplay Target display mode
 */
async function switchMessageMediaDisplay(messageId, messageBlock, targetDisplay) {
    if (isNaN(messageId)) {
        console.warn('Invalid message ID');
        return;
    }

    /** @type {ChatMessage} */
    const message = chat[messageId];

    if (!message) {
        console.warn('Message not found for ID', messageId);
        return;
    }

    if (!message.extra || typeof message.extra !== 'object') {
        message.extra = {};
    }

    message.extra.media_display = targetDisplay;
    await saveChatConditional();
    appendMediaToMessage(message, messageBlock, SCROLL_BEHAVIOR.KEEP);
}

/**
 * Deletes media file from the server.
 * @param {string} url Path to the media file on the server
 * @param {boolean} [silent=false] If true, do not show error messages
 * @returns {Promise<boolean>} True if media file was deleted, false otherwise.
 */
export async function deleteMediaFromServer(url, silent = false, account = getCurrentUserHandle()) {
    try {
        const result = await fetch('/api/images/delete', {
            method: 'POST',
            headers: { ...getRequestHeaders(), 'X-Neconyan-Account': account },
            body: JSON.stringify({ path: url }),
        });

        if (!result.ok) {
            if (!silent) {
                const error = await result.text();
                throw new Error(error);
            }
            return false;
        }

        if (result.headers.get('content-type')?.includes('application/json')) {
            const outcome = await result.json();
            if (outcome.retained === true) return { retained: true };
        }
        await eventSource.emit(event_types.MEDIA_ATTACHMENT_DELETED, url);
        return true;
    } catch (error) {
        if (!silent) toastr.error(error?.message || String(error), t`Could not delete image`);
        console.error('Could not delete image', error);
        return false;
    }
}

/**
 * Deletes file from the server.
 * @param {string} url Path to the file on the server
 * @param {boolean} [silent=false] If true, do not show error messages
 * @returns {Promise<boolean>} True if file was deleted, false otherwise.
 */
export async function deleteFileFromServer(url, silent = false) {
    try {
        const result = await fetch('/api/files/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ path: url }),
        });

        if (!result.ok) {
            if (!silent) {
                const error = await result.text();
                throw new Error(error);
            }
            return false;
        }

        await eventSource.emit(event_types.FILE_ATTACHMENT_DELETED, url);
        return true;
    } catch (error) {
        toastr.error(error?.message || String(error), t`Could not delete file`);
        console.error('Could not delete file', error);
        return false;
    }
}

/**
 * Opens file attachment in a modal.
 * @param {FileAttachment} attachment File attachment
 */
async function openFilePopup(attachment) {
    const fileText = attachment.text || (await getFileAttachment(attachment.url));

    const modalTemplate = $('<div><pre><code></code></pre></div>');
    modalTemplate.find('code').addClass('txt').text(fileText);
    modalTemplate.addClass('file_modal').addClass('textarea_compact').addClass('fontsize90p');
    addCopyToCodeBlocks(modalTemplate);

    callGenericPopup(modalTemplate, POPUP_TYPE.TEXT, '', { wide: true, large: true });
}

/**
 * Edit a file attachment in a notepad-like modal.
 * @param {FileAttachment} attachment Attachment to edit
 * @param {string} source Attachment source
 * @param {function} callback Callback function
 */
async function editAttachment(attachment, source, callback) {
    const originalFileText = attachment.text || (await getFileAttachment(attachment.url));
    const template = $(await renderExtensionTemplateAsync('attachments', 'notepad'));

    let editedFileText = originalFileText;
    template.find('[name="notepadFileContent"]').val(editedFileText).on('input', function () {
        editedFileText = String($(this).val());
    });

    let editedFileName = attachment.name;
    template.find('[name="notepadFileName"]').val(editedFileName).on('input', function () {
        editedFileName = String($(this).val());
    });

    const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', { wide: true, large: true, okButton: 'Save', cancelButton: 'Cancel' });

    if (result !== POPUP_RESULT.AFFIRMATIVE) {
        return;
    }

    if (editedFileText === originalFileText && editedFileName === attachment.name) {
        return;
    }

    const nullCallback = () => { };
    await deleteAttachment(attachment, source, nullCallback, false);
    const file = new File([editedFileText], editedFileName, { type: 'text/plain' });
    await uploadFileAttachmentToServer(file, source);

    callback();
}

/**
 * Downloads an attachment to the user's device.
 * @param {FileAttachment} attachment Attachment to download
 */
async function downloadAttachment(attachment) {
    const fileText = attachment.text || (await getFileAttachment(attachment.url));
    const blob = new Blob([fileText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = attachment.name;
    a.click();
    URL.revokeObjectURL(url);
}

/**
 * Removes an attachment from the disabled list.
 * @param {FileAttachment} attachment Attachment to enable
 * @param {function} callback Success callback
 */
function enableAttachment(attachment, callback) {
    ensureAttachmentsExist();
    extension_settings.disabled_attachments = extension_settings.disabled_attachments.filter(url => url !== attachment.url);
    saveSettingsDebounced();
    callback();
}

/**
 * Adds an attachment to the disabled list.
 * @param {FileAttachment} attachment Attachment to disable
 * @param {function} callback Success callback
 */
function disableAttachment(attachment, callback) {
    ensureAttachmentsExist();
    extension_settings.disabled_attachments.push(attachment.url);
    saveSettingsDebounced();
    callback();
}

/**
 * Moves a file attachment to a different source.
 * @param {FileAttachment} attachment Attachment to moves
 * @param {string} source Source of the attachment
 * @param {function} callback Success callback
 * @returns {Promise<void>} A promise that resolves when the attachment is moved.
 */
async function moveAttachment(attachment, source, callback) {
    let selectedTarget = source;
    const targets = getAvailableTargets();
    const template = $(await renderExtensionTemplateAsync('attachments', 'move-attachment', { name: attachment.name, targets }));
    template.find('.moveAttachmentTarget').val(source).on('input', function () {
        selectedTarget = String($(this).val());
    });

    const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', { wide: false, large: false, okButton: 'Move', cancelButton: 'Cancel' });

    if (result !== POPUP_RESULT.AFFIRMATIVE) {
        console.debug('Move attachment cancelled');
        return;
    }

    if (selectedTarget === source) {
        console.debug('Move attachment cancelled: same source and target');
        return;
    }

    const content = await getFileAttachment(attachment.url);
    const file = new File([content], attachment.name, { type: 'text/plain' });
    await deleteAttachment(attachment, source, () => { }, false);
    await uploadFileAttachmentToServer(file, selectedTarget);
    callback();
}

/**
 * Deletes an attachment from the server and the chat.
 * @param {FileAttachment} attachment Attachment to delete
 * @param {string} source Source of the attachment
 * @param {function} callback Callback function
 * @param {boolean} [confirm=true] If true, show a confirmation dialog
 * @returns {Promise<void>} A promise that resolves when the attachment is deleted.
 */
export async function deleteAttachment(attachment, source, callback, confirm = true) {
    if (confirm) {
        const result = await callGenericPopup('Are you sure you want to delete this attachment?', POPUP_TYPE.CONFIRM);

        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }
    }

    ensureAttachmentsExist();

    switch (source) {
        case 'global':
            extension_settings.attachments = extension_settings.attachments.filter((a) => a.url !== attachment.url);
            saveSettingsDebounced();
            break;
        case 'chat':
            chat_metadata.attachments = chat_metadata.attachments.filter((a) => a.url !== attachment.url);
            saveMetadataDebounced();
            break;
        case 'character':
            extension_settings.character_attachments[characters[this_chid]?.avatar] = extension_settings.character_attachments[characters[this_chid]?.avatar].filter((a) => a.url !== attachment.url);
            break;
    }

    if (Array.isArray(extension_settings.disabled_attachments) && extension_settings.disabled_attachments.includes(attachment.url)) {
        extension_settings.disabled_attachments = extension_settings.disabled_attachments.filter(url => url !== attachment.url);
        saveSettingsDebounced();
    }

    const silent = confirm === false;
    await deleteFileFromServer(attachment.url, silent);
    callback();
}

/**
 * Determines if the attachment is disabled.
 * @param {FileAttachment} attachment Attachment to check
 * @returns {boolean} True if attachment is disabled, false otherwise.
 */
function isAttachmentDisabled(attachment) {
    return extension_settings.disabled_attachments.some(url => url === attachment?.url);
}

/**
 * Opens the attachment manager.
 */
async function openAttachmentManager() {
    /**
     * Renders a list of attachments.
     * @param {FileAttachment[]} attachments List of attachments
     * @param {string} source Source of the attachments
     */
    async function renderList(attachments, source) {
        /**
         * Sorts attachments by sortField and sortOrder.
         * @param {FileAttachment} a First attachment
         * @param {FileAttachment} b Second attachment
         * @returns {number} Sort order
         */
        function sortFn(a, b) {
            const sortValueA = a[sortField];
            const sortValueB = b[sortField];
            if (typeof sortValueA === 'string' && typeof sortValueB === 'string') {
                return sortValueA.localeCompare(sortValueB) * (sortOrder === 'asc' ? 1 : -1);
            }
            return (sortValueA - sortValueB) * (sortOrder === 'asc' ? 1 : -1);
        }

        /**
         * Filters attachments by name.
         * @param {FileAttachment} a Attachment
         * @returns {boolean} True if attachment matches the filter, false otherwise.
         */
        function filterFn(a) {
            if (!filterString) {
                return true;
            }

            return a.name.toLowerCase().includes(filterString.toLowerCase());
        }
        const sources = {
            [ATTACHMENT_SOURCE.GLOBAL]: '.globalAttachmentsList',
            [ATTACHMENT_SOURCE.CHARACTER]: '.characterAttachmentsList',
            [ATTACHMENT_SOURCE.CHAT]: '.chatAttachmentsList',
        };

        const selected = template
            .find(sources[source])
            .find('.attachmentListItemCheckbox:checked')
            .map((_, el) => $(el).closest('.attachmentListItem').attr('data-attachment-url'))
            .get();

        template.find(sources[source]).empty();

        // Sort attachments by sortField and sortOrder, and apply filter
        const sortedAttachmentList = attachments.slice().filter(filterFn).sort(sortFn);

        for (const attachment of sortedAttachmentList) {
            const isDisabled = isAttachmentDisabled(attachment);
            const attachmentTemplate = template.find('.attachmentListItemTemplate .attachmentListItem').clone();
            attachmentTemplate.toggleClass('disabled', isDisabled);
            attachmentTemplate.attr('data-attachment-url', attachment.url);
            attachmentTemplate.attr('data-attachment-source', source);
            attachmentTemplate.find('.attachmentFileIcon').attr('title', attachment.url);
            attachmentTemplate.find('.attachmentListItemName').text(attachment.name);
            attachmentTemplate.find('.attachmentListItemSize').text(humanFileSize(attachment.size));
            attachmentTemplate.find('.attachmentListItemCreated').text(new Date(attachment.created).toLocaleString());
            attachmentTemplate.find('.viewAttachmentButton').on('click', () => openFilePopup(attachment));
            attachmentTemplate.find('.editAttachmentButton').on('click', () => editAttachment(attachment, source, renderAttachments));
            attachmentTemplate.find('.deleteAttachmentButton').on('click', () => deleteAttachment(attachment, source, renderAttachments));
            attachmentTemplate.find('.downloadAttachmentButton').on('click', () => downloadAttachment(attachment));
            attachmentTemplate.find('.moveAttachmentButton').on('click', () => moveAttachment(attachment, source, renderAttachments));
            attachmentTemplate.find('.enableAttachmentButton').toggle(isDisabled).on('click', () => enableAttachment(attachment, renderAttachments));
            attachmentTemplate.find('.disableAttachmentButton').toggle(!isDisabled).on('click', () => disableAttachment(attachment, renderAttachments));
            template.find(sources[source]).append(attachmentTemplate);

            if (selected.includes(attachment.url)) {
                attachmentTemplate.find('.attachmentListItemCheckbox').prop('checked', true);
            }
        }
    }

    /**
     * Renders buttons for the attachment manager.
     */
    async function renderButtons() {
        const sources = {
            [ATTACHMENT_SOURCE.GLOBAL]: '.globalAttachmentsTitle',
            [ATTACHMENT_SOURCE.CHARACTER]: '.characterAttachmentsTitle',
            [ATTACHMENT_SOURCE.CHAT]: '.chatAttachmentsTitle',
        };

        const modal = template.find('.actionButtonsModal').hide();
        const scrapers = ScraperManager.getDataBankScrapers();

        for (const scraper of scrapers) {
            const isAvailable = await ScraperManager.isScraperAvailable(scraper.id);
            if (!isAvailable) {
                continue;
            }

            const buttonTemplate = template.find('.actionButtonTemplate .actionButton').clone();
            if (scraper.iconAvailable) {
                buttonTemplate.find('.actionButtonIcon').addClass(scraper.iconClass);
                buttonTemplate.find('.actionButtonImg').remove();
            } else {
                buttonTemplate.find('.actionButtonImg').attr('src', scraper.iconClass);
                buttonTemplate.find('.actionButtonIcon').remove();
            }
            buttonTemplate.find('.actionButtonText').text(scraper.name);
            buttonTemplate.attr('title', scraper.description);
            buttonTemplate.on('click', () => {
                const target = modal.attr('data-attachment-manager-target');
                runScraper(scraper.id, target, renderAttachments);
            });
            modal.append(buttonTemplate);
        }

        const modalButtonData = Object.entries(sources).map(entry => {
            const [source, selector] = entry;
            const button = template.find(selector).find('.openActionModalButton').get(0);

            if (!button) {
                return;
            }

            const bodyListener = (e) => {
                if (modal.is(':visible') && (!$(e.target).closest('.openActionModalButton').length)) {
                    modal.hide();
                }

                // Replay a click if the modal was already open by another button
                if ($(e.target).closest('.openActionModalButton').length && !modal.is(':visible')) {
                    modal.show();
                }
            };
            document.body.addEventListener('click', bodyListener);

            const popper = Popper.createPopper(button, modal.get(0), { placement: 'bottom-end' });
            button.addEventListener('click', () => {
                modal.attr('data-attachment-manager-target', source);
                modal.toggle();
                popper.update();
            });

            return { popper, bodyListener };
        }).filter(Boolean);

        return () => {
            modalButtonData.forEach(p => {
                const { popper, bodyListener } = p;
                popper.destroy();
                document.body.removeEventListener('click', bodyListener);
            });
            modal.remove();
        };
    }

    async function renderAttachments() {
        /** @type {FileAttachment[]} */
        const globalAttachments = extension_settings.attachments ?? [];
        /** @type {FileAttachment[]} */
        const chatAttachments = chat_metadata.attachments ?? [];
        /** @type {FileAttachment[]} */
        const characterAttachments = extension_settings.character_attachments?.[characters[this_chid]?.avatar] ?? [];

        await renderList(globalAttachments, ATTACHMENT_SOURCE.GLOBAL);
        await renderList(chatAttachments, ATTACHMENT_SOURCE.CHAT);
        await renderList(characterAttachments, ATTACHMENT_SOURCE.CHARACTER);

        const isNotCharacter = this_chid === undefined || selected_group;
        const isNotInChat = getCurrentChatId() === undefined;
        template.find('.characterAttachmentsBlock').toggle(!isNotCharacter);
        template.find('.chatAttachmentsBlock').toggle(!isNotInChat);

        const characterName = characters[this_chid]?.name || 'Anonymous';
        template.find('.characterAttachmentsName').text(characterName);

        const chatName = getCurrentChatId() || 'Unnamed chat';
        template.find('.chatAttachmentsName').text(chatName);
    }
    const renderAttachmentsDebounced = debounce(renderAttachments, debounce_timeout.short);

    const dragDropHandler = new DragAndDropHandler('.popup', async (files, event) => {
        let selectedTarget = ATTACHMENT_SOURCE.GLOBAL;
        const targets = getAvailableTargets();

        const targetSelectTemplate = $(await renderExtensionTemplateAsync('attachments', 'files-dropped', { count: files.length, targets: targets }));
        targetSelectTemplate.find('.droppedFilesTarget').on('input', function () {
            selectedTarget = String($(this).val());
        });
        const result = await callGenericPopup(targetSelectTemplate, POPUP_TYPE.CONFIRM, '', { wide: false, large: false, okButton: 'Upload', cancelButton: 'Cancel' });
        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            console.log('File upload cancelled');
            return;
        }
        for (const file of files) {
            await uploadFileAttachmentToServer(file, selectedTarget);
        }
        renderAttachments();
    });

    let sortField = accountStorage.getItem('DataBank_sortField') || 'created';
    let sortOrder = accountStorage.getItem('DataBank_sortOrder') || 'desc';
    let filterString = '';

    const template = $(await renderExtensionTemplateAsync('attachments', 'manager', {}));

    template.find('.attachmentSearch').on('input', function () {
        filterString = String($(this).val());
        renderAttachmentsDebounced();
    });
    template.find('.attachmentSearch').on('change', function () {
        filterString = String($(this).val());
        cancelDebounce(renderAttachmentsDebounced);
        renderAttachments();
    });
    template.find('.attachmentSort').on('change', function () {
        if (!(this instanceof HTMLSelectElement) || this.selectedOptions.length === 0) {
            return;
        }

        sortField = this.selectedOptions[0].dataset.sortField;
        sortOrder = this.selectedOptions[0].dataset.sortOrder;
        accountStorage.setItem('DataBank_sortField', sortField);
        accountStorage.setItem('DataBank_sortOrder', sortOrder);
        renderAttachments();
    });
    function handleBulkAction(action) {
        return async () => {
            const selectedAttachments = document.querySelectorAll('.attachmentListItemCheckboxContainer .attachmentListItemCheckbox:checked');

            if (selectedAttachments.length === 0) {
                toastr.info(t`No attachments selected.`, t`Data Bank`);
                return;
            }

            if (action.confirmMessage) {
                const confirm = await callGenericPopup(action.confirmMessage, POPUP_TYPE.CONFIRM);
                if (confirm !== POPUP_RESULT.AFFIRMATIVE) {
                    return;
                }
            }

            const includeDisabled = true;
            const attachments = getDataBankAttachments(includeDisabled);
            selectedAttachments.forEach(async (checkbox) => {
                const listItem = checkbox.closest('.attachmentListItem');
                if (!(listItem instanceof HTMLElement)) {
                    return;
                }
                const url = listItem.dataset.attachmentUrl;
                const source = listItem.dataset.attachmentSource;
                const attachment = attachments.find(a => a.url === url);
                if (!attachment) {
                    return;
                }
                await action.perform(attachment, source);
            });

            document.querySelectorAll('.attachmentListItemCheckbox, .attachmentsBulkEditCheckbox').forEach(checkbox => {
                if (checkbox instanceof HTMLInputElement) {
                    checkbox.checked = false;
                }
            });

            await renderAttachments();
        };
    }

    template.find('.bulkActionDisable').on('click', handleBulkAction({
        perform: (attachment) => disableAttachment(attachment, () => { }),
    }));

    template.find('.bulkActionEnable').on('click', handleBulkAction({
        perform: (attachment) => enableAttachment(attachment, () => { }),
    }));

    template.find('.bulkActionDelete').on('click', handleBulkAction({
        confirmMessage: 'Are you sure you want to delete the selected attachments?',
        perform: async (attachment, source) => await deleteAttachment(attachment, source, () => { }, false),
    }));

    template.find('.bulkActionSelectAll').on('click', () => {
        $('.attachmentListItemCheckbox:visible').each((_, checkbox) => {
            if (checkbox instanceof HTMLInputElement) {
                checkbox.checked = true;
            }
        });
    });
    template.find('.bulkActionSelectNone').on('click', () => {
        $('.attachmentListItemCheckbox:visible').each((_, checkbox) => {
            if (checkbox instanceof HTMLInputElement) {
                checkbox.checked = false;
            }
        });
    });

    const cleanupFn = await renderButtons();
    await verifyAttachments();
    await renderAttachments();
    await callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: true, large: true, okButton: 'Close', allowVerticalScrolling: true });

    cancelDebounce(renderAttachmentsDebounced);
    cleanupFn();
    dragDropHandler.destroy();
}

/**
 * Gets a list of available targets for attachments.
 * @returns {string[]} List of available targets
 */
function getAvailableTargets() {
    const targets = Object.values(ATTACHMENT_SOURCE);

    const isNotCharacter = this_chid === undefined || selected_group;
    const isNotInChat = getCurrentChatId() === undefined;

    if (isNotCharacter) {
        targets.splice(targets.indexOf(ATTACHMENT_SOURCE.CHARACTER), 1);
    }

    if (isNotInChat) {
        targets.splice(targets.indexOf(ATTACHMENT_SOURCE.CHAT), 1);
    }

    return targets;
}

/**
 * Runs a known scraper on a source and saves the result as an attachment.
 * @param {string} scraperId Id of the scraper
 * @param {string} target Target for the attachment
 * @param {function} callback Callback function
 * @returns {Promise<void>} A promise that resolves when the source is scraped.
 */
async function runScraper(scraperId, target, callback) {
    try {
        console.log(`Running scraper ${scraperId} for ${target}`);
        const files = await ScraperManager.runDataBankScraper(scraperId);

        if (!Array.isArray(files)) {
            console.warn('Scraping returned nothing');
            return;
        }

        if (files.length === 0) {
            console.warn('Scraping returned no files');
            toastr.info(t`No files were scraped.`, t`Data Bank`);
            return;
        }

        for (const file of files) {
            await uploadFileAttachmentToServer(file, target);
        }

        toastr.success(t`Scraped ${files.length} files from ${scraperId} to ${target}.`, t`Data Bank`);
        callback();
    } catch (error) {
        console.error('Scraping failed', error);
        toastr.error(t`The files could not be fetched. Try again in a moment.`, t`Could not fetch files`);
    }
}

/**
 * Uploads a file attachment to the server.
 * @param {File} file File to upload
 * @param {string} target Target for the attachment
 * @returns {Promise<string>} Path to the uploaded file
 */
export async function uploadFileAttachmentToServer(file, target) {
    const isValid = await validateFile(file);

    if (!isValid) {
        return;
    }

    let base64Data = await getBase64Async(file);
    const slug = getStringHash(file.name);
    const uniqueFileName = `${Date.now()}_${slug}.txt`;

    if (isConvertible(file.type)) {
        try {
            const converter = getConverter(file.type);
            const fileText = await converter(file);
            base64Data = convertTextToBase64(fileText);
        } catch (error) {
            toastr.error(String(error), t`Could not convert file`);
            console.error('Could not convert file', error);
        }
    } else {
        const fileText = await file.text();
        base64Data = convertTextToBase64(fileText);
    }

    const fileUrl = await uploadFileAttachment(uniqueFileName, base64Data);
    const convertedSize = Math.round(base64Data.length * 0.75);

    if (!fileUrl) {
        return;
    }

    const attachment = {
        url: fileUrl,
        size: convertedSize,
        name: file.name,
        created: Date.now(),
    };

    ensureAttachmentsExist();

    switch (target) {
        case ATTACHMENT_SOURCE.GLOBAL:
            extension_settings.attachments.push(attachment);
            saveSettingsDebounced();
            break;
        case ATTACHMENT_SOURCE.CHAT:
            chat_metadata.attachments.push(attachment);
            saveMetadataDebounced();
            break;
        case ATTACHMENT_SOURCE.CHARACTER:
            extension_settings.character_attachments[characters[this_chid]?.avatar].push(attachment);
            saveSettingsDebounced();
            break;
    }

    return fileUrl;
}

function ensureAttachmentsExist() {
    if (!Array.isArray(extension_settings.disabled_attachments)) {
        extension_settings.disabled_attachments = [];
    }

    if (!Array.isArray(extension_settings.attachments)) {
        extension_settings.attachments = [];
    }

    if (!Array.isArray(chat_metadata.attachments)) {
        chat_metadata.attachments = [];
    }

    if (this_chid !== undefined && characters[this_chid]) {
        if (!extension_settings.character_attachments) {
            extension_settings.character_attachments = {};
        }

        if (!Array.isArray(extension_settings.character_attachments[characters[this_chid].avatar])) {
            extension_settings.character_attachments[characters[this_chid].avatar] = [];
        }
    }
}

/**
 * Gets all currently available attachments. Ignores disabled attachments by default.
 * @param {boolean} [includeDisabled=false] If true, include disabled attachments
 * @returns {FileAttachment[]} List of attachments
 */
export function getDataBankAttachments(includeDisabled = false) {
    // Neconyan: reading must not create chat_metadata.attachments. Every reader below already
    // falls back to an empty list, and an empty array written here dirties a chat just by looking
    // at it, which costs a full chat-file rewrite on the next save.
    const globalAttachments = extension_settings.attachments ?? [];
    const chatAttachments = chat_metadata.attachments ?? [];
    const characterAttachments = extension_settings.character_attachments?.[characters[this_chid]?.avatar] ?? [];

    return [...globalAttachments, ...chatAttachments, ...characterAttachments].filter(x => includeDisabled || !isAttachmentDisabled(x));
}

/**
 * Gets all attachments for a specific source. Includes disabled attachments by default.
 * @param {string} source Attachment source
 * @param {boolean} [includeDisabled=true] If true, include disabled attachments
 * @returns {FileAttachment[]} List of attachments
 */
export function getDataBankAttachmentsForSource(source, includeDisabled = true) {
    // Neconyan: see getDataBankAttachments. Reading is not a reason to write to chat_metadata.
    function getBySource() {
        switch (source) {
            case ATTACHMENT_SOURCE.GLOBAL:
                return extension_settings.attachments ?? [];
            case ATTACHMENT_SOURCE.CHAT:
                return chat_metadata.attachments ?? [];
            case ATTACHMENT_SOURCE.CHARACTER:
                return extension_settings.character_attachments?.[characters[this_chid]?.avatar] ?? [];
        }

        return [];
    }

    return getBySource().filter(x => includeDisabled || !isAttachmentDisabled(x));
}

/**
 * Verifies all attachments in the Data Bank.
 * @returns {Promise<void>} A promise that resolves when attachments are verified.
 */
async function verifyAttachments() {
    for (const source of Object.values(ATTACHMENT_SOURCE)) {
        await verifyAttachmentsForSource(source);
    }
}

/**
 * Verifies all attachments for a specific source.
 * @param {string} source Attachment source
 * @returns {Promise<void>} A promise that resolves when attachments are verified.
 */
async function verifyAttachmentsForSource(source) {
    try {
        const attachments = getDataBankAttachmentsForSource(source);
        const urls = attachments.map(a => a.url);
        const response = await fetch('/api/files/verify', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ urls }),
        });

        if (!response.ok) {
            const error = await response.text();
            throw new Error(error);
        }

        const verifiedUrls = await response.json();
        for (const attachment of attachments) {
            if (verifiedUrls[attachment.url] === false) {
                console.log('Deleting orphaned attachment', attachment);
                await deleteAttachment(attachment, source, () => { }, false);
            }
        }
    } catch (error) {
        console.error('Attachment verification failed', error);
    }
}

const NEUTRAL_CHAT_KEY = 'neutralChat';

export function preserveNeutralChat() {
    if (this_chid !== undefined || selected_group || name2 !== neutralCharacterName) {
        return;
    }

    sessionStorage.setItem(NEUTRAL_CHAT_KEY, JSON.stringify({ chat, chat_metadata }));
}

export function restoreNeutralChat() {
    if (this_chid !== undefined || selected_group || name2 !== neutralCharacterName) {
        return;
    }

    const neutralChat = sessionStorage.getItem(NEUTRAL_CHAT_KEY);
    if (!neutralChat) {
        return;
    }

    const { chat: neutralChatData, chat_metadata: neutralChatMetadata } = JSON.parse(neutralChat);
    chat.splice(0, chat.length, ...neutralChatData);
    updateChatMetadata(neutralChatMetadata, true);
    sessionStorage.removeItem(NEUTRAL_CHAT_KEY);
}

/**
 * Registers a file converter function.
 * @param {string} mimeType MIME type
 * @param {ConverterFunction} converter Function to convert file
 * @returns {void}
 */
export function registerFileConverter(mimeType, converter) {
    if (typeof mimeType !== 'string' || typeof converter !== 'function') {
        console.error('Invalid converter registration');
        return;
    }

    if (Object.keys(converters).includes(mimeType)) {
        console.error('Converter already registered');
        return;
    }

    converters[mimeType] = converter;
}

const NAMED_PROP_ID_REFERENCE_ATTRIBUTES = ['list', 'form', 'popovertarget', 'commandfor'];
const NAMED_PROP_ID_LIST_ATTRIBUTES = [
    'for',
    'aria-activedescendant',
    'aria-controls',
    'aria-describedby',
    'aria-details',
    'aria-errormessage',
    'aria-flowto',
    'aria-labelledby',
    'aria-owns',
    'headers',
];
const NAMED_PROP_FRAGMENT_ATTRIBUTES = ['href', 'xlink:href', 'usemap'];
const NAMED_PROP_CSS_URL_ATTRIBUTES = ['style', 'fill', 'stroke', 'clip-path', 'mask', 'filter', 'marker-start', 'marker-mid', 'marker-end'];
const LOCAL_CSS_URL_REFERENCE_REGEX = /url\(\s*(['"]?)#([^'"()\s]+)\1\s*\)/gi;

/**
 * Points local url(#id) references in CSS text at ids carrying the given prefix.
 * @param {string} value CSS text or presentation attribute value
 * @param {string} prefix Prefix DOMPurify gives ids and names
 * @returns {string} Updated value
 */
export function prefixLocalCssUrlReferences(value, prefix) {
    if (!value || !prefix || !value.includes('#')) {
        return value;
    }
    return value.replace(LOCAL_CSS_URL_REFERENCE_REGEX, (match, quote, id) => {
        return id.startsWith(prefix) ? match : `url(${quote}#${prefix}${id}${quote})`;
    });
}

/**
 * Rewrites attributes that refer to ids or names so they still match after DOMPurify prefixes them.
 * @param {Element} node Sanitised element
 * @param {string} prefix Prefix DOMPurify gives ids and names
 */
function prefixNamedPropReferences(node, prefix) {
    const prefixId = (id) => (id.startsWith(prefix) ? id : `${prefix}${id}`);
    const update = (attributeName, value, next) => {
        if (next !== value) {
            node.setAttribute(attributeName, next);
        }
    };

    for (const attributeName of NAMED_PROP_ID_REFERENCE_ATTRIBUTES) {
        const value = node.getAttribute(attributeName);
        if (value?.trim()) {
            update(attributeName, value, prefixId(value.trim()));
        }
    }

    for (const attributeName of NAMED_PROP_ID_LIST_ATTRIBUTES) {
        const value = node.getAttribute(attributeName);
        if (value?.trim()) {
            update(attributeName, value, value.trim().split(/\s+/).map(prefixId).join(' '));
        }
    }

    for (const attributeName of NAMED_PROP_FRAGMENT_ATTRIBUTES) {
        const value = node.getAttribute(attributeName);
        if (value && value.length > 1 && value.startsWith('#')) {
            update(attributeName, value, `#${prefixId(value.slice(1))}`);
        }
    }

    for (const attributeName of NAMED_PROP_CSS_URL_ATTRIBUTES) {
        const value = node.getAttribute(attributeName);
        if (value) {
            update(attributeName, value, prefixLocalCssUrlReferences(value, prefix));
        }
    }
}

export function addDOMPurifyHooks() {
    const NAMED_PROPS_PREFIX = 'user-content-';
    const EXTERNAL_URL_ATTRIBUTES = ['href', 'xlink:href', 'src', 'poster', 'data', 'action', 'formaction', 'ping', 'background', 'cite', 'longdesc'];

    DOMPurify.addHook('afterSanitizeAttributes', function (node, _, config) {
        // Allow target="_blank" in links, unless the caller forbids the target attribute.
        const targetForbidden = Array.isArray(config?.FORBID_ATTR) && config.FORBID_ATTR.includes('target');
        if ('target' in node && !targetForbidden) {
            node.setAttribute('target', '_blank');
            node.setAttribute('rel', 'noopener noreferrer');
        }

        if (!(node instanceof Element)) {
            return;
        }

        // DOMPurify prefixes ids and names (SANITIZE_NAMED_PROPS), so point in-message references at the prefixed values.
        if (config?.SANITIZE_NAMED_PROPS) {
            prefixNamedPropReferences(node, NAMED_PROPS_PREFIX);
        }

        // Strict mode (sandboxed card scripts): never keep a URL that points at another origin.
        if (config?.MESSAGE_BLOCK_EXTERNAL_URLS) {
            for (const attributeName of EXTERNAL_URL_ATTRIBUTES) {
                const value = node.getAttribute(attributeName);
                if (value && isExternalMediaUrl(value)) {
                    node.removeAttribute(attributeName);
                }
            }
            const srcset = node.getAttribute('srcset');
            if (srcset && srcset.split(',').some(candidate => isExternalMediaUrl(candidate.trim().split(/\s+/)[0]))) {
                node.removeAttribute('srcset');
            }
        }

        // Mark message-authored styles here, before extensions add their own formatting.
        if (config.MESSAGE_SANITIZE && (
            node.getAttribute('style')?.trim() ||
            (node.classList.length && Array.from(node.classList).some(name => name.startsWith('custom-')))
        )) {
            node.setAttribute('data-nn-message-style', '');
        }
    });

    DOMPurify.addHook('uponSanitizeAttribute', (node, data, config) => {
        if (!config.MESSAGE_SANITIZE) {
            return;
        }

        /* Retain the classes on UI elements of messages that interact with the main UI */
        const permittedNodeTypes = ['BUTTON', 'DIV'];
        if (config.MESSAGE_ALLOW_SYSTEM_UI && node.classList.contains('menu_button') && permittedNodeTypes.includes(node.nodeName)) {
            return;
        }

        const blockExternalMedia = () => Boolean(config.MESSAGE_BLOCK_EXTERNAL_URLS) || !isExternalMediaAllowed();

        switch (data.attrName) {
            case 'class': {
                if (data.attrValue && !config.MESSAGE_PRESERVE_CLASSES) {
                    data.attrValue = data.attrValue.split(' ').map((v) => {
                        if (v.startsWith('fa-') || v.startsWith('note-') || v === 'monospace') {
                            return v;
                        }

                        return 'custom-' + v;
                    }).join(' ');
                }
                break;
            }
            case 'style': {
                if (data.attrValue && blockExternalMedia()) {
                    const sanitizedStyle = sanitizeInlineStyleExternalMedia(data.attrValue);
                    if (!sanitizedStyle) {
                        data.keepAttr = false;
                    } else {
                        data.attrValue = sanitizedStyle;
                    }
                }
                break;
            }
            case 'background': {
                if (data.attrValue && blockExternalMedia() && (isExternalMediaUrl(data.attrValue) || hasExternalCssUrl(data.attrValue))) {
                    console.warn('External media blocked', data.attrValue);
                    data.keepAttr = false;
                }
                break;
            }
        }
    });

    DOMPurify.addHook('uponSanitizeElement', (node, _, config) => {
        if (!config.MESSAGE_SANITIZE) {
            return;
        }

        // Raw <style> (HTML or SVG) never survives message sanitising; card styles travel as <custom-style>.
        if (String(node?.nodeName || '').toUpperCase() === 'STYLE') {
            node.remove();
            return;
        }

        // Replace line breaks with <br> in unknown elements
        if (node instanceof HTMLUnknownElement) {
            node.innerHTML = node.innerHTML.trim();

            /** @type {Text[]} */
            const candidates = [];
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
                const textNode = /** @type {Text} */ (walker.currentNode);
                if (!textNode.data.includes('\n')) continue;

                // Skip if this text node is within a <pre> (any ancestor)
                if (textNode.parentElement && textNode.parentElement.closest('pre')) continue;

                candidates.push(textNode);
            }

            for (const textNode of candidates) {
                const parts = textNode.data.split('\n');
                const frag = document.createDocumentFragment();
                parts.forEach((part, idx) => {
                    if (part.length) {
                        frag.appendChild(document.createTextNode(part));
                    }
                    if (idx < parts.length - 1) {
                        frag.appendChild(document.createElement('br'));
                    }
                });
                textNode.replaceWith(frag);
            }
        }

        const forceBlockExternal = Boolean(config.MESSAGE_BLOCK_EXTERNAL_URLS);
        const isMediaAllowed = !forceBlockExternal && isExternalMediaAllowed();
        if (isMediaAllowed) {
            return;
        }

        if (!(node instanceof Element)) {
            return;
        }

        let mediaBlocked = false;
        const tagName = String(node.tagName || '').toUpperCase();

        switch (tagName) {
            case 'AUDIO':
            case 'VIDEO':
            case 'SOURCE':
            case 'TRACK':
            case 'EMBED':
            case 'OBJECT':
            case 'IMG':
            case 'INPUT':
            case 'IMAGE':
            case 'FEIMAGE': {
                const src = node.getAttribute('src');
                const data = node.getAttribute('data');
                const srcset = node.getAttribute('srcset');
                const poster = node.getAttribute('poster');
                const href = node.getAttribute('href');
                const xlinkHref = node.getAttribute('xlink:href');

                if (srcset) {
                    const srcsetUrls = srcset.split(',');

                    for (const srcsetUrl of srcsetUrls) {
                        const [url] = srcsetUrl.trim().split(/\s+/);

                        if (isExternalMediaUrl(url)) {
                            console.warn('External media blocked', url);
                            node.remove();
                            mediaBlocked = true;
                            break;
                        }
                    }
                }

                if (src && isExternalMediaUrl(src)) {
                    console.warn('External media blocked', src);
                    mediaBlocked = true;
                    node.remove();
                }

                if (data && isExternalMediaUrl(data)) {
                    console.warn('External media blocked', data);
                    mediaBlocked = true;
                    node.remove();
                }

                if (poster && isExternalMediaUrl(poster)) {
                    console.warn('External media blocked', poster);
                    mediaBlocked = true;
                    node.removeAttribute('poster');
                }

                if (href && isExternalMediaUrl(href)) {
                    console.warn('External media blocked', href);
                    mediaBlocked = true;
                    node.remove();
                }

                if (xlinkHref && isExternalMediaUrl(xlinkHref)) {
                    console.warn('External media blocked', xlinkHref);
                    mediaBlocked = true;
                    node.remove();
                }

                if (mediaBlocked && (node instanceof HTMLMediaElement)) {
                    node.autoplay = false;
                    node.pause();
                }
            }
                break;
        }

        if (mediaBlocked && !forceBlockExternal) {
            const entityId = getCurrentEntityId();
            const warningShownKey = `mediaWarningShown:${entityId}`;

            if (accountStorage.getItem(warningShownKey) === null) {
                const warningToast = toastr.warning(
                    t`Use the 'Ext. Media' button to allow it. Click on this message to dismiss.`,
                    t`External media has been blocked`,
                    {
                        timeOut: 5000,
                        extendedTimeOut: 5000,
                        preventDuplicates: true,
                        onclick: () => toastr.clear(warningToast),
                    },
                );

                accountStorage.setItem(warningShownKey, 'true');
            }
        }
    });
}

/**
 * Switches an image to the next or previous one in the swipe list.
 * @param {number} messageId Message ID
 * @param {JQuery<HTMLElement>} element Message element
 * @param {string} direction Swipe direction
 * @returns {Promise<void>}
 */
async function onImageSwiped(messageId, element, direction) {
    const animationClass = 'fa-fade';
    const messageMedia = element.find('.mes_img, .mes_video');

    // Current image is already animating
    if (messageMedia.hasClass(animationClass)) {
        return;
    }

    const message = chat[messageId];
    const media = message?.extra?.media;

    if (!message || !Array.isArray(media) || media.length === 0) {
        console.warn('No media found in the message');
        return;
    }

    const currentIndex = getMediaIndex(message);
    const mediaDisplay = getMediaDisplay(message);

    if (mediaDisplay !== MEDIA_DISPLAY.GALLERY) {
        console.warn('Image swiping is only supported for gallery media display');
        return;
    }

    await eventSource.emit(event_types.IMAGE_SWIPED, { message, element, direction });

    if (media.length === 1) {
        console.warn('Only one media item in the message, swiping is not applicable');
        return;
    }

    // Switch to previous image or wrap around if at the beginning
    if (direction === SWIPE_DIRECTION.LEFT) {
        const newIndex = currentIndex === 0 ? media.length - 1 : currentIndex - 1;
        message.extra.media_index = newIndex;
    }

    // Switch to next image or generate a new one if at the end
    if (direction === SWIPE_DIRECTION.RIGHT) {
        const newIndex = currentIndex === media.length - 1 ? 0 : currentIndex + 1;
        message.extra.media_index = newIndex >= media.length ? 0 : newIndex;
    }

    await saveChatConditional();
    appendMediaToMessage(message, element);
}

export function initChatUtilities() {
    $(document).on('click', '.mes_hide', async function () {
        const messageBlock = $(this).closest('.mes');
        const messageId = Number(messageBlock.attr('mesid'));
        await hideChatMessageRange(messageId, messageId, false);
    });

    $(document).on('click', '.mes_unhide', async function () {
        const messageBlock = $(this).closest('.mes');
        const messageId = Number(messageBlock.attr('mesid'));
        await hideChatMessageRange(messageId, messageId, true);
    });

    $(document).on('click', '.mes_file_delete', async function () {
        const messageBlock = $(this).closest('.mes');
        const messageId = Number(messageBlock.attr('mesid'));
        const fileBlock = $(this).closest('.mes_file_container');
        const fileIndex = Number(fileBlock.attr('data-index'));
        await deleteMessageFile(messageBlock, messageId, fileIndex);
    });

    $(document).on('click', '.mes_file_open', async function () {
        const messageBlock = $(this).closest('.mes');
        const messageId = Number(messageBlock.attr('mesid'));
        const fileBlock = $(this).closest('.mes_file_container');
        const fileIndex = Number(fileBlock.attr('data-index'));
        await viewMessageFile(messageId, fileIndex);
    });

    $(document).on('click', '.assistant_note_export', async function (_e) {
        /** @type {ChatHeader} */
        const chatHeader = {
            chat_metadata: chat_metadata,
            user_name: 'unused',
            character_name: 'unused',
        };
        const chatToSave = [
            chatHeader,
            ...chat.filter(x => x?.extra?.type !== system_message_types.ASSISTANT_NOTE),
        ];

        download(chatToSave.map((m) => JSON.stringify(m)).join('\n'), `Assistant - ${humanizedDateTime()}.jsonl`, 'application/json');
    });

    $(document).on('click', '.assistant_note_import', async function () {
        const importFile = async () => {
            const file = fileInput.files[0];
            if (!file) {
                return;
            }

            try {
                const text = await getFileText(file);
                const lines = text.split('\n').filter(line => line.trim() !== '');
                const messages = lines.map(line => JSON.parse(line));
                const metadata = messages.shift()?.chat_metadata || {};
                messages.unshift(getSystemMessageByType(system_message_types.ASSISTANT_NOTE));
                await clearChat();
                chat.splice(0, chat.length, ...messages);
                updateChatMetadata(metadata, true);
                await printMessages();
            } catch (error) {
                console.error('Error importing assistant chat:', error);
                toastr.error(t`This file is either damaged or not a valid chat file (JSONL, the format chats are saved in).`, t`Could not import chat`);
            }
        };
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.jsonl';
        fileInput.addEventListener('change', importFile);
        fileInput.click();
    });

    const fileInput = document.getElementById('file_form_input');

    // Do not change. #attachFile is added by extension.
    $(document).on('click', '#attachFile', function () {
        if (!(fileInput instanceof HTMLInputElement)) return;
        const $fileInput = $(fileInput);

        // Preserve existing files in DataTransfer
        const dataTransfer = new DataTransfer();
        for (const file of fileInput.files) {
            dataTransfer.items.add(file);
        }

        $fileInput.off('change').on('change', async () => {
            for (const file of fileInput.files) {
                if (!Array.from(dataTransfer.files).some(f => isSameFile(f, file))) {
                    dataTransfer.items.add(file);
                }
            }

            fileInput.files = dataTransfer.files;
            await onFileAttach(fileInput.files);
        });

        $fileInput.trigger('click');
    });

    // Do not change. #manageAttachments is added by extension.
    $(document).on('click', '#manageAttachments', function () {
        openAttachmentManager();
    });

    $(document).on('click', '.mes_embed', function () {
        const messageBlock = $(this).closest('.mes');
        const messageId = Number(messageBlock.attr('mesid'));
        embedMessageFile(messageId, messageBlock);
    });

    $(document).on('click', '.editor_maximize', async function (e) {
        e.preventDefault();
        e.stopPropagation();

        const broId = $(this).attr('data-for');
        const bro = $(`#${broId}`);
        const contentEditable = bro.is('[contenteditable]');
        const withTab = $(this).attr('data-tab');

        if (!bro.length) {
            console.error('Could not find editor with id', broId);
            return;
        }

        const wrapper = document.createElement('div');
        wrapper.classList.add('height100p', 'wide100p', 'flex-container');
        wrapper.classList.add('flexFlowColumn', 'justifyCenter', 'alignitemscenter');
        const textarea = document.createElement('textarea');
        textarea.dataset.for = broId;
        if (bro[0].dataset.macros !== undefined) {
            textarea.dataset.macros = bro[0].dataset.macros;
            textarea.dataset.macrosAutocomplete = 'always'; // Always show autocomplete in expanded editor
            textarea.dataset.macrosAutocompleteStyle = 'expanded'; // Use expanded autocomplete style
        }
        if (bro[0].dataset.macroDialect) {
            textarea.dataset.macroDialect = bro[0].dataset.macroDialect;
        }
        textarea.value = String(contentEditable ? bro[0].innerText : bro.val());
        textarea.readOnly = !contentEditable && (bro.prop('readonly') || bro.prop('disabled'));
        textarea.classList.add('height100p', 'wide100p', 'maximized_textarea');
        bro.hasClass('monospace') && textarea.classList.add('monospace');
        bro.hasClass('mdHotkeys') && textarea.classList.add('mdHotkeys');
        textarea.addEventListener('input', function () {
            if (contentEditable) {
                bro[0].innerText = textarea.value;
                bro.trigger('input');
            } else {
                bro.val(textarea.value).trigger('input');
            }
        });
        wrapper.appendChild(textarea);

        if (withTab) {
            textarea.addEventListener('keydown', (evt) => {
                if (evt.key == 'Tab' && !evt.shiftKey && !evt.ctrlKey && !evt.altKey) {
                    evt.preventDefault();
                    const start = textarea.selectionStart;
                    const end = textarea.selectionEnd;
                    if (end - start > 0 && textarea.value.substring(start, end).includes('\n')) {
                        const lineStart = textarea.value.lastIndexOf('\n', start);
                        const count = textarea.value.substring(lineStart, end).split('\n').length - 1;
                        textarea.value = `${textarea.value.substring(0, lineStart)}${textarea.value.substring(lineStart, end).replace(/\n/g, '\n\t')}${textarea.value.substring(end)}`;
                        textarea.selectionStart = start + 1;
                        textarea.selectionEnd = end + count;
                    } else {
                        textarea.value = `${textarea.value.substring(0, start)}\t${textarea.value.substring(end)}`;
                        textarea.selectionStart = start + 1;
                        textarea.selectionEnd = end + 1;
                    }
                } else if (evt.key == 'Tab' && evt.shiftKey && !evt.ctrlKey && !evt.altKey) {
                    evt.preventDefault();
                    const start = textarea.selectionStart;
                    const end = textarea.selectionEnd;
                    const lineStart = textarea.value.lastIndexOf('\n', start);
                    const count = textarea.value.substring(lineStart, end).split('\n\t').length - 1;
                    textarea.value = `${textarea.value.substring(0, lineStart)}${textarea.value.substring(lineStart, end).replace(/\n\t/g, '\n')}${textarea.value.substring(end)}`;
                    textarea.selectionStart = start - 1;
                    textarea.selectionEnd = end - count;
                }
            });
        }

        await callGenericPopup(wrapper, POPUP_TYPE.TEXT, '', { wide: true, large: true });
    });

    $(document).on('click', 'body .mes .mes_text, body .mes .mes_reasoning', function (event) {
        if (!power_user.click_to_edit) return;
        if (window.getSelection().toString()) return;
        if ($('.edit_textarea').length) return;
        $(this).closest('.mes').find('.mes_edit').trigger('click');
        if ($(event.target).closest('.mes_reasoning').length) {
            $('.reasoning_edit_textarea')[0]?.focus({ preventScroll: true }); // Neconyan: reasoning.js already reveals the textarea; a scrolling focus double-jumps.
        }
    });

    $(document).on('click', '.open_media_overrides', openExternalMediaOverridesDialog);
    $(document).on('input', '#forbid_media_override_allowed', function () {
        const entityId = getCurrentEntityId();
        if (!entityId) return;
        power_user.external_media_allowed_overrides.push(entityId);
        power_user.external_media_forbidden_overrides = power_user.external_media_forbidden_overrides.filter((v) => v !== entityId);
        saveSettingsDebounced();
        reloadCurrentChat();
    });
    $(document).on('input', '#forbid_media_override_forbidden', function () {
        const entityId = getCurrentEntityId();
        if (!entityId) return;
        power_user.external_media_forbidden_overrides.push(entityId);
        power_user.external_media_allowed_overrides = power_user.external_media_allowed_overrides.filter((v) => v !== entityId);
        saveSettingsDebounced();
        reloadCurrentChat();
    });
    $(document).on('input', '#forbid_media_override_global', function () {
        const entityId = getCurrentEntityId();
        if (!entityId) return;
        power_user.external_media_allowed_overrides = power_user.external_media_allowed_overrides.filter((v) => v !== entityId);
        power_user.external_media_forbidden_overrides = power_user.external_media_forbidden_overrides.filter((v) => v !== entityId);
        saveSettingsDebounced();
        reloadCurrentChat();
    });

    $('#creators_note_styles_button').on('click', function (e) {
        e.stopPropagation();
        openGlobalStylesPreferenceDialog();
    });

    /**
     * Returns information about the closest media container.
     * @returns {MediaContainerInfo} Information about the media container
     * @typedef {object} MediaContainerInfo
     * @property {JQuery<HTMLElement>} messageBlock The closest message block
     * @property {number} messageId The message ID
     * @property {JQuery<HTMLElement>} mediaBlock The closest media container block
     * @property {number} mediaIndex The media index within the message
     */
    function getMediaContainerInfo(containerClass = '.mes_media_container') {
        const messageBlock = $(this).closest('.mes');
        const messageId = Number(messageBlock.attr('mesid'));
        const mediaBlock = $(this).closest(containerClass);
        const mediaIndex = Number(mediaBlock.attr('data-index'));
        return { messageBlock, messageId, mediaBlock, mediaIndex };
    }
    chatElement.on('click', '.mes_img', async function () {
        const { messageId, mediaIndex } = getMediaContainerInfo.call(this);
        expandMessageMedia(messageId, mediaIndex);
    });
    chatElement.on('click', '.mes_media_enlarge', async function () {
        const { messageId, mediaIndex } = getMediaContainerInfo.call(this);
        expandMessageMedia(messageId, mediaIndex).click();
    });
    chatElement.on('click', '.mes_media_delete', async function () {
        const { messageId, mediaIndex, messageBlock } = getMediaContainerInfo.call(this);
        await deleteMessageMedia(messageId, mediaIndex, messageBlock);
    });
    chatElement.on('click', '.mes_media_list', async function () {
        const { messageId, messageBlock } = getMediaContainerInfo.call(this);
        await switchMessageMediaDisplay(messageId, messageBlock, MEDIA_DISPLAY.GALLERY);
    });
    chatElement.on('click', '.mes_media_gallery', async function () {
        const { messageId, messageBlock } = getMediaContainerInfo.call(this);
        await switchMessageMediaDisplay(messageId, messageBlock, MEDIA_DISPLAY.LIST);
    });
    chatElement.on('click', '.mes_img_swipe_left', async function () {
        const { messageId, messageBlock } = getMediaContainerInfo.call(this);
        await onImageSwiped(messageId, messageBlock, SWIPE_DIRECTION.LEFT);
    });
    chatElement.on('click', '.mes_img_swipe_right', async function () {
        const { messageId, messageBlock } = getMediaContainerInfo.call(this);
        await onImageSwiped(messageId, messageBlock, SWIPE_DIRECTION.RIGHT);
    });

    $('#file_form').on('reset', function () {
        clearAttachmentScope?.();
        $('#file_form').addClass('displayNone');
    });

    document.getElementById('send_textarea').addEventListener('paste', async function (event) {
        if (event.clipboardData.files.length === 0) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();

        await handleFileAttach(Array.from(event.clipboardData.files));
    });

    new DragAndDropHandler('#form_sheld', async (files) => {
        await handleFileAttach(files);
    });

    /**
     * Common handler for file attachments.
     * @param {File[]} files Files to attach
     * @returns {Promise<void>}
     */
    async function handleFileAttach(files) {
        if (!(fileInput instanceof HTMLInputElement)) return;

        // Workaround for Firefox: Use a DataTransfer object to indirectly set fileInput.files
        const dataTransfer = new DataTransfer();
        for (const file of fileInput.files) {
            dataTransfer.items.add(file);
        }

        // Preserve existing non-duplicate files in the input
        for (const file of files) {
            if (!Array.from(dataTransfer.files).some(f => isSameFile(f, file))) {
                dataTransfer.items.add(file);
            }
        }

        fileInput.files = dataTransfer.files;
        await onFileAttach(fileInput.files);
    }

    eventSource.on(event_types.CHAT_CHANGED, checkForCreatorNotesStyles);
}
