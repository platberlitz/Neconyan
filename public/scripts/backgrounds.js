import { Fuse, localforage } from '../lib.js';
import { characters, chat_metadata, eventSource, event_types, generateQuietPrompt, getCurrentChatId, getRequestHeaders, getThumbnailUrl, saveMetadata, saveSettingsDebounced, this_chid } from '../script.js';
import { saveMetadataDebounced } from './extensions.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { createThumbnail, flashHighlight, getBase64Async, stringFormat, debounce, setupScrollToTop, saveBase64AsFile, getFileExtension, sortIgnoreCaseAndAccents } from './utils.js';
import { debounce_timeout } from './constants.js';
import { getCurrentLocale, t, translate } from './i18n.js';
import { confirmDelete, sendDelete } from './litterbox-policy.js';
import { formatInterfaceCount, formatInterfaceSlots, formatLocaleSlots } from './localization-format.js';
import { uiText } from './ui-text.js';
import { callGenericPopup, Popup, POPUP_TYPE } from './popup.js';
import { groups, selected_group } from './group-chats.js';
import { humanizedDateTime } from './RossAscends-mods.js';
import { beginThumbnailVersions, forgetThumbnailVersion, rememberThumbnailVersions, withThumbnailVersion } from './thumbnail-versions.js';
import { deleteMediaFromServer, hasExternalCssUrl, isExternalMediaAllowed, isExternalMediaUrl } from './chats.js';

const BG_METADATA_KEY = 'custom_background';
const LIST_METADATA_KEY = 'chat_backgrounds';

/** @type {Array<{id: string, name: string, thumbnailFile: string}>} */
let folderList = [];
/** @type {Object.<string, string[]>} filename → folderIds */
let imageFolderMap = {};
/** @type {string|null} Currently active folder drill-in, or null for root */
let activeFolderId = null;
/** @type {Set<string>} Selected system backgrounds for group folder actions */
const selectedSystemBackgroundFiles = new Set();
/** @type {boolean} Whether click-to-select mode is active for system backgrounds */
let isBackgroundSelectionMode = false;

// A single transparent PNG pixel used as a placeholder for errored backgrounds
const PNG_PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const PNG_PIXEL_BLOB = new Blob([Uint8Array.from(atob(PNG_PIXEL), c => c.charCodeAt(0))], { type: 'image/png' });
const PLACEHOLDER_IMAGE = `url('data:image/png;base64,${PNG_PIXEL}')`;

/**
 * Wraps a URL in a double-quoted CSS url() so quotes, backslashes and newlines cannot end the string.
 * @param {string} value URL
 * @returns {string} CSS url() value
 */
function cssUrlValue(value) {
    const escaped = String(value ?? '')
        .replace(/[\\"]/g, '\\$&')
        .replace(/[\n\r\f]/g, char => `\\${char.charCodeAt(0).toString(16)} `);
    return `url("${escaped}")`;
}

/**
 * Escapes a value for use inside a quoted CSS attribute selector.
 * @param {string} value Raw value
 * @returns {string} Escaped value
 */
function cssSelectorValue(value) {
    const text = String(value ?? '');
    return typeof globalThis.CSS?.escape === 'function'
        ? globalThis.CSS.escape(text)
        : text.replace(/[\\"'\]\n\r\f]/g, char => `\\${char.charCodeAt(0).toString(16)} `);
}

const THUMBNAIL_COLUMNS_MIN = 2;
const THUMBNAIL_COLUMNS_MAX = 8;
const THUMBNAIL_COLUMNS_MAX_MOBILE = 3;
const THUMBNAIL_COLUMNS_DEFAULT_DESKTOP = 5;
const THUMBNAIL_COLUMNS_DEFAULT_MOBILE = 3;
const THUMBNAIL_COLUMNS_MOBILE_QUERY = '(max-width: 768px)';
const MOBILE_BACKGROUND_QUERY = '(max-width: 768px) and (orientation: portrait)';

// Keep the saved URL unchanged; only the displayed image may have a phone composition.
let displayedBackgroundUrl = null;
let displayedBackgroundRevision = 0;
let lastRenderedBackgroundImage = null;

function renderDisplayedBackground() {
    // Extensions can set #bg1 directly, including temporary generated images.
    // Keep those changes rather than replacing them on a fit or viewport change.
    const currentImage = document.getElementById('bg1')?.style.backgroundImage;
    if (lastRenderedBackgroundImage !== null && currentImage !== undefined && currentImage !== lastRenderedBackgroundImage) {
        displayedBackgroundUrl = currentImage;
    }
    applyDisplayedBackground();
}

function applyDisplayedBackground() {
    if (displayedBackgroundUrl === null) return;
    let url = displayedBackgroundUrl;
    if (window.matchMedia?.(MOBILE_BACKGROUND_QUERY).matches
        && ['classic', 'cover'].includes(background_settings.fitting)
        && background_settings.position === 'auto') {
        const match = /^url\("backgrounds\/(.*)"\)$/.exec(url);
        if (match) {
            try {
                const filename = decodeURIComponent(match[1]);
                if (filename.startsWith('Neconyan Theme - ') && filename.endsWith('.jpg')) {
                    url = `url("/api/backgrounds/mobile/${encodeURIComponent(filename)}?v=${displayedBackgroundRevision}")`;
                }
            } catch {
                // A malformed saved URL keeps its original display behaviour.
            }
        }
    }
    $('#bg1').css('background-image', url);
    lastRenderedBackgroundImage = document.getElementById('bg1')?.style.backgroundImage ?? null;
}

function setDisplayedBackground(url) {
    displayedBackgroundUrl = url;
    applyDisplayedBackground();
}

/**
 * Storage for frontend-generated background thumbnails.
 * This is used to store thumbnails for backgrounds that cannot be generated on the server.
 */
const THUMBNAIL_STORAGE = localforage.createInstance({ name: 'SillyTavern_Thumbnails' });

/**
 * Cache for thumbnail blob URLs.
 * @type {Map<string, string>}
 */
const THUMBNAIL_BLOBS = new Map();

const THUMBNAIL_CONFIG = {
    width: 160,
    height: 90,
};

const ANIMATED_BACKGROUND_EXTENSIONS = ['mp4', 'webm', 'ogv', 'm4v', 'webp', 'gif', 'apng'];
const NATIVE_VIDEO_BACKGROUND_EXTENSIONS = ['mp4', 'webm', 'ogv', 'm4v'];

/**
 * Cache for image metadata.
 * @type {Map<string, import('../../src/endpoints/image-metadata.js').ImageMetadata>}
 */
const METADATA_CACHE = new Map();

/**
 * Background source types.
 * @readonly
 * @enum {number}
 */
const BG_SOURCES = {
    GLOBAL: 0,
    CHAT: 1,
};

/**
 * Background sorting options.
 * @readonly
 * @enum {string}
 */
const BG_SORT_OPTIONS = {
    AZ: 'az',
    ZA: 'za',
    NEWEST: 'newest',
    OLDEST: 'oldest',
};

/**
 * Mapping of background sources to their corresponding tab IDs.
 * @readonly
 * @type {Record<string, string>}
 */
const BG_TABS = Object.freeze({
    [BG_SOURCES.GLOBAL]: 'bg_global_tab',
    [BG_SOURCES.CHAT]: 'bg_chat_tab',
});

/**
 * Global IntersectionObserver instance for lazy loading backgrounds
 * @type {IntersectionObserver|null}
 */
let lazyLoadObserver = null;

/**
 * Cache for the current list of system background filenames.
 * Used to re-sort backgrounds without refetching from the server.
 * @type {Array<{filename: string, isAnimated: boolean}>}
 */
let cachedSystemBackgrounds = [];
let backgroundLibraryLoaded = false;
let backgroundLibraryPromise;

const BACKGROUND_POSITIONS = Object.freeze({
    center: '50% 50%',
    left: '0% 50%',
    right: '100% 50%',
    top: '50% 0%',
    bottom: '50% 100%',
});

export let background_settings = {
    name: '__transparent.png',
    url: generateUrlParameter('__transparent.png', false),
    fitting: 'classic',
    position: 'auto',
    animation: false,
    sortOrder: BG_SORT_OPTIONS.AZ,
};

/**
 * Sorts an array of background filenames based on the current sort order.
 * @param {string[]} backgrounds - Array of background filenames
 * @param {boolean} isCustom - Whether these are custom (chat) backgrounds
 * @returns {string[]} Sorted array of background filenames
 */
function sortBackgrounds(backgrounds, isCustom = false) {
    const sortOrder = background_settings.sortOrder || BG_SORT_OPTIONS.AZ;

    return [...backgrounds].sort((a, b) => {
        switch (sortOrder) {
            case BG_SORT_OPTIONS.AZ:
                return sortIgnoreCaseAndAccents(a, b);
            case BG_SORT_OPTIONS.ZA:
                return sortIgnoreCaseAndAccents(b, a);
            case BG_SORT_OPTIONS.NEWEST:
            case BG_SORT_OPTIONS.OLDEST: {
                const keyA = isCustom ? a : `backgrounds/${a}`;
                const keyB = isCustom ? b : `backgrounds/${b}`;
                const metaA = METADATA_CACHE.get(keyA);
                const metaB = METADATA_CACHE.get(keyB);
                const timestampA = metaA?.addedTimestamp ?? 0;
                const timestampB = metaB?.addedTimestamp ?? 0;
                // Newest first (descending) or oldest first (ascending)
                return sortOrder === BG_SORT_OPTIONS.NEWEST
                    ? timestampB - timestampA
                    : timestampA - timestampB;
            }
            default:
                return 0;
        }
    });
}

/**
 * Creates a single thumbnail DOM element. The CSS now handles all sizing.
 * @param {object} imageData - Data for the image (filename, isCustom, isAnimated).
 * @returns {HTMLElement} The created thumbnail element.
 */
function createThumbnailElement(imageData) {
    const bg = imageData.filename;
    const isCustom = imageData.isCustom;
    const isAnimated = imageData.isAnimated ?? false;
    const mediaType = imageData.mediaType ?? (isVideoBackgroundExtension(bg) ? 'video' : 'image');

    const thumbnail = $('#background_template .bg_example').clone();

    const clipper = document.createElement('div');
    clipper.className = 'thumbnail-clipper lazy-load-background';
    clipper.style.backgroundImage = PLACEHOLDER_IMAGE;

    // Apply dominant color and aspect ratio as placeholder if available
    const metadataKey = isCustom ? bg : `backgrounds/${bg}`;
    const metadata = METADATA_CACHE.get(metadataKey);
    if (metadata) {
        if (metadata.dominantColor) {
            clipper.style.backgroundColor = metadata.dominantColor;
        }
        if (metadata.aspectRatio) {
            thumbnail.css('aspect-ratio', metadata.aspectRatio);
        }
    }

    const titleElement = thumbnail.find('.BGSampleTitle');
    clipper.appendChild(titleElement.get(0));
    thumbnail.append(clipper);

    const url = generateUrlParameter(bg, isCustom);
    const title = isCustom ? bg.split('/').pop() : bg;
    const friendlyTitle = String(title || '').slice(0, title.lastIndexOf('.'));

    thumbnail.attr('title', title);
    thumbnail.attr('bgfile', bg);
    thumbnail.attr('custom', String(isCustom));
    thumbnail.attr('animated', String(isAnimated));
    thumbnail.attr('data-media-type', mediaType);
    thumbnail.data('url', url);
    thumbnail.find('.bg-delete-button').attr('aria-label', t`Delete background: ${title}`);
    titleElement.text(friendlyTitle);

    return thumbnail.get(0);
}

function getMobileThumbnailColumnsQuery() {
    return window.matchMedia?.(THUMBNAIL_COLUMNS_MOBILE_QUERY);
}

function getMaxThumbnailColumnsForViewport() {
    return getMobileThumbnailColumnsQuery()?.matches ? THUMBNAIL_COLUMNS_MAX_MOBILE : THUMBNAIL_COLUMNS_MAX;
}

function clampThumbnailColumns(count, maxColumns = THUMBNAIL_COLUMNS_MAX) {
    return Math.max(THUMBNAIL_COLUMNS_MIN, Math.min(count, maxColumns));
}

function getEffectiveThumbnailColumns() {
    return clampThumbnailColumns(background_settings.thumbnailColumns, getMaxThumbnailColumnsForViewport());
}

/**
 * Updates the rendered thumbnail column count without overwriting the saved desktop preference.
 */
function updateThumbnailColumnsControls() {
    const effectiveCount = getEffectiveThumbnailColumns();
    document.documentElement.style.setProperty('--bg-thumb-columns', effectiveCount.toString());

    $('#bg_thumb_zoom_in').prop('disabled', effectiveCount <= THUMBNAIL_COLUMNS_MIN);
    $('#bg_thumb_zoom_out').prop('disabled', effectiveCount >= getMaxThumbnailColumnsForViewport());
}

/**
 * Applies the saved thumbnail column preference to the current viewport.
 * @param {number} count - The preferred number of columns.
 */
function applyThumbnailColumns(count) {
    background_settings.thumbnailColumns = clampThumbnailColumns(count);
    updateThumbnailColumnsControls();

    saveSettingsDebounced();
}

export function loadBackgroundSettings(settings) {
    let backgroundSettings = settings.background;
    if (!backgroundSettings || !backgroundSettings.name || !backgroundSettings.url) {
        backgroundSettings = background_settings;
    }
    if (!backgroundSettings.fitting) {
        backgroundSettings.fitting = 'classic';
    }
    if (!Object.hasOwn(backgroundSettings, 'animation')) {
        backgroundSettings.animation = false;
    }
    if (!backgroundSettings.sortOrder) {
        backgroundSettings.sortOrder = BG_SORT_OPTIONS.AZ;
    }

    // If a value is already saved, use it. Otherwise, determine default based on screen size.
    let columns = backgroundSettings.thumbnailColumns;
    if (!columns) {
        const isNarrowScreen = getMobileThumbnailColumnsQuery()?.matches;
        columns = isNarrowScreen ? THUMBNAIL_COLUMNS_DEFAULT_MOBILE : THUMBNAIL_COLUMNS_DEFAULT_DESKTOP;
    }
    background_settings.thumbnailColumns = columns;
    background_settings.sortOrder = backgroundSettings.sortOrder;
    background_settings.animation = backgroundSettings.animation;
    applyThumbnailColumns(background_settings.thumbnailColumns);

    setBackground(backgroundSettings.name, backgroundSettings.url);
    setFittingClass(backgroundSettings.fitting);
    $('#background_fitting').val(backgroundSettings.fitting);
    setBackgroundPosition(backgroundSettings.position);
    $('#background_position').val(background_settings.position);
    $('#background_thumbnails_animation').prop('checked', background_settings.animation);
    $('#bg-sort').val(background_settings.sortOrder);
    highlightSelectedBackground();
}

/**
 * Sets the background for the current chat and adds it to the list of custom backgrounds.
 * @param {{url: string, path:string}} backgroundInfo
 */
async function forceSetBackground(backgroundInfo) {
    saveBackgroundMetadata(backgroundInfo.url);
    setDisplayedBackground(backgroundInfo.url);

    const list = chat_metadata[LIST_METADATA_KEY] || [];
    const bg = backgroundInfo.path;
    list.push(bg);
    chat_metadata[LIST_METADATA_KEY] = list;
    saveMetadataDebounced();
    renderChatBackgrounds();
    highlightNewBackground(bg);
    highlightLockedBackground();
}

async function onChatChanged() {
    const lockedUrl = chat_metadata[BG_METADATA_KEY];
    const allowLockedUrl = Boolean(lockedUrl) && (isExternalMediaAllowed() || !hasExternalCssUrl(lockedUrl));

    setDisplayedBackground(allowLockedUrl ? lockedUrl : background_settings.url);

    renderChatBackgrounds();
    highlightLockedBackground();
    highlightSelectedBackground();
}

/**
 * Checks if a given URL corresponds to a custom background in the current chat's metadata.
 * @param {string} fileUrl - The URL to check against the chat's custom backgrounds.
 * @returns {boolean} True if the URL corresponds to a custom background, false otherwise.
 */
export function isCustomBackgroundUrl(fileUrl) {
    const customBackgrounds = chat_metadata[LIST_METADATA_KEY] || [];
    return customBackgrounds.some(bg => bg === fileUrl || generateUrlParameter(bg, true) === fileUrl);
}

/**
 * Gets the client path for a background image, encoding the file name for safe URL usage.
 * @param {string} fileUrl File name or URL of the background image
 * @returns {string} Client path for the system backgroun
 */
export function getBackgroundPath(fileUrl) {
    return `backgrounds/${encodeURIComponent(fileUrl)}`;
}

/**
 * Gets the raw server-side relative path for a background image (no URL encoding).
 * Used when communicating paths to the API (stored as plain strings in metadata).
 * @param {string} file File name of the background image
 * @returns {string} Raw relative path, e.g. "backgrounds/my file.jpg"
 */
function getBackgroundRelativePath(file) {
    return `backgrounds/${file}`;
}


function highlightLockedBackground() {
    $('.bg_example.locked-background').removeClass('locked-background');

    const lockedBackgroundUrl = chat_metadata[BG_METADATA_KEY];

    if (lockedBackgroundUrl) {
        $('.bg_example').filter(function () {
            return $(this).data('url') === lockedBackgroundUrl;
        }).addClass('locked-background');
    }
}

/**
 * Locks the background for the current chat
 * @param {Event|null} event
 */
function onLockBackgroundClick(event = null) {
    if (!getCurrentChatId()) {
        toastr.warning(t`Select a chat to lock the background for it`);
        return;
    }

    // Take the global background's URL and save it to the chat's metadata.
    const urlToLock = event ? $(event.target).closest('.bg_example').data('url') : background_settings.url;
    saveBackgroundMetadata(urlToLock);
    setDisplayedBackground(urlToLock);

    // Update UI states to reflect the new lock.
    highlightLockedBackground();
    highlightSelectedBackground();
}

/**
 * Unlocks the background for the current chat
 * @param {Event|null} _event
 */
function onUnlockBackgroundClick(_event = null) {
    // Delete the lock from the chat's metadata.
    removeBackgroundMetadata();

    // Revert the view to the current global background.
    setDisplayedBackground(background_settings.url);

    // Update UI states to reflect the removal of the lock.
    highlightLockedBackground();
    highlightSelectedBackground();
}

function isChatBackgroundLocked() {
    return chat_metadata[BG_METADATA_KEY];
}

function saveBackgroundMetadata(file) {
    chat_metadata[BG_METADATA_KEY] = file;
    saveMetadataDebounced();
}

function removeBackgroundMetadata() {
    delete chat_metadata[BG_METADATA_KEY];
    saveMetadataDebounced();
}

/**
 * Handles the click event for selecting a background.
 * @param {JQuery.Event} e Event
 */
function onSelectBackgroundClick(e) {
    const bgFile = $(this).attr('bgfile');
    const isCustom = $(this).attr('custom') === 'true';
    if (isBackgroundSelectionMode && !isCustom) {
        toggleBackgroundGroupSelection(bgFile);
        return;
    }

    const backgroundCssUrl = getUrlParameter(this);
    const bypassGlobalLock = !isCustom && e.shiftKey;

    if ((isChatBackgroundLocked() || isCustom) && !bypassGlobalLock) {
        // If a background is locked, update the locked background directly
        saveBackgroundMetadata(backgroundCssUrl);
        setDisplayedBackground(backgroundCssUrl);
    } else {
        // Otherwise, update the global background setting
        setBackground(bgFile, backgroundCssUrl);
    }

    // Update UI highlights to reflect the changes.
    highlightLockedBackground();
    highlightSelectedBackground();
}

async function onCopyToSystemBackgroundClick(e) {
    e.stopPropagation();
    const bgNames = await getNewBackgroundName(this);

    if (!bgNames) {
        return;
    }

    const bgFile = await fetch(bgNames.oldBg);

    if (!bgFile.ok) {
        toastr.warning('Could not copy the background. Try again.');
        return;
    }

    const blob = await bgFile.blob();
    const file = new File([blob], bgNames.newBg);
    const formData = new FormData();
    formData.set('avatar', file);

    await uploadBackground(formData);

    const list = chat_metadata[LIST_METADATA_KEY] || [];
    const index = list.indexOf(bgNames.oldBg);
    list.splice(index, 1);
    saveMetadataDebounced();
    renderChatBackgrounds();
}

/**
 * Gets a thumbnail for the background from storage or fetches it if not available.
 * It caches the thumbnail in local storage and returns a blob URL for the thumbnail.
 * If the thumbnail cannot be fetched, it returns a transparent PNG pixel as a fallback.
 * @param {string} bg Background URL
 * @param {boolean} isCustom Is the background custom?
 * @returns {Promise<string>} Blob URL of the thumbnail
 */
async function getThumbnailFromStorage(bg, isCustom) {
    const cachedBlobUrl = THUMBNAIL_BLOBS.get(bg);
    if (cachedBlobUrl) {
        return cachedBlobUrl;
    }

    const savedBlob = await THUMBNAIL_STORAGE.getItem(bg);
    if (savedBlob) {
        const savedBlobUrl = URL.createObjectURL(savedBlob);
        THUMBNAIL_BLOBS.set(bg, savedBlobUrl);
        return savedBlobUrl;
    }

    try {
        const url = isCustom ? bg : getBackgroundPath(bg);
        const response = await fetch(url, { cache: 'force-cache' });
        if (!response.ok) {
            throw new Error('Fetch failed with status: ' + response.status);
        }
        const imageBlob = await response.blob();
        const imageBase64 = await getBase64Async(imageBlob);
        const thumbnailBase64 = await createThumbnail(imageBase64, THUMBNAIL_CONFIG.width, THUMBNAIL_CONFIG.height);
        const thumbnailBlob = await fetch(thumbnailBase64).then(res => res.blob());
        await THUMBNAIL_STORAGE.setItem(bg, thumbnailBlob);
        const blobUrl = URL.createObjectURL(thumbnailBlob);
        THUMBNAIL_BLOBS.set(bg, blobUrl);
        return blobUrl;
    } catch (error) {
        console.error('Error fetching thumbnail, fallback image will be used:', error);
        const fallbackBlob = PNG_PIXEL_BLOB;
        const fallbackBlobUrl = URL.createObjectURL(fallbackBlob);
        THUMBNAIL_BLOBS.set(bg, fallbackBlobUrl);
        return fallbackBlobUrl;
    }
}

/**
 * Gets the new background name from the user.
 * @param {Element} referenceElement
 * @returns {Promise<{oldBg: string, newBg: string}>}
 * */
async function getNewBackgroundName(referenceElement) {
    const exampleBlock = $(referenceElement).closest('.bg_example');
    const isCustom = exampleBlock.attr('custom') === 'true';
    const oldBg = exampleBlock.attr('bgfile');

    if (!oldBg) {
        console.debug('no bgfile');
        return;
    }

    const fileExtension = oldBg.split('.').pop();
    const fileNameBase = isCustom ? oldBg.split('/').pop() : oldBg;
    const oldBgExtensionless = fileNameBase.replace(`.${fileExtension}`, '');
    const newBgExtensionless = await Popup.show.input(t`Enter new background name:`, null, oldBgExtensionless);

    if (!newBgExtensionless) {
        console.debug('no new_bg_extensionless');
        return;
    }

    const newBg = `${newBgExtensionless}.${fileExtension}`;

    if (oldBgExtensionless === newBgExtensionless) {
        console.debug('new_bg === old_bg');
        return;
    }

    return { oldBg, newBg };
}

async function onRenameBackgroundClick(e) {
    e.stopPropagation();

    const bgNames = await getNewBackgroundName(this);

    if (!bgNames) {
        return;
    }

    const data = { old_bg: bgNames.oldBg, new_bg: bgNames.newBg };
    const response = await fetch('/api/backgrounds/rename', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(data),
        cache: 'no-cache',
    });

    if (response.ok) {
        await getBackgrounds();
        highlightNewBackground(bgNames.newBg);
    } else {
        toastr.warning('Could not rename the background. Try again.');
    }
}

async function onDeleteBackgroundClick(e) {
    e.stopPropagation();
    const bgToDelete = $(this).closest('.bg_example');
    const url = bgToDelete.data('url');
    const isCustom = bgToDelete.attr('custom') === 'true';
    const deleteFromServerId = 'delete_bg_from_server';
    /** @type {import('./popup.js').CustomPopupInput[]} */
    const customInputs = [{
        type: 'checkbox',
        label: t`Also delete file from server`,
        id: deleteFromServerId,
        defaultState: true,
    }];
    let deleteFromServer = false;
    const askToday = () => Popup.show.confirm(t`Delete the background?`, null, {
        customInputs: isCustom ? customInputs : [],
        onClose: (popup) => {
            if (isCustom) {
                deleteFromServer = Boolean(popup?.inputResults?.get(deleteFromServerId) ?? false);
            }
        },
    });
    const bg = bgToDelete.attr('bgfile');

    if (!isCustom) {
        const move = await confirmDelete({ today: askToday, ask: { title: t`Move this background to the Litterbox?`, lines: [bg], gone: { kind: 'background', label: bg } } });
        if (!move) return;
        const { failed } = await deleteSystemBackgrounds([bg], move);
        if (failed.length) toastr.error(t`Could not delete the background. Try again.`);
        await move.offerUndo();
        return;
    }
    // A chat's own background is an image of that chat, which the Litterbox does not keep.
    if (!await askToday()) return;

    const list = chat_metadata[LIST_METADATA_KEY] || [];
    const index = list.indexOf(bg);
    if (index !== -1) list.splice(index, 1);
    if (url === chat_metadata[BG_METADATA_KEY]) {
        removeBackgroundMetadata();
        setDisplayedBackground(background_settings.url);
    }
    if (deleteFromServer) await deleteMediaFromServer(bg);
    renderChatBackgrounds();
    await saveMetadata();
    highlightLockedBackground();
    highlightSelectedBackground();
}

/** Deletes global backgrounds sequentially, preserving failed selections. */
async function deleteSystemBackgrounds(files, move = null) {
    const deleted = [];
    const failed = [];
    for (const file of files) {
        try {
            await delBackground(file, move);
            deleted.push(file);
            cachedSystemBackgrounds = cachedSystemBackgrounds.filter(item => item.filename !== file);
            selectedSystemBackgroundFiles.delete(file);
            delete imageFolderMap[file];
            METADATA_CACHE.delete(`backgrounds/${file}`);
            for (const folder of folderList) {
                if (folder.thumbnailFile === file) folder.thumbnailFile = '';
            }
        } catch (error) {
            console.error('[Backgrounds] Could not delete background:', file, error);
            failed.push(file);
        }
    }

    if (deleted.includes(background_settings.name)) {
        const next = sortBackgrounds(cachedSystemBackgrounds.map(item => item.filename))[0];
        await setBackground(next || '__transparent.png', next ? generateUrlParameter(next, false) : PLACEHOLDER_IMAGE);
    }
    if (deleted.some(file => generateUrlParameter(file, false) === chat_metadata[BG_METADATA_KEY])) {
        removeBackgroundMetadata();
        setDisplayedBackground(background_settings.url);
    }
    renderFolderGrid();
    renderSystemBackgrounds(getFilteredImages());
    onBackgroundFilterInput();
    highlightLockedBackground();
    highlightSelectedBackground();
    return { deleted, failed };
}

async function onDeleteSelectedBackgrounds() {
    const files = [...selectedSystemBackgroundFiles];
    if (!files.length) return;
    const move = await confirmDelete({
        today: () => Popup.show.confirm(t`Delete selected backgrounds?`, t`This removes the selected files from your background library.`),
        ask: { title: files.length === 1 ? t`Move this background to the Litterbox?` : formatInterfaceCount('litterbox_move_backgrounds', files.length, { translate, getCurrentLocale }), count: files.length, gone: { kind: 'background', count: files.length } },
    });
    if (!move) return;
    const button = $('#bg_group_delete_button').prop('disabled', true);
    try {
        const { deleted, failed } = await deleteSystemBackgrounds(files, move);
        const undoOffered = await move.offerUndo();
        if (failed.length) {
            toastr.error(t`${deleted.length} deleted; ${failed.length} could not be deleted.`);
        } else {
            const frame = translate('Backgrounds deleted: ${0}.', 'scoped.backgrounds.deleted', { fallbackKey: '${0} backgrounds deleted.' });
            if (!undoOffered) toastr.success(formatInterfaceSlots(frame, { getCurrentLocale }, deleted.length))?.find?.('.toast-message').attr('data-i18n-ignore', '');
            setBackgroundSelectionMode(false);
        }
    } finally {
        button.prop('disabled', false);
    }
}

async function onRestoreDefaultBackgrounds() {
    const button = $('#bg_restore_defaults_button').prop('disabled', true);
    try {
        const response = await fetch('/api/backgrounds/restore-defaults', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({}),
        });
        if (!response.ok) throw new Error(formatLocaleSlots(uiText('Restore failed (${0})'), response.status));
        const { restored, failed } = await response.json();
        for (const file of restored) {
            try {
                await clearBackgroundThumbnail(file);
            } catch (error) {
                console.warn('[Backgrounds] Could not clear restored thumbnail:', error);
            }
        }
        await getBackgrounds();
        onBackgroundFilterInput();
        if (failed.length) {
            toastr.error(t`${restored.length} restored; ${failed.length} could not be restored.`);
        } else if (restored.length) {
            const frame = translate('Default backgrounds restored: ${0}.', 'scoped.backgrounds.defaults_restored', { fallbackKey: '${0} default backgrounds restored.' });
            toastr.success(formatInterfaceSlots(frame, { getCurrentLocale }, restored.length))?.find?.('.toast-message').attr('data-i18n-ignore', '');
        } else {
            toastr.info(t`All default backgrounds are already present.`);
        }
    } catch (error) {
        console.error('[Backgrounds] Could not restore defaults:', error);
        toastr.error(t`Could not restore the default backgrounds. Try again.`);
    } finally {
        button.prop('disabled', false);
    }
}

const autoBgPrompt = 'Ignore previous instructions and choose a location ONLY from the provided list that is the most suitable for the current scene. Do not output any other text:\n{0}';

async function autoBackgroundCommand() {
    await ensureBackgroundLibrary();
    /** @type {HTMLElement[]} */
    const bgTitles = Array.from(document.querySelectorAll('#bg_menu_content .BGSampleTitle'));
    const options = bgTitles.map(x => ({ element: x, text: x.innerText.trim() })).filter(x => x.text.length > 0);
    if (options.length == 0) {
        toastr.warning('There are no backgrounds to choose from yet. Upload some images first.');
        return '';
    }

    const list = options.map(option => `- ${option.text}`).join('\n');
    const prompt = stringFormat(autoBgPrompt, list);
    const reply = await generateQuietPrompt({ quietPrompt: prompt });
    const fuse = new Fuse(options, { keys: ['text'] });
    const bestMatch = fuse.search(reply, { limit: 1 });

    if (bestMatch.length == 0) {
        for (const option of options) {
            if (String(reply).toLowerCase().includes(option.text.toLowerCase())) {
                console.debug('Fallback choosing background:', option);
                option.element.click();
                return '';
            }
        }

        toastr.warning('No match found. Please try again.');
        return '';
    }

    console.debug('Automatically choosing background:', bestMatch);
    bestMatch[0].item.element.click();
    return '';
}

/**
 * Renders the system backgrounds gallery.
 * @param {Array<{filename: string, isAnimated: boolean, mediaType?: string}>} [backgrounds] - Optional filtered list of backgrounds with metadata.
 */
function renderSystemBackgrounds(backgrounds) {
    const sourceList = backgrounds || [];
    const container = $('#bg_menu_content');
    container.empty();

    if (sourceList.length === 0) {
        syncGroupSelectionUi();
        return;
    }

    const sortedList = sortBackgrounds(sourceList.map(bg => bg.filename), false);
    const metadataByFilename = new Map(sourceList.map(bg => [bg.filename, bg]));
    sortedList.forEach(filename => {
        const bg = metadataByFilename.get(filename);
        const imageData = {
            filename,
            isCustom: false,
            isAnimated: bg?.isAnimated ?? false,
            mediaType: bg?.mediaType ?? (isVideoBackgroundExtension(filename) ? 'video' : 'image'),
        };
        const thumbnail = createThumbnailElement(imageData);
        container.append(thumbnail);
    });

    syncGroupSelectionUi();
    activateLazyLoader();
}

/**
 * Renders the chat-specific (custom) backgrounds gallery.
 * @param {string[]} [backgrounds] - Optional filtered list of backgrounds.
 */
function renderChatBackgrounds(backgrounds) {
    const sourceList = backgrounds ?? (chat_metadata[LIST_METADATA_KEY] || []);
    const container = $('#bg_custom_content');
    container.empty();

    if (sourceList.length === 0) return;

    const sortedList = sortBackgrounds(sourceList, true);
    sortedList.forEach(bg => {
        // For custom backgrounds, infer isAnimated from extension since we don't have server metadata
        const isAnimated = isAnimatedBackgroundExtension(bg);
        const imageData = {
            filename: bg,
            isCustom: true,
            isAnimated,
            mediaType: isVideoBackgroundExtension(bg) ? 'video' : 'image',
        };
        const thumbnail = createThumbnailElement(imageData);
        container.append(thumbnail);
    });

    activateLazyLoader();
}

export function getBackgrounds() {
    if (!backgroundLibraryPromise) {
        backgroundLibraryPromise = loadBackgroundLibrary().finally(() => {
            backgroundLibraryPromise = null;
        });
    }
    return backgroundLibraryPromise;
}

function ensureBackgroundLibrary() {
    return backgroundLibraryLoaded ? Promise.resolve() : getBackgrounds();
}

async function loadBackgroundLibrary() {
    const versionsSince = beginThumbnailVersions();
    const response = await fetch('/api/backgrounds/all', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({}),
    });
    if (response.ok) {
        const { images, config } = await response.json();
        Object.assign(THUMBNAIL_CONFIG, config);
        rememberThumbnailVersions('bg', Object.fromEntries(images.map(image => [image.filename, image.version])), versionsSince);
        cachedSystemBackgrounds = images;
        const existingFiles = new Set(images.map(x => x.filename));
        for (const selectedFile of selectedSystemBackgroundFiles) {
            if (!existingFiles.has(selectedFile)) {
                selectedSystemBackgroundFiles.delete(selectedFile);
            }
        }

        // Load folders first so getFilteredImages() works correctly in folder view
        await loadFolders();

        await preloadImageMetadata();

        // Render only filtered images if inside a folder, otherwise all
        renderSystemBackgrounds(getFilteredImages());
        highlightSelectedBackground();
        backgroundLibraryLoaded = true;
    }
}

/**
 * Preloads all image metadata to use dominant colors as placeholders.
 * @return {Promise<void>}
 */
async function preloadImageMetadata() {
    try {
        const response = await fetch('/api/image-metadata/all', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ prefix: 'backgrounds/' }),
        });
        if (response.ok) {
            const data = await response.json();
            if (data?.images) {
                METADATA_CACHE.clear();
                for (const [path, metadata] of Object.entries(data.images)) {
                    METADATA_CACHE.set(path, metadata);
                }
            }
        }
    } catch (error) {
        console.error('[ImageMetadata] Failed to preload metadata:', error);
    }
}

/**
 * Loads folder data from the server (separate from image loading).
 */
async function loadFolders() {
    try {
        const response = await fetch('/api/backgrounds/folders', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({}),
        });
        if (response.ok) {
            const data = await response.json();
            folderList = data.folders || [];
            imageFolderMap = data.imageFolderMap || {};

            // Auto-assign thumbnail for folders that don't have one, then persist
            const allImages = cachedSystemBackgrounds.map(img => img.filename);
            /** @type {{id: string, thumbnailFile: string}[]} */
            const thumbnailUpdates = [];
            for (const folder of folderList) {
                if (!folder.thumbnailFile) {
                    const firstImage = allImages.find(img => {
                        const fids = imageFolderMap[img];
                        return fids && fids.includes(folder.id);
                    });
                    if (firstImage) {
                        folder.thumbnailFile = firstImage;
                        thumbnailUpdates.push({ id: folder.id, thumbnailFile: firstImage });
                    }
                }
            }
            if (thumbnailUpdates.length > 0) {
                await fetch('/api/image-metadata/folders/set-thumbnails', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ updates: thumbnailUpdates }),
                }).catch(err => console.debug('Auto-thumbnail save failed:', err));
            }

            renderFolderGrid();
        }
    } catch (error) {
        console.error('Error loading folders:', error);
    }
}

/**
 * Renders the folder grid inside #bg_folder_grid.
 */
function renderFolderGrid() {
    const container = $('#bg_folder_grid');
    container.empty();

    if (folderList.length === 0 && !activeFolderId) {
        return;
    }

    for (const folder of folderList) {
        const tile = createFolderTileElement(folder);
        container.append(tile);
    }
}

/**
 * Creates a single folder tile DOM element.
 * @param {{id: string, name: string, thumbnailFile: string}} folder
 * @returns {HTMLElement}
 */
function createFolderTileElement(folder) {
    const tile = $('#bg_folder_tile_template .bg_folder_tile').clone();
    tile.attr('data-folder-id', folder.id);
    tile.find('.bg_folder_tile_name').text(folder.name);

    // Set cover image (async, update when resolved)
    getFolderCoverUrl(folder).then(coverUrl => {
        if (coverUrl) {
            tile.find('.bg_folder_tile_cover').css('background-image', cssUrlValue(coverUrl));
        }
    });

    return tile.get(0);
}

/**
 * Gets the cover image URL for a folder.
 * Uses thumbnailFile if set, otherwise falls back to the first image in the folder.
 * @param {{id: string, name: string, thumbnailFile: string}} folder
 * @returns {Promise<string|null>}
 */
async function getFolderCoverUrl(folder) {
    const file = folder.thumbnailFile || cachedSystemBackgrounds.find(img => {
        const fids = imageFolderMap[img.filename];
        return fids && fids.includes(folder.id);
    })?.filename;
    if (!file) return null;

    if (isAnimatedBackgroundExtension(file) && !background_settings.animation) {
        return getThumbnailFromStorage(file, false);
    }
    return withThumbnailVersion('bg', file, getThumbnailUrl('bg', file));
}

/**
 * Gets images filtered by the active folder.
 * @returns {Array<{filename: string, isAnimated: boolean}>}
 */
function getFilteredImages() {
    if (!activeFolderId) return cachedSystemBackgrounds;
    return cachedSystemBackgrounds.filter(img => {
        const fids = imageFolderMap[img.filename];
        return fids && fids.includes(activeFolderId);
    });
}

/**
 * Drills into a folder — hides folder grid, shows breadcrumb, filters images.
 * @param {string} folderId
 */
function onFolderDrillIn(folderId) {
    const folder = folderList.find(f => f.id === folderId);
    if (!folder) return;

    clearBackgroundGroupSelection();
    activeFolderId = folderId;
    $('#Backgrounds').addClass('in-folder-view');

    // Hide folder grid, show breadcrumb
    $('#bg_folder_grid').hide();
    $('#bg_folder_breadcrumb').show();
    $('#bg_current_folder_name').text(folder.name);

    // Render only this folder's images
    renderSystemBackgrounds(getFilteredImages());
    highlightSelectedBackground();
}

/**
 * Returns to the root folder overview.
 */
function onBackToFolders() {
    clearBackgroundGroupSelection();
    activeFolderId = null;
    $('#Backgrounds').removeClass('in-folder-view');

    // Show folder grid, hide breadcrumb
    $('#bg_folder_grid').show();
    $('#bg_folder_breadcrumb').hide();
    $('#bg_current_folder_name').text('');

    // Show all images
    renderSystemBackgrounds(getFilteredImages());
    highlightSelectedBackground();
}

/**
 * Refreshes click-to-select and group action UI state.
 */
function syncGroupSelectionUi() {
    const selectedCount = selectedSystemBackgroundFiles.size;
    const isGlobalTab = getActiveBackgroundTab() === BG_SOURCES.GLOBAL;
    const showAddButton = isGlobalTab && isBackgroundSelectionMode && selectedCount > 0;
    const showRemoveFromCurrentFolderButton = isGlobalTab && Boolean(activeFolderId) && isBackgroundSelectionMode && selectedCount > 0;

    $('#Backgrounds').toggleClass('bg-selection-mode', isBackgroundSelectionMode);
    $('#bg_selection_mode_button').toggleClass('active', isBackgroundSelectionMode).attr('aria-pressed', String(isBackgroundSelectionMode));
    $('#bg_group_select_count').text(selectedCount > 0 ? ` (${selectedCount})` : '').toggle(selectedCount > 0);

    $('#bg_group_add_to_folder_button').toggle(showAddButton);
    $('#bg_group_delete_button').toggle(showAddButton);
    $('#bg_folder_remove_selected_button').toggle(showRemoveFromCurrentFolderButton);

    $('#bg_menu_content .bg_example').each(function () {
        const bgFile = String($(this).attr('bgfile') || '');
        const selected = selectedSystemBackgroundFiles.has(bgFile);
        $(this).toggleClass('folder-group-selected', selected);
        if (isGlobalTab && isBackgroundSelectionMode) {
            $(this).attr({ tabindex: '0', role: 'checkbox', 'aria-checked': String(selected), 'aria-label': bgFile });
        } else {
            $(this).removeAttr('tabindex role aria-checked aria-label');
        }
    });
}

/**
 * Enables/disables click-to-select mode for system backgrounds.
 * @param {boolean} enabled
 */
function setBackgroundSelectionMode(enabled) {
    isBackgroundSelectionMode = enabled;
    if (!enabled) {
        selectedSystemBackgroundFiles.clear();
    }
    // Clear any open mobile menus
    $('#bg_menu_content .bg_example.mobile-menu-open').removeClass('mobile-menu-open');
    syncGroupSelectionUi();
}

/**
 * Toggles selected state of a system background for group folder actions.
 * @param {string} bgFile
 */
function toggleBackgroundGroupSelection(bgFile) {
    if (!bgFile) return;
    if (selectedSystemBackgroundFiles.has(bgFile)) {
        selectedSystemBackgroundFiles.delete(bgFile);
    } else {
        selectedSystemBackgroundFiles.add(bgFile);
    }
    syncGroupSelectionUi();
}

/**
 * Clears all selected system backgrounds for group folder actions.
 */
function clearBackgroundGroupSelection() {
    selectedSystemBackgroundFiles.clear();
    syncGroupSelectionUi();
}

/**
 * Updates selection/folder action control visibility for the active tab.
 */
function updateGroupFolderControlsVisibility() {
    const isGlobalTab = getActiveBackgroundTab() === BG_SOURCES.GLOBAL;
    $('#bg_selection_mode_button').toggle(isGlobalTab);

    if (!isGlobalTab && isBackgroundSelectionMode) {
        setBackgroundSelectionMode(false);
        return;
    }
    syncGroupSelectionUi();
}

/**
 * Shows a folder selection popup and returns the selected folder id.
 * @param {string} headingText
 * @returns {Promise<string[]|null>} Array of selected folder IDs, or null if cancelled
 */
async function selectFoldersForGroupAction(headingText) {
    if (folderList.length === 0) {
        toastr.info(t`Create a folder first`);
        return null;
    }

    const contentEl = document.createElement('div');
    const heading = document.createElement('h3');
    heading.textContent = headingText;
    contentEl.appendChild(heading);

    for (const folder of folderList) {
        const label = document.createElement('label');
        label.className = 'checkbox_label flexGap5';
        label.style.margin = '4px 0';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.folderId = folder.id;

        const span = document.createElement('span');
        span.textContent = folder.name;

        label.appendChild(checkbox);
        label.appendChild(span);
        contentEl.appendChild(label);
    }

    const content = $(contentEl);
    const result = await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Apply`,
        cancelButton: t`Cancel`,
        allowVerticalScrolling: true,
        leftAlign: true,
    });
    if (!result) return null;

    const selectedIds = [];
    content.find('input[type="checkbox"]:checked').each(function () {
        selectedIds.push($(this).data('folderId'));
    });
    return selectedIds.length > 0 ? selectedIds : null;
}

/**
 * Sends a folder assign/unassign request and updates local imageFolderMap state.
 * @param {string[]} bgFiles - Background filenames to update
 * @param {string} folderId - Target folder ID
 * @param {boolean} isRemove - Whether to remove (unassign) or add (assign)
 */
async function updateFolderAssignments(bgFiles, folderId, isRemove) {
    const paths = bgFiles.map(getBackgroundRelativePath);
    const endpoint = isRemove ? '/api/image-metadata/folders/unassign' : '/api/image-metadata/folders/assign';

    const response = await fetch(endpoint, {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ id: folderId, paths }),
    });

    if (!response.ok) {
        throw new Error(formatLocaleSlots(isRemove ? uiText('Folder unassign failed: ${0}') : uiText('Folder assign failed: ${0}'), response.status));
    }

    for (const bgFile of bgFiles) {
        const currentFolderIds = imageFolderMap[bgFile] || [];
        if (isRemove) {
            const nextFolderIds = currentFolderIds.filter(id => id !== folderId);
            if (nextFolderIds.length > 0) {
                imageFolderMap[bgFile] = nextFolderIds;
            } else {
                delete imageFolderMap[bgFile];
            }
        } else if (!currentFolderIds.includes(folderId)) {
            imageFolderMap[bgFile] = [...currentFolderIds, folderId];
        }
    }
}

/**
 * Adds selected system backgrounds to a chosen folder.
 */
async function onAddSelectedToFolder() {
    if (getActiveBackgroundTab() !== BG_SOURCES.GLOBAL) {
        toastr.warning(t`Folder actions are only available in the Global tab`);
        return;
    }

    const bgFiles = Array.from(selectedSystemBackgroundFiles);
    if (bgFiles.length === 0) {
        toastr.info(t`Select one or more backgrounds first`);
        return;
    }

    const folderIds = await selectFoldersForGroupAction(t`Add selected backgrounds to folders`);
    if (!folderIds) return;

    try {
        let totalAdded = 0;
        for (const folderId of folderIds) {
            const actionableBgFiles = bgFiles.filter(bgFile => {
                const currentFolderIds = imageFolderMap[bgFile] || [];
                return !currentFolderIds.includes(folderId);
            });
            if (actionableBgFiles.length > 0) {
                await updateFolderAssignments(actionableBgFiles, folderId, false);
                totalAdded += actionableBgFiles.length;
            }
        }

        renderFolderGrid();

        if (activeFolderId) {
            renderSystemBackgrounds(getFilteredImages());
            highlightSelectedBackground();
        }

        setBackgroundSelectionMode(false);
        if (totalAdded > 0) {
            toastr.success(t`Added backgrounds to ${folderIds.length} folder(s)`);
        } else {
            toastr.info(t`Selected backgrounds are already in the chosen folders`);
        }
    } catch (error) {
        console.error('Error adding selected backgrounds to folder:', error);
        toastr.error(t`Could not update the folder. Try again.`);
    }
}

/**
 * Removes selected system backgrounds from the currently drilled-in folder.
 */
async function onRemoveSelectedFromCurrentFolder() {
    if (getActiveBackgroundTab() !== BG_SOURCES.GLOBAL) {
        toastr.warning(t`Folder actions are only available in the Global tab`);
        return;
    }

    if (!activeFolderId) {
        toastr.info(t`Open a folder first`);
        return;
    }

    const bgFiles = Array.from(selectedSystemBackgroundFiles);
    if (bgFiles.length === 0) {
        toastr.info(t`Select one or more backgrounds first`);
        return;
    }

    try {
        await updateFolderAssignments(bgFiles, activeFolderId, true);
        renderFolderGrid();
        renderSystemBackgrounds(getFilteredImages());
        highlightSelectedBackground();
        setBackgroundSelectionMode(false);
        toastr.success(t`Removed ${bgFiles.length} background(s) from folder`);
    } catch (error) {
        console.error('Error removing selected backgrounds from current folder:', error);
        toastr.error(t`Could not update the folder. Try again.`);
    }
}

/**
 * Creates a new folder via API.
 */
async function onCreateFolder() {
    const currentTab = getActiveBackgroundTab();
    if (currentTab !== BG_SOURCES.GLOBAL) {
        toastr.warning(t`Folders can only be created in the Global tab`);
        return;
    }

    const name = await Popup.show.input(t`Enter folder name:`);
    if (!name || !name.trim()) return;

    try {
        const response = await fetch('/api/image-metadata/folders/create', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name: name.trim() }),
        });
        if (response.ok) {
            const folder = await response.json();
            folderList.push(folder);
            renderFolderGrid();
            toastr.success(t`Folder created: ${folder.name}`);
        }
    } catch (error) {
        console.error('Error creating folder:', error);
        toastr.error(t`Could not create the folder. Try again.`);
    }
}

/**
 * Renames a folder via API.
 * @param {string} folderId
 */
async function onRenameFolder(folderId) {
    const folder = folderList.find(f => f.id === folderId);
    if (!folder) return;

    const newName = await Popup.show.input(t`Enter new folder name:`, null, folder.name);
    if (!newName || !newName.trim() || newName.trim() === folder.name) return;

    try {
        const response = await fetch('/api/image-metadata/folders/update', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id: folderId, name: newName.trim() }),
        });
        if (response.ok) {
            folder.name = newName.trim();
            renderFolderGrid();
            toastr.success(t`Folder renamed`);
        }
    } catch (error) {
        console.error('Error renaming folder:', error);
        toastr.error(t`Could not rename the folder. Try again.`);
    }
}

/**
 * Deletes a folder via API.
 * @param {string} folderId
 */
async function onDeleteFolder(folderId) {
    const folder = folderList.find(f => f.id === folderId);
    if (!folder) return;

    const confirm = await Popup.show.confirm(t`Delete folder "${folder.name}"?`, t`Images will not be deleted, only the folder grouping.`);
    if (!confirm) return;

    try {
        const response = await fetch('/api/image-metadata/folders/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id: folderId }),
        });
        if (response.ok) {
            folderList = folderList.filter(f => f.id !== folderId);
            // Clean imageFolderMap
            for (const fids of Object.values(imageFolderMap)) {
                const idx = fids.indexOf(folderId);
                if (idx !== -1) fids.splice(idx, 1);
            }
            // If we were inside this folder, go back
            if (activeFolderId === folderId) {
                onBackToFolders();
            }
            renderFolderGrid();
            toastr.success(t`Folder deleted`);
        }
    } catch (error) {
        console.error('Error deleting folder:', error);
        toastr.error(t`Could not delete the folder. Try again.`);
    }
}

/**
 * Shows a folder assignment popup for an image.
 * @param {string} bgFile - The background filename
 */
async function onAssignToFolder(bgFile) {
    if (folderList.length === 0) {
        toastr.info(t`Create a folder first`);
        return;
    }

    const currentFolderIds = imageFolderMap[bgFile] || [];

    // Build checkbox inputs for Popup using DOM construction (avoids HTML injection)
    const contentEl = document.createElement('div');
    const heading = document.createElement('h3');
    heading.textContent = t`Assign to folders`;
    contentEl.appendChild(heading);

    for (const f of folderList) {
        const label = document.createElement('label');
        label.className = 'checkbox_label flexGap5';
        label.style.margin = '4px 0';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.folderId = f.id;
        checkbox.checked = currentFolderIds.includes(f.id);

        const span = document.createElement('span');
        span.textContent = f.name;

        label.appendChild(checkbox);
        label.appendChild(span);
        contentEl.appendChild(label);
    }

    const content = $(contentEl);

    const result = await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', { okButton: t`Save`, cancelButton: t`Cancel` });
    if (!result) return;

    // Determine which folders were toggled on/off
    const toAssign = [];
    const toUnassign = [];
    content.find('input[type="checkbox"]').each(function () {
        const fid = $(this).data('folder-id');
        const isChecked = $(this).prop('checked');
        const wasChecked = currentFolderIds.includes(fid);
        if (isChecked && !wasChecked) toAssign.push(fid);
        if (!isChecked && wasChecked) toUnassign.push(fid);
    });

    try {
        for (const fid of toAssign) {
            await updateFolderAssignments([bgFile], fid, false);
        }
        for (const fid of toUnassign) {
            await updateFolderAssignments([bgFile], fid, true);
        }

        renderFolderGrid();

        // Re-render filtered image list if currently inside a folder view
        if (activeFolderId) {
            renderSystemBackgrounds(getFilteredImages());
            highlightSelectedBackground();
        }

        toastr.success(t`Folder assignment updated`);
    } catch (error) {
        console.error('Error assigning to folder:', error);
        toastr.error(t`Could not update the folder. Try again.`);
    }
}

/**
 * Sets an image as the folder cover.
 * @param {string} bgFile - The background filename
 */
async function onSetFolderCover(bgFile) {
    if (!activeFolderId) return;

    try {
        const response = await fetch('/api/image-metadata/folders/update', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id: activeFolderId, thumbnailFile: bgFile }),
        });
        if (response.ok) {
            const folder = folderList.find(f => f.id === activeFolderId);
            if (folder) {
                folder.thumbnailFile = bgFile;
                // Update the DOM tile cover image
                const coverUrl = await getFolderCoverUrl(folder);
                if (coverUrl) {
                    $(`.bg_folder_tile[data-folder-id="${cssSelectorValue(folder.id)}"] .bg_folder_tile_cover`)
                        .css('background-image', cssUrlValue(coverUrl));
                }
            }
            toastr.success(t`Folder cover updated`);
        }
    } catch (error) {
        console.error('Error setting folder cover:', error);
        toastr.error(t`Could not set the folder cover. Try again.`);
    }
}

function activateLazyLoader() {
    // Disconnect previous observer to prevent memory leaks
    if (lazyLoadObserver) {
        lazyLoadObserver.disconnect();
        lazyLoadObserver = null;
    }

    const lazyLoadElements = document.querySelectorAll('.lazy-load-background');

    const options = {
        root: null,
        rootMargin: '200px',
        threshold: 0.01,
    };

    lazyLoadObserver = new IntersectionObserver((entries, observer) => {
        entries.forEach(entry => {
            if (entry.target instanceof HTMLElement && entry.isIntersecting) {
                const clipper = entry.target;
                const parentThumbnail = clipper.closest('.bg_example');

                if (parentThumbnail) {
                    const bg = parentThumbnail.getAttribute('bgfile');
                    const isCustom = parentThumbnail.getAttribute('custom') === 'true';
                    const isAnimated = parentThumbnail.getAttribute('animated') === 'true';
                    resolveImageUrl(bg, isCustom, isAnimated)
                        .then(url => { clipper.style.backgroundImage = url; })
                        .catch(() => { clipper.style.backgroundImage = PLACEHOLDER_IMAGE; });
                }

                clipper.classList.remove('lazy-load-background');
                observer.unobserve(clipper);
            }
        });
    }, options);

    lazyLoadElements.forEach(element => {
        lazyLoadObserver.observe(element);
    });
}

/**
 * Gets the CSS URL of the background
 * @param {Element} block
 * @returns {string} URL of the background
 */
function getUrlParameter(block) {
    return $(block).closest('.bg_example').data('url');
}

function generateUrlParameter(bg, isCustom) {
    return isCustom ? `url("${encodeURI(bg)}")` : `url("${getBackgroundPath(bg)}")`;
}

function isAnimatedBackgroundExtension(fileName) {
    const fileExtension = getBackgroundFileExtension(fileName);
    return ANIMATED_BACKGROUND_EXTENSIONS.includes(fileExtension);
}

function getBackgroundFileExtension(fileName) {
    if (!fileName) {
        return '';
    }

    const normalized = String(fileName).split('?')[0].split('#')[0];

    try {
        const pathname = new URL(normalized, window.location.origin).pathname;
        return pathname.split('.').pop()?.toLowerCase() ?? '';
    } catch {
        return normalized.split('.').pop()?.toLowerCase() ?? '';
    }
}

function isVideoBackgroundExtension(fileName) {
    const fileExtension = getBackgroundFileExtension(fileName);
    return NATIVE_VIDEO_BACKGROUND_EXTENSIONS.includes(fileExtension);
}

/**
 * Resolves the image URL for the background.
 * @param {string} bg Background file name
 * @param {boolean} isCustom Is a custom background
 * @param {boolean|null} [isAnimated=null] Is the background animated (from metadata). If null, infers from extension.
 * @returns {Promise<string>} CSS URL of the background
 */
async function resolveImageUrl(bg, isCustom, isAnimated = null) {
    if (isCustom && !isExternalMediaAllowed() && (isExternalMediaUrl(bg) || hasExternalCssUrl(bg))) {
        return PLACEHOLDER_IMAGE;
    }

    if (isVideoBackgroundExtension(bg)) {
        return PLACEHOLDER_IMAGE;
    }

    // If isAnimated is not provided (null), fall back to extension-based heuristic
    let animated = isAnimated;
    if (animated === null) {
        animated = isAnimatedBackgroundExtension(bg);
    }

    const thumbnailUrl = animated && !background_settings.animation
        ? await getThumbnailFromStorage(bg, isCustom)
        : isCustom
            ? bg
            : withThumbnailVersion('bg', bg, getThumbnailUrl('bg', bg));

    return cssUrlValue(thumbnailUrl);
}

async function setBackground(bg, url) {
    // Only change the visual background if one is not locked for the current chat.
    if (!isChatBackgroundLocked()) {
        setDisplayedBackground(url);
    }
    background_settings.name = bg;
    background_settings.url = url;
    saveSettingsDebounced();
}

async function delBackground(bg, move = null) {
    const response = await sendDelete(move, extra => fetch('/api/backgrounds/delete', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            bg: bg,
            ...extra,
        }),
    }));
    if (!response.ok) throw new Error(formatLocaleSlots(uiText('Delete failed (${0})'), response.status));
    try {
        await clearBackgroundThumbnail(bg);
    } catch (error) {
        console.warn('[Backgrounds] Could not clear deleted thumbnail:', error);
    }
}

async function clearBackgroundThumbnail(bg) {
    await THUMBNAIL_STORAGE.removeItem(bg);
    if (THUMBNAIL_BLOBS.has(bg)) {
        URL.revokeObjectURL(THUMBNAIL_BLOBS.get(bg));
        THUMBNAIL_BLOBS.delete(bg);
    }
}

/**
 * Background upload handler.
 * @param {Event} e Event
 * @returns {Promise<void>}
 */
async function onBackgroundUploadSelected(e) {
    const input = e.currentTarget;

    if (!(input instanceof HTMLInputElement)) {
        console.error('Invalid input element for background upload');
        return;
    }

    for (const file of input.files) {
        if (file.size === 0) {
            continue;
        }

        const formData = new FormData();
        formData.append('avatar', file);

        await convertFileIfVideo(formData);
        switch (getActiveBackgroundTab()) {
            case BG_SOURCES.GLOBAL:
                await uploadBackground(formData);
                break;
            case BG_SOURCES.CHAT:
                await uploadChatBackground(formData);
                break;
            default:
                console.error('Unknown background source type');
                continue;
        }
    }

    // Allow re-uploading the same file again by clearing the input value
    input.value = '';
}

/**
 * Converts a video file to an animated webp format if the file is a video.
 * @param {FormData} formData
 * @returns {Promise<void>}
 */
async function convertFileIfVideo(formData) {
    const file = formData.get('avatar');
    if (!(file instanceof File)) {
        return;
    }
    if (!file.type.startsWith('video/')) {
        return;
    }
    if (isVideoBackgroundExtension(file.name)) {
        return;
    }
    if (typeof globalThis.convertVideoToAnimatedWebp !== 'function') {
        toastr.info(t`Native video backgrounds work best with MP4, WebM, OGV, or M4V files.`);
        return;
    }

    let toastMessage = jQuery();
    try {
        toastMessage = toastr.info(t`Preparing video for upload. This may take several minutes.`, t`Please wait`, { timeOut: 0, extendedTimeOut: 0 });
        const sourceBuffer = await file.arrayBuffer();
        const convertedBuffer = await globalThis.convertVideoToAnimatedWebp({ buffer: new Uint8Array(sourceBuffer), name: file.name });
        const convertedFileName = file.name.replace(/\.[^/.]+$/, '.webp');
        const convertedFile = new File([new Uint8Array(convertedBuffer)], convertedFileName, { type: 'image/webp' });
        formData.set('avatar', convertedFile);
        toastMessage.remove();
    } catch (error) {
        formData.delete('avatar');
        toastMessage.remove();
        console.error('Error converting video to animated webp:', error);
        toastr.error(t`Could not convert this video. Try a different file.`);
    }
}

/**
 * Uploads a background to the server
 * @param {FormData} formData
 */
async function uploadBackground(formData) {
    try {
        if (!formData.has('avatar')) {
            console.log('No file provided. Background upload cancelled.');
            return;
        }

        const response = await fetch('/api/backgrounds/upload', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
            body: formData,
            cache: 'no-cache',
        });

        if (!response.ok) {
            throw new Error('Failed to upload background');
        }

        const bg = await response.text();
        // A replacement can have the same name as the currently displayed file.
        displayedBackgroundRevision++;
        forgetThumbnailVersion('bg', bg);
        setBackground(bg, generateUrlParameter(bg, false));
        renderDisplayedBackground();
        await getBackgrounds();
        highlightNewBackground(bg);
    } catch (error) {
        console.error('Error uploading background:', error);
    }
}

/**
 * Upload a chat background using a FormData object.
 * @param {FormData} formData FormData containing the background file
 * @returns {Promise<void>}
 */
async function uploadChatBackground(formData) {
    try {
        if (!getCurrentChatId()) {
            toastr.warning(t`Select a chat to upload a background for it`);
            return;
        }
        if (!formData.has('avatar')) {
            console.log('No file provided. Chat background upload cancelled.');
            return;
        }

        const file = formData.get('avatar');
        if (!(file instanceof File)) {
            console.error('Invalid file type for chat background upload');
            return;
        }

        const imageDataUri = await getBase64Async(file);
        const base64Data = imageDataUri.split(',')[1];
        const extension = getFileExtension(file);
        const characterName = selected_group
            ? groups.find(g => g.id === selected_group)?.id?.toString()
            : characters[this_chid]?.name;
        const filename = `${characterName}_${humanizedDateTime()}`;
        const imagePath = await saveBase64AsFile(base64Data, characterName, filename, extension);

        const list = chat_metadata[LIST_METADATA_KEY] || [];
        list.push(imagePath);
        chat_metadata[LIST_METADATA_KEY] = list;
        await saveMetadata();
        renderChatBackgrounds();
        highlightNewBackground(imagePath);
        highlightLockedBackground();
        highlightSelectedBackground();
    } catch (error) {
        console.error('Error uploading chat background:', error);
    }
}

/**
 * @param {string} bg
 */
function highlightNewBackground(bg) {
    const newBg = $(`.bg_example[bgfile="${bg}"]`);
    const scrollOffset = newBg.offset().top - newBg.parent().offset().top;
    $('#Backgrounds').scrollTop(scrollOffset);
    flashHighlight(newBg);
}

/**
 * Sets the fitting class for the background element
 * @param {string} fitting Fitting type
 */
function setFittingClass(fitting) {
    const backgrounds = $('#bg1');
    for (const option of ['cover', 'contain', 'stretch', 'center']) {
        backgrounds.toggleClass(option, option === fitting);
    }
    background_settings.fitting = fitting;
    renderDisplayedBackground();
}

/**
 * Chooses which part of the background stays in view when the screen crops it.
 * 'auto' keeps each built-in wallpaper's own focus, such as the sleeping cat.
 * @param {string} position Position key
 */
export function setBackgroundPosition(position) {
    const value = BACKGROUND_POSITIONS[position];
    const root = document.documentElement;
    if (value) {
        root.dataset.sbBgPosition = position;
        root.style.setProperty('--sb-bg-position', value);
    } else {
        delete root.dataset.sbBgPosition;
        root.style.removeProperty('--sb-bg-position');
    }
    background_settings.position = value ? position : 'auto';
    renderDisplayedBackground();
}

function highlightSelectedBackground() {
    $('.bg_example.selected-background').removeClass('selected-background');

    // The "selected" highlight should always reflect the global background setting.
    const activeUrl = background_settings.url;

    if (activeUrl) {
        // Find the thumbnail whose data-url attribute matches the active URL
        $('.bg_example').filter(function () {
            return $(this).data('url') === activeUrl;
        }).addClass('selected-background');
    }
}

// Neconyan: write-only visibility. jQuery's toggle() read each tile's computed display before
// writing it, forcing a style pass per tile. A class rather than inline display because :has()
// rules watch [style] and [hidden], so those writes restyle the whole drawer.
function setFilterTileVisible(element, visible) {
    if (element.classList.contains('displayNone') === visible) {
        element.classList.toggle('displayNone', !visible);
    }
}

function onBackgroundFilterInput() {
    const filterValue = String($('#bg-filter').val()).toLowerCase();
    for (const bg of document.querySelectorAll('#bg_menu_content > .bg_example, #bg_custom_content > .bg_example')) {
        const title = bg.getAttribute('title') || '';
        setFilterTileVisible(bg, title.toLowerCase().includes(filterValue));
    }

    // Show/hide folder tiles based on whether folder name matches the filter
    if (!activeFolderId) {
        const folderNames = new Map(folderList.map(folder => [folder.id, String(folder.name ?? '').toLowerCase()]));
        for (const tile of document.querySelectorAll('#bg_folder_grid .bg_folder_tile')) {
            const folderId = tile.getAttribute('data-folder-id');
            if (!folderId || !filterValue) {
                setFilterTileVisible(tile, true);
                continue;
            }
            setFilterTileVisible(tile, (folderNames.get(folderId) ?? '').includes(filterValue));
        }
    }
}

const debouncedOnBackgroundFilterInput = debounce(onBackgroundFilterInput, debounce_timeout.standard);

/**
 * Gets the active background tab source.
 * @returns {BG_SOURCES} Active background tab source
 */
export function getActiveBackgroundTab() {
    const tabs = $('#bg_tabs');
    if (!tabs.length || !tabs.data('ui-tabs')) {
        return BG_SOURCES.GLOBAL;
    }
    return tabs.tabs('option', 'active');
}

export function initBackgrounds() {
    // The selected background is applied by loadBackgroundSettings. Its library
    // and thumbnail metadata are only needed when the gallery becomes visible.
    const drawer = document.getElementById('Backgrounds');
    if (drawer) {
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) {
                void ensureBackgroundLibrary().then(() => {
                    if (backgroundLibraryLoaded) observer.disconnect();
                }).catch(error => console.error('Could not load backgrounds', error));
            }
        });
        observer.observe(drawer);
    }
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.FORCE_SET_BACKGROUND, forceSetBackground);

    getMobileThumbnailColumnsQuery()?.addEventListener?.('change', updateThumbnailColumnsControls);
    window.matchMedia?.(MOBILE_BACKGROUND_QUERY)?.addEventListener?.('change', renderDisplayedBackground);

    // Folder event handlers
    $(document)
        .on('click', '.bg_folder_tile:not(.bg_new_folder_tile)', function (e) {
            if ($(e.target).closest('.jg-button').length) return; // let button handler run
            const folderId = $(this).attr('data-folder-id');
            if (folderId) onFolderDrillIn(folderId);
        })
        .on('click', '#bg_add_folder_button', function () {
            onCreateFolder();
        })
        .on('click', '#bg_back_to_folders', function () {
            onBackToFolders();
        })
        .on('click', '.bg_folder_tile [data-action="rename-folder"]', function (e) {
            e.stopPropagation();
            const folderId = $(this).closest('.bg_folder_tile').attr('data-folder-id');
            if (folderId) onRenameFolder(folderId);
        })
        .on('click', '.bg_folder_tile [data-action="delete-folder"]', function (e) {
            e.stopPropagation();
            const folderId = $(this).closest('.bg_folder_tile').attr('data-folder-id');
            if (folderId) onDeleteFolder(folderId);
        })
        .on('click', '.bg_folder_tile .mobile-only-menu-toggle', function (e) {
            e.stopPropagation();
            const $context = $(this).closest('.bg_folder_tile');
            const wasOpen = $context.hasClass('mobile-menu-open');
            // Close all other open menus before opening a new one.
            $('.bg_folder_tile.mobile-menu-open').removeClass('mobile-menu-open');
            $('.bg_example.mobile-menu-open').removeClass('mobile-menu-open');
            if (!wasOpen) {
                $context.addClass('mobile-menu-open');
            }
        });

    $(document)
        .off('click', '.bg_example').on('click', '.bg_example', onSelectBackgroundClick)
        .off('keydown', '#bg_menu_content .bg_example').on('keydown', '#bg_menu_content .bg_example', function (e) {
            if (isBackgroundSelectionMode && e.target === this && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                toggleBackgroundGroupSelection($(this).attr('bgfile'));
            }
        })
        .off('click', '.bg_example .mobile-only-menu-toggle').on('click', '.bg_example .mobile-only-menu-toggle', function (e) {
            e.stopPropagation();
            const $context = $(this).closest('.bg_example');
            const wasOpen = $context.hasClass('mobile-menu-open');
            // Close all other open menus before opening a new one.
            $('.bg_example.mobile-menu-open').removeClass('mobile-menu-open');
            $('.bg_folder_tile.mobile-menu-open').removeClass('mobile-menu-open');
            if (!wasOpen) {
                $context.addClass('mobile-menu-open');
            }
        })
        .off('blur', '.bg_example.mobile-menu-open').on('blur', '.bg_example.mobile-menu-open', function () {
            if (!$(this).is(':focus-within')) {
                $(this).removeClass('mobile-menu-open');
            }
        })
        .off('click', '.jg-button').on('click', '.jg-button', function (e) {
            e.stopPropagation();
            if (isBackgroundSelectionMode && $(this).closest('#bg_menu_content').length) {
                return;
            }
            const action = $(this).data('action');

            switch (action) {
                case 'lock':
                    onLockBackgroundClick.call(this, e.originalEvent);
                    break;
                case 'unlock':
                    onUnlockBackgroundClick.call(this, e.originalEvent);
                    break;
                case 'edit':
                    onRenameBackgroundClick.call(this, e.originalEvent);
                    break;
                case 'delete':
                    onDeleteBackgroundClick.call(this, e.originalEvent);
                    break;
                case 'copy':
                    onCopyToSystemBackgroundClick.call(this, e.originalEvent);
                    break;
                case 'folder': {
                    const bgEl = $(this).closest('.bg_example');
                    if (bgEl.attr('custom') === 'true') break; // Only system backgrounds
                    const bgFile = bgEl.attr('bgfile');
                    if (bgFile) onAssignToFolder(bgFile);
                    break;
                }
                case 'set-cover': {
                    const bgEl = $(this).closest('.bg_example');
                    if (bgEl.attr('custom') === 'true') break; // Only system backgrounds
                    const bgFile = bgEl.attr('bgfile');
                    if (bgFile) onSetFolderCover(bgFile);
                    break;
                }
            }
        });

    $('#bg_thumb_zoom_in').on('click', () => {
        applyThumbnailColumns(getEffectiveThumbnailColumns() - 1);
    });
    $('#bg_thumb_zoom_out').on('click', () => {
        applyThumbnailColumns(getEffectiveThumbnailColumns() + 1);
    });
    $('#auto_background').on('click', autoBackgroundCommand);
    $('#bg_selection_mode_button').on('click', () => setBackgroundSelectionMode(!isBackgroundSelectionMode));
    $('#bg_group_delete_button').on('click', onDeleteSelectedBackgrounds);
    $('#bg_restore_defaults_button').on('click', onRestoreDefaultBackgrounds);
    $('#bg_group_add_to_folder_button').on('click', onAddSelectedToFolder);
    $('#bg_folder_remove_selected_button').on('click', onRemoveSelectedFromCurrentFolder);
    $('#add_bg_button').on('change', (e) => onBackgroundUploadSelected(e.originalEvent));
    $('#bg-filter').on('input', () => debouncedOnBackgroundFilterInput());
    $('#bg-sort').on('change', function () {
        background_settings.sortOrder = String($(this).val());
        saveSettingsDebounced();
        // Re-render both galleries with new sort order (respecting active folder filter)
        renderSystemBackgrounds(getFilteredImages());
        renderChatBackgrounds();
        highlightSelectedBackground();
        highlightLockedBackground();
        // Re-apply any active search filter
        onBackgroundFilterInput();
    });
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'lockbg',
        callback: () => {
            onLockBackgroundClick();
            return '';
        },
        aliases: ['bglock'],
        helpString: 'Locks a background for the currently selected chat',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'unlockbg',
        callback: () => {
            onUnlockBackgroundClick();
            return '';
        },
        aliases: ['bgunlock'],
        helpString: 'Unlocks a background for the currently selected chat',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'autobg',
        callback: autoBackgroundCommand,
        aliases: ['bgauto'],
        helpString: 'Automatically changes the background based on the chat context using the AI request prompt',
    }));

    $('#background_fitting').on('input', function () {
        background_settings.fitting = String($(this).val());
        setFittingClass(background_settings.fitting);
        saveSettingsDebounced();
    });

    $('#background_position').on('input', function () {
        setBackgroundPosition(String($(this).val()));
        saveSettingsDebounced();
    });

    $('#background_thumbnails_animation').on('input', async function () {
        background_settings.animation = !!$(this).prop('checked');
        saveSettingsDebounced();

        // Refresh background thumbnails
        await getBackgrounds();
        await onChatChanged();
    });

    Object.values(BG_TABS).forEach(tabId => {
        setupScrollToTop({
            scrollContainerId: tabId,
            buttonId: 'bg-scroll-top',
            drawerId: 'Backgrounds',
        });
    });

    $('#bg_tabs').tabs();
    $('#bg_tabs').on('tabsactivate', () => updateGroupFolderControlsVisibility());
    updateGroupFolderControlsVisibility();
    syncGroupSelectionUi();
}
