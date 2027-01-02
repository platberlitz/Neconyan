import { createBubblesBottomBoundary } from './bubbles-bottom-boundary.js';
import { initChatWidgets } from './neconyan-chat-widgets.js';
import { initMobileSwipeRails } from './mobile-swipe-rails.js';
import { finishUiMotion, getUiDrawerEdge, getUiSlideOptions, isUiClosing, revealUi, setUiVisibility } from './ui-motion.js';
import { DEFAULT_SCROLL_EDGE_SETTLE_DELAYS, jumpScrollElementToEdge } from './chat-scroll-edges.js';
import { getChatPickerTitle } from './chat-picker-model.js';
import { createChatPicker } from './chat-picker.js';
import { createSelectPicker } from './select-picker.js';
import { createShellStylePreview } from './neconyan-shell-style-preview.js';
import {
    clampMobileShellText as clampText,
    createMobileShellLifecycle,
    MOBILE_SHELL_NAV_TOGGLE_ACTION,
    normalizeMobileShellRailIcon as normalizeFontAwesomeIcon,
    normalizeMobileShellText as normalizeText,
} from './mobile-shell-lifecycle/index.js';
import { isIOSWebKitPlatform, isLegacyIOSWebKitPlatform } from './mobile-send-button.js';
import { createPresetApiSyncLifecycle } from './preset-api-sync-lifecycle/index.js';
import { fetchWithCsrfRetry } from './csrf-token-refresh.js';
import { hasServerReturnedAfterRestart } from './server-restart-monitor.js';
import { requestAndroidDataBackup, requestAndroidUpdate } from './android-native-bridge.js';
import {
    PERSONA_APPENDICES_DEFAULT_SCOPE_KEY,
    PERSONA_APPENDICES_SELECTIONS_KEY,
} from './neconyan-conversation/constants.js';
import { conversationState } from './neconyan-conversation/state.js';
import { moveConversationTimelineWindowToLatest } from './neconyan-conversation/timeline-window.js';
import { scheduleTimelineRender } from './neconyan-conversation/render-scheduler.js';
import {
    resolveCharacterBadgeMirrorPlan,
    resolveTopbarAdoptionPlan,
    TOPBAR_ADOPTED_MARKER_ATTRIBUTE,
    TOPBAR_ADOPTION_ATTRIBUTE,
    TOPBAR_EXTENSION_SLOT_ID,
} from './topbar-extension-slot/index.js';
import { power_user, setCharacterSpoilerFreeFieldsHidden } from './power-user.js';
import { syncAccentTextToken } from './accent-gradient-contrast.js';
import { escapeRegex } from './util/escape-regex.js';
import { createSearchMatcher, foldSearchText } from './util/fuzzy-search.js';
import { searchSavedContent, openSavedSearchResult } from './account-search.js';
import { hasChangedAttributeValue } from './util/attribute-mutations.js';
import { copyText, flashHighlight, showFontAwesomePicker } from './utils.js';
import { characters, flushCharacterSaveDebounced, flushPendingChatSavesForNavigation, getChatGeneration, getCurrentChatId, getGeneratingModel, getOneCharacter, getShortModelName, getThumbnailUrl, getThumbnailUrlForViewport, is_send_press, parseAvatarSource, refreshCsrfToken, saveSettingsDebounced, scrollReopenedChatToBottom, selectCharacterById, selectRightMenuWithAnimation, settingsReady, this_chid } from '../script.js';
import { is_group_generating, selected_group } from './group-chats.js';
import { eventSource, event_types } from './events.js';
import { extension_settings, extensionNames, findExtension, getExtensionManifest, getExtensionType } from './extensions.js';
import { currentUser, getCurrentUserHandle } from './user.js';
import { bindClearJobHistoryButton } from './job-history-cleanup.js';
import { getAssistantIconSrc } from './neconyan-assistant-art.js';
import { isSimpleModeEnabled, setSimpleModeEnabled, SIMPLE_MODE_EVENT, SIMPLE_MODE_HIDDEN_PAGE_TABS } from './neconyan-simple-mode.js';
import { getSleeperCoat, getSleeperCoatPair, setSleeperCoat, setSleeperCoatPair, SLEEPER_COAT_CHANGE_EVENT, SLEEPER_COAT_GROUPS, SLEEPER_COAT_PAIRS, SLEEPER_COATS, sleeperCoatArt } from './neconyan-sleeper-coats.js';
import { getCurrentLocale, localeReady, localizeMessage, t, translate } from './i18n.js';
import { confirmDelete, isLitterboxOn } from './litterbox-policy.js';
import { formatInterfaceCount, formatLocaleSlots } from './localization-format.js';
import { shownError } from './shown-error.js';
import { uiText } from './ui-text.js';
import {
    BOTTOM_CHAT_BAR_BUTTON_LABELS,
    BOTTOM_CHAT_BAR_DESKTOP_ONLY,
    readBottomChatBarLayout,
    writeBottomChatBarLayout,
} from './neconyan-bottom-bar-layout.js';
import { getReasoningEffortShortLabel, isReasoningEffortSupported } from './neconyan-reasoning-effort.js';
import {
    mountNeconyanCharacterWorkspace,
    mountNeconyanLorebookWorkspace,
    mountNeconyanModelWorkspace,
} from './neconyan-native-workspaces.js';
import { wireHomePersonaChoice } from './scratchpad/home-persona.js';
import { setUserAvatar } from './personas.js';
import { keepInPlace } from './scroll-place.js';
import { styleUrl } from './style-url.js';
import { KAMIGE_MAKER_NAME } from './kamige-name.js';

wireHomePersonaChoice();
const nnMobileShellLifecycle = createMobileShellLifecycle();
const nnPresetApiSyncLifecycle = createPresetApiSyncLifecycle();
const NN_SHELL_SUBTITLE_PLACEHOLDER = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.';

const NN_STORAGE_KEYS = Object.freeze({
    leftTab: 'sb-left-tab',
    rightTab: 'sb-right-tab',
    leftShellSize: 'sb-left-shell-size',
    rightShellSize: 'sb-right-shell-size',
    desktopShellSnapToChatWidth: 'sb-desktop-shell-snap-to-chat-width',
    characterDrawerRightLocked: 'sb-character-drawer-right-locked',
    theme: 'sb-theme',
    themeAccount: 'sb-theme-account',
    kittyless: 'sb-kittyless',
    tourButtonsHidden: 'sb-tour-buttons-hidden',
    // Read once, by the Panels migration, and removed when the person answers the Home note.
    surfaceTransparency: 'sb-surface-transparency',
    panelLook: 'sb-panel-look',
    topbarScaleDesktop: 'sb-topbar-scale-desktop',
    topbarScaleMobile: 'sb-topbar-scale-mobile',
    topbarLabelDesktopParts: 'sb-topbar-label-desktop-parts',
    topbarLabelMobilePart: 'sb-topbar-label-mobile-part',
    topbarLabelCustomText: 'sb-topbar-label-custom-text',
    topbarLabelMarquee: 'sb-topbar-label-marquee',
    topbarLabelClickCycle: 'sb-topbar-label-click-cycle',
    topbarLabelClickCycleDesktop: 'sb-topbar-label-click-cycle-desktop',
    topbarLabelClickCycleMobile: 'sb-topbar-label-click-cycle-mobile',
    chatbarVisible: 'sb-chatbar-visible',
    topbarOffset: 'sb-topbar-offset',
    settingsDrawerStatePrefix: 'sb-settings-inline-drawer',
    shortcutLeft: 'sb-shortcut-left',
    shortcutRight: 'sb-shortcut-right',
    shortcutSlot3: 'sb-shortcut-slot3',
    shortcutSlot4: 'sb-shortcut-slot4',
    shortcutSlot5: 'sb-shortcut-slot5',
    shortcutSlot6: 'sb-shortcut-slot6',
    bottomBarScale: 'sb-bottom-bar-scale',
    bottomChatSecondaryOpen: 'sb-bottom-chat-secondary-open',
    desktopButtonScale: 'sb-desktop-button-scale',
    mobileButtonScale: 'sb-mobile-button-scale',
    desktopNavLayout: 'sb-desktop-nav-layout',
    desktopNavIconOnly: 'sb-desktop-nav-icon-only',
    desktopNavShowCustomize: 'sb-desktop-nav-show-customize',
    desktopNavShowQuickActions: 'sb-desktop-nav-show-quick-actions',
    desktopNavReplaceQuickActions: 'sb-desktop-nav-replace-quick-actions',
    desktopNavReplacementTarget: 'sb-desktop-nav-replacement-target',
    desktopQuickActions: 'sb-desktop-quick-actions-v2',
    mobileNavLayout: 'sb-mobile-nav-layout',
    mobileNavIconOnly: 'sb-mobile-nav-icon-only',
    mobileNavShowCustomize: 'sb-mobile-nav-show-customize',
    mobileNavShowQuickActions: 'sb-mobile-nav-show-quick-actions',
    mobileNavReplaceQuickActions: 'sb-mobile-nav-replace-quick-actions',
    mobileNavReplacementTarget: 'sb-mobile-nav-replacement-target',
    mobileQuickActions: 'sb-mobile-quick-actions-v2',
    mobileQuickActionsLegacy: 'sb-mobile-quick-actions',
    settingsDrawerAutoClose: 'sb-settings-drawer-auto-close',
    compactMode: 'sb-compact-mode',
    // Legacy single-key form of the per-device pair below; kept as a read-only seed so a bar
    // configured before the split keeps its look on both devices.
    topbarIconsOnly: 'sb-topbar-icons-only',
    desktopTopbarIconsOnly: 'sb-desktop-topbar-icons-only',
    mobileTopbarIconsOnly: 'sb-mobile-topbar-icons-only',
    frontendIcon: 'sb-frontend-icon',
    characterEditorSubTab: 'sb-character-editor-sub-tab',
    bottomChatBarVisible: 'sb-bottom-chat-bar-visible',
    bottomChatBarButtons: 'sb-bottom-chat-bar-buttons',
    paperTextureEnabled: 'sb-paper-texture-enabled',
    paperTextureOpacity: 'sb-paper-texture-opacity',
});

const NN_SHORTCUT_TARGETS = Object.freeze([
    { value: 'left:presets', label: 'Presets', icon: 'fa-sliders' },
    { value: 'left:api', label: 'Connections', icon: 'fa-plug' },
    { value: 'left:sampling', label: 'Sampling', icon: 'fa-wave-square' },
    { value: 'left:advanced-formatting', label: 'Formatting', icon: 'fa-text-height' },
    { value: 'characters:world-info', label: 'Lorebooks', icon: 'fa-book-atlas' },
    { value: 'left:agents', label: 'Agents', icon: 'fa-cat' },
    { value: 'left:mewmory', label: 'Mewmory', icon: 'fa-brain' },
    { value: 'action:search', label: 'Search', icon: 'fa-magnifying-glass' },
    { value: 'action:gallery', label: 'Gallery', icon: 'fa-images' },
    { value: 'right:settings', label: 'Settings', icon: 'fa-screwdriver-wrench' },
    { value: 'right:extensions', label: 'Extensions', icon: 'fa-cubes' },
    { value: 'characters:persona', label: 'Persona', icon: 'fa-face-smile' },
    { value: 'right:background', label: 'Background', icon: 'fa-panorama' },
    { value: 'none', label: 'None', icon: 'fa-circle-minus' },
]);

const NN_SHORTCUT_DEFAULTS = Object.freeze({
    left: 'left:agents',
    right: 'action:search',
    slot3: 'none',
    slot4: 'none',
    slot5: 'none',
    slot6: 'none',
});
const NN_SHORTCUT_SLOTS = Object.freeze(['left', 'right', 'slot3', 'slot4', 'slot5', 'slot6']);
const NN_SHORTCUT_DESKTOP_SLOTS = Object.freeze(['slot3', 'slot4', 'slot5', 'slot6']);
const NN_SHORTCUT_STORAGE_KEYS = Object.freeze({
    left: NN_STORAGE_KEYS.shortcutLeft,
    right: NN_STORAGE_KEYS.shortcutRight,
    slot3: NN_STORAGE_KEYS.shortcutSlot3,
    slot4: NN_STORAGE_KEYS.shortcutSlot4,
    slot5: NN_STORAGE_KEYS.shortcutSlot5,
    slot6: NN_STORAGE_KEYS.shortcutSlot6,
});
const NN_SHORTCUT_LABELS = Object.freeze({
    left: 'Left',
    right: 'Right',
    slot3: 'Slot 3 (Desktop)',
    slot4: 'Slot 4 (Desktop)',
    slot5: 'Slot 5 (Desktop)',
    slot6: 'Slot 6 (Desktop)',
});
const NN_PANEL_STYLESHEETS = Object.freeze({
    'characters:world-info': [
        { href: 'css/world-info.css', id: 'deferred-world-info-css' },
    ],
    'characters:persona': [
        { href: 'css/personas.css', id: 'deferred-personas-css' },
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'characters:creator': [
        // Same URL as the deferred preload in index.html.
        { href: 'css/neconyan-creator.css', id: 'deferred-creator-css' },
    ],
    'left:api': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'left:presets': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'left:sampling': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'left:advanced-formatting': [
        { href: 'css/macros.css', id: 'deferred-macros-css' },
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'left:mewmory': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'left:agents': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'right:extensions': [
        { href: 'css/extensions-panel.css', id: 'deferred-extensions-panel-css' },
    ],
    'right:background': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'right:server': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'right:console-logs': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
    'right:included-tool': [
        { href: 'css/neconyan-tool-pages.css', id: 'deferred-tool-pages-css' },
    ],
});
const NN_PANEL_STYLE_HOLD_TIMEOUT_MS = 1500;
let nnPanelStyleHoldCounter = 0;
const NN_FRONTEND_ICON_DEFAULT = 'calico';
const NN_FRONTEND_ICONS = Object.freeze([
    {
        id: 'calico',
        label: 'Calico',
        description: 'Neconyan calico badge.',
        src: 'img/neconyan-icon-192.png',
    },
    { id: 'miso', label: 'Miso', description: 'Orange-and-black tiger.' },
    { id: 'taro', label: 'Taro', description: 'Blue-grey cat.' },
    { id: 'nori', label: 'Nori', description: 'Black-and-white tuxedo cat.' },
]);
const NN_ACCOUNT_STORAGE_READY_MARKER = '__migrated';
const NN_INLINE_DRAWER_CUSTOM_PERSISTENCE_SELECTOR = '.sb-openai-settings-drawer, .sb-openai-settings-subdrawer, [id$="prompt_manager_drawer"]';
const NN_STORAGE_PREFIX = 'sb-';
const NN_STORAGE_WRITE_DEBOUNCE_MS = 120;
const NN_MOBILE_ACTION_DEBOUNCE_MS = 140;
const NN_SHELL_FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

let nnInlineDrawerPersistenceObserver = null;
let nnInlineDrawerPersistenceQueued = false;
const nnInlineDrawerPersistencePendingRoots = new Set();
let nnChatScriptModulePromise = null;
let nnMainScriptModulePromise = null;
let nnComposerControlsObserver = null;
let nnComposerControlsSyncQueued = false;
let nnStorageFlushTimer = 0;
let nnStorageFlushEventsBound = false;
let nnMessageActionEventsBound = false;
let nnMessageActionExtensionSignature = null;
let nnPendingBottomChatScrollCancel = null;
let nnSearchShortcutPreFocusPending = false;
const nnStorageCache = new Map();
const nnStoragePendingWrites = new Map();
const NN_EXTENSION_ALIASES = {
};

function debounceAction(callback, wait = NN_MOBILE_ACTION_DEBOUNCE_MS, options = {}) {
    let lastRun = 0;
    const shouldBypass = typeof options?.shouldBypass === 'function' ? options.shouldBypass : null;

    return function debouncedAction(event) {
        const now = performance.now();
        if (now - lastRun < wait && !shouldBypass?.(event)) {
            event?.preventDefault?.();
            event?.stopPropagation?.();
            return;
        }

        lastRun = now;
        return callback.call(this, event);
    };
}

function getShortcutTarget(side) {
    const storageKey = NN_SHORTCUT_STORAGE_KEYS[side];
    const stored = migrateLegacyWorldInfoRoute(storageKey ? safeGetItem(storageKey) : null);
    const valid = NN_SHORTCUT_TARGETS.some(t => t.value === stored);
    return valid ? stored : NN_SHORTCUT_DEFAULTS[side] || 'none';
}

function getShortcutButtonId(side) {
    return `sb-shortcut-${side}`;
}

function getShortcutConfig(target) {
    return NN_SHORTCUT_TARGETS.find(t => t.value === target) || NN_SHORTCUT_TARGETS[0];
}

function migrateLegacyWorldInfoRoute(target) {
    // Neconyan: migrate saved pre-relocation World Info shortcuts to the
    // Characters panel tab instead of reviving the old left-shell route.
    return target === 'left:world-info' ? 'characters:world-info' : target;
}

function isSearchShortcutTarget(target) {
    return target === 'action:search';
}

function isPendingSearchShortcutPreFocus(target) {
    return nnSearchShortcutPreFocusPending
        && isSearchShortcutTarget(target)
        && getUniversalSearchState().expanded;
}

function activateShortcutTarget(target) {
    if (target === 'action:gallery') {
        void openNeconyanGallery();
        return;
    }
    if (isSearchShortcutTarget(target)) {
        const searchState = getUniversalSearchState();

        if (searchState.expanded) {
            // The press that opened search on pointerdown ends in this click. A slow
            // finger or busy phone can take well over a debounce window to get here,
            // so it refocuses the input instead of closing what it just opened.
            if (nnSearchShortcutPreFocusPending) {
                nnSearchShortcutPreFocusPending = false;
                focusUniversalSearchInput(searchState.input);
                return;
            }

            setUniversalSearchOpenState(false);

            if (searchState.input instanceof HTMLInputElement && document.activeElement === searchState.input) {
                searchState.input.blur();
            }

            return;
        }

        closeAllDropdowns({ except: 'search' });
        setUniversalSearchOpenState(true, { focusInput: true });
        return;
    }

    const [shell, tab] = String(target).split(':');

    if (shell === 'characters') {
        if (!tab || tab === 'characters') {
            void setCharacterListEntityView('characters');
        }
        preloadPanelStylesheets('characters', tab);
        toggleShellPanel(shell, tab);
        return;
    }

    if (shell && tab) {
        toggleShellPanel(shell, tab);
    }
}

function isNeconyanStorageKey(key) {
    return typeof key === 'string' && key.startsWith(NN_STORAGE_PREFIX);
}

function scheduleNnStorageFlush() {
    if (nnStorageFlushTimer) {
        return;
    }

    nnStorageFlushTimer = window.setTimeout(flushNnStorageWrites, NN_STORAGE_WRITE_DEBOUNCE_MS);
}

function flushNnStorageWrites() {
    if (nnStorageFlushTimer) {
        window.clearTimeout(nnStorageFlushTimer);
        nnStorageFlushTimer = 0;
    }

    if (!nnStoragePendingWrites.size) {
        return;
    }

    const pendingWrites = Array.from(nnStoragePendingWrites.entries());

    for (const [key, write] of pendingWrites) {
        try {
            if (write?.remove) {
                localStorage.removeItem(key);
            } else {
                localStorage.setItem(key, write.value);
            }
            nnStoragePendingWrites.delete(key);
        } catch {
            // Retry on the next flush or page hide if browser storage becomes writable again.
        }
    }
}

function bindNnStorageFlushEvents() {
    if (nnStorageFlushEventsBound || typeof window === 'undefined') {
        return;
    }

    window.addEventListener('pagehide', flushNnStorageWrites);
    window.addEventListener('beforeunload', flushNnStorageWrites);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushNnStorageWrites();
        }
    });
    nnStorageFlushEventsBound = true;
}

function safeGetItem(key) {
    if (!isNeconyanStorageKey(key)) {
        try { return localStorage.getItem(key); } catch { return null; }
    }

    if (nnStorageCache.has(key)) {
        return nnStorageCache.get(key);
    }

    try {
        const value = localStorage.getItem(key);
        nnStorageCache.set(key, value);
        return value;
    } catch {
        return null;
    }
}

function safeSetItem(key, value) {
    if (!isNeconyanStorageKey(key)) {
        try { localStorage.setItem(key, value); } catch {
            // Ignore storage write failures.
        }
        return;
    }

    const stringValue = String(value);
    nnStorageCache.set(key, stringValue);
    nnStoragePendingWrites.set(key, { value: stringValue, remove: false });
    scheduleNnStorageFlush();
}

function safeRemoveItem(key) {
    if (!isNeconyanStorageKey(key)) {
        try { localStorage.removeItem(key); } catch {
            // Ignore storage removal failures.
        }
        return;
    }

    nnStorageCache.set(key, null);
    nnStoragePendingWrites.set(key, { remove: true });
    scheduleNnStorageFlush();
}

bindNnStorageFlushEvents();

const NN_IDLE_BRAND_LABEL = 'Neconyan';
const NN_MOBILE_MEDIA_QUERY = '(max-width: 768px)';
// One app resume can fire focus, visibilitychange and pageshow together, so
// foreground shell refreshes share a single window instead of repeating work.
const NN_FOREGROUND_REFRESH_COALESCE_MS = 500;
// Panels (M75): reading surfaces take their opacity and blur from tokens. Each shell style sets its own
// defaults in CSS; a person's values are stored per style on this device and written inline on <html>.
const NN_PANEL_SURFACES = Object.freeze(['message', 'home', 'side']);
const NN_PANEL_LOOK = Object.freeze({
    version: 1,
    position: Object.freeze({ min: -100, max: 100, step: 1 }),
    knobSteps: 20,
    opacity: Object.freeze({ min: 0, max: 100, step: 5 }),
    blur: Object.freeze({ min: 0, max: 40, step: 2 }),
    notices: Object.freeze(['follow', 'choice']),
});
const NN_TEXT_OUTLINE = Object.freeze({ min: 1, max: 3, step: 0.5, defaultWidth: 2, colours: Object.freeze(['auto', 'light', 'dark']) });
const NN_TOPBAR_SCALE = Object.freeze({
    min: 70,
    max: 150,
    step: 5,
    defaultValue: 100,
});
const NN_PAPER_TEXTURE_OPACITY = Object.freeze({
    min: 0,
    max: 100,
    step: 5,
    defaultValue: 20,
});
const NN_TOPBAR_LABEL_PARTS = Object.freeze([
    {
        id: 'ctx',
        label: 'Context Size',
        description: 'Show the current total Tokens value from the Prompt page.',
    },
    {
        id: 'char',
        label: 'Character Name',
        description: 'Show the active character name, or the group name while a group chat is open.',
    },
    {
        id: 'model',
        label: 'Current Model',
        description: 'Show the model selected in Connections. Uses the short name when Short Model Name is on in Visual Toggles.',
    },
    {
        id: 'custom',
        label: 'Custom Text',
        description: 'Show your own short label in the center of the top bar.',
    },
]);
const NN_TOPBAR_LABEL_PART_ORDER = Object.freeze(NN_TOPBAR_LABEL_PARTS.map(part => part.id));
const NN_TOPBAR_LABEL_PART_IDS = new Set(NN_TOPBAR_LABEL_PART_ORDER);
const NN_TOPBAR_LABEL_CUSTOM_TEXT_MAX_LENGTH = 48;
const NN_TOPBAR_DRAG_X_RATIO = 0.36;
const NN_TOPBAR_DRAG_Y_RATIO = 0.24;
const NN_TOPBAR_CONTEXT_REFRESH_DEBOUNCE = 220;
const NN_CONSOLE_LOG_LIMIT = 260;
const NN_CONSOLE_LOG_REFRESH_MS = 2500;
const NN_CONSOLE_LOG_STICKY_THRESHOLD = 28;
const NN_CHATBAR_SEARCH_DEBOUNCE = 220;
const NN_CHAT_SEARCH_MARK_SELECTOR = 'mark[data-sb-chat-search="true"]';
const NN_DESKTOP_SHELL_LAYOUT = Object.freeze({
    minWidth: 600,
    maxWidth: 900,
    ratio: 0.55,
    laptopViewportMin: 1001,
    laptopViewportMax: 1440,
    laptopMinWidth: 680,
    laptopMaxWidth: 920,
    laptopRatio: 0.6,
    laptopGutter: 28,
    compactMaxWidth: 900,
    compactViewportWidth: 1100,
    compactGap: 20,
    gutterMin: 20,
    gutterRatio: 0.04,
    gutterMax: 80,
    fullWidthMaxHeight: 860,
});
const NN_DESKTOP_SHELL_RESIZE = Object.freeze({
    minWidth: 420,
    minHeight: 320,
    bottomGap: 16,
});
const NN_SHELL_TOGGLE_GUARD_MS = 260;
const NN_INIT_RETRY_DELAY_MS = 150;
const NN_INIT_MAX_RETRIES = 30;

const NN_THEMES = Object.freeze([
    {
        id: 'calico',
        label: 'Calico',
    },
    {
        id: 'kittyless',
        label: 'Kittyless',
    },
    {
        id: 'windows-aero',
        label: 'Windows Aero',
    },
    {
        id: 'windows-xp',
        label: 'Windows XP',
    },
    {
        id: 'windows-98',
        label: 'Windows 98',
    },
    {
        id: 'clean-minimal',
        label: 'Clean Minimal',
    },
    {
        id: 'macos-minimal',
        label: 'macOS Minimal',
    },
    {
        id: 'cozy-warm',
        label: 'Cozy Warm',
    },
    {
        id: 'hypr-glow',
        label: 'Hypr Glow',
    },
    {
        id: 'slate-flat',
        label: 'Slate Flat',
    },
    {
        id: 'starlight-conservatory',
        label: 'Starlight Conservatory',
    },
    {
        id: 'sunken-reef',
        label: 'Sunken Reef',
    },
]);

const NN_MESSAGE_STYLES = Object.freeze([
    { id: '0', label: 'Flat', icon: 'fa-grip-lines' },
    { id: '1', label: 'Bubbles', icon: 'fa-comment-dots' },
    { id: '2', label: 'Document', icon: 'fa-file-lines' },
]);

const getWorldInfoSubtitleHtml = () => `${t`Edit lorebooks for character cards here. Read the guide`} <a class="notes-link" href="https://platberlitz.github.io/neconyan-docs/workspace/lorebooks/" target="_blank" rel="noopener noreferrer">${t`here`}</a>.`;
const NN_SAMPLING_SUBTITLE_HTML = 'Adjust randomness, reply length and other generation settings.';

/*
 * The server owns the extension catalog. These entries only describe where a
 * native tool already exposes its existing launcher or settings drawer.
 * `unit` selects that drawer by id or class, because its heading may be translated.
 */
const NECONYAN_NATIVE_TOOL_DEFINITIONS = Object.freeze([
    { id: 'third-party/Neconyan-Preset-Tools', label: 'Preset Tools', icon: 'fa-sliders', actions: ['settings'], unit: '#bpt-settings' },
    { id: 'third-party/ChatCompletionTabs', label: 'Chat Completion Tabs', icon: 'fa-table-columns', actions: ['toggle', 'settings'], unit: '#ChatCompletionTabs-drawer', toggle: '#ChatCompletionTabs-enabled', settingsKey: 'ChatCompletionTabs' },
    { id: 'third-party/sillytavern-character-colors', label: 'Dialogue Colors', icon: 'fa-palette', actions: ['settings'], unit: '#dc-ext' },
    { id: 'third-party/Neconyan-Terminal-UI', label: 'Termeownal UI', icon: 'fa-terminal', actions: ['settings'], unit: '#sbterm-settings-drawer' },
    { id: 'third-party/Neconyan-BotSearcher', label: 'BotSearcher', icon: 'fa-binoculars', actions: ['open', 'settings'], open: 'botsearcher', unit: '#sbbs_settings' },
    { id: 'third-party/Neconyan-PromptTags', label: 'Prompt Tags', icon: 'fa-tags', actions: ['settings'], unit: '#promptTags-drawer' },
    { id: 'third-party/Neconyan-Regex-Agent-Themes', label: 'Regex Agent Themes', icon: 'fa-brush', actions: ['settings'], unit: '#rat_drawer' },
    { id: 'third-party/MacroEnhanced', label: 'Macro Enhanced', icon: 'fa-wand-magic-sparkles', actions: ['settings'], unit: '#me-settings-drawer' },
    { id: 'third-party/Neconyan-WorldInfo-Lab', label: 'World Info Lab', icon: 'fa-book-atlas', actions: ['open', 'settings'], open: 'world-info-lab', unit: '.sbwil-settings-container' },
    { id: 'third-party/Neconyan-Prompting-Lab', label: 'Prompting Lab', icon: 'fa-flask', actions: ['open', 'settings'], open: 'prompting-lab', unit: '.sbpl-settings-container' },
    { id: 'neconyan-debugger', label: 'Debugger', icon: 'fa-bug', actions: ['open', 'settings'], open: 'debugger', unit: '#sbdbg-settings' },
    { id: 'neconyan-chats-archive', label: 'Chat Archive', icon: 'fa-box-archive', actions: ['open'], open: 'chat-archive' },
    { id: 'css-snippets', label: 'CSS Snippets', icon: 'fa-list-check', actions: ['open'], open: 'css-snippets' },
    { id: 'third-party/Neconyan-Lorebook-Distiller', label: 'Lorebook Distiller', icon: 'fa-book-medical', actions: ['open'], open: 'distiller' },
    { id: 'third-party/Neconyan-Time-Machine', label: 'Card & Lorebook Time Machine', icon: 'fa-clock-rotate-left', actions: ['open', 'settings'], open: 'time-machine', unit: '#sbctm-settings-drawer' },
    { id: 'third-party/Neconyan-Deep-Swipe', label: 'Deep Swipe', icon: 'fa-arrows-up-down', actions: ['settings'], unit: '.deep-swipe-extension-settings' },
    { id: 'third-party/Neconyan-Story-Mode', label: 'Meownuscript', icon: 'fa-book-open', actions: ['open', 'settings'], open: 'story-mode', unit: '#sbstory-settings' },
    { id: 'third-party/Neconyan-Hopper', label: 'Meower', icon: 'fa-paw', actions: ['open', 'settings'], open: 'meower', unit: '#sbtw-drawer' },
    // Pawthfinder is a settings section inside In-Chat Agents rather than its own
    // extension, so it is presented here and resolved by its settings unit.
    { id: 'pathfinder', label: 'Pawthfinder', icon: 'fa-diamond-turn-right', actions: ['settings'], unitOnly: true },
    { id: 'quick-image-gen', label: 'Quick Image Gen', icon: 'fa-image', actions: ['settings'], unit: '#qig-settings' },
    // The Image Sandbox is a page Quick Image Gen draws, so it is only there while that extension is on.
    { id: 'image-sandbox', label: 'Image Sandbox', icon: 'fa-paintbrush', actions: ['settings'], unitOnly: true, requires: 'quick-image-gen' },
    { id: 'expressions', label: 'Character Expressions', icon: 'fa-masks-theater', actions: ['settings'], unit: '#expressions_container' },
    { id: 'regex', label: 'Regexes', icon: 'fa-code', actions: ['settings'], unit: '#regex_container' },
]);

const NECONYAN_MODE_DEFINITIONS = Object.freeze([
    { id: 'roleplay', label: 'Roleplay', icon: 'fa-masks-theater' },
    { id: 'conversation', label: 'Conversation', icon: 'fa-comments' },
    { id: 'meower', label: 'Meower', icon: 'fa-paw', extension: 'third-party/Neconyan-Hopper' },
    { id: 'story', label: 'Meownuscript', icon: 'fa-feather-pointed', extension: 'third-party/Neconyan-Story-Mode' },
    { id: 'boxes-and-kitties', label: 'Boxes & Kitties', icon: 'fa-dice-d20' },
    { id: 'kamige-maker', label: KAMIGE_MAKER_NAME, icon: 'fa-book-open-reader' },
]);
const NECONYAN_MODE_IDS = new Set(NECONYAN_MODE_DEFINITIONS.map(mode => mode.id));
let neconyanNativeToolsBound = false;
let neconyanNativeToolsRefreshFrame = 0;
const NECONYAN_INCLUDED_TOOL_STORAGE_KEY = 'NeconyanIncludedTool.v1';
let neconyanIncludedToolSelection = safeGetItem(NECONYAN_INCLUDED_TOOL_STORAGE_KEY) || '';
let neconyanIncludedToolRestore = null;
let neconyanModeTask = null;
let neconyanModeSyncFrame = 0;
let neconyanModeObserver = null;
let neconyanChatReopenFrame = 0;

function normalizeNeconyanMode(value) {
    const normalized = String(value ?? '').trim().toLowerCase();
    return normalized === 'story-mode' || normalized === 'meownuscript' ? 'story' : NECONYAN_MODE_IDS.has(normalized) ? normalized : '';
}

function getNeconyanModeDefinition(mode) {
    const normalizedMode = normalizeNeconyanMode(mode);
    return NECONYAN_MODE_DEFINITIONS.find(item => item.id === normalizedMode) || null;
}

export function getActualNeconyanMode() {
    if (document.body?.classList.contains('bk-open')) {
        if (document.getElementById('bk-root')?.dataset?.bkKind === 'kamige') return 'kamige-maker';
        return 'boxes-and-kitties';
    }
    const sheld = document.getElementById('sheld');
    const storyPresented = globalThis.NeconyanModeLifecycle?.story?.isPresented?.();
    if (typeof storyPresented === 'boolean'
        ? storyPresented
        : document.body?.classList.contains('sbstory') || document.getElementById('sbstory-bar')?.hidden === false) {
        return 'story';
    }
    if (sheld?.dataset.sbtwMode === 'on') {
        return 'meower';
    }
    if (conversationState.conversationWorkspaceOpen || sheld?.dataset.sbConversationMode === 'on') {
        return 'conversation';
    }
    return 'roleplay';
}

// Boxes & Kitties loads only when opened; this stub forwards to the lazy module.
// Kamige Maker is the same module, opened with the kamige kind.
let boxesAndKittiesModule = null;
let boxesAndKittiesTour = null;
let boxesAndKittiesChatId = '';
function loadBoxesAndKitties() {
    boxesAndKittiesModule ||= import('./boxes-and-kitties/index.js').catch(error => {
        boxesAndKittiesModule = null;
        throw error;
    });
    return boxesAndKittiesModule;
}
async function activeGenerationProof() {
    const host = await import('../script.js');
    try {
        return host.getActiveGenerationAcknowledgement();
    } catch (error) {
        if (await host.saveSettings(0, { returnResult: true })) return host.getActiveGenerationAcknowledgement();
        throw error;
    }
}
/** The player's groups with the members the library still has, for a story several characters begin together. */
function storyCastGroups() {
    const { groups, characters: library } = getSillyTavernContext() ?? {};
    return (groups ?? []).map(group => ({
        id: String(group.id),
        name: group.name,
        members: (group.members ?? []).map(avatar => library?.find(item => item?.avatar === avatar)).filter(Boolean)
            .map(item => ({ avatar: item.avatar, name: item.name })),
    }));
}
globalThis.NeconyanModeLifecycle ||= {};
globalThis.NeconyanModeLifecycle['boxes-and-kitties'] = Object.freeze({
    async open(options = {}) {
        const module = await loadBoxesAndKitties();
        boxesAndKittiesChatId = String(getCurrentChatId() || '');
        const opening = module.open({ ...options, activeProof: activeGenerationProof, castGroups: storyCastGroups });
        // The tour is about campaigns, so a kamige opens without it.
        if (options.kind === 'kamige') return opening;
        // The tour loads while the mode opens. Hall controls added later would move New game under a tap.
        void import('./neconyan-bk-tour.js').then(async tour => {
            boxesAndKittiesTour = tour;
            if (document.documentElement.dataset.sbTourButtonsHidden !== 'true') await tour.ensureBkTourStylesheet().catch(() => {});
            if (document.body?.classList.contains('bk-open')) tour.mountBkTour();
        }).catch(() => {});
        return opening;
    },
    async close() {
        boxesAndKittiesTour?.unmountBkTour?.();
        return boxesAndKittiesModule ? (await boxesAndKittiesModule).close() : true;
    },
    isBusy() {
        return Boolean(document.body?.classList.contains('bk-open') && globalThis.NeconyanBoxesAndKitties?.isBusy?.());
    },
});
globalThis.NeconyanModeLifecycle['kamige-maker'] = Object.freeze({
    ...globalThis.NeconyanModeLifecycle['boxes-and-kitties'],
    open: (options = {}) => globalThis.NeconyanModeLifecycle['boxes-and-kitties'].open({ ...options, kind: 'kamige' }),
});
// A character's own menu can start a story from its card. The options are added here, so the page itself never names the mode.
const STORY_FROM_CARD_OPTIONS = { make_campaign_from_character: 'boxes-and-kitties', make_kamige_from_character: 'kamige-maker' };
void localeReady.then(() => document.getElementById('char-management-dropdown')?.append(
    Object.assign(new Option(t`Make a campaign from this character`), { id: 'make_campaign_from_character' }),
    Object.assign(new Option(t`Make a kamige from this character`), { id: 'make_kamige_from_character' }),
));
eventSource.on(event_types.CHARACTER_MANAGEMENT_DROPDOWN, target => {
    const card = Object.hasOwn(STORY_FROM_CARD_OPTIONS, target) && characters?.[this_chid]?.avatar;
    if (card) void activateNeconyanMode(STORY_FROM_CARD_OPTIONS[target], { card });
});
eventSource.on(event_types.CHAT_CHANGED, () => {
    const chatId = String(getCurrentChatId() || '');
    if (chatId && chatId !== boxesAndKittiesChatId && document.body?.classList.contains('bk-open')) {
        void globalThis.NeconyanModeLifecycle['boxes-and-kitties'].close().finally(() => queueNeconyanModeSync());
    }
});

// A mode that draws its own chat surface (Story Mode's manuscript) sets ownsSurface on its lifecycle;
// host layouts key off this class instead of naming the mode.
const NECONYAN_OWN_SURFACE_CLASS = 'neco-own-surface';
function syncNeconyanOwnedSurface() {
    const owned = Object.values(globalThis.NeconyanModeLifecycle || {})
        .some(lifecycle => lifecycle?.ownsSurface === true && lifecycle.isPresented?.() === true);
    if (document.body && document.body.classList.contains(NECONYAN_OWN_SURFACE_CLASS) !== owned) {
        document.body.classList.toggle(NECONYAN_OWN_SURFACE_CLASS, owned);
    }
}
window.addEventListener('neconyan:story-state-changed', syncNeconyanOwnedSurface);

function getNeconyanModeLifecycle(mode) {
    const normalizedMode = normalizeNeconyanMode(mode);
    return normalizedMode ? globalThis.NeconyanModeLifecycle?.[normalizedMode] || null : null;
}

export function isNeconyanModeBusy() {
    const lifecycles = Object.values(globalThis.NeconyanModeLifecycle || {});
    return Boolean(
        is_send_press
        || is_group_generating
        || conversationState.generationActive
        || conversationState.conversationReplyBusy
        || conversationState.conversationUploadActive
        || lifecycles.some(lifecycle => lifecycle?.isBusy?.()),
    );
}

function getActiveNeconyanAvatar() {
    return characters?.[this_chid]?.avatar || conversationState.conversationSelectedAvatar || '';
}

function getNeconyanModeContext() {
    return {
        account: getCurrentUserHandle(),
        chatId: getCurrentChatId(),
        generation: getChatGeneration(),
        characterId: this_chid,
        avatar: getActiveNeconyanAvatar(),
    };
}

function isNeconyanModeContextCurrent(expected) {
    if (!expected) {
        return true;
    }

    const current = getNeconyanModeContext();
    return current.account === expected.account
        && current.chatId === expected.chatId
        && current.generation === expected.generation
        && current.characterId === expected.characterId
        && current.avatar === expected.avatar;
}

function promptForNeconyanCharacter(mode) {
    const definition = getNeconyanModeDefinition(mode);
    if (!definition) {
        return false;
    }
    globalThis.toastr?.info?.(`Pick or create a character before opening ${definition.label}.`, definition.label);
    openCharacterPanelTab('characters');
    void focusNeconyanCharacterAction();
    return false;
}

function isNeconyanModeExtensionEnabled(definition) {
    if (!definition.extension) {
        return true;
    }

    const extension = findExtension(definition.extension);
    if (extension?.enabled) {
        return true;
    }

    globalThis.toastr?.info?.(t`${translate(definition.label)} is unavailable until its extension is enabled.`, definition.label);
    void openNeconyanNativeExtensionSettings({ id: definition.extension, label: definition.label });
    return false;
}

function syncNeconyanModeControls() {
    syncNeconyanOwnedSurface();
    const activeMode = getActualNeconyanMode();
    try { globalThis.NeconyanCrashDiagnostics?.updateActivity?.({ mode: activeMode, ...(!['roleplay'].includes(activeMode) ? { chat: { messageCount: null } } : {}) }); } catch { /* Optional diagnostics. */ }
    const definition = getNeconyanModeDefinition(activeMode);
    // Writing the same value still wakes attribute observers, and the message sleepers re-measure every bubble.
    if (document.documentElement.dataset.neconyanChatMode !== activeMode) {
        document.documentElement.dataset.neconyanChatMode = activeMode;
    }
    if (document.body?.dataset.neconyanChatMode !== activeMode) {
        const previousMode = document.body.dataset.neconyanChatMode;
        document.body.dataset.neconyanChatMode = activeMode;
        if (previousMode) {
            queueReopenedChatBottomScroll();
        }
    }

    document.querySelectorAll('button[data-neconyan-chat-mode]').forEach(button => {
        if (!(button instanceof HTMLElement)) {
            return;
        }

        const buttonMode = normalizeNeconyanMode(button.dataset.neconyanChatMode);
        const buttonDefinition = getNeconyanModeDefinition(buttonMode);
        const isActive = buttonMode !== '' && buttonMode === activeMode;
        button.classList.toggle('is-active', isActive);
        button.setAttribute('aria-pressed', String(isActive));
        button.title = buttonDefinition
            ? isActive ? t`${translate(definition.label)} is active` : t`Use ${translate(buttonDefinition.label)}`
            : t`Unavailable mode`;
    });

    document.querySelectorAll('#sb_character_mode_toggle [data-sb-character-mode]').forEach(button => {
        if (!(button instanceof HTMLElement)) {
            return;
        }

        const mode = button.dataset.sbCharacterMode === 'conversation' ? 'conversation' : 'roleplay';
        const isActive = mode === activeMode;
        button.classList.toggle('is-active', isActive);
        button.setAttribute('aria-checked', String(isActive));
    });
    document.getElementById('sbtw-launch-button')?.setAttribute('aria-pressed', String(activeMode === 'meower'));
    syncModeFavicon(activeMode);
    syncTopbarEditCardButton();
    queueTopBarBrandUpdate();
}

const NN_MEOWER_FAVICON_SRC = '/img/neconyan-paw-192.png';

/* Meower shows a paw in the browser tab; every other mode keeps the chosen frontend icon.
   Written straight to the <link> tags because the icon controller skips the swap when its id is unchanged. */
function syncModeFavicon(activeMode) {
    const href = activeMode === 'meower' ? NN_MEOWER_FAVICON_SRC : getFrontendIconSrc(nnState.frontendIcon);
    const resolvedHref = new URL(href, document.baseURI).href;
    for (const link of document.querySelectorAll('link[rel~="icon"]')) {
        if (link.href !== resolvedHref) {
            link.setAttribute('href', href);
            link.setAttribute('type', 'image/png');
        }
    }
}

function queueNeconyanModeSync() {
    if (neconyanModeSyncFrame) {
        return;
    }

    neconyanModeSyncFrame = window.requestAnimationFrame(() => {
        neconyanModeSyncFrame = 0;
        syncNeconyanModeControls();
    });
}

globalThis.document?.addEventListener?.('bk-kind', () => queueNeconyanModeSync());

function queueReopenedChatBottomScroll() {
    if (neconyanChatReopenFrame || document.hidden) {
        return;
    }

    neconyanChatReopenFrame = window.requestAnimationFrame(() => {
        neconyanChatReopenFrame = 0;
        if (document.hidden || document.body.classList.contains('neconyan-home-visible')) {
            return;
        }

        const mode = getActualNeconyanMode();
        if (mode === 'conversation') {
            moveConversationTimelineWindowToLatest(conversationState);
            scheduleTimelineRender();
        } else if (mode === 'roleplay') {
            void scrollReopenedChatToBottom().catch(error => console.error('Could not scroll the reopened chat.', error));
        }
    });
}

async function closeActiveNeconyanMode(targetMode, expectedContext, { presentationOnly = false, navigationGuard = () => true } = {}) {
    if (!isNeconyanModeContextCurrent(expectedContext)) {
        return false;
    }
    const activeMode = getActualNeconyanMode();
    if (activeMode === targetMode || activeMode === 'roleplay') {
        return true;
    }

    if (activeMode === 'conversation') {
        const conversationModule = await import('./neconyan-conversation.js');
        if (!isNeconyanModeContextCurrent(expectedContext)) {
            return false;
        }
        const disabling = conversationModule.disableConversationModeForCurrentCharacter?.({ focusRoleplay: false });
        // Without a Roleplay character the expected avatar is the Conversation pal, which closing has just cleared.
        const roleplayAvatar = characters?.[this_chid]?.avatar || '';
        if (expectedContext && getActiveNeconyanAvatar() === roleplayAvatar
            && isNeconyanModeContextCurrent({ ...expectedContext, avatar: roleplayAvatar })) {
            expectedContext.avatar = roleplayAvatar;
        }
        return await disabling !== false && isNeconyanModeContextCurrent(expectedContext);
    }

    if (activeMode === 'story') {
        const lifecycle = getNeconyanModeLifecycle('story');
        try {
            if (typeof lifecycle?.setEnabled !== 'function') {
                globalThis.toastr?.warning?.('Meownuscript could not be closed right now.', 'Meownuscript');
                return false;
            }
            const closed = (await lifecycle.setEnabled(false, { presentationOnly, navigationGuard })) !== false;
            return closed && isNeconyanModeContextCurrent(expectedContext);
        } catch (error) {
            console.error('Could not close Story Mode.', error);
            globalThis.toastr?.error?.('Meownuscript could not be closed. Try again after the current save finishes.', 'Meownuscript');
            return false;
        }
    }

    if (activeMode === 'boxes-and-kitties' || activeMode === 'kamige-maker') {
        try {
            const closed = (await getNeconyanModeLifecycle(activeMode).close()) !== false;
            return closed && isNeconyanModeContextCurrent(expectedContext);
        } catch (error) {
            console.error('Could not close Boxes & Kitties.', error);
            return false;
        }
    }

    if (activeMode === 'meower') {
        const lifecycle = getNeconyanModeLifecycle('meower');
        try {
            if (typeof lifecycle?.close !== 'function') {
                globalThis.toastr?.warning?.('Meower could not be closed right now.', 'Meower');
                return false;
            }
            const closed = (await lifecycle.close()) !== false;
            return closed && isNeconyanModeContextCurrent(expectedContext);
        } catch (error) {
            console.error('Could not close Meower.', error);
            globalThis.toastr?.error?.('Meower could not save before switching modes. Try again.', 'Meower');
            return false;
        }
    }

    return true;
}

async function activateNeconyanMode(mode, options = {}) {
    const targetMode = normalizeNeconyanMode(mode);
    if (!targetMode) {
        globalThis.toastr?.warning?.('That Neconyan mode is unavailable.', 'Modes');
        return false;
    }
    if (neconyanModeTask) {
        globalThis.toastr?.info?.('A mode change is still in progress. Try again in a moment.', 'Modes');
        return false;
    }

    const task = (async () => {
        const definition = getNeconyanModeDefinition(targetMode);
        const expectedContext = getNeconyanModeContext();
        if (targetMode === 'roleplay' && !hasActiveCharacterChat() && !getActiveNeconyanAvatar()) {
            // Boxes & Kitties and Story Mode's start panel cover the page without a character chat.
            const coveringMode = getActualNeconyanMode();
            if (['boxes-and-kitties', 'kamige-maker', 'story'].includes(coveringMode)
                && !await closeActiveNeconyanMode(targetMode, expectedContext, { presentationOnly: true })) {
                return false;
            }
            return promptForNeconyanCharacter(targetMode);
        }
        if (getActualNeconyanMode() === targetMode) {
            if (options.card && !isNeconyanModeBusy()) await getNeconyanModeLifecycle(targetMode)?.open?.(options);
            globalThis.NeconyanWelcome?.concealHome?.();
            globalThis.document?.body?.classList.remove('neconyan-home-visible');
            closeWorkspace();
            closeMobileNav();
            syncNeconyanModeControls();
            queueReopenedChatBottomScroll();
            return true;
        }

        if (!isNeconyanModeExtensionEnabled(definition)) {
            return false;
        }

        const avatar = targetMode === 'roleplay' ? '' : getActiveNeconyanAvatar();
        if (isNeconyanModeBusy()) {
            globalThis.toastr?.info?.(`Let the current reply finish before switching to ${definition.label}.`, definition.label);
            return false;
        }

        // Respond to this selection now. A drawer reopened during asynchronous activation
        // belongs to a newer user action and must not be closed when activation finishes.
        closeWorkspace();
        closeMobileNav();

        if (targetMode === 'roleplay' && getActualNeconyanMode() === 'conversation') {
            // Conversation hands its character back to Roleplay: close the workspace and select
            // that character so its latest roleplay chat loads. The generic close path bails out
            // because the teardown itself clears the conversation avatar it compares against.
            const conversationModule = await import('./neconyan-conversation.js');
            const returnAvatar = conversationModule.getRoleplayAvatarForWelcome?.() || expectedContext?.avatar || '';
            await conversationModule.disableConversationModeForCurrentCharacter?.({ focusRoleplay: false });
            const index = Array.isArray(characters) ? characters.findIndex(character => character?.avatar === returnAvatar) : -1;
            if (index >= 0 && String(this_chid) !== String(index)) {
                await selectCharacterById(index);
            }
            globalThis.NeconyanWelcome?.concealHome?.();
            globalThis.document?.body?.classList.remove('neconyan-home-visible');
            if (typeof power_user === 'undefined' || power_user?.auto_focus_chat_input !== false) {
                document.getElementById('send_textarea')?.focus?.({ preventScroll: false });
            }
            queueNeconyanModeSync();
            return true;
        }

        // Leaving a mode only changes what is shown; a chat stays a story until its settings say otherwise.
        if (!await closeActiveNeconyanMode(targetMode, expectedContext, { presentationOnly: true })) {
            return false;
        }

        if (!isNeconyanModeContextCurrent(expectedContext)) {
            globalThis.toastr?.info?.('Mode switching paused because the active chat changed.', 'Modes');
            return false;
        }

        let activated = false;
        if (targetMode === 'roleplay') {
            if (typeof power_user === 'undefined' || power_user?.auto_focus_chat_input !== false) {
                document.getElementById('send_textarea')?.focus?.({ preventScroll: false });
            }
            activated = true;
        } else if (targetMode === 'conversation') {
            const conversationModule = await import('./neconyan-conversation.js');
            if (!isNeconyanModeContextCurrent(expectedContext)) {
                return false;
            }
            if (avatar) {
                activated = Boolean(conversationModule.openConversationWorkspaceForAvatar?.(avatar, {
                    showToast: false,
                }));
                if (!activated) {
                    globalThis.toastr?.warning?.('Conversation Mode needs an active character chat.', 'Conversation');
                }
            } else {
                // No character picked yet: let the module choose a default or show its empty screen.
                activated = Boolean(conversationModule.openConversationWorkspaceFromWelcome?.());
            }
        } else if (targetMode === 'meower') {
            const lifecycle = getNeconyanModeLifecycle('meower');
            if (typeof lifecycle?.open === 'function' && isNeconyanModeContextCurrent(expectedContext)) {
                activated = (await lifecycle.open()) !== false && isNeconyanModeContextCurrent(expectedContext);
            }
            if (!activated) {
                globalThis.toastr?.warning?.('Meower could not be opened. Check its extension settings and try again.', 'Meower');
            }
        } else if (targetMode === 'story') {
            const lifecycle = getNeconyanModeLifecycle('story');
            // open() shows a story chat as the manuscript and any other chat with the start panel.
            const openStory = typeof lifecycle?.open === 'function'
                ? () => lifecycle.open()
                : typeof lifecycle?.setEnabled === 'function' ? () => lifecycle.setEnabled(true) : null;
            if (openStory && isNeconyanModeContextCurrent(expectedContext)) {
                activated = (await openStory()) !== false && isNeconyanModeContextCurrent(expectedContext);
            }
            if (!activated) {
                globalThis.toastr?.warning?.('Meownuscript could not be opened. Check its extension settings and try again.', 'Meownuscript');
            }
        } else if (targetMode === 'boxes-and-kitties' || targetMode === 'kamige-maker') {
            try {
                activated = (await getNeconyanModeLifecycle(targetMode).open(options)) !== false;
            } catch (error) {
                console.error(`Could not open ${definition.label}.`, error);
            }
            if (!activated) {
                globalThis.toastr?.warning?.(targetMode === 'kamige-maker'
                    ? 'Kamige™ Maker could not be opened. Check your connection and try again.'
                    : 'Boxes & Kitties could not be opened. Check your connection and try again.', definition.label);
            }
        }

        if (activated) {
            globalThis.NeconyanWelcome?.concealHome?.();
            globalThis.document?.body?.classList.remove('neconyan-home-visible');
            queueNeconyanModeSync();
        }
        return activated;
    })();

    neconyanModeTask = task;
    try {
        return await task;
    } finally {
        if (neconyanModeTask === task) {
            neconyanModeTask = null;
        }
        queueNeconyanModeSync();
    }
}

function createNeconyanModeButton(mode, mobile = false) {
    const definition = getNeconyanModeDefinition(mode);
    const button = createElement('button', {
        className: mobile ? 'sb-nav-item neconyan-mode-button' : 'neconyan-mode-button',
        attrs: {
            type: 'button',
            'data-neconyan-chat-mode': definition.id,
            'aria-pressed': String(getActualNeconyanMode() === definition.id),
            'aria-label': definition.label,
            title: t`Use ${translate(definition.label)}`,
        },
    });
    button.append(
        createElement('i', { className: `fa-solid ${definition.icon}`, attrs: { 'aria-hidden': 'true' } }),
        createElement('span', { text: definition.label }),
    );
    button.addEventListener('click', () => {
        void activateNeconyanMode(definition.id);
    });
    return button;
}

function bindNeconyanModeStateEvents() {
    if (neconyanModeObserver) {
        return;
    }

    for (const eventName of ['sb:conversation-workspace-state-changed', 'neconyan:hopper-state-changed', 'neconyan:story-state-changed', 'sb:close-conversation-workspace', 'neconyan:open-story']) {
        window.addEventListener(eventName, queueNeconyanModeSync);
    }
    window.addEventListener('sb:activate-neconyan-mode', event => {
        const requestedMode = event instanceof CustomEvent ? event.detail?.mode : '';
        void activateNeconyanMode(requestedMode);
    });
    window.addEventListener('neconyan:hopper-state-changed', event => {
        if (event?.detail?.open === true && (isShellTabOpen('right', 'included-tool') || isShellTabOpen('right', 'extensions'))) {
            closeShell('right');
        }
    });
    window.addEventListener('neconyan:home-hidden', queueReopenedChatBottomScroll);

    if (document.body instanceof HTMLElement && typeof MutationObserver !== 'undefined') {
        neconyanModeObserver = new MutationObserver(records => {
            if (hasChangedAttributeValue(records)) {
                queueNeconyanModeSync();
            }
        });
        const modeObserverOptions = {
            attributes: true,
            attributeFilter: ['class', 'data-generating', 'data-sbtw-mode', 'data-sb-conversation-mode', 'data-menu-type'],
            attributeOldValue: true,
        };
        for (const target of [
            document.body,
            document.getElementById('sheld'),
            document.getElementById('right-nav-panel'),
            document.getElementById('send_form'),
        ]) {
            if (target instanceof HTMLElement) {
                neconyanModeObserver.observe(target, modeObserverOptions);
            }
        }
    } else {
        neconyanModeObserver = {};
    }
    syncNeconyanModeControls();
}

const NN_CHARACTER_TAB_COPY = Object.freeze({
    characters: {
        title: 'Characters',
        subtitle: 'Choose a character and start a little chat.',
        description: 'Move between characters, groups, personas, lore, and imports without leaving the writing workspace.',
    },
    groups: {
        title: 'Groups',
        subtitle: 'View or create group chats here for your roleplays and chats!',
        description: 'Sort group chats, check members, and return to character cards without losing your place.',
    },
    conversation: {
        title: 'Conversation Mode',
        subtitle: NN_SHELL_SUBTITLE_PLACEHOLDER,
        description: 'Tune schedules, cooldowns, format prompts, and DM helpers without opening a group chat.',
    },
    editor: {
        title: 'Editor',
        subtitle: 'Edit character cards and group chats here.',
        description: 'Keep identity, definitions, greetings, and metadata in separate sections.',
    },
    'world-info': {
        title: 'Lorebooks',
        get subtitle() { return getWorldInfoSubtitleHtml(); },
        subtitleIsHtml: true,
        description: 'Create, edit, import, and activate lorebook entries without leaving Characters.',
    },
    persona: {
        title: 'Persona',
        subtitle: 'Edit your own persona here for roleplay and chats!',
        description: 'Edit persona details, locks, and defaults in the same flow as your character work.',
    },
    creator: {
        title: 'Catelier',
        subtitle: 'Build a character, try their voice, and shape their world.',
        description: 'Recover drafts, develop character cards, and review lorebook changes before saving.',
    },
    import: {
        title: 'Import',
        subtitle: 'Directly import character cards here from various sources.',
        description: 'PNG, JSON, YAML, CHARX, BYAF, and supported URL imports stay one tab away.',
    },
});

const NN_CHARACTER_EDITOR_SUB_TABS = Object.freeze([
    'char-info',
    'definitions',
    'greetings',
    'metadata',
]);
const NN_CHARACTER_EDITOR_DEFAULT_SUB_TAB = 'char-info';
const NN_CHARACTER_EDITOR_SPOILER_FREE_VISIBLE_TABS = Object.freeze(['char-info', 'metadata']);

const NN_CHARACTER_PANEL_TABS = Object.freeze([
    { id: 'characters', label: 'Characters', icon: 'fa-address-book' },
    { id: 'groups', label: 'Groups', icon: 'fa-users' },
    { id: 'editor', label: 'Editor', icon: 'fa-pen-to-square' },
    { id: 'world-info', label: 'Lorebooks', icon: 'fa-book-atlas' },
    { id: 'persona', label: 'Persona', icon: 'fa-face-smile' },
    { id: 'creator', label: 'Catelier', icon: 'fa-pen-nib' },
    { id: 'import', label: 'Import', icon: 'fa-file-import' },
]);
const NN_CHARACTER_PANEL_DEFAULT_TAB = 'characters';

const NN_PERSONA_HELP_LINK_HTML = '<a class="notes-link sb-character-title-help" href="https://platberlitz.github.io/neconyan-docs/workspace/characters/#set-up-your-persona" target="_blank" rel="noopener noreferrer"><span class="fa-solid fa-circle-question note-link-span"></span></a>';

const NN_SHELLS = Object.freeze({
    left: {
        rootPanelId: 'left-nav-panel',
        hostDrawerId: 'ai-config-button',
        hostToggleSelector: '#ai-config-button > .drawer-toggle',
        hostIconSelector: '#leftNavDrawerIcon',
        proxyButtonId: 'sb-left-shell-toggle',
        proxyIcon: 'fa-bars',
        proxyLabel: 'Connections',
        title: 'Connections',
        subtitle: '', // Removed redundant workspace subtext (PR #145 expansion)
        searchPlaceholder: 'Find presets, connections, samplers, lore, or tools...',
        storageKey: NN_STORAGE_KEYS.leftTab,
        defaultTabId: 'api',
        baseTab: {
            id: 'presets',
            label: 'Presets',
            icon: 'fa-sliders',
            description: 'Save or load the settings used to write replies.',
        },
        embeddedTabs: [
            {
                id: 'api',
                drawerId: 'sys-settings-button',
                label: 'Connections',
                icon: 'fa-plug',
                description: 'Connect a model provider and choose the backend used for replies.',
            },
            {
                id: 'advanced-formatting',
                drawerId: 'advanced-formatting-button',
                label: 'Formatting',
                icon: 'fa-text-height',
                description: 'Change Text Completion templates and system prompts here!',
            },
        ],
        customTabs: [
            {
                id: 'sampling',
                label: 'Sampling',
                icon: 'fa-wave-square',
                description: NN_SAMPLING_SUBTITLE_HTML,
                descriptionIsHtml: true,
                searchPlaceholder: 'Search temperature, top p, repetition penalty, or backend samplers',
                searchExamples: ['temperature', 'top p', 'repetition penalty'],
            },
            {
                id: 'agents',
                label: 'Agents',
                icon: 'fa-cat',
                description: 'Agents run their own prompt before or after each reply, or keep companion notes beside the chat. Switch them on, change them or make your own here.',
            },
            {
                id: 'mewmory',
                label: 'Mewmory',
                icon: 'fa-brain',
                description: 'RAG and LLM-empowered native memory system for Neconyan~',
            },
        ],
    },
    right: {
        rootPanelId: 'user-settings-block',
        hostDrawerId: 'user-settings-button',
        hostToggleSelector: '#user-settings-button > .drawer-toggle',
        hostIconSelector: '#user-settings-button > .drawer-toggle .drawer-icon',
        proxyButtonId: 'sb-right-shell-toggle',
        proxyIcon: 'fa-gear',
        proxyLabel: 'Settings',
        title: 'Settings',
        subtitle: 'Personalise your settings, add/remove extensions, modify server settings, or check logs here.',
        searchPlaceholder: 'Search themes, top bar, backgrounds, or extensions',
        searchExamples: ['theme', 'top bar', 'Appearance', 'notify extension updates'],
        storageKey: NN_STORAGE_KEYS.rightTab,
        defaultTabId: 'settings',
        baseTab: {
            id: 'settings',
            label: 'Settings',
            icon: 'fa-screwdriver-wrench',
            description: 'Modify and customise Neconyan\'s general appearance and configuration here.',
            searchPlaceholder: 'Search Appearance, top bar, chat style, blur, or update notices',
            searchExamples: ['theme', 'top bar', 'Appearance', 'notify extension updates'],
        },
        embeddedTabs: [
            {
                id: 'extensions',
                drawerId: 'extensions-settings-button',
                label: 'Extensions',
                icon: 'fa-cubes',
                description: 'Find an extension, then adjust its settings.',
                searchPlaceholder: 'Search themes, Quick Reply, Dialogue Colors, or Image Gen',
                searchExamples: ['themes', 'Quick Reply', 'Dialogue Colors', 'Image Gen'],
            },
            {
                id: 'background',
                drawerId: 'backgrounds-button',
                label: 'Background',
                icon: 'fa-panorama',
                description: 'Change the appearance of the background surrounding your chats here!',
                searchPlaceholder: 'Search background names, blur, fit, or vibe words',
                searchExamples: ['cozy', 'landscape', 'blur', 'fit'],
            },
        ],
        customTabs: [
            {
                id: 'server',
                label: 'Server',
                icon: 'fa-server',
                description: 'See runtime status, updates, and server controls.',
                searchPlaceholder: 'Search update, restart, config.yaml, or branch',
                searchExamples: ['update', 'restart', 'config.yaml', 'branch'],
            },
            {
                id: 'console-logs',
                label: 'Console Logs',
                icon: 'fa-terminal',
                description: 'View Neconyan logs for easy troubleshooting here.',
                searchPlaceholder: 'Search error, warning, npm, bun, or extension logs',
                searchExamples: ['error', 'warning', 'npm', 'bun'],
            },
            {
                id: 'included-tool',
                label: 'Included Tool',
                icon: 'fa-puzzle-piece',
                description: 'Open one included tool in its own workspace.',
            },
        ],
    },
});

function renderShellSubtitle(target, subtitle, { isHtml = false } = {}) {
    if (!(target instanceof HTMLElement)) {
        return;
    }

    target.textContent = '';
    if (isHtml) {
        target.insertAdjacentHTML('beforeend', subtitle || '');
        // Subtitles render single-line with text-overflow: ellipsis; expose the
        // full text as a tooltip so truncated copy stays readable.
        target.title = target.textContent.trim();
        return;
    }

    target.textContent = subtitle || '';
    target.title = (subtitle || '').trim();
}

const NN_DRAWER_ROUTES = Object.freeze({
    'user-settings-button': { shell: 'right', tab: 'settings' },
    'sys-settings-button': { shell: 'left', tab: 'api' },
    'advanced-formatting-button': { shell: 'left', tab: 'advanced-formatting' },
    'WI-SP-button': { shell: 'characters', tab: 'world-info' },
    'extensions-settings-button': { shell: 'right', tab: 'extensions' },
    'persona-management-button': { shell: 'characters', tab: 'persona' },
    'backgrounds-button': { shell: 'right', tab: 'background' },
});

const NN_SEARCH_TARGET_SELECTOR = [
    'label',
    '.checkbox_label',
    '.menu_button',
    '.inline-drawer-toggle',
    '.standoutHeader',
    '.range-block-title',
    '.range-block-header',
    '.extension_name',
    'h3',
    'h4',
    'h5',
    'strong',
    '.bg-header-row-1',
    '.bg-header-row-2',
    '.ch_name',
    'select[title]',
].join(', ');

// The global search skips these rows: they wrap several unrelated controls, so their text
// reads as one long jumble. The controls inside are indexed on their own.
const NN_SEARCH_JUMBLED_ROW_SELECTOR = '.bg-header-row-1, .bg-header-row-2';
// Sliders such as Temperature are named only by their aria-label.
const NN_SEARCH_READABLE_TARGET_SELECTOR = `${NN_SEARCH_TARGET_SELECTOR}, input[type="range"][aria-label]`;
// Blocks shown only for one provider or backend. When hidden, their fields cannot be reached.
const NN_SEARCH_SOURCE_GATED_SELECTOR = '[data-source], [data-tg-type], [data-tg-samplers], [id$="_api"]';
// Elements that head a section, so a result for them is a result for the whole section.
const NN_SEARCH_SECTION_HEADING_SELECTOR = '.inline-drawer-toggle, .standoutHeader, .extension_name, h3, h4, h5, summary';

const NN_ADVANCED_SEARCH_ROUTES = new Set([
    'left:sampling',
    'left:advanced-formatting',
    'left:agents',
    'right:server',
    'right:console-logs',
    'characters:editor',
    'characters:world-info',
    'characters:import',
]);

const NN_UNIVERSAL_SEARCH_PLACEHOLDER = 'Search everything...';
const NN_UNIVERSAL_SEARCH_IDLE_TITLE = 'Search everything';
const NN_UNIVERSAL_SEARCH_IDLE_HINT = 'Find pages, tools, settings, characters, personas, chat messages, notebook notes and lorebook entries. Small typos are fine.';
const NN_UNIVERSAL_SEARCH_EMPTY_HINT = 'Try a name, a few words from the content, or a shorter query.';
const NN_UNIVERSAL_SEARCH_RESULT_LIMIT = 12;
const NN_UNIVERSAL_SEARCH_PAGE_LIMIT = 3;

// Areas the server names when saved content could not be searched (src/account-search.js). Listed for the catalogue.
uiText('Ambiguous group chats');
uiText('Some chat messages');
uiText('Some Meownuscript stories');
uiText('Some notebook files');
uiText('Personas and Conversation');

// Every page in the workspace rail, so searching a page name opens that page instead of listing
// the buttons inside it. Keywords are the other words people use for the same page.
const NN_SEARCH_PAGES = Object.freeze([
    { route: 'home', label: 'Home', description: 'Recent chats, characters and quick starts.', keywords: ['start', 'dashboard', 'welcome'] },
    { route: 'notes', label: 'Notebooks', description: 'Your notes, folders, properties and linked pages.', keywords: ['notes', 'notebook', 'markdown', 'writing', 'knowledge base'] },
    { route: 'scratchpad', label: 'Scratchpad', description: 'Ask Miso, Taro or Nori about Neconyan or any everyday question, with or without a chat.', keywords: ['scratch pad', 'drafts', 'sessions', 'writing', 'ask', 'question', 'questions', 'help', 'how do i', 'how to', 'assistant', 'assistants', 'general', 'everyday', 'miso', 'taro', 'nori'] },
    { route: 'new-chat', label: 'New chat', description: 'Start a fresh chat.', keywords: ['temporary chat', 'start chat'] },
    { route: 'characters', label: 'Characters', description: 'Browse, create and import characters.', keywords: ['bots', 'character cards', 'groups'], covers: ['characters::characters::characters'] },
    { route: 'model', label: 'Connections', description: 'Choose the service, API key and model that write the replies.', keywords: ['api', 'api key', 'provider', 'model', 'backend', 'connect', 'proxy', 'endpoint', 'connection profiles'] },
    { route: 'agents', label: 'Agents', description: 'Helpers that run alongside your chats.', keywords: ['in-chat agents', 'companion agents'] },
    { route: 'mewmory', label: 'Mewmory', description: 'Long-term memory for Roleplay chats.', keywords: ['memory', 'memories', 'remember', 'recall', 'pawspective', 'summary'] },
    { route: 'lorebooks', label: 'Lorebooks', description: 'World info entries the model reads when they come up.', keywords: ['world info', 'lore', 'worldbook'], covers: ['characters::characters::world-info'] },
    { route: 'extensions', label: 'Extensions', description: 'Turn tools on and off, and install new ones.', keywords: ['plugins', 'add-ons', 'install extension', 'manage extensions'] },
    { route: 'presets', label: 'Presets', description: 'Saved bundles of prompts and reply settings.', keywords: ['prompt manager', 'chat completion preset'] },
    { route: 'sampling', label: 'Sampling', description: 'How the model picks its words: temperature, penalties and more.', keywords: ['temperature', 'top p', 'top k', 'penalty', 'samplers', 'seed', 'logit bias'] },
    { route: 'formatting', label: 'Formatting', description: 'Templates and system prompts sent to the model.', keywords: ['advanced formatting', 'context template', 'instruct', 'system prompt', 'tokenizer'] },
    { route: 'regex', label: 'Regexes', description: 'Find-and-replace rules for messages and prompts.', keywords: ['regex', 'find and replace', 'scripts'] },
    { route: 'expressions', label: 'Character Expressions', description: 'Character pictures that change with the mood of each reply.', keywords: ['sprites', 'emotions', 'classifier'] },
    { route: 'persona', label: 'Persona', description: 'The character you play.', keywords: ['personas', 'user name', 'my character', 'avatar'], covers: ['characters::characters::persona'] },
    { route: 'pathfinder', label: 'Pawthfinder', description: 'Lets the model choose which lorebook entries matter for each reply.', keywords: ['pathfinder', 'lorebook search'] },
    { route: 'dialogue-colors', label: 'Dialogue Colors', description: 'Give every speaker their own colour.', keywords: ['dialogue colours', 'colours', 'colors', 'speaker colours', 'character colors'] },
    { route: 'quick-image-gen', label: 'Quick Image Gen', description: 'Make pictures of characters and scenes.', keywords: ['image generation', 'images', 'pictures', 'art'] },
    { route: 'image-sandbox', label: 'Image Sandbox', description: 'Try out prompts and settings without touching a chat.', keywords: ['image playground', 'sandbox', 'draw', 'variations', 'image queue'] },
    { route: 'gallery', label: 'Gallery', description: 'Browse your saved Quick Image Gen pictures.', keywords: ['saved images', 'generated images', 'pictures', 'quick image gen gallery'] },
    { route: 'background', label: 'Background', description: 'The picture or video behind your chats.', keywords: ['backgrounds', 'wallpaper', 'animated background', 'video'] },
    { route: 'settings', label: 'Settings', description: 'Appearance, chat behaviour and interface options.', keywords: ['preferences', 'options', 'theme', 'shell style', 'appearance'] },
    { route: 'server', label: 'Server', description: 'Status, updates, restarts and config.yaml.', keywords: ['update', 'restart', 'config', 'version', 'branch'] },
    { route: 'console-logs', label: 'Console Logs', description: 'Live server logs for troubleshooting.', keywords: ['logs', 'debug', 'errors', 'console'] },
    { route: 'report-issue', label: 'Report an Issue', description: 'Opens the Neconyan GitHub issues page in a new tab.', keywords: ['bug', 'issue', 'github', 'feedback'] },
].map(page => Object.freeze(page)));
const NN_MOBILE_QUICK_ACTION_LIMIT = nnMobileShellLifecycle.railModel.limits.quickActionLimit;
const NN_QUICK_ACTION_SEARCH_DELAY_MS = 150;
const NN_MOBILE_QUICK_ACTION_ICON_FALLBACK = nnMobileShellLifecycle.railModel.limits.iconFallback;
let nnIsSyncingRailActions = false;
const NN_MOBILE_NAV_CLOSED_ICON = 'fa-compass';
const NN_NECONYAN_MOBILE_NAV_CLOSED_ICON = 'fa-bars';
const NN_MOBILE_VIEWPORT_RESET_FOLLOWUP_MS = 350;

const NN_MOBILE_DEFAULT_QUICK_ACTIONS = Object.freeze([
    { type: 'tab', shellKey: 'left', tabId: 'presets', icon: 'fa-sliders', label: 'Presets' },
    { type: 'tab', shellKey: 'left', tabId: 'api', icon: 'fa-plug', label: 'Connections' },
    { type: 'tab', shellKey: 'left', tabId: 'sampling', icon: 'fa-wave-square', label: 'Sampling' },
    { type: 'tab', shellKey: 'left', tabId: 'advanced-formatting', icon: 'fa-text-height', label: 'Formatting' },
    { type: 'tab', shellKey: 'characters', tabId: 'world-info', icon: 'fa-book-atlas', label: 'Lorebooks' },
    { type: 'tab', shellKey: 'left', tabId: 'agents', icon: 'fa-cat', label: 'Agents' },
]);
const NN_DESKTOP_DEFAULT_QUICK_ACTIONS = Object.freeze([
    { type: 'tab', shellKey: 'characters', tabId: 'world-info', icon: 'fa-book-atlas', label: 'Lorebooks' },
]);
const NN_MOBILE_NAV_PAGE_TARGET_DEFAULT = 'left:api';
const NN_MOBILE_NAV_PAGE_TARGETS = Object.freeze([
    { value: 'left:presets', shellKey: 'left', tabId: 'presets', label: 'Presets', icon: 'fa-sliders' },
    { value: 'left:api', shellKey: 'left', tabId: 'api', label: 'Connections', icon: 'fa-plug' },
    { value: 'left:sampling', shellKey: 'left', tabId: 'sampling', label: 'Sampling', icon: 'fa-wave-square' },
    { value: 'left:advanced-formatting', shellKey: 'left', tabId: 'advanced-formatting', label: 'Formatting', icon: 'fa-text-height' },
    { value: 'characters:world-info', shellKey: 'characters', tabId: 'world-info', label: 'Lorebooks', icon: 'fa-book-atlas' },
    { value: 'left:agents', shellKey: 'left', tabId: 'agents', label: 'Agents', icon: 'fa-cat' },
    { value: 'right:settings', shellKey: 'right', tabId: 'settings', label: 'Settings', icon: 'fa-screwdriver-wrench' },
    { value: 'right:extensions', shellKey: 'right', tabId: 'extensions', label: 'Extensions', icon: 'fa-cubes' },
    { value: 'right:background', shellKey: 'right', tabId: 'background', label: 'Background', icon: 'fa-panorama' },
    { value: 'right:server', shellKey: 'right', tabId: 'server', label: 'Server', icon: 'fa-server' },
    { value: 'right:console-logs', shellKey: 'right', tabId: 'console-logs', label: 'Console Logs', icon: 'fa-terminal' },
]);

// Neconyan: the optional icons-only top bar does not pool every page into one strip. It expands
// each section in place into that section's own pages, so the bar keeps the skeleton PRODUCT.md
// prescribes and each cluster stays readable as its own zone. Labels and icons resolve from
// NN_SHELLS / NN_CHARACTER_PANEL_TABS at build time so a cluster cannot drift when a page is
// renamed. Kept separate from NN_SHORTCUT_TARGETS and NN_MOBILE_NAV_PAGE_TARGETS because those two
// are persisted in user settings and carry pseudo-entries these lists must not inherit.
const NN_TOPBAR_CLUSTERS = Object.freeze([
    {
        key: 'workspace',
        leadId: 'sb-left-shell-toggle',
        railId: 'sb-topbar-cluster-workspace',
        pages: Object.freeze([
            { value: 'left:presets', shellKey: 'left', tabId: 'presets' },
            { value: 'left:api', shellKey: 'left', tabId: 'api' },
            { value: 'left:sampling', shellKey: 'left', tabId: 'sampling' },
            { value: 'left:advanced-formatting', shellKey: 'left', tabId: 'advanced-formatting' },
            { value: 'left:agents', shellKey: 'left', tabId: 'agents' },
        ]),
    },
    {
        key: 'customize',
        leadId: 'sb-right-shell-toggle',
        railId: 'sb-topbar-cluster-customize',
        pages: Object.freeze([
            { value: 'right:settings', shellKey: 'right', tabId: 'settings' },
            { value: 'right:extensions', shellKey: 'right', tabId: 'extensions' },
            { value: 'right:background', shellKey: 'right', tabId: 'background' },
            { value: 'right:server', shellKey: 'right', tabId: 'server' },
            { value: 'right:console-logs', shellKey: 'right', tabId: 'console-logs' },
        ]),
    },
    {
        key: 'characters',
        leadId: 'sb-character-toggle',
        railId: 'sb-topbar-cluster-characters',
        pages: Object.freeze([
            { value: 'characters:groups', shellKey: 'characters', tabId: 'groups' },
            { value: 'characters:editor', shellKey: 'characters', tabId: 'editor' },
            { value: 'characters:world-info', shellKey: 'characters', tabId: 'world-info' },
            { value: 'characters:persona', shellKey: 'characters', tabId: 'persona' },
            { value: 'characters:import', shellKey: 'characters', tabId: 'import' },
        ]),
    },
]);
const NN_TOPBAR_PAGE_TARGETS = Object.freeze(NN_TOPBAR_CLUSTERS.flatMap(cluster => cluster.pages));

// Neconyan: Home and Characters remain as Layer 2 anchors. Workspace and Customize are redundant
// once all of their pages are shown, so CSS hides those two only while icons-only mode is active.
const NN_TOPBAR_ANCHOR_IDS = Object.freeze([
    'sb-home-toggle',
    'sb-character-toggle',
]);
const NN_TOPBAR_BRAND_MIN_WIDTH = 60;

// The per-device key wins; the legacy single key seeds both sides of the split so a bar
// configured before it keeps its look everywhere until a device is set on its own.
function readTopbarIconsOnlySetting(storageKey) {
    return normalizeStoredBoolean(
        safeGetItem(storageKey),
        normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.topbarIconsOnly), false),
    );
}

const nnState = {
    initialized: false,
    initRetryTimer: 0,
    initRetryCount: 0,
    initObserver: null,
    landingPageObserver: null,
    landingPageSyncFrame: 0,
    inlineDrawerAutoClose: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.settingsDrawerAutoClose), false),
    theme: normalizeTheme(safeGetItem(NN_STORAGE_KEYS.theme)),
    // Read before this start-up can write the sb-theme mirror: its presence means this device ran Neconyan before.
    hadDeviceTheme: safeGetItem(NN_STORAGE_KEYS.theme) !== null,
    kittyless: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.kittyless), false),
    kittylessOverride: null,
    tourButtonsHidden: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.tourButtonsHidden), false),
    frontendIcon: normalizeFrontendIcon(safeGetItem(NN_STORAGE_KEYS.frontendIcon)),
    panelLook: null,
    paperTextureEnabled: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.paperTextureEnabled), false),
    paperTextureOpacity: normalizePaperTextureOpacity(safeGetItem(NN_STORAGE_KEYS.paperTextureOpacity)),
    compactMode: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.compactMode), false),
    topbarIconsOnly: {
        desktop: readTopbarIconsOnlySetting(NN_STORAGE_KEYS.desktopTopbarIconsOnly),
        mobile: readTopbarIconsOnlySetting(NN_STORAGE_KEYS.mobileTopbarIconsOnly),
    },
    topbarPages: {
        syncFrame: 0,
        editCardFrame: 0,
        fitFrame: 0,
        brandWidth: 0,
    },
    topbarExtensions: {
        syncFrame: 0,
        adopting: false,
        observer: null,
    },
    bottomBarScale: normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.bottomBarScale)),
    desktopButtonScale: normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.desktopButtonScale)),
    mobileButtonScale: normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.mobileButtonScale)),
    topbarScale: {
        desktop: normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.topbarScaleDesktop)),
        mobile: normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.topbarScaleMobile)),
    },
    topbarLabel: {
        desktopParts: safeGetItem(NN_STORAGE_KEYS.topbarLabelDesktopParts) === null
            ? ['char']
            : normalizeTopbarLabelParts(safeGetItem(NN_STORAGE_KEYS.topbarLabelDesktopParts), []),
        mobileParts: readTopbarLabelMobileParts(safeGetItem(NN_STORAGE_KEYS.topbarLabelMobilePart)),
        customText: normalizeTopbarCustomText(safeGetItem(NN_STORAGE_KEYS.topbarLabelCustomText)),
        marquee: readTopbarLabelMarquee(),
        marqueeObserver: null,
        clickCycle: {
            desktop: readTopbarLabelClickCycle('desktop'),
            mobile: readTopbarLabelClickCycle('mobile'),
        },
        contextTokens: null,
        refreshTimer: 0,
        refreshInFlight: false,
        refreshPending: false,
        refreshToken: 0,
        bindingRetryTimer: 0,
        renderFrame: 0,
        boundEventSource: null,
        windowBindingsAttached: false,
    },
    shells: {},
    universalSearch: {
        row: null,
        root: null,
        input: null,
        results: null,
        expanded: false,
        dismissBound: false,
        activeIndex: -1,
    },
    shellSizing: {
        overrides: {
            left: normalizeShellSize(safeGetItem(NN_STORAGE_KEYS.leftShellSize)),
            right: normalizeShellSize(safeGetItem(NN_STORAGE_KEYS.rightShellSize)),
        },
        snapToChatWidth: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.desktopShellSnapToChatWidth), true),
        activeResize: null,
    },
    characterDrawer: {
        rightLocked: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.characterDrawerRightLocked), false),
        stateObserver: null,
        observedOpen: null,
        lastTab: 'characters',
        navigationEpoch: 0,
        displacedWhilePinned: false,
        displacedCreator: false,
        openFrame: 0,
        restoreFrame: 0,
    },
    mobileModal: {
        syncFrame: 0,
    },
    mobileNav: {
        lastOpenedAt: 0,
        quickActionContainer: null,
        quickActionSection: null,
        quickActionDivider: null,
        layout: normalizeMobileNavLayout(safeGetItem(NN_STORAGE_KEYS.mobileNavLayout)),
        iconOnly: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.mobileNavIconOnly), false),
        showCustomize: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.mobileNavShowCustomize), true),
        showQuickActions: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.mobileNavShowQuickActions), false),
        replaceQuickActions: false,
        replacementTarget: NN_MOBILE_NAV_PAGE_TARGET_DEFAULT,
    },
    desktopNav: {
        layout: normalizeMobileNavLayout(safeGetItem(NN_STORAGE_KEYS.desktopNavLayout)),
        iconOnly: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.desktopNavIconOnly), false),
        showCustomize: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.desktopNavShowCustomize), true),
        showQuickActions: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.desktopNavShowQuickActions), false),
        replaceQuickActions: false,
        replacementTarget: NN_MOBILE_NAV_PAGE_TARGET_DEFAULT,
    },
    desktopQuickActions: [],
    mobileQuickActions: [],
    chatbar: {
        desktop: null,
        sidebar: null,
        mobileTools: null,
        visible: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.chatbarVisible), true),
        searchQuery: '',
        searchTimer: 0,
        searchApplyToken: 0,
        refreshTimer: 0,
        refreshToken: 0,
        connectionRefreshTimer: 0,
        connectionRefreshToken: 0,
        renderedListing: null,
        renderedFiles: null,
        pendingSearchScroll: false,
        isApplyingSearch: false,
        chatObserver: null,
        sourceObserver: null,
        sourceSelectObserver: null,
        sourceObservedElement: null,
        sourceChangeHandler: null,
        connectionStripOpen: false,
        sidebarOpen: false,
        mobileToolsOpen: false,
        bindingRetryTimer: 0,
        boundEventSource: null,
        windowBindingsAttached: false,
        topbarOffset: normalizeTopbarOffset(safeGetItem(NN_STORAGE_KEYS.topbarOffset)),
        renderedTopbarOffset: { x: 0, y: 0 },
        dragging: null,
        dragListenersBound: false,
        chatbarToggleButton: null,
        dragHandleButton: null,
    },
    chatAvatars: {
        observer: null,
        debounceTimer: 0,
        pendingMessages: null,
        retryTimer: 0,
        sourceCache: new WeakMap(),
    },
    bottomChatBar: {
        chatSelect: null,
        chatPickerButton: null,
        chatList: null,
        chatListRequest: 0,
        chatPicker: null,
        personaBubble: null,
        personaAvatarRevisions: new Map(),
        reasoningButton: null,
        navCluster: null,
        scratchpadButton: null,
        purrksButton: null,
        newChatButton: null,
        renameButton: null,
        deleteButton: null,
        searchField: null,
        searchInput: null,
        searchStatus: null,
        searchToggleButton: null,
        collapseToggleButton: null,
        secondaryRow: null,
        scrollTopButton: null,
        scrollBottomButton: null,
        managerButton: null,
        massDeleteButton: null,
        autoNameButton: null,
        secondaryOpen: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.bottomChatSecondaryOpen), true),
        visible: normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.bottomChatBarVisible), true),
        searchOpen: false,
        bindingRetryTimer: 0,
        boundEventSource: null,
        windowBindingsAttached: false,
        outsideClickBound: false,
    },
    serverAdmin: {
        refs: null,
        originalConfig: '',
        autoStashOverride: undefined,
        lastModifiedMs: 0,
        thumbnailLastModifiedMs: 0,
        thumbnailSettingsLoaded: false,
        memoryLastModifiedMs: 0,
        memorySettingsLoaded: false,
        memoryState: null,
        lastStatusData: null,
        busy: false,
        restarting: false,
        configLoaded: false,
    },
    consoleLogs: {
        refs: null,
        entries: [],
        latestId: 0,
        captureStartedAt: 0,
        totalBuffered: 0,
        refreshTimer: 0,
        busy: false,
        paused: false,
        lastUpdatedAt: 0,
        lastError: '',
        configBusy: false,
        configLoaded: false,
        configPath: '',
        configLastModifiedMs: 0,
        verboseLoggingEnabled: false,
    },
    importer: {
        refs: null,
        busy: false,
        report: null,
    },
};

function normalizeTheme(themeId) {
    return NN_THEMES.some(theme => theme.id === themeId) ? themeId : 'calico';
}

function normalizeFrontendIcon(iconId) {
    const normalizedIconId = normalizeText(iconId);
    return NN_FRONTEND_ICONS.some(icon => icon.id === normalizedIconId) ? normalizedIconId : NN_FRONTEND_ICON_DEFAULT;
}

function getFrontendIconConfig(iconId = nnState.frontendIcon) {
    const normalizedIconId = normalizeFrontendIcon(iconId);
    return NN_FRONTEND_ICONS.find(icon => icon.id === normalizedIconId) || NN_FRONTEND_ICONS[0];
}

function getFrontendIconSrc(iconId = nnState.frontendIcon, { absolute = true } = {}) {
    const src = getAssistantIconSrc(getFrontendIconConfig(iconId).id);
    return absolute ? `/${src}` : src;
}

function normalizeTopbarLabelPart(value, fallback = '') {
    const fallbackValue = NN_TOPBAR_LABEL_PART_IDS.has(fallback) ? fallback : '';
    const normalizedValue = normalizeText(value);
    return NN_TOPBAR_LABEL_PART_IDS.has(normalizedValue) ? normalizedValue : fallbackValue;
}

function normalizeTopbarLabelParts(value, fallback = []) {
    let source = value;

    if (typeof source === 'string') {
        const trimmedValue = source.trim();
        if (!trimmedValue) {
            source = [];
        } else {
            try {
                source = JSON.parse(trimmedValue);
            } catch {
                source = trimmedValue.split(',');
            }
        }
    }

    const rawParts = Array.isArray(source) ? source : [source];
    const normalizedParts = NN_TOPBAR_LABEL_PART_ORDER.filter(
        partId => rawParts.some(candidate => normalizeTopbarLabelPart(candidate) === partId),
    );
    const fallbackParts = Array.isArray(fallback)
        ? NN_TOPBAR_LABEL_PART_ORDER.filter(partId => fallback.includes(partId))
        : [];

    return normalizedParts.length ? normalizedParts : fallbackParts;
}

function normalizeTopbarCustomText(value) {
    const normalizedValue = String(value ?? '').replace(/\s+/g, ' ').trim();
    return normalizedValue.slice(0, NN_TOPBAR_LABEL_CUSTOM_TEXT_MAX_LENGTH).trim();
}

function normalizeStoredBoolean(value, fallback = false) {
    if (value === null || value === undefined) {
        return fallback;
    }

    if (typeof value === 'boolean') {
        return value;
    }

    const normalizedValue = String(value).trim().toLowerCase();

    if (['true', '1', 'yes', 'on'].includes(normalizedValue)) {
        return true;
    }

    if (['false', '0', 'no', 'off'].includes(normalizedValue)) {
        return false;
    }

    return fallback;
}

function readTopbarLabelClickCycle(mode) {
    const storageKey = mode === 'mobile'
        ? NN_STORAGE_KEYS.topbarLabelClickCycleMobile
        : NN_STORAGE_KEYS.topbarLabelClickCycleDesktop;
    // Keep the old choice as a read-only seed until each layout has its own saved value.
    return normalizeStoredBoolean(
        safeGetItem(storageKey),
        normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.topbarLabelClickCycle), true),
    );
}

function isTopbarLabelClickCycleEnabled() {
    return isMobileViewport() ? nnState.topbarLabel.clickCycle.mobile : nnState.topbarLabel.clickCycle.desktop;
}

function syncNeconyanSectionSelect(nav, attribute, label) {
    if (!(nav instanceof HTMLElement) || !nav.parentElement || !document.body?.classList.contains('neconyan')) return;
    let select = nav.parentElement.querySelector('select[data-neconyan-section="' + attribute + '"]');
    if (!(select instanceof HTMLSelectElement)) {
        select = createElement('select', {
            className: 'text_pole neconyan-mobile-section-select',
            attrs: { 'aria-label': label, 'data-neconyan-section': attribute, 'data-sb-search-index-ignore': 'true' },
        });
        select.addEventListener('change', () => {
            const target = Array.from(nav.querySelectorAll('[' + attribute + ']')).find(button => button.getAttribute(attribute) === select.value);
            target?.click();
        });
        nav.parentElement.insertBefore(select, nav);
    }
    const buttons = Array.from(nav.querySelectorAll('[' + attribute + ']')).filter(button => !button.hidden);
    const entries = buttons.map(button => ({
        value: button.getAttribute(attribute),
        text: (button.querySelector('strong')?.textContent || button.getAttribute('aria-label') || button.textContent).trim(),
        disabled: Boolean(button.disabled) || button.getAttribute('aria-disabled') === 'true',
    }));
    if (select.options.length !== entries.length || Array.from(select.options).some((option, index) => option.value !== entries[index]?.value || option.textContent !== entries[index]?.text || option.disabled !== entries[index]?.disabled)) {
        select.replaceChildren(...entries.map(entry => {
            const option = createElement('option', { text: entry.text, attrs: { value: entry.value } });
            option.disabled = entry.disabled;
            return option;
        }));
    }
    const active = buttons.find(button => button.getAttribute('aria-selected') === 'true')?.getAttribute(attribute);
    if (active && select.value !== active) select.value = active;
    select.disabled = entries.length === 0;
}

function normalizeMobileNavLayout() { return 'vertical'; }

function getNavState(mode) {
    return mode === 'desktop' ? nnState.desktopNav : nnState.mobileNav;
}

function getQuickActionState(mode) {
    return mode === 'desktop' ? nnState.desktopQuickActions : nnState.mobileQuickActions;
}

function getActiveShellRailMode() {
    return isMobileViewport() ? 'mobile' : 'desktop';
}

function getMobileNavCustomizeLocationLabel(mode = 'mobile') {
    return getNavState(mode).layout === 'horizontal'
        ? 'Show Model and Settings buttons in top bar'
        : 'Show Model and Settings shortcuts in each side rail';
}

function normalizeMobileNavReplacementTarget(value) {
    const normalizedValue = String(value ?? '').trim();
    return NN_MOBILE_NAV_PAGE_TARGETS.some(target => target.value === normalizedValue)
        ? normalizedValue
        : NN_MOBILE_NAV_PAGE_TARGET_DEFAULT;
}

function getMobileNavReplacementTargetConfig(target = nnState.mobileNav.replacementTarget) {
    const normalizedTarget = normalizeMobileNavReplacementTarget(target);
    return NN_MOBILE_NAV_PAGE_TARGETS.find(item => item.value === normalizedTarget)
        ?? NN_MOBILE_NAV_PAGE_TARGETS[0];
}

function createNavReplacementQuickAction(target) {
    const config = getMobileNavReplacementTargetConfig(target);
    return normalizeMobileQuickAction({
        type: 'tab',
        shellKey: config.shellKey,
        tabId: config.tabId,
        icon: config.icon,
        label: config.label,
    });
}

function normalizeShellSize(value) {
    let source = value;

    if (typeof source === 'string') {
        const trimmedValue = source.trim();

        if (!trimmedValue) {
            return null;
        }

        try {
            source = JSON.parse(trimmedValue);
        } catch {
            return null;
        }
    }

    const width = Number(source?.width);
    const height = Number(source?.height);

    if (!Number.isFinite(width) || !Number.isFinite(height)) {
        return null;
    }

    return {
        width: Math.max(0, Math.round(width)),
        height: Math.max(0, Math.round(height)),
    };
}

// Panels store helpers. Pure (no DOM, no storage) so tests/panel-look-store.test.js can slice them.
function snapPanelLookValue(value, range) {
    const numericValue = typeof value === 'number' ? value
        : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
    if (!Number.isFinite(numericValue)) {
        return null;
    }
    const snapped = Math.round(numericValue / range.step) * range.step;
    return Math.min(range.max, Math.max(range.min, Number(snapped.toFixed(2))));
}

function normalizePanelLookOutline(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const outline = {};
    if (typeof value.on === 'boolean') outline.on = value.on;
    const width = snapPanelLookValue(value.width, NN_TEXT_OUTLINE);
    if (width !== null) outline.width = width;
    if (NN_TEXT_OUTLINE.colours.includes(value.colour)) outline.colour = value.colour;
    return Object.keys(outline).length ? outline : null;
}

function normalizePanelLookStyle(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const style = {};
    const position = snapPanelLookValue(value.position, NN_PANEL_LOOK.position);
    if (position) style.position = position;
    const blur = snapPanelLookValue(value.blur, NN_PANEL_LOOK.blur);
    if (blur !== null) style.blur = blur;
    for (const surface of NN_PANEL_SURFACES) {
        const entry = value[surface];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const own = {};
        // 'default' holds a surface at the style's own default (written by the migration for side panels).
        const opacity = entry.opacity === 'default' ? 'default' : snapPanelLookValue(entry.opacity, NN_PANEL_LOOK.opacity);
        if (opacity !== null) own.opacity = opacity;
        const ownBlur = snapPanelLookValue(entry.blur, NN_PANEL_LOOK.blur);
        if (ownBlur !== null) own.blur = ownBlur;
        if (Object.keys(own).length) style[surface] = own;
    }
    const outline = normalizePanelLookOutline(value.outline);
    if (outline) style.outline = outline;
    return Object.keys(style).length ? style : null;
}

function normalizePanelLookStore(value, styleIds) {
    let raw = value;
    if (typeof raw === 'string') {
        try {
            raw = JSON.parse(raw);
        } catch {
            raw = null;
        }
    }
    const store = { version: NN_PANEL_LOOK.version, styles: {} };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return store;
    }
    if (raw.version !== undefined && raw.version !== NN_PANEL_LOOK.version) {
        return store;
    }
    const styles = raw.styles && typeof raw.styles === 'object' && !Array.isArray(raw.styles) ? raw.styles : {};
    for (const styleId of styleIds) {
        if (!Object.hasOwn(styles, styleId)) continue;
        const style = normalizePanelLookStyle(styles[styleId]);
        if (style) store.styles[styleId] = style;
    }
    if (NN_PANEL_LOOK.notices.includes(raw.notice)) {
        store.notice = raw.notice;
    }
    return store;
}

// The first store of a device that ran the release with the global Background Visibility slider (0 to 100,
// default 100, an absolute see-through amount). No saved value follows the new defaults; a saved
// value maps to the nearest Panel opacity position for every style and asks the person to choose.
// The old slider never made side panels clear, so they are held at each style's own default.
function migratePanelLookStore(oldValue, hadDeviceTheme, styleIds) {
    const oldNumber = typeof oldValue === 'number' ? oldValue
        : typeof oldValue === 'string' && oldValue.trim() !== '' ? Number(oldValue) : Number.NaN;
    if (!Number.isFinite(oldNumber)) {
        return hadDeviceTheme
            ? { version: NN_PANEL_LOOK.version, styles: {}, notice: 'follow' }
            : { version: NN_PANEL_LOOK.version, styles: {} };
    }
    const snapped = Math.min(100, Math.max(0, Math.round(oldNumber / 5) * 5));
    const position = Math.round((100 - 2 * snapped) / 10) * 10;
    if (position === 0) {
        return { version: NN_PANEL_LOOK.version, styles: {}, notice: 'follow' };
    }
    const styles = {};
    for (const styleId of styleIds) {
        styles[styleId] = { position, side: { opacity: 'default' } };
    }
    return { version: NN_PANEL_LOOK.version, styles, notice: 'choice' };
}

function applyPanelLookNoticeAnswer(store, answer) {
    const next = { ...store, styles: { ...(store?.styles || {}) } };
    if (!['seen', 'keep', 'defaults'].includes(answer)) {
        return next;
    }
    delete next.notice;
    if (answer === 'defaults') {
        for (const [styleId, style] of Object.entries(next.styles)) {
            const rest = { ...style };
            delete rest.position;
            for (const surface of NN_PANEL_SURFACES) {
                if (rest[surface]?.opacity !== 'default') continue;
                const own = { ...rest[surface] };
                delete own.opacity;
                if (Object.keys(own).length) {
                    rest[surface] = own;
                } else {
                    delete rest[surface];
                }
            }
            if (Object.keys(rest).length) {
                next.styles[styleId] = rest;
            } else {
                delete next.styles[styleId];
            }
        }
    }
    return next;
}

function panelLookHasOwnOpacity(own) {
    return Number.isFinite(own?.opacity) || own?.opacity === 'default';
}

// Panel opacity knob: a track of NN_PANEL_LOOK.knobSteps + 1 positions from 'Fully clear' to 'Fully solid', with the
// 'Style default' mark at the step nearest the mean default opacity of the surfaces it moves. The stored value stays
// the relative position (-100 to 100), so a mark that moves with tone, viewport or Separate surfaces keeps the choice.
function panelLookKnobMark(defaults) { // opacities 0 to 1 of the surfaces the slider moves
    const N = NN_PANEL_LOOK.knobSteps;
    if (!defaults.length) return N;
    const mean = Math.round(defaults.reduce((sum, value) => sum + value, 0) / defaults.length * 1000) / 1000;
    if (mean >= 0.999) return N;
    if (mean <= 0.001) return 0;
    return Math.min(N - 1, Math.max(1, Math.round(mean * N)));
}

function panelLookIndexToPosition(index, mark) {
    const N = NN_PANEL_LOOK.knobSteps;
    const i = Math.min(N, Math.max(0, Math.round(index)));
    if (i === mark) return 0;
    return i < mark ? Math.round(100 * (i - mark) / mark) : Math.round(100 * (i - mark) / (N - mark));
}

function panelLookPositionToIndex(position, mark) {
    const N = NN_PANEL_LOOK.knobSteps;
    if (!position) return mark;
    if (position < 0) {
        if (mark === 0 || position <= -100) return 0;
        return Math.min(mark - 1, Math.max(mark > 1 ? 1 : 0, mark + Math.round(position * mark / 100)));
    }
    if (mark === N || position >= 100) return N;
    return Math.min(N - 1 >= mark + 1 ? N - 1 : N, Math.max(mark + 1, mark + Math.round(position * (N - mark) / 100)));
}

function normalizePaperTextureOpacity(value) {
    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        return NN_PAPER_TEXTURE_OPACITY.defaultValue;
    }

    const snappedValue = Math.round(numericValue / NN_PAPER_TEXTURE_OPACITY.step) * NN_PAPER_TEXTURE_OPACITY.step;
    return Math.min(NN_PAPER_TEXTURE_OPACITY.max, Math.max(NN_PAPER_TEXTURE_OPACITY.min, snappedValue));
}

function formatPaperTextureOpacity(value) {
    return `${normalizePaperTextureOpacity(value)}%`;
}

function clampNumber(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function normalizeTopbarOffset(value) {
    let source = value;

    if (typeof source === 'string' && source.trim()) {
        try {
            source = JSON.parse(source);
        } catch {
            source = null;
        }
    }

    const x = Number(source?.x);
    const y = Number(source?.y);

    return {
        x: Number.isFinite(x) ? Math.round(x) : 0,
        y: Number.isFinite(y) ? Math.round(y) : 0,
    };
}

function getMobileQuickActionTabConfig(shellKey, tabId) {
    if (shellKey === 'characters') {
        return getCharacterPanelTabConfig(tabId);
    }

    const shellConfig = getShellConfig(shellKey);
    if (!shellConfig || !tabId) {
        return null;
    }

    return [
        shellConfig.baseTab,
        ...(Array.isArray(shellConfig.embeddedTabs) ? shellConfig.embeddedTabs : []),
        ...(Array.isArray(shellConfig.customTabs) ? shellConfig.customTabs : []),
    ].find(tab => tab?.id === tabId) || null;
}

function getQuickActionPageEntry(action) {
    if (action?.shellKey !== 'pages' || action.tabId !== action.dedupeKey) {
        return null;
    }
    // Persist only a catalogue key, never a callback or an arbitrary URL.
    return getSearchPageEntries().find(entry => entry.dedupeKey === action.dedupeKey) || null;
}

function getMobileQuickActionContext(value) {
    const route = nnMobileShellLifecycle.railModel.resolveQuickActionRoute(value);
    if (route.shellKey === 'pages') {
        const page = getQuickActionPageEntry(value);
        return {
            shellConfig: page ? { title: page.groupLabel } : null,
            tabConfig: page ? { id: page.dedupeKey, label: page.displayText } : null,
        };
    }
    return {
        shellConfig: route.shellKey === 'characters' ? null : getShellConfig(route.shellKey),
        tabConfig: route.tabId ? getMobileQuickActionTabConfig(route.shellKey, route.tabId) : null,
    };
}

function normalizeMobileQuickAction(value) {
    const { shellConfig, tabConfig } = getMobileQuickActionContext(value);
    return nnMobileShellLifecycle.railModel.normalizeQuickAction({
        action: value,
        shellConfig,
        tabConfig,
        limits: nnMobileShellLifecycle.railModel.limits,
    });
}

function normalizeMobileQuickActionList(actions) {
    const seen = new Set();
    const nextActions = [];

    if (!Array.isArray(actions)) {
        return nextActions;
    }

    for (const action of actions) {
        const normalizedAction = normalizeMobileQuickAction(action);
        if (!normalizedAction) {
            continue;
        }

        const key = getMobileQuickActionKey(normalizedAction);
        if (seen.has(key)) {
            continue;
        }

        seen.add(key);
        nextActions.push(normalizedAction);

        if (nextActions.length >= NN_MOBILE_QUICK_ACTION_LIMIT) {
            break;
        }
    }

    return nextActions;
}

function getDefaultMobileQuickActions() {
    return normalizeMobileQuickActionList(NN_MOBILE_DEFAULT_QUICK_ACTIONS);
}

function getDefaultDesktopQuickActions() {
    return normalizeMobileQuickActionList(NN_DESKTOP_DEFAULT_QUICK_ACTIONS);
}

function migrateLegacyMobileQuickAction(action) {
    if (!action || typeof action !== 'object') {
        return action;
    }

    // Neconyan: account storage may still contain the pre-relocation mobile
    // World Info route; normalize it to the Characters tab on read.
    const legacyShellKey = normalizeText(action.shellKey || action.shell);
    const legacyTabId = normalizeText(action.tabId || action.tab);
    if (legacyShellKey !== 'left' || legacyTabId !== 'world-info') {
        return action;
    }

    return {
        ...action,
        shellKey: 'characters',
        tabId: 'world-info',
    };
}

function parseMobileQuickActionStorage(storedValue) {
    if (storedValue === null) {
        return null;
    }

    try {
        const parsedValue = JSON.parse(storedValue);
        if (!Array.isArray(parsedValue)) {
            return null;
        }

        return normalizeMobileQuickActionList(parsedValue.map(migrateLegacyMobileQuickAction));
    } catch {
        return null;
    }
}

function loadMobileQuickActions() {
    const storedActions = parseMobileQuickActionStorage(safeGetItem(NN_STORAGE_KEYS.mobileQuickActions));
    if (storedActions) {
        return storedActions;
    }

    const defaultActions = getDefaultMobileQuickActions();
    const legacyActions = parseMobileQuickActionStorage(safeGetItem(NN_STORAGE_KEYS.mobileQuickActionsLegacy));
    const nextActions = legacyActions
        ? normalizeMobileQuickActionList([...defaultActions, ...legacyActions])
        : defaultActions;

    safeSetItem(NN_STORAGE_KEYS.mobileQuickActions, JSON.stringify(nextActions));
    return nextActions;
}

function loadDesktopQuickActions() {
    const storedActions = parseMobileQuickActionStorage(safeGetItem(NN_STORAGE_KEYS.desktopQuickActions));
    if (storedActions) {
        return storedActions;
    }

    const nextActions = getDefaultDesktopQuickActions();
    safeSetItem(NN_STORAGE_KEYS.desktopQuickActions, JSON.stringify(nextActions));
    return nextActions;
}

function saveMobileQuickActions() {
    safeSetItem(NN_STORAGE_KEYS.mobileQuickActions, JSON.stringify(nnState.mobileQuickActions));
}

function saveDesktopQuickActions() {
    safeSetItem(NN_STORAGE_KEYS.desktopQuickActions, JSON.stringify(nnState.desktopQuickActions));
}

function getMobileQuickActionKey(action) {
    const normalizedAction = normalizeMobileQuickAction(action);
    return nnMobileShellLifecycle.railModel.getQuickActionKey(normalizedAction);
}

function createMobileQuickActionFromMatch(match) {
    const normalizedMatch = normalizeMobileQuickAction({
        type: 'custom',
        shellKey: match?.shellKey,
        tabId: match?.kind === 'page' ? match.dedupeKey : match?.tabId,
        icon: NN_MOBILE_QUICK_ACTION_ICON_FALLBACK,
        sectionLabel: match?.sectionLabel,
        displayText: match?.displayText,
        dedupeKey: match?.dedupeKey,
        label: match?.displayText || match?.sectionLabel,
    });

    return normalizedMatch;
}

function setQuickActionsForMode(mode, actions, { persist = true } = {}) {
    const normalizedActions = normalizeMobileQuickActionList(actions);

    if (mode === 'desktop') {
        nnState.desktopQuickActions = normalizedActions;

        if (persist) {
            saveDesktopQuickActions();
        }

        renderMobileQuickActionSettingsList('desktop');
        refreshMobileQuickActionSearchResults('desktop');
        refreshDesktopTopbarQuickActions();
        syncMobileShellRailActions();
        return;
    }

    nnState.mobileQuickActions = normalizedActions;

    if (persist) {
        saveMobileQuickActions();
    }

    renderMobileQuickActionSettingsList('mobile');
    refreshMobileQuickActionSearchResults('mobile');
    refreshMobileNavQuickActions();
    syncMobileShellRailActions();
}

function setMobileQuickActions(actions, options = {}) {
    setQuickActionsForMode('mobile', actions, options);
}

function setDesktopQuickActions(actions, options = {}) {
    setQuickActionsForMode('desktop', actions, options);
}

function addQuickActionFromMatch(mode, match) {
    const action = createMobileQuickActionFromMatch(match);
    if (!action) {
        return false;
    }

    const currentActions = getQuickActionState(mode);
    if (currentActions.length >= NN_MOBILE_QUICK_ACTION_LIMIT) {
        return false;
    }

    const actionKey = getMobileQuickActionKey(action);
    if (currentActions.some(existingAction => getMobileQuickActionKey(existingAction) === actionKey)) {
        return false;
    }

    setQuickActionsForMode(mode, [...currentActions, action]);
    return true;
}

function removeQuickAction(mode, actionKey) {
    setQuickActionsForMode(mode, getQuickActionState(mode).filter(action => getMobileQuickActionKey(action) !== actionKey));
}

function setQuickActionIcon(mode, actionKey, iconClass) {
    setQuickActionsForMode(mode, getQuickActionState(mode).map(action => {
        if (getMobileQuickActionKey(action) !== actionKey) {
            return action;
        }

        return {
            ...action,
            icon: normalizeFontAwesomeIcon(iconClass),
        };
    }));
}

async function chooseQuickActionIcon(mode, actionKey) {
    const action = getQuickActionState(mode).find(action => getMobileQuickActionKey(action) === actionKey);
    const normalizedAction = normalizeMobileQuickAction(action);

    if (!normalizedAction || normalizedAction.type !== 'custom') {
        return;
    }

    const iconClass = await showFontAwesomePicker();
    if (iconClass === null) {
        return;
    }

    setQuickActionIcon(mode, actionKey, iconClass);
}

function resetMobileQuickActions() {
    setMobileQuickActions(getDefaultMobileQuickActions());
}

function resetDesktopQuickActions() {
    setDesktopQuickActions(getDefaultDesktopQuickActions());
}

function normalizeTopbarScale(value) {
    if (value === null || value === undefined || value === '') {
        return NN_TOPBAR_SCALE.defaultValue;
    }

    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        return NN_TOPBAR_SCALE.defaultValue;
    }

    const snappedValue = Math.round(numericValue / NN_TOPBAR_SCALE.step) * NN_TOPBAR_SCALE.step;
    return Math.min(NN_TOPBAR_SCALE.max, Math.max(NN_TOPBAR_SCALE.min, snappedValue));
}

function formatTopbarScale(value) {
    return `${normalizeTopbarScale(value)}%`;
}

function seedTopbarScaleDefaults() {
    if (safeGetItem(NN_STORAGE_KEYS.topbarScaleDesktop) === null) {
        safeSetItem(NN_STORAGE_KEYS.topbarScaleDesktop, String(NN_TOPBAR_SCALE.defaultValue));
    }

    if (safeGetItem(NN_STORAGE_KEYS.topbarScaleMobile) === null) {
        safeSetItem(NN_STORAGE_KEYS.topbarScaleMobile, String(NN_TOPBAR_SCALE.defaultValue));
    }

    if (safeGetItem(NN_STORAGE_KEYS.bottomBarScale) === null) {
        safeSetItem(NN_STORAGE_KEYS.bottomBarScale, String(NN_TOPBAR_SCALE.defaultValue));
    }

    if (safeGetItem(NN_STORAGE_KEYS.desktopButtonScale) === null) {
        safeSetItem(NN_STORAGE_KEYS.desktopButtonScale, String(NN_TOPBAR_SCALE.defaultValue));
    }

    if (safeGetItem(NN_STORAGE_KEYS.mobileButtonScale) === null) {
        safeSetItem(NN_STORAGE_KEYS.mobileButtonScale, String(NN_TOPBAR_SCALE.defaultValue));
    }
}

function restorePersistedTopbarState() {
    nnState.topbarScale.desktop = normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.topbarScaleDesktop));
    nnState.topbarScale.mobile = normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.topbarScaleMobile));
    nnState.bottomBarScale = normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.bottomBarScale));
    nnState.desktopButtonScale = normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.desktopButtonScale));
    nnState.mobileButtonScale = normalizeTopbarScale(safeGetItem(NN_STORAGE_KEYS.mobileButtonScale));
    nnState.frontendIcon = normalizeFrontendIcon(safeGetItem(NN_STORAGE_KEYS.frontendIcon));
    nnState.topbarLabel.desktopParts = safeGetItem(NN_STORAGE_KEYS.topbarLabelDesktopParts) === null
        ? ['char']
        : normalizeTopbarLabelParts(safeGetItem(NN_STORAGE_KEYS.topbarLabelDesktopParts), []);
    nnState.topbarLabel.mobileParts = readTopbarLabelMobileParts(safeGetItem(NN_STORAGE_KEYS.topbarLabelMobilePart));
    nnState.topbarLabel.customText = normalizeTopbarCustomText(safeGetItem(NN_STORAGE_KEYS.topbarLabelCustomText));
    nnState.topbarLabel.marquee = readTopbarLabelMarquee();
    nnState.topbarLabel.clickCycle.desktop = readTopbarLabelClickCycle('desktop');
    nnState.topbarLabel.clickCycle.mobile = readTopbarLabelClickCycle('mobile');
    nnState.chatbar.visible = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.chatbarVisible), nnState.chatbar.visible);
    nnState.chatbar.topbarOffset = normalizeTopbarOffset(safeGetItem(NN_STORAGE_KEYS.topbarOffset));
    nnState.compactMode = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.compactMode), nnState.compactMode);
    nnState.tourButtonsHidden = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.tourButtonsHidden), nnState.tourButtonsHidden);
    nnState.topbarIconsOnly.desktop = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.desktopTopbarIconsOnly), nnState.topbarIconsOnly.desktop);
    nnState.topbarIconsOnly.mobile = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.mobileTopbarIconsOnly), nnState.topbarIconsOnly.mobile);
    nnState.bottomChatBar.visible = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.bottomChatBarVisible), nnState.bottomChatBar.visible);
    nnState.shellSizing.snapToChatWidth = normalizeStoredBoolean(
        safeGetItem(NN_STORAGE_KEYS.desktopShellSnapToChatWidth),
        nnState.shellSizing.snapToChatWidth,
    );
    nnState.mobileNav.layout = normalizeMobileNavLayout(safeGetItem(NN_STORAGE_KEYS.mobileNavLayout));
    nnState.mobileNav.iconOnly = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.mobileNavIconOnly), nnState.mobileNav.iconOnly);
    nnState.mobileNav.showCustomize = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.mobileNavShowCustomize), nnState.mobileNav.showCustomize);
    nnState.mobileNav.showQuickActions = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.mobileNavShowQuickActions), nnState.mobileNav.showQuickActions);
    nnState.desktopNav.layout = normalizeMobileNavLayout(safeGetItem(NN_STORAGE_KEYS.desktopNavLayout));
    nnState.desktopNav.iconOnly = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.desktopNavIconOnly), nnState.desktopNav.iconOnly);
    nnState.desktopNav.showCustomize = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.desktopNavShowCustomize), nnState.desktopNav.showCustomize);
    nnState.desktopNav.showQuickActions = normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.desktopNavShowQuickActions), nnState.desktopNav.showQuickActions);
    nnState.desktopQuickActions = loadDesktopQuickActions();
    nnState.mobileQuickActions = loadMobileQuickActions();
    nnState.characterDrawer.rightLocked = normalizeStoredBoolean(
        getPersistentStorageItem(NN_STORAGE_KEYS.characterDrawerRightLocked),
        nnState.characterDrawer.rightLocked,
    );
}

function clampTopbarOffset(offset) {
    const maxX = Math.max(0, Math.round(window.innerWidth * NN_TOPBAR_DRAG_X_RATIO));
    const maxY = Math.max(0, Math.round(window.innerHeight * NN_TOPBAR_DRAG_Y_RATIO));
    const normalizedOffset = normalizeTopbarOffset(offset);

    return {
        x: clampNumber(normalizedOffset.x, -maxX, maxX),
        y: clampNumber(normalizedOffset.y, 0, maxY),
    };
}

function getRenderedTopbarOffset() {
    return clampTopbarOffset(getChatbarState().topbarOffset);
}

function applyTopbarOffset() {
    const dragSurface = document.getElementById('sb-chatbar-layer');
    const renderedOffset = getRenderedTopbarOffset();
    const state = getChatbarState();
    const previousOffset = state.renderedTopbarOffset;
    state.renderedTopbarOffset = renderedOffset;

    if (!(dragSurface instanceof HTMLElement)) {
        return;
    }

    const x = `${renderedOffset.x}px`;
    const y = `${renderedOffset.y}px`;
    if (previousOffset?.x === renderedOffset.x && previousOffset?.y === renderedOffset.y
        && dragSurface.style.getPropertyValue('--sb-topbar-offset-x') === x
        && dragSurface.style.getPropertyValue('--sb-topbar-offset-y') === y) {
        return;
    }

    dragSurface.style.setProperty('--sb-topbar-offset-x', x);
    dragSurface.style.setProperty('--sb-topbar-offset-y', y);
}

function setTopbarOffset(offset, { persist = true } = {}) {
    const nextOffset = normalizeTopbarOffset(offset);
    getChatbarState().topbarOffset = nextOffset;

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.topbarOffset, JSON.stringify(nextOffset));
    }

    applyTopbarOffset();
}

function setTopbarScale(mode, value, { persist = true } = {}) {
    const storageKey = mode === 'mobile'
        ? NN_STORAGE_KEYS.topbarScaleMobile
        : mode === 'desktop'
            ? NN_STORAGE_KEYS.topbarScaleDesktop
            : '';

    if (!storageKey) {
        return;
    }

    const nextScale = normalizeTopbarScale(value);
    const scaleFactor = Number((nextScale / 100).toFixed(2)).toString();

    nnState.topbarScale[mode] = nextScale;
    document.documentElement.style.setProperty(`--sb-topbar-scale-${mode}`, scaleFactor);

    if (persist) {
        safeSetItem(storageKey, String(nextScale));
    }

    if (getChatDesktopRefs()) {
        scheduleChatbarRefresh(0);
    }

    updateThemePickerUi();
}

function setBottomBarScale(value, { persist = true } = {}) {
    const nextScale = normalizeTopbarScale(value);
    const scaleFactor = Number((nextScale / 100).toFixed(2)).toString();

    nnState.bottomBarScale = nextScale;
    document.documentElement.style.setProperty('--sb-bottom-bar-scale', scaleFactor);

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.bottomBarScale, String(nextScale));
    }

    updateThemePickerUi();
}

function setDesktopButtonScale(value, { persist = true } = {}) {
    const nextScale = normalizeTopbarScale(value);
    const scaleFactor = Number((nextScale / 100).toFixed(2)).toString();

    nnState.desktopButtonScale = nextScale;
    document.documentElement.style.setProperty('--sb-desktop-button-scale', scaleFactor);

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.desktopButtonScale, String(nextScale));
    }

    updateThemePickerUi();
}

function setMobileButtonScale(value, { persist = true } = {}) {
    const nextScale = normalizeTopbarScale(value);
    const scaleFactor = Number((nextScale / 100).toFixed(2)).toString();

    nnState.mobileButtonScale = nextScale;
    document.documentElement.style.setProperty('--sb-mobile-button-scale', scaleFactor);

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.mobileButtonScale, String(nextScale));
    }

    updateThemePickerUi();
}

function applyMobileNavPreferences() {
    const quickActionsShown = nnState.mobileNav.showQuickActions;
    const useIconOnly = nnState.mobileNav.iconOnly;
    document.documentElement.dataset.sbMobileNavLayout = nnState.mobileNav.layout;
    document.documentElement.dataset.sbMobileNavMode = useIconOnly ? 'icon-only' : 'labeled';
    document.documentElement.dataset.sbMobileNavCustomize = nnState.mobileNav.showCustomize ? 'shown' : 'hidden';
    document.documentElement.dataset.sbMobileNavQuickActions = quickActionsShown ? 'shown' : 'hidden';
    document.documentElement.dataset.sbMobileNavReplacement = nnState.mobileNav.replaceQuickActions ? 'shown' : 'hidden';
}

function applyDesktopNavPreferences() {
    const quickActionsShown = nnState.desktopNav.showQuickActions;
    const useIconOnly = nnState.desktopNav.iconOnly;
    document.documentElement.dataset.sbDesktopNavLayout = nnState.desktopNav.layout;
    document.documentElement.dataset.sbDesktopNavMode = useIconOnly ? 'icon-only' : 'labeled';
    document.documentElement.dataset.sbDesktopNavCustomize = nnState.desktopNav.showCustomize ? 'shown' : 'hidden';
    document.documentElement.dataset.sbDesktopNavQuickActions = quickActionsShown ? 'shown' : 'hidden';
    document.documentElement.dataset.sbDesktopNavReplacement = nnState.desktopNav.replaceQuickActions ? 'shown' : 'hidden';
}

function setMobileNavIconOnly(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.mobileNav.iconOnly = nextEnabled;
    applyMobileNavPreferences();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.mobileNavIconOnly, String(nextEnabled));
    }

    updateThemePickerUi();
}

function setMobileNavShowCustomize(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.mobileNav.showCustomize = nextEnabled;
    applyMobileNavPreferences();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.mobileNavShowCustomize, String(nextEnabled));
    }

    syncMobileShellRailActions();
    updateThemePickerUi();
}

function setMobileNavShowQuickActions(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.mobileNav.showQuickActions = nextEnabled;
    applyMobileNavPreferences();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.mobileNavShowQuickActions, String(nextEnabled));
    }

    refreshMobileNavQuickActions();
    syncMobileShellRailActions();
    updateThemePickerUi();
}

function setDesktopNavIconOnly(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.desktopNav.iconOnly = nextEnabled;
    applyDesktopNavPreferences();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.desktopNavIconOnly, String(nextEnabled));
    }

    updateThemePickerUi();
}

function setDesktopNavShowCustomize(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.desktopNav.showCustomize = nextEnabled;
    applyDesktopNavPreferences();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.desktopNavShowCustomize, String(nextEnabled));
    }

    syncMobileShellRailActions();
    updateThemePickerUi();
}

function setDesktopNavShowQuickActions(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.desktopNav.showQuickActions = nextEnabled;
    applyDesktopNavPreferences();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.desktopNavShowQuickActions, String(nextEnabled));
    }

    refreshDesktopTopbarQuickActions();
    syncMobileShellRailActions();
    updateThemePickerUi();
}

function moveElementBefore(element, parent, referenceNode) {
    if (!(element instanceof HTMLElement) || !(parent instanceof HTMLElement)) {
        return;
    }

    if (referenceNode instanceof Node) {
        if (element.parentElement === parent && element.nextElementSibling === referenceNode) {
            return;
        }

        parent.insertBefore(element, referenceNode);
        return;
    }

    if (element.parentElement === parent && element.nextSibling === null) {
        return;
    }

    parent.appendChild(element);
}

function moveElementToStart(element, parent) {
    if (!(element instanceof HTMLElement) || !(parent instanceof HTMLElement)) {
        return;
    }

    if (element.parentElement === parent && element.previousElementSibling === null) {
        return;
    }

    parent.insertBefore(element, parent.firstChild);
}

function moveElementAfter(element, referenceElement, parent) {
    if (!(element instanceof HTMLElement)
        || !(referenceElement instanceof HTMLElement)
        || !(parent instanceof HTMLElement)) {
        return;
    }

    if (element.parentElement === parent && element.previousElementSibling === referenceElement) {
        return;
    }

    parent.insertBefore(element, referenceElement.nextSibling);
}

/*
 * Everything upstream (plus the bundled palette button) ships in #rightSendForm. The phone
 * composer sizes that rail for exactly two buttons, so anything else there is third-party.
 */
const NN_COMPOSER_NATIVE_RIGHT_RAIL_IDS = Object.freeze([
    'stscript_continue',
    'stscript_pause',
    'stscript_stop',
    'mes_stop',
    'mes_impersonate',
    'mes_continue',
    'sb_prose_polisher_but',
    'send_but',
    'qig-input-btn',
]);

const NN_COMPOSER_ADOPTED_ATTRIBUTE = 'data-sb-composer-adopted';

/**
 * Relocates third-party composer buttons between the rails. The right rail is a fixed two-button
 * grid column with no overflow, so extension buttons there used to be hidden outright on phones;
 * the left rail already scrolls, so it can hold any number of them. Desktop keeps them where the
 * extension put them.
 */
function placeComposerExtensionButtons(leftForm, rightForm) {
    const mobile = isMobileViewport();

    if (mobile) {
        for (const child of Array.from(rightForm.children)) {
            // Keep paw sounds in place if they fall back to this row.
            if (!(child instanceof HTMLElement) || NN_COMPOSER_NATIVE_RIGHT_RAIL_IDS.includes(child.id) || child.classList.contains('neconyan-send-nya')) {
                continue;
            }

            child.setAttribute(NN_COMPOSER_ADOPTED_ATTRIBUTE, 'right');
            leftForm.appendChild(child);
        }

        return;
    }

    for (const child of Array.from(leftForm.querySelectorAll(`:scope > [${NN_COMPOSER_ADOPTED_ATTRIBUTE}='right']`))) {
        child.removeAttribute(NN_COMPOSER_ADOPTED_ATTRIBUTE);
        rightForm.appendChild(child);
    }
}

function placeComposerControls() {
    const leftForm = document.getElementById('leftSendForm');
    const rightForm = document.getElementById('rightSendForm');

    if (!(leftForm instanceof HTMLElement) || !(rightForm instanceof HTMLElement)) {
        return;
    }

    const paletteButton = document.getElementById('qig-input-btn');
    const optionsButton = document.getElementById('options_button');
    const wandButton = document.getElementById('extensionsMenuButton');
    const sendButton = document.getElementById('send_but');

    moveElementToStart(optionsButton, leftForm);

    if (optionsButton instanceof HTMLElement && optionsButton.parentElement === leftForm) {
        moveElementAfter(wandButton, optionsButton, leftForm);
    } else {
        moveElementToStart(wandButton, leftForm);
    }

    moveElementBefore(paletteButton, rightForm, sendButton);
    placeComposerExtensionButtons(leftForm, rightForm);
    // Phones wear the cat ears on the whole bottom bar so they clear the chat-name pill above
    // the composer; neconyan-calico.css hides the composer's own pair there.
    const isPhone = isMobileViewport();
    document.getElementById('form_sheld')?.classList.toggle('neconyan-cat-panel', isPhone);
    // Same idea for the Characters sheet: on phones its header collapses to the close button,
    // so the ears sit on the tab row instead.
    document.querySelector('#right-nav-panel > .sb-character-shell-nav-wrapper')?.classList.toggle('neconyan-cat-panel', isPhone);
}

function queueComposerControlPlacement() {
    if (nnComposerControlsSyncQueued) {
        return;
    }

    nnComposerControlsSyncQueued = true;
    window.requestAnimationFrame(() => {
        nnComposerControlsSyncQueued = false;
        placeComposerControls();
    });
}

function bindComposerControlPlacement() {
    const leftForm = document.getElementById('leftSendForm');
    const rightForm = document.getElementById('rightSendForm');

    if (!(leftForm instanceof HTMLElement) || !(rightForm instanceof HTMLElement)) {
        return;
    }

    if (!(nnComposerControlsObserver instanceof MutationObserver)) {
        nnComposerControlsObserver = new MutationObserver(() => queueComposerControlPlacement());
    }

    nnComposerControlsObserver.disconnect();
    nnComposerControlsObserver.observe(leftForm, { childList: true });
    nnComposerControlsObserver.observe(rightForm, { childList: true });

    // Guided Generations inserts its row as a direct child of #send_form after boot.
    const sendForm = document.getElementById('send_form');
    if (sendForm instanceof HTMLElement) {
        nnComposerControlsObserver.observe(sendForm, { childList: true });
    }

    queueComposerControlPlacement();
}

function setCompactMode(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.compactMode = nextEnabled;
    document.documentElement.dataset.sbCompactMode = String(nextEnabled);
    document.body?.classList.toggle('sb-compact-mode', nextEnabled);
    syncTopbarLayoutState();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.compactMode, String(nextEnabled));
    }

    queueComposerControlPlacement();
    updateThemePickerUi();
}

// Neconyan: the old Advanced/Simple toggle is retired. The app is permanently in its full
// mode, so every control stays available on every device and the stored preferences are
// only kept so old settings files keep loading cleanly.
function applyTopbarIconsOnlyPreference() {
    document.documentElement.dataset.sbTopbarIconsOnly = 'true';
    document.documentElement.dataset.neconyanMode = 'advanced';
    syncTopbarIconsOnlyLayout();
    queueTopbarPageStateSync();
    scheduleCharacterToggleGhostSync();
}

function setDesktopShellSnapToChatWidth(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.shellSizing.snapToChatWidth = nextEnabled;
    document.documentElement.dataset.sbDesktopShellSnapToChatWidth = String(nextEnabled);

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.desktopShellSnapToChatWidth, String(nextEnabled));
    }

    syncDesktopShellSizing();
    updateThemePickerUi();
}

function syncCharacterDrawerLockButton() {
    const button = document.getElementById('sb-character-right-lock');
    if (!(button instanceof HTMLButtonElement)) {
        return;
    }

    const isRightLocked = Boolean(nnState.characterDrawer.rightLocked);
    setButtonPressed(button, isRightLocked);
    button.title = isRightLocked ? t`Keep Characters centered` : t`Lock Characters to right`;
    button.setAttribute('aria-label', button.title);
}

function syncCharacterDrawerLockPosition() {
    const panel = getCharacterPanel();
    if (!(panel instanceof HTMLElement)) {
        return;
    }

    // Neconyan docks inspectors in the application frame. Keep the legacy
    // moving UI lock available for other hosts, but let the stylesheet own
    // Neconyan's desktop geometry.
    if (document.body?.classList.contains('neconyan') && !isMobileViewport()) {
        if (panel.dataset.sbCharacterLockInline === 'right') {
            for (const property of ['left', 'right', 'margin-left', 'margin-right']) {
                panel.style.removeProperty(property);
            }
            delete panel.dataset.sbCharacterLockInline;
        }
        return;
    }

    if (isMovingUIActive()) {
        if (panel.dataset.sbCharacterLockInline === 'right') {
            for (const property of ['left', 'right', 'margin-left', 'margin-right']) {
                panel.style.removeProperty(property);
            }

            delete panel.dataset.sbCharacterLockInline;
        }

        return;
    }

    if (!nnState.characterDrawer.rightLocked || isMobileViewport()) {
        if (panel.dataset.sbCharacterLockInline === 'right') {
            for (const property of ['left', 'right', 'margin-left', 'margin-right']) {
                panel.style.removeProperty(property);
            }

            delete panel.dataset.sbCharacterLockInline;
        }
        return;
    }

    panel.style.setProperty('left', 'auto', 'important');
    panel.style.setProperty('right', '0px', 'important');
    panel.style.setProperty('margin-left', '0px', 'important');
    panel.style.setProperty('margin-right', '0px', 'important');
    panel.dataset.sbCharacterLockInline = 'right';
}

function setCharacterDrawerRightLock(enabled, { persist = true } = {}) {
    const nextEnabled = Boolean(enabled);
    nnState.characterDrawer.rightLocked = nextEnabled;
    document.documentElement.dataset.sbCharacterDrawerLock = nextEnabled ? 'right' : 'center';

    if (persist) {
        setPersistentStorageItem(NN_STORAGE_KEYS.characterDrawerRightLocked, String(nextEnabled));
    }

    syncCharacterDrawerLockPosition();
    syncCharacterDrawerLockButton();
}

/*
 * Identity-based ownership for the top-bar adoption pass. An id prefix is spoofable and absent
 * on id-less nodes, so registering what our own factory built is the only reliable test. Any
 * future Neconyan element that becomes a direct child of #top-bar or #top-settings-holder
 * must come from createElement() or it will be adopted as if it were third-party markup.
 */
const nnOwnedElements = new WeakSet();

function isNeconyanOwnedElement(node) {
    return node instanceof Element && nnOwnedElements.has(node);
}

function createElement(tagName, { id = '', className = '', text = '', html = '', attrs = {} } = {}) {
    const element = document.createElement(tagName);

    nnOwnedElements.add(element);

    if (id) {
        element.id = id;
    }

    if (className) {
        element.className = className;
    }

    if (text) {
        element.textContent = text;
    }

    if (html) {
        element.innerHTML = html;
    }

    for (const [key, value] of Object.entries(attrs)) {
        element.setAttribute(key, value);
    }

    return element;
}

function normalizeNeconyanNativeToolId(value) {
    return String(value ?? '').trim().replace(/^third-party[\\/]/i, '').toLowerCase();
}

function resolveNeconyanNativeTool(definition) {
    const wantedId = normalizeNeconyanNativeToolId(definition.id);
    const liveName = extensionNames.find(name => normalizeNeconyanNativeToolId(name) === wantedId)
        ?? extensionNames.find(name => normalizeNeconyanNativeToolId(name).endsWith(wantedId))
        ?? definition.id;
    const extension = findExtension(liveName) ?? findExtension(definition.id);
    const canonicalName = extension?.name ?? liveName;
    const manifest = getExtensionManifest(canonicalName) ?? getExtensionManifest(definition.id) ?? {};
    const host = definition.requires ? findExtension(definition.requires) : extension;
    const present = definition.requires ? Boolean(host) : definition.unitOnly === true || Boolean(extension);
    const enabled = present && (definition.requires ? host.enabled !== false : definition.unitOnly === true || extension.enabled !== false);

    return {
        ...definition,
        id: canonicalName,
        label: String(manifest.display_name || definition.label),
        description: String(manifest.description || ''),
        type: getExtensionType(canonicalName),
        present,
        enabled,
        switchedOn: enabled && isNeconyanNativeToolSwitchedOn(definition),
        manifest,
    };
}

// Tools with a `toggle` keep an on/off switch of their own inside a running extension.
function isNeconyanNativeToolSwitchedOn(definition) {
    if (!definition.toggle) return true;
    const checkbox = document.querySelector(definition.toggle);
    if (checkbox instanceof HTMLInputElement) return checkbox.checked;
    return extension_settings?.[definition.settingsKey]?.enabled !== false;
}

function toggleNeconyanNativeTool(tool) {
    const checkbox = document.querySelector(tool.toggle);
    if (!(checkbox instanceof HTMLInputElement)) {
        void openNeconyanNativeExtensionSettings(tool);
        return false;
    }
    checkbox.checked = !checkbox.checked;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    mountNeconyanNativeTools();
    return true;
}

function getNeconyanNativeTools() {
    return NECONYAN_NATIVE_TOOL_DEFINITIONS.map(resolveNeconyanNativeTool);
}

function focusNeconyanNativeManagerRow(label) {
    const normalizedLabel = foldSearchText(label).trim();
    return waitForNeconyanNativeReady(() => Array.from(document.querySelectorAll('.extensions_info .extension_block'))
        .find(row => foldSearchText(row.textContent).trim().includes(normalizedLabel)))
        .then(row => {
            if (!(row instanceof HTMLElement)) {
                return false;
            }
            const focusTarget = row.querySelector('input, button, .extension_name') || row;
            focusTarget.focus?.({ preventScroll: true });
            return true;
        });
}

// Pages drawn by another extension are switched on and off in that extension's row.
function getNeconyanNativeManageLabel(tool) {
    return NECONYAN_NATIVE_TOOL_DEFINITIONS.find(({ id }) => id === tool.requires)?.label ?? tool.label;
}

function getSelectedIncludedTool() {
    const tools = getNeconyanNativeTools();
    const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    return tools.find(tool => normalizeNeconyanNativeToolId(tool.id) === normalizeNeconyanNativeToolId(neconyanIncludedToolSelection)
        || normalize(tool.label) === normalize(neconyanIncludedToolSelection)) || null;
}

function buildIncludedToolPanel() {
    const panelBundle = createShellPanel({ id: 'included-tool' });
    let activationToken = 0;
    const host = createElement('div', { className: 'neconyan-included-tool-page' });
    const heading = createElement('div', { className: 'neconyan-included-tool-heading' });
    const title = createElement('h2', { text: 'Included tool' });
    const state = createElement('p', { className: 'neconyan-included-tool-state', text: 'Choose a tool from the sidebar to open its settings here.' });
    heading.append(title, state);
    const content = createElement('div', { className: 'neconyan-included-tool-content' });
    host.append(heading, content);
    panelBundle.scroller.append(host);
    panelBundle.searchRoot = host;
    // The shell root carries the key too so the phone header can drop the generic Settings blurb.
    const setToolPageKey = key => {
        host.dataset.toolPage = key;
        const root = getShellState('right')?.root;
        if (root) root.dataset.toolPage = key;
    };
    const clearToolPageIntro = () => {
        setToolPageKey('');
        heading.querySelector('.neconyan-tool-page-intro')?.remove();
        heading.querySelector('.neconyan-tool-tour-invite')?.remove();
        const headerIntro = getShellState('right')?.headerIntro;
        if (headerIntro) {
            headerIntro.replaceChildren();
            headerIntro.dataset.toolPage = '';
        }
        neconyanToolTourModule?.endToolTour?.({ restoreFocus: false });
    };
    panelBundle.onActivate = async () => {
        const token = ++activationToken;
        clearToolPageIntro();
        const tool = getSelectedIncludedTool();
        if (!tool) {
            neconyanIncludedToolRestore?.();
            neconyanIncludedToolRestore = null;
            title.textContent = 'Included tool';
            state.textContent = 'That tool is unavailable. Return to Extensions to choose another one.';
            content.replaceChildren();
            return;
        }
        title.textContent = tool.label;
        title.hidden = true;
        const shell = getShellState('right');
        const tab = shell?.tabs.get('included-tool');
        if (tab) tab.label = tool.label;
        if (shell?.headerTitle) shell.headerTitle.textContent = tool.label;
        state.textContent = tool.present ? '' : 'This tool is not installed in the current profile.';
        state.hidden = tool.present;
        neconyanIncludedToolRestore?.();
        neconyanIncludedToolRestore = null;
        content.replaceChildren();
        panelBundle.scroller.scrollTop = 0;
        let sandbox = null;
        if (tool.id === 'image-sandbox') {
            const { getExtensionCapability } = await import('./neconyan-conversation/extension-capabilities.js');
            if (token !== activationToken) return;
            sandbox = () => getExtensionCapability('quick-image-gen');
        }
        const restore = sandbox
            ? () => sandbox()?.unmountSandbox?.()
            : () => globalThis.NeconyanExtensions?.restoreMountedUnits?.();
        neconyanIncludedToolRestore = restore;
        const mounted = await waitForNeconyanNativeReady(() => {
            if (token !== activationToken) return false;
            if (sandbox) return tool.enabled && sandbox()?.mountSandbox?.(content);
            if (tool.id === 'pathfinder') {
                return globalThis.NeconyanAgents?.mountPathfinderSettings?.(content);
            }
            return globalThis.NeconyanExtensions?.mountUnit?.(tool.label, content, tool.id, tool.unit);
        }, 4000);
        if (token !== activationToken) return;
        withNeconyanToolTour(({ getToolPageKey, mountToolPage }) => {
            if (token !== activationToken) return;
            setToolPageKey(mounted ? getToolPageKey(tool.id) : '');
            mountToolPage(mounted ? tool.id : '', heading, host, shell?.headerIntro);
        }, '[Neconyan] Could not load the tool page tour:');
        if (!mounted) {
            const message = createElement('p', { className: 'neconyan-included-tool-unavailable', text: tool.requires
                ? t`${translate(tool.label)} needs ${translate(getNeconyanNativeManageLabel(tool))}. Turn it on in Manage extensions, then try again.`
                : `No settings are available for ${tool.label}. Use Manage extensions to install or enable it.` });
            const manage = createElement('button', { className: 'menu_button', text: 'Manage extensions', attrs: { type: 'button' } });
            manage.addEventListener('click', () => { void openNeconyanNativeManage(getNeconyanNativeManageLabel(tool)); });
            const retry = createElement('button', { className: 'menu_button', text: 'Retry', attrs: { type: 'button' } });
            retry.addEventListener('click', () => { void panelBundle.onActivate(); });
            content.append(message, retry, manage);
            return;
        }
        for (const unit of content.children) {
            const drawer = unit.matches('.inline-drawer') ? unit : unit.querySelector('.inline-drawer');
            if (drawer) setInlineDrawerExpanded(drawer, true);
        }
        neconyanIncludedToolRestore = restore;
    };
    panelBundle.onDeactivate = () => {
        activationToken += 1;
        clearToolPageIntro();
        neconyanIncludedToolRestore?.();
        neconyanIncludedToolRestore = null;
    };
    return panelBundle;
}

const NECONYAN_TOOL_PAGE_ROUTES = Object.freeze({
    pathfinder: 'pathfinder',
    'quick-image-gen': 'quick-image-gen',
    'image-sandbox': 'image-sandbox',
    expressions: 'expressions',
    regex: 'regex',
    'sillytavern-character-colors': 'dialogue-colors',
});

function getIncludedToolRailRoute() {
    const selected = normalizeNeconyanNativeToolId(neconyanIncludedToolSelection);
    const key = Object.keys(NECONYAN_TOOL_PAGE_ROUTES).find(id => selected === id || selected.endsWith(`/${id}`));
    if (key) return NECONYAN_TOOL_PAGE_ROUTES[key];
    const railTool = Array.from(document.querySelectorAll('#neconyan-workspace-rail [data-neconyan-rail-tool]'))
        .find(button => normalizeNeconyanNativeToolId(button.dataset.neconyanRailTool) === selected);
    return railTool?.dataset.neconyanRoute || 'extensions';
}

let neconyanToolTourModule = null;
let neconyanToolTourLoad = null;

function loadNeconyanToolTour() {
    neconyanToolTourLoad ??= import('./neconyan-tool-tour.js').then(module => (neconyanToolTourModule = module));
    return neconyanToolTourLoad;
}

/**
 * Runs page-tour work in the same frame once the module is loaded. A fresh
 * import always resolves a frame later, which blanked the page introduction
 * and pushed the page down while its drawer was still sliding in.
 * @param {(module: typeof import('./neconyan-tool-tour.js')) => void} callback
 * @param {string} failure Warning shown if the module cannot load
 */
function withNeconyanToolTour(callback, failure) {
    if (neconyanToolTourModule) {
        callback(neconyanToolTourModule);
        return;
    }
    void loadNeconyanToolTour().then(callback).catch(error => {
        neconyanToolTourLoad = null;
        if (failure) console.warn(failure, error);
    });
}

// Shell tabs that get the same introduction and assistant tour as the full-page tool settings pages.
const NN_NATIVE_SHELL_PAGES = Object.freeze({
    'left:api': 'connections',
    'left:presets': 'presets',
    'left:sampling': 'sampling',
    'left:advanced-formatting': 'formatting',
    'left:mewmory': 'mewmory',
    'left:agents': 'agents',
    'right:background': 'background',
    'right:server': 'server',
    'right:console-logs': 'console-logs',
});

// Character drawer tabs with their own assistant tour. Characters and Groups share #rm_characters_block.
const NN_CHARACTER_NATIVE_PAGES = Object.freeze({
    characters: 'character-library',
    groups: 'group-library',
    persona: 'persona',
    import: 'character-import',
    creator: 'character-creator',
});

/**
 * Puts the introduction beneath a shell title, or at the top of a standalone page.
 * @param {string} key Page key from the tool tour
 * @param {HTMLElement|null} host The page's scrolling container
 * @param {HTMLElement|null} [headerHeading] Optional introduction beneath the shell title
 */
function mountNeconyanNativePage(key, host, headerHeading = null) {
    if (!(host instanceof HTMLElement)) return;
    host.dataset.neconyanNativePage = key;
    let heading = host.querySelector(':scope > .neconyan-native-page-heading');
    if (!heading) {
        heading = createElement('div', { className: 'neconyan-native-page-heading' });
        host.prepend(heading);
    }
    if (!headerHeading && heading.dataset.toolPage === key && heading.querySelector('.neconyan-tool-page-intro')) return;
    heading.dataset.toolPage = key;
    withNeconyanToolTour(({ mountToolPage }) => {
        if (headerHeading && headerHeading.dataset.toolPage !== key) return;
        if (heading.dataset.toolPage !== key) return;
        mountToolPage(key, heading, host, headerHeading);
    }, '[Neconyan] Could not load the page tour:');
}

function syncNeconyanNativeShellPage(shellKey, tabId) {
    const key = NN_NATIVE_SHELL_PAGES[`${shellKey}:${tabId}`] ?? '';
    const shellState = getShellState(shellKey);
    const headerHeading = shellState?.headerIntro;
    if (headerHeading) {
        headerHeading.replaceChildren();
        headerHeading.dataset.toolPage = key;
    }
    const root = document.getElementById(getShellConfig(shellKey)?.rootPanelId ?? '');
    if (root instanceof HTMLElement) root.dataset.neconyanNativePage = key;
    if (!key) return;
    const panel = shellState?.tabs.get(tabId)?.panel;
    mountNeconyanNativePage(key, panel?.querySelector(':scope > .sb-shell-panel-scroller') ?? null, headerHeading);
}

/**
 * Opens an included tool as its own full page beside the rail.
 * @param {string} id Tool id from NECONYAN_NATIVE_TOOL_DEFINITIONS
 * @returns {boolean} Whether the tool was found
 */
function openNeconyanIncludedToolPage(id) {
    const wanted = normalizeNeconyanNativeToolId(id);
    const tool = getNeconyanNativeTools().find(item => {
        const itemId = normalizeNeconyanNativeToolId(item.id);
        return itemId === wanted || itemId.endsWith(`/${wanted}`);
    });
    if (!tool) return false;
    void openNeconyanNativeExtensionSettings(tool);
    return true;
}

async function openNeconyanNativeExtensionSettings(tool) {
    closeMobileNav();
    neconyanIncludedToolSelection = tool.id || tool.label;
    safeSetItem(NECONYAN_INCLUDED_TOOL_STORAGE_KEY, neconyanIncludedToolSelection);
    openShell('right', 'included-tool');
    return true;
}

async function openNeconyanNativeManage(label = '') {
    try {
        closeMobileNav();
        openShell('right', 'extensions');
        const details = await waitForNeconyanNativeReady('#extensions_details');
        if (!(details instanceof HTMLElement)) {
            globalThis.toastr?.warning?.('Extension management is unavailable right now.', 'Extensions');
            return false;
        }
        details.click();
        if (label) {
            await focusNeconyanNativeManagerRow(label);
        }
        return true;
    } catch (error) {
        console.error('Could not open extension management.', error);
        return false;
    }
}

async function clickNeconyanNativeLauncher(selector) {
    const target = await waitForNeconyanNativeReady(selector);
    if (!(target instanceof HTMLElement)) {
        return false;
    }
    target.click();
    return true;
}

function explainNeconyanNativeCharacterContext(tool) {
    globalThis.toastr?.info?.('Choose or create a character before opening Meower.', tool.label);
}

async function focusNeconyanCharacterAction() {
    const navEpoch = nnState.characterDrawer.navigationEpoch;
    const action = await waitForNeconyanNativeReady(() => document.querySelector('#rm_button_create, #character_import_button, #rm_button_group_chats, #character_select'));
    if (!isCharacterDrawerNavigationCurrent(navEpoch) || !isCharacterPanelOpen()) {
        return;
    }
    action?.focus?.({ preventScroll: true });
}

async function openNeconyanNativeTool(tool) {
    closeMobileNav();
    try {
        switch (tool.open) {
            case 'presets':
                openShell('left', 'presets');
                return true;
            case 'botsearcher':
                openCharacterPanelTab('import');
                if (await clickNeconyanNativeLauncher('#sbbs_import_action')) return true;
                return openNeconyanNativeExtensionSettings(tool);
            case 'world-info-lab':
                if (await clickNeconyanNativeLauncher('#sbwil-menu-item')) return true;
                return openNeconyanNativeExtensionSettings(tool);
            case 'prompting-lab':
                if (await clickNeconyanNativeLauncher('#sbpl-menu-item')) return true;
                return openNeconyanNativeExtensionSettings(tool);
            case 'debugger':
                if (await clickNeconyanNativeLauncher('#sbdbg-menu-item')) return true;
                return openNeconyanNativeExtensionSettings(tool);
            case 'chat-archive':
                if (await clickNeconyanNativeLauncher('#sbca_drawer_button')) return true;
                return openNeconyanNativeManage(tool.label);
            case 'css-snippets':
                if (await clickNeconyanNativeLauncher('#csss_manager_button')) return true;
                return openNeconyanNativeManage(tool.label);
            case 'distiller':
                if (await clickNeconyanNativeLauncher('#sbld-menu-item')) return true;
                return openNeconyanNativeManage(tool.label);
            case 'time-machine':
                if (await clickNeconyanNativeLauncher('#sbctm-menu-item')) return true;
                return openNeconyanNativeExtensionSettings(tool);
            case 'story-mode':
                // Story Mode's start panel handles a missing chat or character itself.
                return activateNeconyanMode('story');
            case 'meower': {
                const selector = '#sbtw-launch-button';
                if (await clickNeconyanNativeLauncher(selector)) return true;
                openCharacterPanelTab('characters');
                if (await clickNeconyanNativeLauncher(selector)) return true;
                explainNeconyanNativeCharacterContext(tool);
                await focusNeconyanCharacterAction();
                return false;
            }
            default:
                return false;
        }
    } catch (error) {
        console.error(`Could not open ${tool.label}.`, error);
        globalThis.toastr?.warning?.(t`${translate(tool.label)} could not be opened. Use Manage extensions to inspect it.`, 'Extensions');
        return false;
    }
}

function findNeconyanNativeTool(id) {
    const wanted = normalizeNeconyanNativeToolId(id);
    const definition = NECONYAN_NATIVE_TOOL_DEFINITIONS.find(item => normalizeNeconyanNativeToolId(item.id) === wanted);
    return definition ? resolveNeconyanNativeTool(definition) : null;
}

async function openNeconyanGallery() {
    const tool = findNeconyanNativeTool('quick-image-gen');
    if (!tool?.enabled) {
        return openNeconyanNativeManage('Quick Image Gen');
    }

    const trigger = document.activeElement;
    closeMobileNav();
    const candidates = [
        trigger?.closest('#neconyan-workspace-rail') && isMobileViewport()
            ? document.getElementById('sb-hamburger') : trigger,
        ...document.querySelectorAll('[data-neconyan-route="gallery"], #sb-hamburger, #sb-shortcut-left, #sb-shortcut-right'),
    ];
    const returnFocusElement = candidates.find(element => element instanceof HTMLElement
        && element !== document.body && !element.closest('[hidden], [inert]')
        && element.getClientRects().length && getComputedStyle(element).visibility === 'visible');
    try {
        const { getExtensionCapability } = await import('./neconyan-conversation/extension-capabilities.js');
        const capability = getExtensionCapability('quick-image-gen');
        if (typeof capability?.openGallery !== 'function') {
            globalThis.toastr?.info?.('Quick Image Gen has not loaded. Check Extensions, then reload.', 'Gallery');
            return false;
        }
        await capability.openGallery(returnFocusElement);
        return true;
    } catch (error) {
        console.error('Could not open Gallery.', error);
        globalThis.toastr?.error?.('Gallery could not be opened. Try again.', 'Gallery');
        return false;
    }
}

// Switched-off tools go to their row in Extensions, on/off tools flip in place, tools with their own window open it, the rest open their settings page.
function activateNeconyanRailTool(id) {
    const tool = findNeconyanNativeTool(id);
    if (!tool) return false;
    if (!tool.enabled) {
        void openNeconyanNativeManage(getNeconyanNativeManageLabel(tool));
    } else if (tool.actions.includes('toggle')) {
        toggleNeconyanNativeTool(tool);
    } else if (tool.actions.includes('open')) {
        void openNeconyanNativeTool(tool);
    } else {
        void openNeconyanNativeExtensionSettings(tool);
    }
    return true;
}

function mountNeconyanNativeTools() {
    for (const button of document.querySelectorAll('#neconyan-workspace-rail [data-neconyan-rail-tool]')) {
        const tool = findNeconyanNativeTool(button.dataset.neconyanRailTool);
        const label = translate(button.querySelector('span')?.textContent || tool?.label || '');
        const isToggle = Boolean(tool?.enabled && tool.actions?.includes('toggle'));
        const off = Boolean(tool?.present && (!tool.enabled || (isToggle && !tool.switchedOn)));
        button.hidden = !tool?.present;
        button.classList.toggle('is-off', off);
        if (isToggle) {
            button.setAttribute('aria-pressed', String(!off));
            button.title = off ? t`${label} is off. Press to turn it on.` : t`${label} is on. Press to turn it off.`;
        } else {
            button.removeAttribute('aria-pressed');
            button.title = off ? t`${label} is switched off. Opens Extensions to turn it on.` : label;
        }
        button.setAttribute('aria-label', off ? formatLocaleSlots(translate('${0} (off)', 'scoped.rail.tool_off'), label) : label);
        let badge = button.querySelector('.neconyan-rail-tool-off');
        if (off && !badge) {
            badge = createElement('span', { className: 'neconyan-rail-tool-off', text: t`Off`, attrs: { 'aria-hidden': 'true' } });
            button.querySelector('span')?.after(badge);
        }
        if (!off) badge?.remove();
    }
}

function bindNeconyanNativeToolEvents() {
    if (neconyanNativeToolsBound || !eventSource?.on) return;
    neconyanNativeToolsBound = true;
    const refresh = () => {
        if (neconyanNativeToolsRefreshFrame) return;
        neconyanNativeToolsRefreshFrame = window.requestAnimationFrame(() => {
            neconyanNativeToolsRefreshFrame = 0;
            mountNeconyanNativeTools();
        });
    };
    for (const eventName of [event_types.APP_READY, event_types.EXTENSION_SETTINGS_LOADED, event_types.EXTENSION_DISABLED]) {
        if (eventName) eventSource.on(eventName, refresh);
    }
    const toggleSelectors = NECONYAN_NATIVE_TOOL_DEFINITIONS.map(definition => definition.toggle).filter(Boolean).join(', ');
    if (toggleSelectors) {
        document.addEventListener('change', event => {
            if (event.target instanceof Element && event.target.matches(toggleSelectors)) refresh();
        });
    }
    globalThis.NeconyanNativeTools = {
        mount: mountNeconyanNativeTools,
        refresh,
        getDefinitions: () => NECONYAN_NATIVE_TOOL_DEFINITIONS,
        getTools: getNeconyanNativeTools,
        openSettings: tool => openNeconyanNativeExtensionSettings(tool),
        activate: activateNeconyanRailTool,
        toggle: id => {
            const tool = findNeconyanNativeTool(id);
            return Boolean(tool?.enabled && tool.toggle && toggleNeconyanNativeTool(tool));
        },
    };
    refresh();
}

bindNeconyanNativeToolEvents();

function wait(ms) {
    return new Promise(resolve => window.setTimeout(resolve, ms));
}

function isNeconyanNativeTargetUsable(target) {
    return target instanceof HTMLElement
        && !target.hidden
        && target.getAttribute('aria-hidden') !== 'true'
        && !target.matches(':disabled, [aria-disabled="true"]');
}

async function waitForNeconyanNativeReady(resolveTarget, timeout = 1000) {
    const startedAt = Date.now();
    while (Date.now() - startedAt <= timeout) {
        const target = typeof resolveTarget === 'function' ? resolveTarget() : document.querySelector(resolveTarget);
        if (isNeconyanNativeTargetUsable(target)) {
            return target;
        }

        const remaining = timeout - (Date.now() - startedAt);
        if (remaining <= 0) {
            break;
        }
        await wait(Math.min(40, remaining));
    }
    return null;
}

function normalizeCharacterEditorSubTab(tabId) {
    const normalizedTabId = normalizeText(tabId);
    return NN_CHARACTER_EDITOR_SUB_TABS.includes(normalizedTabId) ? normalizedTabId : NN_CHARACTER_EDITOR_DEFAULT_SUB_TAB;
}

function isCharacterSpoilerFreeFieldsHidden() {
    const form = document.getElementById('form_create');
    return form instanceof HTMLElement && form.dataset.sbSpoilerFreeFieldsHidden === 'true';
}

function isCharacterEditorSubTabSpoilerHidden(tabId) {
    return isCharacterSpoilerFreeFieldsHidden()
        && !NN_CHARACTER_EDITOR_SPOILER_FREE_VISIBLE_TABS.includes(normalizeCharacterEditorSubTab(tabId));
}

function resolveCharacterEditorSubTab(tabId) {
    const normalizedTabId = normalizeCharacterEditorSubTab(tabId);
    return isCharacterEditorSubTabSpoilerHidden(normalizedTabId) ? 'metadata' : normalizedTabId;
}

function isCharacterEditorMenuType(menuType) {
    return ['character_edit', 'create'].includes(menuType ?? '');
}

// Reads visible words with a space between elements, so a drawer title and its caption do not
// run together, and skips the option lists of dropdowns.
function getSearchElementText(element) {
    if (!(element instanceof Element) || element instanceof HTMLSelectElement) {
        return '';
    }

    const parts = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode: node => node.parentElement?.closest('option, optgroup, select, script, style, template, svg')
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
    });
    while (walker.nextNode()) {
        parts.push(walker.currentNode.nodeValue);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function getSearchHeadingText(element, { readable = false } = {}) {
    if (!readable || !element?.matches?.('.inline-drawer-toggle, .inline-drawer-header')) {
        return '';
    }
    return getSearchElementText(element.querySelector('b, strong') ?? element);
}

function getSearchTextCandidates(element, { readable = false } = {}) {
    const readText = node => (readable ? getSearchElementText(node) : node?.textContent);
    const extensionContainer = element.closest('.extension_container');
    const extensionName = readText(extensionContainer?.querySelector('.extension_name')) ?? '';
    const candidates = [
        element.dataset.sbSearchLabel,
        getSearchHeadingText(element, { readable }),
        element.matches('.extension_name') ? readText(element) : '',
        extensionName,
        element.getAttribute('aria-label'),
        element.getAttribute('title'),
        element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.placeholder : '',
        element instanceof HTMLSelectElement ? element.selectedOptions?.[0]?.textContent : '',
        element.matches('.range-block, .range-block-title, .range-block-header')
            ? readText(element.closest('.range-block')?.querySelector('.range-block-title, .range-block-header, label, strong, h4, h5'))
            : '',
        element.matches('.extension_container, .extension_name')
            ? readText(extensionContainer?.querySelector('.extension_name, .inline-drawer-header, .inline-drawer-toggle, h3, h4, strong'))
            : '',
        readText(element),
    ];

    return candidates
        .map(candidate => String(candidate ?? '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .filter((candidate, index, collection) => collection.indexOf(candidate) === index);
}

function getSearchDisplayText(element, fallback = '', { readable = false } = {}) {
    const headingText = getSearchHeadingText(element, { readable });
    if (headingText) {
        return clampText(headingText, 110);
    }
    const candidates = getSearchTextCandidates(element, { readable });
    const normalizedFallback = normalizeText(fallback);
    const preferredCandidate = candidates.find(candidate => normalizeText(candidate) !== normalizedFallback);
    return clampText(preferredCandidate || candidates[0] || fallback, 110);
}

// Renamed settings keep their old names as `data-sb-search-aliases`, so searching either name finds them.
function getSearchAliasText(element) {
    const drawer = element.matches('.inline-drawer-toggle') ? element.closest('.inline-drawer') : null;
    return [element.dataset.sbSearchAliases, drawer?.dataset.sbSearchAliases].filter(Boolean).join(' ');
}

function getSearchText(element, sectionLabel = '', { readable = false } = {}) {
    return normalizeText([
        ...getSearchTextCandidates(element, { readable }),
        sectionLabel,
        getSearchAliasText(element),
    ].join(' '));
}

function getSearchWordStartPattern(term) {
    return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegex(term)}`, 'u');
}

function hasSearchWordStarts(text, patterns) {
    return patterns.every(pattern => pattern.test(text));
}

// Ranks a result by where the words land: the item's own name first, then its section, then
// anything else it mentions (tooltips, placeholders, page keywords).
function scoreSearchEntry(entry, query, patterns) {
    const label = foldSearchText(entry.displayText).replace(/\s+/g, ' ').trim();
    const section = foldSearchText(entry.sectionLabel).replace(/\s+/g, ' ').trim();
    // Page names win ties with settings of the same name: the page is usually where you want to go.
    const pageBonus = entry.kind === 'page' ? 20 : 0;
    const lengthPenalty = label.length / 1000;

    if (label === query) return { score: 100 + pageBonus - lengthPenalty, sectionOnly: false };
    if (label.startsWith(query)) return { score: 80 + pageBonus - lengthPenalty, sectionOnly: false };
    if (hasSearchWordStarts(label, patterns)) return { score: 60 + pageBonus - lengthPenalty, sectionOnly: false };
    const matcher = createSearchMatcher(query);
    const fuzzyLabel = matcher(label);
    if (fuzzyLabel) return { score: Math.min(59, fuzzyLabel) + pageBonus - lengthPenalty, sectionOnly: false };
    if (entry.kind === 'page') {
        // 'model' is exactly a keyword of Connections; 'temp' only starts one of New chat's.
        const keywordScore = entry.keywords?.includes(query) ? 75 : 45;
        return { score: keywordScore - lengthPenalty, sectionOnly: false };
    }
    if (section && matcher(section)) {
        return { score: 30 - lengthPenalty, sectionOnly: true };
    }
    return { score: 10 - lengthPenalty, sectionOnly: false };
}

function isSearchElementSwitchedOff(element) {
    let current = element instanceof HTMLElement ? element.closest(NN_SEARCH_SOURCE_GATED_SELECTOR) : null;

    while (current) {
        if (current.style.display === 'none') {
            return true;
        }
        current = current.parentElement?.closest(NN_SEARCH_SOURCE_GATED_SELECTOR) ?? null;
    }

    return false;
}

function getPersonaSearchAvatarId(element) {
    if (!(element instanceof HTMLElement)) {
        return '';
    }

    const directAvatarId = element.closest('.avatar-container[data-avatar-id], .avatar[data-avatar-id]')?.getAttribute('data-avatar-id');
    if (directAvatarId) {
        return directAvatarId;
    }

    if (!element.matches('.persona_name')) {
        return '';
    }

    return document.querySelector('#user_avatar_block .avatar-container.selected[data-avatar-id]')?.getAttribute('data-avatar-id')
        ?? '';
}

function getSearchEntryDedupeKey(tabState, sectionLabel, displayText, { element = null, avatarId = '' } = {}) {
    const personaAvatarId = tabState.id === 'persona'
        ? normalizeText(
            avatarId
            || getPersonaSearchAvatarId(element),
        )
        : '';

    if (personaAvatarId) {
        return `persona::${personaAvatarId}`;
    }

    return [
        tabState.id,
        normalizeText(sectionLabel),
        normalizeText(displayText),
    ].filter(Boolean).join('::');
}

function getUniversalSearchState() {
    return nnState.universalSearch;
}

function renderSearchEmptyState(container, title, detail) {
    container.replaceChildren();

    const empty = createElement('div', { className: 'sb-search-empty' });
    const emptyTitle = createElement('strong', { text: title });
    const emptyCopy = createElement('span', { text: detail });
    empty.append(emptyTitle, emptyCopy);
    container.appendChild(empty);
}

function focusUniversalSearchInput(input) {
    if (!(input instanceof HTMLInputElement)) {
        return;
    }

    const applyFocus = () => {
        input.focus({ preventScroll: true });
        input.select();
    };

    applyFocus();
    window.requestAnimationFrame(applyFocus);
}

function requestMobileViewportReset({ restoreScroll = false } = {}) {
    if (!isMobileViewport() || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
        return;
    }

    const dispatchReset = () => window.dispatchEvent(new CustomEvent('sb-mobile-viewport-reset', {
        detail: { restoreScroll: Boolean(restoreScroll) },
    }));

    if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(dispatchReset);
    } else {
        dispatchReset();
    }

    window.setTimeout(dispatchReset, NN_MOBILE_VIEWPORT_RESET_FOLLOWUP_MS);
}

function setUniversalSearchOpenState(isOpen, { focusInput = false } = {}) {
    const searchState = getUniversalSearchState();
    const row = searchState.row;
    const root = searchState.root;
    const input = searchState.input;
    const nextOpenState = Boolean(isOpen);
    const wasOpen = Boolean(searchState.expanded);

    searchState.expanded = nextOpenState;
    row?.classList.toggle('is-open', nextOpenState);
    row?.setAttribute('aria-hidden', String(!nextOpenState));
    root?.classList.toggle('is-open', nextOpenState);
    root?.setAttribute('aria-expanded', String(nextOpenState));
    if (input instanceof HTMLInputElement) {
        input.tabIndex = nextOpenState ? 0 : -1;
        input.setAttribute('aria-expanded', String(nextOpenState));
    }

    if (!nextOpenState) {
        nnSearchShortcutPreFocusPending = false;
        cancelSavedSearch();
        searchState.results?.classList.remove('is-visible');
        if (wasOpen) {
            requestMobileViewportReset({ restoreScroll: true });
        }
    } else {
        renderUniversalSearchResults(input?.value ?? '');
    }

    if (focusInput && input instanceof HTMLInputElement) {
        focusUniversalSearchInput(input);
    }

    queueMobileShellDrawerBoundsSync();
    syncShortcutButtonActiveStates();
}

function clearUniversalSearch({ blur = false } = {}) {
    const searchState = getUniversalSearchState();

    if (searchState.input instanceof HTMLInputElement) {
        searchState.input.value = '';
        if (blur && document.activeElement === searchState.input) {
            searchState.input.blur();
        }
    }

    if (searchState.results instanceof HTMLElement) {
        searchState.results.replaceChildren();
        searchState.results.classList.remove('is-visible');
    }

    searchState.activeIndex = -1;
    searchState.input?.removeAttribute('aria-activedescendant');
    setUniversalSearchOpenState(false);
}

function isActuallyVisible(element) {
    return Boolean(element) && element.getClientRects().length > 0;
}

/** Simple Mode tucks some tabs away with CSS; arrow keys must not land on them. */
function isTabDisplayed(tab) {
    return tab instanceof HTMLElement && getComputedStyle(tab).display !== 'none';
}

function getShellState(shellKey) {
    return nnState.shells[shellKey];
}

function getShellConfig(shellKey) {
    return NN_SHELLS[shellKey];
}

function getCharacterPanelTabConfig(tabId) {
    return NN_CHARACTER_PANEL_TABS.find(tab => tab.id === tabId) ?? null;
}

function normalizeCharacterPanelTab(tabId) {
    const normalizedTabId = normalizeText(tabId);
    return getCharacterPanelTabConfig(normalizedTabId) ? normalizedTabId : NN_CHARACTER_PANEL_DEFAULT_TAB;
}

function getCharacterPanelSearchEntries() {
    const panel = getCharacterPanel();

    return NN_CHARACTER_PANEL_TABS.map((tab) => {
        const button = panel?.querySelector(`[data-sb-character-tab="${CSS.escape(tab.id)}"]`);
        const searchText = normalizeText([
            tab.label,
            tab.id,
            'characters',
            tab.id === 'world-info' ? 'lore lorebook lorebooks' : '',
        ].join(' '));

        return {
            element: button instanceof HTMLElement ? button : null,
            searchText,
            displayText: tab.label,
            sectionLabel: tab.label,
            tabId: tab.id,
            tabLabel: tab.label,
            kind: 'tab',
            advanced: NN_ADVANCED_SEARCH_ROUTES.has(`characters:${tab.id}`),
            dedupeKey: `characters::${tab.id}`,
        };
    });
}

function isMobileViewport() {
    return window.matchMedia(NN_MOBILE_MEDIA_QUERY).matches;
}

function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getShellProxyButton(shellKey) {
    const shellConfig = getShellConfig(shellKey);
    const proxyButton = shellConfig?.proxyButtonId ? document.getElementById(shellConfig.proxyButtonId) : null;

    if (proxyButton instanceof HTMLElement && isActuallyVisible(proxyButton)) {
        return proxyButton;
    }

    // Neconyan: Workspace and Customize are hidden in icons-only mode, and Workspace is also
    // hidden on phones. Fall back to the cluster icon so focus does not silently drop to <body>.
    const activeTabId = getShellState(shellKey)?.activeTabId;
    const pageButton = activeTabId
        ? document.querySelector(`[data-sb-topbar-page="${CSS.escape(`${shellKey}:${activeTabId}`)}"]`)
        : null;

    if (pageButton instanceof HTMLElement && isActuallyVisible(pageButton)) {
        return pageButton;
    }

    return proxyButton instanceof HTMLElement ? proxyButton : null;
}

function getShellActivePanel(shellState) {
    return shellState?.tabs.get(shellState.activeTabId)?.panel ?? null;
}

function getShellFocusTarget(shellState) {
    if (shellState?.headerTitle instanceof HTMLElement) {
        return shellState.headerTitle;
    }

    const panel = getShellActivePanel(shellState);
    const focusable = Array.from(panel?.querySelectorAll(NN_SHELL_FOCUSABLE_SELECTOR) ?? [])
        .find(element => element instanceof HTMLElement
            && isActuallyVisible(element)
            && !element.closest('[hidden], [aria-hidden="true"], [inert]'));

    if (focusable instanceof HTMLElement) {
        return focusable;
    }

    return shellState?.nav instanceof HTMLElement ? shellState.nav : null;
}

function focusShellPanel(shellKey, { force = false } = {}) {
    const shellState = getShellState(shellKey);
    const shellRoot = shellState?.root;

    if (!(shellRoot instanceof HTMLElement) || !shellRoot.classList.contains('openDrawer')) {
        return;
    }

    const activeElement = document.activeElement;
    if (!force && activeElement instanceof HTMLElement && shellRoot.contains(activeElement)) {
        return;
    }

    const target = getShellFocusTarget(shellState);
    if (target instanceof HTMLElement) {
        target.focus({ preventScroll: true });
    }
}

function rememberShellFocusOrigin(shellKey) {
    const shellState = getShellState(shellKey);
    const shellRoot = shellState?.root;
    const activeElement = document.activeElement;

    if (!shellState || !(activeElement instanceof HTMLElement)) {
        return;
    }

    if (shellRoot instanceof HTMLElement && shellRoot.contains(activeElement)) {
        return;
    }

    shellState.restoreFocusTarget = activeElement;
}

function restoreShellFocus(shellKey) {
    const shellState = getShellState(shellKey);
    const restoreTarget = shellState?.restoreFocusTarget;
    const proxyButton = getShellProxyButton(shellKey);
    const target = restoreTarget instanceof HTMLElement && document.contains(restoreTarget)
        ? restoreTarget
        : proxyButton;

    if (shellState) {
        delete shellState.restoreFocusTarget;
    }

    if (target instanceof HTMLElement && !target.hasAttribute('disabled')) {
        target.focus({ preventScroll: true });
    }
}

function getLayoutViewportScrollAnchor() {
    const scrollingElement = document.scrollingElement;

    return {
        left: Math.max(0, Math.round(window.scrollX || scrollingElement?.scrollLeft || 0)),
        top: Math.max(0, Math.round(window.scrollY || scrollingElement?.scrollTop || 0)),
    };
}

function restoreLayoutViewportScroll(anchor) {
    if (!anchor) {
        return;
    }

    const scrollingElement = document.scrollingElement;
    if (scrollingElement instanceof Element) {
        scrollingElement.scrollLeft = anchor.left;
        scrollingElement.scrollTop = anchor.top;
    }

    if (window.scrollX !== anchor.left || window.scrollY !== anchor.top) {
        window.scrollTo(anchor.left, anchor.top);
    }
}

function queueLayoutViewportScrollRestore(anchor) {
    restoreLayoutViewportScroll(anchor);
    window.requestAnimationFrame(() => restoreLayoutViewportScroll(anchor));
    window.setTimeout(() => restoreLayoutViewportScroll(anchor), 120);
}

function getManagedScrollContainer(target) {
    if (!(target instanceof HTMLElement)) {
        return null;
    }

    return target.closest('.sb-shell-panel-scroller, .scrollableInner, .scrollableInnerFull, .sb-search-results, #chat');
}

function scrollElementIntoManagedView(target, { block = 'nearest', behavior = 'auto', offset = 0 } = {}) {
    if (!(target instanceof HTMLElement)) {
        return false;
    }

    const anchor = getLayoutViewportScrollAnchor();
    const scroller = getManagedScrollContainer(target);

    if (!(scroller instanceof HTMLElement) || scroller.clientHeight <= 0) {
        target.scrollIntoView({ block, behavior });
        queueLayoutViewportScrollRestore(anchor);
        return false;
    }

    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const topOverflow = targetRect.top - scrollerRect.top;
    const bottomOverflow = targetRect.bottom - scrollerRect.bottom;
    let delta = 0;

    if (block === 'center') {
        delta = topOverflow - ((scrollerRect.height - targetRect.height) / 2);
    } else if (block === 'end') {
        delta = bottomOverflow;
    } else if (block === 'start') {
        delta = topOverflow - offset;
    } else if (topOverflow < 0) {
        delta = topOverflow;
    } else if (bottomOverflow > 0) {
        delta = bottomOverflow;
    }

    if (Math.abs(delta) > 1) {
        const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.scrollTo({
            top: clampNumber(scroller.scrollTop + delta, 0, maxScrollTop),
            behavior,
        });
    }

    queueLayoutViewportScrollRestore(anchor);
    return true;
}

function scrollShellTabButtonIntoView(nav, button, { smooth = false } = {}) {
    if (!(nav instanceof HTMLElement) || !(button instanceof HTMLElement)) {
        return;
    }

    if (!isActuallyVisible(button)) {
        return;
    }

    const navRect = nav.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    const behavior = smooth && !prefersReducedMotion() ? 'smooth' : 'auto';

    if (nav.getAttribute('aria-orientation') === 'vertical') {
        const topOverflow = buttonRect.top - navRect.top;
        const bottomOverflow = buttonRect.bottom - navRect.bottom;
        if (topOverflow >= 0 && bottomOverflow <= 0) {
            return;
        }
        nav.scrollBy({ top: topOverflow < 0 ? topOverflow : bottomOverflow, behavior });
        return;
    }

    const leftOverflow = buttonRect.left - navRect.left;
    const rightOverflow = buttonRect.right - navRect.right;

    if (leftOverflow >= 0 && rightOverflow <= 0) {
        return;
    }

    nav.scrollBy({
        left: leftOverflow < 0 ? leftOverflow : rightOverflow,
        behavior,
    });
}

function isTouchOnlyDesktopViewport() {
    const hasHover = window.matchMedia('(hover: hover), (any-hover: hover)').matches;
    const hasFinePointer = window.matchMedia('(pointer: fine), (any-pointer: fine)').matches;
    const isTouchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;

    return isTouchMac || (navigator.maxTouchPoints > 0 && !hasHover && !hasFinePointer);
}

function canResizeDesktopShells() {
    return !isMobileViewport() && !isTouchOnlyDesktopViewport();
}

function readFiniteViewportNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function getLayoutViewportSize() {
    const doc = document.documentElement;
    const fallbackWidth = window.innerWidth || doc?.clientWidth || 0;
    const fallbackHeight = window.innerHeight || doc?.clientHeight || 0;

    const width = Math.max(0, Math.round(readFiniteViewportNumber(fallbackWidth, 0)));
    const height = Math.max(0, Math.round(readFiniteViewportNumber(fallbackHeight, 0)));

    return {
        width,
        height,
        left: 0,
        top: 0,
        right: width,
        bottom: height,
    };
}

function getVisualViewportSize(fallbackViewport = getLayoutViewportSize()) {
    const visualViewport = window.visualViewport;
    const fallbackWidth = fallbackViewport.width;
    const fallbackHeight = fallbackViewport.height;
    const width = Math.max(0, Math.round(readFiniteViewportNumber(visualViewport?.width, fallbackWidth)));
    const height = Math.max(0, Math.round(readFiniteViewportNumber(visualViewport?.height, fallbackHeight)));

    return {
        width,
        height,
        left: Math.max(0, Math.round(readFiniteViewportNumber(visualViewport?.offsetLeft, 0))),
        top: Math.max(0, Math.round(readFiniteViewportNumber(visualViewport?.offsetTop, 0))),
        right: width,
        bottom: height,
    };
}

function isEditableElement(element) {
    return element instanceof HTMLElement
        && (['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) || element.isContentEditable);
}

function isMobileShellPanelEditableElement(element) {
    return isEditableElement(element)
        && Boolean(element.closest('#left-nav-panel, #user-settings-block, .sb-shell-root, #right-nav-panel'));
}

function isChatComposerEditableElement(element) {
    return isEditableElement(element)
        && Boolean(element.closest('#send_textarea, #send_form, #form_sheld'));
}

function hasOpenMobileShellDrawer() {
    return getMobileShellBoundDrawers().some(drawer => drawer.classList.contains('openDrawer'));
}

function shouldUseStableIOSPanelViewport(layoutViewport, visualViewportSize) {
    if (!isIOSWebKitPlatform() || !isVisualViewportKeyboardOpen(layoutViewport, visualViewportSize)) {
        return false;
    }

    if (isMobileViewport() && !isLegacyIOSWebKitPlatform()) {
        return false;
    }

    const activeElement = document.activeElement;
    if (isChatComposerEditableElement(activeElement)) {
        return false;
    }

    return isMobileShellPanelEditableElement(activeElement) || hasOpenMobileShellDrawer();
}

const MOBILE_COMPOSER_KEYBOARD_PAN_EPSILON_PX = 8;
const MOBILE_COMPOSER_KEYBOARD_PRESHIFT_WINDOW_MS = 700;
const MOBILE_IOS_KEYBOARD_MIN_HEIGHT_PX = 80;

let nnLastIOSKeyboardHeight = 0;
let nnComposerKeyboardPreShiftDeadline = 0;
let nnComposerKeyboardSettleTimer = 0;

function isVisualViewportKeyboardOpen(layoutViewport = getLayoutViewportSize(), visualViewportSize = getVisualViewportSize(layoutViewport)) {
    const keyboardHeight = Math.max(0, layoutViewport.height - visualViewportSize.height);
    return keyboardHeight > MOBILE_IOS_KEYBOARD_MIN_HEIGHT_PX || visualViewportSize.top > 2;
}

/**
 * Neconyan: old iOS versions can force-scroll the document to reveal the
 * composer caret. Shrink the stable shell by the keyboard height before that
 * reveal while preserving the modern viewport behavior on iOS 26 and newer.
 */
function getComposerKeyboardInset(layoutViewport, visualViewportSize) {
    if (!isLegacyIOSWebKitPlatform() || !isMobileViewport()) {
        return 0;
    }

    const keyboardHeight = Math.max(0, layoutViewport.height - visualViewportSize.height);
    if (keyboardHeight > MOBILE_IOS_KEYBOARD_MIN_HEIGHT_PX) {
        nnLastIOSKeyboardHeight = keyboardHeight;
    }

    if (!isChatComposerEditableElement(document.activeElement)) {
        return 0;
    }

    const withinPreShiftWindow = Date.now() < nnComposerKeyboardPreShiftDeadline;

    if (isVisualViewportKeyboardOpen(layoutViewport, visualViewportSize)) {
        // Do not shrink after Safari has already panned, which would recreate
        // the empty space below the escaped composer.
        if (visualViewportSize.top > MOBILE_COMPOSER_KEYBOARD_PAN_EPSILON_PX) {
            return 0;
        }

        return withinPreShiftWindow ? Math.max(keyboardHeight, nnLastIOSKeyboardHeight) : keyboardHeight;
    }

    return withinPreShiftWindow ? nnLastIOSKeyboardHeight : 0;
}

function handleComposerKeyboardFocusIn(event) {
    if (!isLegacyIOSWebKitPlatform() || !isMobileViewport()) {
        return;
    }

    if (isChatComposerEditableElement(event.target)) {
        nnComposerKeyboardPreShiftDeadline = Date.now() + MOBILE_COMPOSER_KEYBOARD_PRESHIFT_WINDOW_MS;
        window.clearTimeout(nnComposerKeyboardSettleTimer);
        nnComposerKeyboardSettleTimer = window.setTimeout(
            () => queueMobileViewportStateSync(nnMobileShellLifecycle.viewportSync.kind.GEOMETRY),
            MOBILE_COMPOSER_KEYBOARD_PRESHIFT_WINDOW_MS + 50,
        );
    }

    queueMobileViewportStateSync(nnMobileShellLifecycle.viewportSync.kind.GEOMETRY);
}

function handleMobileKeyboardFocusOut() {
    if (!isLegacyIOSWebKitPlatform() || !isMobileViewport()) {
        return;
    }

    queueMobileViewportStateSync(nnMobileShellLifecycle.viewportSync.kind.GEOMETRY);
}

function syncIOSKeyboardBottomInset() {
    const root = document.documentElement;
    let bottomInset = 0;
    let composerControlsActive = false;

    if (isIOSWebKitPlatform()) {
        const layoutViewport = getLayoutViewportSize();
        const visualViewportSize = getVisualViewportSize(layoutViewport);

        if (isVisualViewportKeyboardOpen(layoutViewport, visualViewportSize)) {
            if (isMobileViewport() && !isLegacyIOSWebKitPlatform()) {
                composerControlsActive = isChatComposerEditableElement(document.activeElement);
            } else {
                bottomInset = Math.max(0, Math.round(layoutViewport.height - visualViewportSize.top - visualViewportSize.height));
            }
        }
    }

    const value = `${bottomInset}px`;
    if (root.style.getPropertyValue('--sb-ios-keyboard-bottom-inset') !== value) {
        root.style.setProperty('--sb-ios-keyboard-bottom-inset', value);
    }

    // Neconyan: the <=768px shell CSS consumes the inset var directly; wide
    // viewports (iPadOS desktop-mode Safari) gate the padding on this class so
    // desktop layouts only pick it up while the software keyboard is open.
    root.classList.toggle('sb-ios-keyboard-inset-active', bottomInset > 0);
    root.classList.toggle('sb-ios-composer-keyboard-controls-active', composerControlsActive);
}

function getShellViewportSize() {
    const layoutViewport = getLayoutViewportSize();
    const visualViewportSize = getVisualViewportSize(layoutViewport);

    const composerKeyboardInset = getComposerKeyboardInset(layoutViewport, visualViewportSize);
    if (composerKeyboardInset > 0) {
        const height = Math.max(0, layoutViewport.height - composerKeyboardInset);
        return { ...layoutViewport, height, bottom: height };
    }

    // Older iOS and wide iPad panels retain the stable layout; modern phone
    // panels fit the visible viewport without a second keyboard-sized reserve.
    if (shouldUseStableIOSPanelViewport(layoutViewport, visualViewportSize)) {
        return layoutViewport;
    }

    return visualViewportSize;
}

function syncShellViewportBounds() {
    if (nnIsSyncingRailActions) {
        return;
    }

    const root = document.documentElement;
    const viewportSize = getShellViewportSize();
    const topOffset = Math.max(0, Math.round(getResolvedShellTopbarOffset()));
    const composerKeyboardInset = getComposerKeyboardInset(getLayoutViewportSize(), getVisualViewportSize());
    const setRootViewportProperty = (property, value) => {
        if (root.style.getPropertyValue(property) !== value) {
            root.style.setProperty(property, value);
        }
    };

    setRootViewportProperty('--sb-shell-viewport-height', `${viewportSize.height}px`);
    setRootViewportProperty('--sb-shell-measured-top-offset', `${topOffset}px`);
    setRootViewportProperty('--sb-shell-available-height', `${Math.max(0, viewportSize.height - topOffset)}px`);
    // Neconyan: Safari can pan the visible viewport without resizing it.
    setRootViewportProperty('--sb-shell-viewport-top', `${viewportSize.top}px`);

    // Neconyan: browser-fixes.js may reset document scroll mid-edit once the
    // legacy shell has moved the focused composer above the keyboard.
    const keyboardInsetActive = composerKeyboardInset > 0;
    if (root.classList.contains('sb-ios-composer-keyboard-inset-active') !== keyboardInsetActive) {
        root.classList.toggle('sb-ios-composer-keyboard-inset-active', keyboardInsetActive);
    }
}

function getMobileFocusedInputScroller(target) {
    if (!(target instanceof HTMLElement)) {
        return null;
    }

    // Shell construction retains compatibility wrappers inside the real panel
    // scroller. Prefer the outer scroll owner, otherwise scroll legacy drawers.
    const shellScroller = target.closest('.sb-shell-panel-scroller');
    if (shellScroller instanceof HTMLElement) {
        return shellScroller;
    }

    const legacyScroller = target.closest('.scrollableInner, .scrollableInnerFull');
    return legacyScroller instanceof HTMLElement ? legacyScroller : null;
}

function syncMobileFocusedInputScroll(target = document.activeElement) {
    if (!isMobileViewport() || !(target instanceof HTMLElement) || target !== document.activeElement || !isEditableElement(target)) {
        return;
    }

    const scroller = getMobileFocusedInputScroller(target);
    if (!scroller) {
        return;
    }

    // visualViewport tracks the keyboard: top grows and height shrinks as the
    // keyboard rises, so (top + height) is the bottom of the visible area.
    const layoutViewport = getLayoutViewportSize();
    const viewportSize = getVisualViewportSize(layoutViewport);

    if (!isVisualViewportKeyboardOpen(layoutViewport, viewportSize)) {
        return;
    }

    const viewportBottom = viewportSize.top + viewportSize.height;
    const rect = target.getBoundingClientRect();
    const overflow = rect.bottom - viewportBottom + 16;

    if (overflow > 0) {
        scroller.scrollTop += overflow;
    }
}

let nnMobileFocusedInputScrollTimer = null;
let nnMobileFocusedInputScrollFrameId = 0;

function coalesceMobileKeyboardFrame(currentFrameId, run) {
    if (currentFrameId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(currentFrameId);
    }

    return window.requestAnimationFrame(() => {
        run();
    });
}

function syncScheduledMobileFocusedInput(target) {
    // Focus can move between the event and the frame or settle timer, so follow
    // whichever editable field is current then.
    const activeTarget = document.activeElement;
    const nextTarget = activeTarget instanceof HTMLElement && activeTarget !== target
        ? activeTarget
        : target;
    syncMobileFocusedInputScroll(nextTarget);
}

/**
 * Neconyan: on mobile the body is fixed/clip, so the browser cannot scroll a
 * focused input above the virtual keyboard the way a normal page would. Follow
 * the keyboard's visual viewport updates until Safari finishes its animation.
 * Only one frame and one settle timer stay pending.
 */
function scheduleMobileFocusedInputScroll(event) {
    const target = event?.target instanceof HTMLElement && isEditableElement(event.target)
        ? event.target
        : document.activeElement;

    if (!(target instanceof HTMLElement)) {
        return;
    }

    nnMobileFocusedInputScrollFrameId = coalesceMobileKeyboardFrame(nnMobileFocusedInputScrollFrameId, () => {
        nnMobileFocusedInputScrollFrameId = 0;
        syncScheduledMobileFocusedInput(target);
    });

    if (nnMobileFocusedInputScrollTimer !== null) {
        window.clearTimeout(nnMobileFocusedInputScrollTimer);
    }

    nnMobileFocusedInputScrollTimer = window.setTimeout(() => {
        nnMobileFocusedInputScrollTimer = null;
        const timeoutFrameId = nnMobileFocusedInputScrollFrameId;
        nnMobileFocusedInputScrollFrameId = 0;
        if (timeoutFrameId && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(timeoutFrameId);
        }
        syncScheduledMobileFocusedInput(target);
    }, 360);
}

const MOBILE_POPUP_KEYBOARD_CLEARANCE_PX = 16;

function getMobilePopupDialogForKeyboard(element) {
    if (!(element instanceof HTMLElement)) {
        return null;
    }

    const dialog = element.closest('dialog.popup');
    return dialog instanceof HTMLElement && dialog.open ? dialog : null;
}

function clearMobilePopupKeyboardShift(dialog) {
    if (!(dialog instanceof HTMLElement)) {
        return;
    }

    const scroller = dialog.querySelector('[data-sb-keyboard-max-height]');
    if (scroller instanceof HTMLElement) {
        const previousMaxHeight = scroller.dataset.sbKeyboardMaxHeight;
        if (previousMaxHeight) {
            scroller.style.maxHeight = previousMaxHeight;
        } else {
            scroller.style.removeProperty('max-height');
        }
        delete scroller.dataset.sbKeyboardMaxHeight;
    }

    if (dialog.dataset.sbKeyboardStyle !== undefined) {
        dialog.style.cssText = dialog.dataset.sbKeyboardStyle;
    }

    delete dialog.dataset.sbKeyboardAdjusted;
    delete dialog.dataset.sbKeyboardStyle;
}

function clearAllMobilePopupKeyboardShifts(except = null) {
    for (const dialog of document.querySelectorAll('dialog.popup[data-sb-keyboard-adjusted]')) {
        if (dialog !== except) {
            clearMobilePopupKeyboardShift(dialog);
        }
    }
}

/**
 * Neconyan: popup dialogs are centered against the layout viewport, which
 * does not shrink with the virtual keyboard (interactive-widget=resizes-visual).
 * When a focused popup input sits behind the keyboard, the browser pans the
 * visual viewport to reveal it, pushing the top bar off screen (e.g. the
 * connection profile name popup). Anchor the popup to the measured visible
 * area and cap it there, then scroll its content so the browser never needs
 * to pan. Position comes from visualViewport alone: measuring the dialog to
 * offset it reads a stale rect while the open/keyboard animations run.
 */
function syncMobilePopupKeyboardShift() {
    const activeElement = document.activeElement;
    const dialog = isMobileViewport() && isEditableElement(activeElement)
        ? getMobilePopupDialogForKeyboard(activeElement)
        : null;

    clearAllMobilePopupKeyboardShifts(dialog);

    if (!dialog) {
        return;
    }

    const layoutViewport = getLayoutViewportSize();
    const viewportSize = getVisualViewportSize(layoutViewport);

    if (!isVisualViewportKeyboardOpen(layoutViewport, viewportSize)) {
        clearMobilePopupKeyboardShift(dialog);
        return;
    }

    // Measure without the current shift so a shrinking keyboard relaxes it.
    clearMobilePopupKeyboardShift(dialog);

    // visualViewport tracks the keyboard: top grows and height shrinks as the
    // keyboard rises, so (top + height) is the bottom of the visible area.
    const viewportBottom = viewportSize.top + viewportSize.height;
    // A keyboard rising from the bottom edge also hides the home indicator,
    // so the bottom safe area no longer needs reserving above it.
    const keyboardCoversBottom = layoutViewport.height - viewportBottom > MOBILE_IOS_KEYBOARD_MIN_HEIGHT_PX;
    // Full-screen sheets (--sb-popup-fills-screen: 1) already pad themselves
    // clear of the status bar, so they take the whole visible area instead of
    // stacking a second safe-area gap on top of their own padding.
    const fillsScreen = getComputedStyle(dialog).getPropertyValue('--sb-popup-fills-screen').trim() === '1';
    const edgeClearance = `${MOBILE_POPUP_KEYBOARD_CLEARANCE_PX}px`;
    const topClearance = fillsScreen ? '0px' : `max(${edgeClearance}, env(safe-area-inset-top, 0px))`;
    const bottomClearance = fillsScreen
        ? '0px'
        : keyboardCoversBottom ? edgeClearance : `max(${edgeClearance}, env(safe-area-inset-bottom, 0px))`;
    const availableHeight = `calc(${viewportSize.height}px - ${topClearance} - ${bottomClearance})`;
    const scroller = activeElement.closest('.popup-body, .popup-content');

    dialog.dataset.sbKeyboardStyle = dialog.style.cssText;
    dialog.dataset.sbKeyboardAdjusted = 'true';
    // A modal dialog is fixed to the layout viewport with inset 0 and auto
    // margins, so bottom: auto drops the vertical centering while top pins it
    // to the visible area. Horizontal centering is untouched.
    dialog.style.setProperty('top', `calc(${viewportSize.top}px + ${topClearance})`, 'important');
    dialog.style.setProperty('bottom', 'auto', 'important');
    dialog.style.setProperty('min-height', '0', 'important');
    dialog.style.setProperty('max-height', availableHeight, 'important');
    if (keyboardCoversBottom) {
        dialog.style.setProperty('--sb-popup-safe-area-bottom', '0px');
    }

    if (scroller instanceof HTMLElement) {
        scroller.dataset.sbKeyboardMaxHeight = scroller.style.maxHeight;
        scroller.style.maxHeight = availableHeight;

        // The scroller can end above the keyboard (popup buttons sit below
        // it), so reveal the field inside whichever edge is higher.
        const visibleBottom = Math.min(viewportBottom, scroller.getBoundingClientRect().bottom);
        const scrollOverflow = activeElement.getBoundingClientRect().bottom + MOBILE_POPUP_KEYBOARD_CLEARANCE_PX - visibleBottom;
        if (scrollOverflow > 0) {
            scroller.scrollTop += scrollOverflow;
        }
    }
}

let nnMobilePopupKeyboardSyncTimer = 0;
let nnMobilePopupKeyboardSyncFrameId = 0;

function scheduleMobilePopupKeyboardSync() {
    nnMobilePopupKeyboardSyncFrameId = coalesceMobileKeyboardFrame(nnMobilePopupKeyboardSyncFrameId, () => {
        nnMobilePopupKeyboardSyncFrameId = 0;
        syncMobilePopupKeyboardShift();
    });
    window.clearTimeout(nnMobilePopupKeyboardSyncTimer);
    // Run again after the keyboard animation / visualViewport resize settles.
    // iOS takes ~300ms to finish raising the keyboard and panning back.
    nnMobilePopupKeyboardSyncTimer = window.setTimeout(() => {
        nnMobilePopupKeyboardSyncTimer = 0;
        const timeoutFrameId = nnMobilePopupKeyboardSyncFrameId;
        nnMobilePopupKeyboardSyncFrameId = 0;
        if (timeoutFrameId && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(timeoutFrameId);
        }
        syncMobilePopupKeyboardShift();
    }, 400);
}

function getMobileShellBoundDrawers() {
    // Looked up by id and class name rather than a selector search of the whole page,
    // which cost a few milliseconds each time and runs several times per page open.
    return Array.from(new Set([
        document.getElementById('left-nav-panel'),
        document.getElementById('user-settings-block'),
        ...document.getElementsByClassName('sb-shell-root'),
        document.getElementById('right-nav-panel'),
    ])).filter(drawer => drawer instanceof HTMLElement);
}

function applyMobileDrawerBoundsDecision(drawer, decision) {
    if (!(drawer instanceof HTMLElement) || !decision) {
        return;
    }

    if (decision.action === nnMobileShellLifecycle.drawerBounds.action.BIND) {
        drawer.dataset.sbMobileViewportBound = 'true';
    } else if (decision.action === nnMobileShellLifecycle.drawerBounds.action.CLEAR) {
        delete drawer.dataset.sbMobileViewportBound;
    }

    for (const property of decision.styleRemovals) {
        if (drawer.style.getPropertyValue(property) || drawer.style.getPropertyPriority(property)) {
            drawer.style.removeProperty(property);
        }
    }

    for (const { property, value, priority } of decision.styleWrites) {
        if (drawer.style.getPropertyValue(property) !== value || drawer.style.getPropertyPriority(property) !== priority) {
            drawer.style.setProperty(property, value, priority);
        }
    }
}

function syncMobileShellDrawerBounds() {
    const drawers = getMobileShellBoundDrawers();

    if (!drawers.length) {
        return;
    }

    const mobileViewport = isMobileViewport();
    const viewportSize = mobileViewport ? getShellViewportSize() : null;
    const baseTopOffset = mobileViewport ? getResolvedShellTopbarOffset() : 0;

    const decisions = drawers.map(drawer => {
        const isOpen = drawer.classList.contains('openDrawer');
        const drawerStyles = mobileViewport && isOpen ? window.getComputedStyle(drawer) : null;

        return nnMobileShellLifecycle.drawerBounds.resolveBounds({
            isMobileViewport: mobileViewport,
            isOpen,
            isViewportBound: drawer.dataset.sbMobileViewportBound === 'true',
            viewportHeight: viewportSize?.height ?? 0,
            viewportTop: viewportSize?.top ?? 0,
            baseTopOffset,
            shellGap: drawerStyles ? Number.parseFloat(drawerStyles.getPropertyValue('--sb-mobile-shell-gap')) || 0 : 0,
        });
    });
    drawers.forEach((drawer, index) => applyMobileDrawerBoundsDecision(drawer, decisions[index]));
}

let nnMobileShellDrawerBoundsFrameId = 0;
let nnMobileShellDrawerBoundsFollowupId = 0;

function queueMobileShellDrawerBoundsSync() {
    const schedule = nnMobileShellLifecycle.viewportSync.resolveDrawerBoundsSchedule({
        isMobileViewport: isMobileViewport(),
        hasAnimationFrame: typeof window.requestAnimationFrame === 'function',
        followupDelayMs: NN_MOBILE_VIEWPORT_RESET_FOLLOWUP_MS,
    });

    if (!schedule.shouldSchedule) {
        return;
    }

    if (nnMobileShellDrawerBoundsFrameId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(nnMobileShellDrawerBoundsFrameId);
        nnMobileShellDrawerBoundsFrameId = 0;
    }
    if (nnMobileShellDrawerBoundsFollowupId) {
        window.clearTimeout(nnMobileShellDrawerBoundsFollowupId);
        nnMobileShellDrawerBoundsFollowupId = 0;
    }

    const sync = () => {
        nnMobileShellDrawerBoundsFrameId = 0;
        syncShellViewportBounds();
        syncMobileShellDrawerBounds();
    };

    if (schedule.useAnimationFrame) {
        nnMobileShellDrawerBoundsFrameId = window.requestAnimationFrame(sync);
    } else {
        sync();
    }

    nnMobileShellDrawerBoundsFollowupId = window.setTimeout(() => {
        nnMobileShellDrawerBoundsFollowupId = 0;
        sync();
    }, schedule.followupDelayMs);
}

function isMovingUIActive() {
    return document.body?.classList.contains('movingUI') ?? false;
}

function isDesktopResizableShell(shellKey) {
    return shellKey === 'left' || shellKey === 'right' || shellKey === 'characters';
}

function getShellSizingKey(shellKey) {
    return ['left', 'right', 'characters'].includes(shellKey) ? 'right' : shellKey;
}

function getShellAccountStorage() {
    const storage = getSillyTavernContext()?.accountStorage;

    if (!storage || typeof storage.getState !== 'function') {
        return null;
    }

    try {
        // Called once per settings drawer at startup; copying the whole state here cost about a second on phones.
        if (typeof storage.hasItem === 'function') {
            return storage.hasItem(NN_ACCOUNT_STORAGE_READY_MARKER) ? storage : null;
        }

        const snapshot = storage.getState();
        return snapshot && Object.hasOwn(snapshot, NN_ACCOUNT_STORAGE_READY_MARKER) ? storage : null;
    } catch {
        return null;
    }
}

function getPersistentStorageItem(key) {
    if (!key) {
        return null;
    }

    const localValue = safeGetItem(key);
    const accountStorage = getShellAccountStorage();
    const accountValue = accountStorage ? accountStorage.getItem(key) : null;

    if (accountValue !== null) {
        if (accountValue !== localValue) {
            safeSetItem(key, accountValue);
        }

        return accountValue;
    }

    if (localValue !== null && accountStorage) {
        accountStorage.setItem(key, localValue);
    }

    return localValue;
}

function setPersistentStorageItem(key, value) {
    if (!key) {
        return;
    }

    safeSetItem(key, value);
    getShellAccountStorage()?.setItem(key, value);
}

function getPersistedShellSize(shellKey) {
    const storageKey = getShellSizeStorageKey(shellKey);

    if (!storageKey) {
        return null;
    }

    const localSize = normalizeShellSize(safeGetItem(storageKey));
    const accountStorage = getShellAccountStorage();
    const accountSize = accountStorage ? normalizeShellSize(accountStorage.getItem(storageKey)) : null;

    if (accountSize) {
        if (!areShellSizesEqual(localSize, accountSize)) {
            safeSetItem(storageKey, JSON.stringify(accountSize));
        }

        return accountSize;
    }

    if (localSize && accountStorage) {
        accountStorage.setItem(storageKey, JSON.stringify(localSize));
    }

    return localSize;
}

function hydratePersistedShellSizes() {
    const persistedSize = getPersistedShellSize('right') ?? getPersistedShellSize('left');

    if (persistedSize) {
        nnState.shellSizing.overrides.left = persistedSize;
        nnState.shellSizing.overrides.right = persistedSize;
    }
}

function getResolvedShellTopbarOffset() {
    const docEl = document.documentElement;
    const docTop = (docEl instanceof HTMLElement && docEl.getClientRects().length > 0)
        ? Math.max(0, Math.round(readFiniteViewportNumber(docEl.getBoundingClientRect().top, 0)))
        : 0;

    // Neconyan: on mobile the shell's own rect.top is driven by the very
    // CSS var this function feeds back into (--sb-shell-measured-top-offset),
    // so reading it creates a feedback loop. If an overscroll momentarily
    // displaces the shell (e.g. iOS rubber-band), the displaced value is
    // written back, the shell is pushed further, and the chat goes blank
    // even after the page snaps back. Stay off #sheld on mobile.
    const isMobileViewportLike = isMobileViewport() || isTouchOnlyDesktopViewport();
    const fallbackTopOffset = (() => {
        const topbarOffset = Number.parseFloat(
            window.getComputedStyle(document.documentElement).getPropertyValue('--sb-topbar-layout-offset'),
        );
        return Number.isFinite(topbarOffset) ? topbarOffset : 0;
    })();

    if (!isMobileViewportLike) {
        const chatShell = document.getElementById('sheld');
        if (chatShell instanceof HTMLElement && chatShell.getClientRects().length > 0) {
            const chatRect = chatShell.getBoundingClientRect();
            if (Number.isFinite(chatRect.top)) {
                const offset = chatRect.top - docTop;
                if (offset > 0) {
                    return offset;
                }
            }
        }
    }

    const topBar = document.getElementById('top-bar');
    if (topBar instanceof HTMLElement && topBar.getClientRects().length > 0) {
        const topBarRect = topBar.getBoundingClientRect();
        if (Number.isFinite(topBarRect.bottom)) {
            const offset = topBarRect.bottom - docTop;
            if (offset > 0) {
                return offset;
            }
        }
    }

    return fallbackTopOffset;
}

function getShellViewportTop(root, viewportSize = getShellViewportSize()) {
    let top = getResolvedShellTopbarOffset();

    if (root instanceof HTMLElement && root.classList.contains('openDrawer') && root.getClientRects().length > 0) {
        const rect = root.getBoundingClientRect();
        if (Number.isFinite(rect.top)) {
            top = rect.top;
        }
    }

    return clampNumber(Math.round(top), viewportSize.top, viewportSize.bottom);
}

function getChatViewportWidth(viewportSize = getShellViewportSize()) {
    const chatShell = document.getElementById('sheld');

    if (chatShell instanceof HTMLElement && chatShell.getClientRects().length > 0) {
        const rect = chatShell.getBoundingClientRect();
        const visibleWidth = Math.min(rect.right, viewportSize.right) - Math.max(rect.left, viewportSize.left);

        if (Number.isFinite(visibleWidth) && visibleWidth > 0) {
            return Math.round(visibleWidth);
        }
    }

    const sheldWidthStr = window.getComputedStyle(document.documentElement).getPropertyValue('--sheldWidth').trim();
    const sheldWidthValue = Number.parseFloat(sheldWidthStr);

    if (!Number.isFinite(sheldWidthValue)) {
        return viewportSize.width;
    }

    if (sheldWidthStr.endsWith('px')) {
        return Math.round(sheldWidthValue);
    }

    return Math.round((sheldWidthValue / 100) * viewportSize.width);
}

function isShellSnapToChatWidthEnabled(shellKey) {
    return Boolean(nnState.shellSizing.snapToChatWidth)
        && isDesktopResizableShell(shellKey)
        && !isMobileViewport();
}

function getShellSizeStorageKey(shellKey) {
    const sizingKey = getShellSizingKey(shellKey);

    if (sizingKey === 'left') {
        return NN_STORAGE_KEYS.leftShellSize;
    }

    if (sizingKey === 'right') {
        return NN_STORAGE_KEYS.rightShellSize;
    }

    return '';
}

function getDesktopShellDimensions(shellKey = '') {
    const viewportSize = getShellViewportSize();
    const viewportWidth = viewportSize.width;
    const viewportHeight = viewportSize.height;
    const maxShellWidth = shellKey === 'right' ? Math.min(NN_DESKTOP_SHELL_LAYOUT.maxWidth, 760) : NN_DESKTOP_SHELL_LAYOUT.maxWidth;

    if (isShellSnapToChatWidthEnabled(shellKey)) {
        const snappedWidth = clampNumber(
            getChatViewportWidth(viewportSize),
            Math.min(NN_DESKTOP_SHELL_LAYOUT.minWidth, viewportWidth),
            viewportWidth,
        );

        return {
            width: snappedWidth,
            maxWidth: snappedWidth,
        };
    }

    if (
        ['left', 'right'].includes(shellKey)
        && viewportWidth >= NN_DESKTOP_SHELL_LAYOUT.laptopViewportMin
        && viewportWidth <= NN_DESKTOP_SHELL_LAYOUT.laptopViewportMax
    ) {
        const laptopWidth = clampNumber(
            viewportWidth * NN_DESKTOP_SHELL_LAYOUT.laptopRatio,
            NN_DESKTOP_SHELL_LAYOUT.laptopMinWidth,
            NN_DESKTOP_SHELL_LAYOUT.laptopMaxWidth,
        );
        const maxWidth = Math.max(0, viewportWidth - NN_DESKTOP_SHELL_LAYOUT.laptopGutter);
        const resolvedWidth = Math.min(laptopWidth, maxWidth);

        return {
            width: resolvedWidth,
            maxWidth: resolvedWidth,
        };
    }

    if (isMobileViewport() || (viewportHeight <= NN_DESKTOP_SHELL_LAYOUT.fullWidthMaxHeight && shellKey !== 'characters')) {
        return {
            width: viewportWidth,
            maxWidth: viewportWidth,
        };
    }

    if (viewportWidth <= NN_DESKTOP_SHELL_LAYOUT.compactViewportWidth) {
        const compactWidth = Math.max(0, Math.min(NN_DESKTOP_SHELL_LAYOUT.compactMaxWidth, viewportWidth - NN_DESKTOP_SHELL_LAYOUT.compactGap));
        return {
            width: compactWidth,
            maxWidth: compactWidth,
        };
    }

    // Neconyan: cap shell width to the active chat width (--sheldWidth) so settings
    // panels narrow when the user reduces the chat width, matching standard ST behaviour.
    const sheldWidthStr = window.getComputedStyle(document.documentElement).getPropertyValue('--sheldWidth').trim();
    const sheldWidthVw = parseFloat(sheldWidthStr);
    const chatWidthPx = Number.isFinite(sheldWidthVw) ? Math.round((sheldWidthVw / 100) * viewportWidth) : viewportWidth;
    const desiredWidth = clampNumber(
        Math.min(viewportWidth * NN_DESKTOP_SHELL_LAYOUT.ratio, chatWidthPx),
        NN_DESKTOP_SHELL_LAYOUT.minWidth,
        maxShellWidth,
    );
    const gutter = clampNumber(
        viewportWidth * NN_DESKTOP_SHELL_LAYOUT.gutterRatio,
        NN_DESKTOP_SHELL_LAYOUT.gutterMin,
        NN_DESKTOP_SHELL_LAYOUT.gutterMax,
    );
    const maxWidth = Math.max(0, viewportWidth - gutter);
    const resolvedWidth = Math.min(desiredWidth, maxWidth);

    return {
        width: resolvedWidth,
        maxWidth: resolvedWidth,
    };
}

function getDesktopShellResizeBounds(shellKey = '') {
    const viewportSize = getShellViewportSize();
    const viewportWidth = Math.max(0, Math.round(viewportSize.width));
    const viewportHeight = Math.max(0, Math.round(viewportSize.height));
    const root = isDesktopResizableShell(shellKey) ? getResizableShellRoot(shellKey) : null;
    const shellTop = getShellViewportTop(root, viewportSize);
    const defaultDimensions = getDesktopShellDimensions(shellKey);
    const defaultWidth = Math.max(0, Math.min(Math.round(defaultDimensions.width), viewportWidth));
    const snapWidth = isShellSnapToChatWidthEnabled(shellKey) ? defaultWidth : null;
    const maxHeight = Math.max(0, Math.round(viewportHeight - shellTop - NN_DESKTOP_SHELL_RESIZE.bottomGap));

    return {
        defaultWidth,
        defaultHeight: maxHeight,
        minWidth: snapWidth ?? Math.min(NN_DESKTOP_SHELL_RESIZE.minWidth, viewportWidth),
        maxWidth: snapWidth ?? viewportWidth,
        minHeight: Math.min(NN_DESKTOP_SHELL_RESIZE.minHeight, maxHeight),
        maxHeight,
    };
}

function clampShellSize(size, bounds = getDesktopShellResizeBounds()) {
    const normalizedSize = normalizeShellSize(size);

    if (!normalizedSize) {
        return null;
    }

    return {
        width: clampNumber(normalizedSize.width, bounds.minWidth, bounds.maxWidth),
        height: clampNumber(normalizedSize.height, bounds.minHeight, bounds.maxHeight),
    };
}

function areShellSizesEqual(left, right) {
    return Boolean(left) && Boolean(right)
        && left.width === right.width
        && left.height === right.height;
}

function getShellSizeOverride(shellKey) {
    return isDesktopResizableShell(shellKey) ? nnState.shellSizing.overrides.right ?? nnState.shellSizing.overrides.left ?? null : null;
}

function setShellSizeOverride(shellKey, size, { persist = true } = {}) {
    if (!isDesktopResizableShell(shellKey)) {
        return null;
    }

    const nextSize = clampShellSize(size, getDesktopShellResizeBounds(shellKey));

    nnState.shellSizing.overrides.left = nextSize;
    nnState.shellSizing.overrides.right = nextSize;

    if (!persist) {
        return nextSize;
    }

    const accountStorage = getShellAccountStorage();
    const storageKeys = [NN_STORAGE_KEYS.leftShellSize, NN_STORAGE_KEYS.rightShellSize];

    if (nextSize) {
        const serializedSize = JSON.stringify(nextSize);
        for (const storageKey of storageKeys) {
            safeSetItem(storageKey, serializedSize);
            accountStorage?.setItem(storageKey, serializedSize);
        }
    } else {
        for (const storageKey of storageKeys) {
            safeRemoveItem(storageKey);
            accountStorage?.removeItem(storageKey);
        }
    }

    return nextSize;
}

function applyDesktopShellSize(root, size) {
    root.style.setProperty('width', `${size.width}px`, 'important');
    root.style.setProperty('max-width', `${size.width}px`, 'important');
    root.style.setProperty('height', `${size.height}px`, 'important');
    root.style.setProperty('max-height', `${size.height}px`, 'important');
    root.dataset.sbShellInlineSize = 'true';
}

function clearDesktopShellSize(root) {
    root.style.removeProperty('width');
    root.style.removeProperty('max-width');
    root.style.removeProperty('height');
    root.style.removeProperty('max-height');
    delete root.dataset.sbShellInlineSize;
}

let nnDesktopShellSizingWidth = null;

function syncDesktopShellSizing() {
    if (nnIsSyncingRailActions) {
        return;
    }

    hydratePersistedShellSizes();

    const resizingEnabled = canResizeDesktopShells();
    const neconyanDocking = document.body?.classList.contains('neconyan') && !isMobileViewport();

    for (const shellKey of ['left', 'right', 'characters']) {
        const root = shellKey === 'characters'
            ? getCharacterPanel()
            : document.getElementById(getShellConfig(shellKey).rootPanelId);
        if (!(root instanceof HTMLElement)) {
            continue;
        }

        if (isMobileViewport()) {
            clearDesktopShellSize(root);
            root.classList.remove('sb-shell-can-resize');
            syncShellResizeHandleValue(shellKey, null);
            continue;
        }

        if (neconyanDocking) {
            clearDesktopShellSize(root);
            root.classList.remove('sb-shell-can-resize');
            syncShellResizeHandleValue(shellKey, null);
            continue;
        }

        if (shellKey === 'characters' && isMovingUIActive()) {
            if (root.dataset.sbShellInlineSize === 'true') {
                clearDesktopShellSize(root);
            }

            root.classList.remove('sb-shell-can-resize');
            syncShellResizeHandleValue(shellKey, null);
            continue;
        }

        const { width } = getDesktopShellDimensions(shellKey);
        const bounds = getDesktopShellResizeBounds(shellKey);
        let sizeToApply = {
            width,
            height: bounds.defaultHeight,
        };

        const storedOverride = getShellSizeOverride(shellKey);
        if (resizingEnabled && storedOverride) {
            const clampedOverride = clampShellSize(storedOverride, bounds);
            if (clampedOverride) {
                sizeToApply = clampedOverride;

                if (!areShellSizesEqual(storedOverride, clampedOverride)) {
                    setShellSizeOverride(shellKey, clampedOverride);
                } else {
                    nnState.shellSizing.overrides[getShellSizingKey(shellKey)] = clampedOverride;
                }
            }
        }

        applyDesktopShellSize(root, sizeToApply);
        root.classList.toggle('sb-shell-can-resize', resizingEnabled);
        syncShellResizeHandleValue(shellKey, sizeToApply);
    }

    syncCharacterDrawerLockPosition();
    nnDesktopShellSizingWidth = readMobileShellLayoutMetrics().width;
}

function getResizableShellRoot(shellKey) {
    if (shellKey === 'characters') {
        return getCharacterPanel();
    }

    return document.getElementById(getShellConfig(shellKey).rootPanelId);
}

function isPrimaryShellResizeStart(event) {
    if (event && 'isPrimary' in event && event.isPrimary === false) {
        return false;
    }

    return event?.button === undefined || event.button === 0 || event.pointerType === 'touch';
}

function bindShellResizeHandle(handle, shellKey) {
    stopProxyPointerPropagation(handle);
    configureShellResizeHandle(handle, shellKey);
    handle.addEventListener('pointerdown', event => beginShellResize(shellKey, event));
    handle.addEventListener('mousedown', event => {
        if (event.defaultPrevented || nnState.shellSizing.activeResize) {
            return;
        }

        beginShellResize(shellKey, event);
    });
    handle.addEventListener('keydown', event => handleShellResizeKeydown(shellKey, event));
}

function getShellSectionsLabel(shellConfig) {
    return formatLocaleSlots(translate('${0} sections', 'scoped.shell.sections'), translate(shellConfig.title));
}

function configureShellResizeHandle(handle, shellKey) {
    const bounds = getDesktopShellResizeBounds(shellKey);
    const currentSize = getShellSizeOverride(shellKey) ?? {
        width: bounds.defaultWidth,
        height: bounds.defaultHeight,
    };
    const label = shellKey === 'characters' ? 'Characters' : getShellConfig(shellKey)?.title || 'panel';

    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'horizontal');
    handle.setAttribute('aria-label', t`Resize ${translate(label)} panel`);
    handle.setAttribute('aria-valuemin', String(bounds.minWidth));
    handle.setAttribute('aria-valuemax', String(bounds.maxWidth));
    handle.setAttribute('aria-valuenow', String(Math.round(currentSize.width)));
    handle.setAttribute('aria-valuetext', t`${Math.round(currentSize.width)} pixels wide, ${Math.round(currentSize.height)} pixels tall`);
    handle.tabIndex = canResizeDesktopShells() ? 0 : -1;
}

function syncShellResizeHandleValue(shellKey, size) {
    const root = getResizableShellRoot(shellKey);
    const shellState = getShellState(shellKey);
    const handle = shellState?.resizeHandle ?? root?.querySelector(':scope > .sb-shell-resize-handle, .sb-shell-resize-handle');
    if (!(handle instanceof HTMLElement)) {
        return;
    }

    if (!size) {
        if (!root?.classList.contains('sb-shell-can-resize')) {
            if (handle.tabIndex !== -1) handle.tabIndex = -1;
            return;
        }
        configureShellResizeHandle(handle, shellKey);
        return;
    }

    configureShellResizeHandle(handle, shellKey);
    handle.setAttribute('aria-valuenow', String(Math.round(size.width)));
    handle.setAttribute('aria-valuetext', t`${Math.round(size.width)} pixels wide, ${Math.round(size.height)} pixels tall`);
}

function handleShellResizeKeydown(shellKey, event) {
    if (!canResizeDesktopShells() || !isDesktopResizableShell(shellKey)) {
        return;
    }

    const root = getResizableShellRoot(shellKey);
    if (!(root instanceof HTMLElement) || !root.classList.contains('openDrawer')) {
        return;
    }

    const bounds = getDesktopShellResizeBounds(shellKey);
    const currentRect = root.getBoundingClientRect();
    const currentSize = clampShellSize({
        width: currentRect.width || bounds.defaultWidth,
        height: currentRect.height || bounds.defaultHeight,
    }, bounds);

    if (!currentSize) {
        return;
    }

    const step = event.shiftKey ? 72 : 24;
    let nextSize = currentSize;

    if (event.key === 'ArrowLeft') {
        nextSize = { ...currentSize, width: currentSize.width - step };
    } else if (event.key === 'ArrowRight') {
        nextSize = { ...currentSize, width: currentSize.width + step };
    } else if (event.key === 'ArrowUp') {
        nextSize = { ...currentSize, height: currentSize.height - step };
    } else if (event.key === 'ArrowDown') {
        nextSize = { ...currentSize, height: currentSize.height + step };
    } else if (event.key === 'Home') {
        nextSize = { ...currentSize, width: bounds.minWidth };
    } else if (event.key === 'End') {
        nextSize = { ...currentSize, width: bounds.maxWidth };
    } else {
        return;
    }

    const clampedSize = clampShellSize(nextSize, bounds);
    if (!clampedSize) {
        return;
    }

    event.preventDefault();
    setShellSizeOverride(shellKey, clampedSize);
    applyDesktopShellSize(root, clampedSize);
    syncShellResizeHandleValue(shellKey, clampedSize);
}

function beginShellResize(shellKey, event) {
    if (!canResizeDesktopShells() || !isDesktopResizableShell(shellKey) || !isPrimaryShellResizeStart(event)) {
        return;
    }

    if (shellKey === 'characters' && isMovingUIActive()) {
        return;
    }

    const root = getResizableShellRoot(shellKey);
    if (!(root instanceof HTMLElement) || !root.classList.contains('openDrawer')) {
        return;
    }

    if (typeof nnState.shellSizing.activeResize?.cleanup === 'function') {
        nnState.shellSizing.activeResize.cleanup();
    }

    const handle = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    const bounds = getDesktopShellResizeBounds(shellKey);
    const startRect = root.getBoundingClientRect();
    const startSize = clampShellSize({
        width: startRect.width || bounds.defaultWidth,
        height: startRect.height || bounds.defaultHeight,
    }, bounds);

    if (!startSize) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    document.body.classList.add('sb-shell-resizing');
    root.classList.add('sb-shell-resize-active');
    setShellSizeOverride(shellKey, startSize, { persist: false });

    const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
    const moveEventName = pointerId === null ? 'mousemove' : 'pointermove';
    const upEventName = pointerId === null ? 'mouseup' : 'pointerup';
    const cancelEventName = pointerId === null ? 'mouseleave' : 'pointercancel';

    const cleanup = () => {
        if (pointerId !== null && handle && typeof handle.releasePointerCapture === 'function') {
            try {
                handle.releasePointerCapture(pointerId);
            } catch {
                // Ignore pointer capture cleanup failures.
            }
        }

        window.removeEventListener(moveEventName, onPointerMove);
        window.removeEventListener(upEventName, onPointerUp);
        window.removeEventListener(cancelEventName, onPointerUp);
        document.body.classList.remove('sb-shell-resizing');
        root.classList.remove('sb-shell-resize-active');

        if (nnState.shellSizing.activeResize?.pointerId === pointerId) {
            nnState.shellSizing.activeResize = null;
        }
    };

    const onPointerMove = moveEvent => {
        if (pointerId !== null && moveEvent.pointerId !== pointerId) {
            return;
        }

        moveEvent.preventDefault();
        const widthDelta = shellKey === 'characters' && nnState.characterDrawer.rightLocked
            ? event.clientX - moveEvent.clientX
            : moveEvent.clientX - event.clientX;
        const nextSize = clampShellSize({
            width: startSize.width + widthDelta,
            height: startSize.height + (moveEvent.clientY - event.clientY),
        }, bounds);

        if (!nextSize) {
            return;
        }

        nnState.shellSizing.overrides[getShellSizingKey(shellKey)] = nextSize;
        applyDesktopShellSize(root, nextSize);
        syncShellResizeHandleValue(shellKey, nextSize);
    };

    const onPointerUp = endEvent => {
        if (pointerId !== null && endEvent.pointerId !== pointerId) {
            return;
        }

        const activeSize = getShellSizeOverride(shellKey) ?? startSize;
        cleanup();
        setShellSizeOverride(shellKey, activeSize);
        syncShellResizeHandleValue(shellKey, activeSize);
        syncDesktopShellSizing();
    };

    nnState.shellSizing.activeResize = {
        shellKey,
        pointerId,
        cleanup,
    };

    if (pointerId !== null && handle && typeof handle.setPointerCapture === 'function') {
        try {
            handle.setPointerCapture(pointerId);
        } catch {
            // Ignore pointer capture failures.
        }
    }

    window.addEventListener(moveEventName, onPointerMove);
    window.addEventListener(upEventName, onPointerUp);
    window.addEventListener(cancelEventName, onPointerUp);
}

function ensureShellReady(shellKey) {
    if (!getShellConfig(shellKey)) {
        return false;
    }

    if (getShellState(shellKey)) {
        return true;
    }

    buildShell(shellKey);
    return Boolean(getShellState(shellKey));
}

function syncExistingMobileNavQuickActions(overlay) {
    if (!(overlay instanceof HTMLElement)) {
        return;
    }

    const list = overlay.querySelector('.sb-mobile-quick-action-list')
        ?? overlay.querySelector('.sb-mobile-section-list');
    if (list instanceof HTMLElement) {
        nnState.mobileNav.quickActionContainer = list;
        const quickActionSection = list.closest('.sb-mobile-quick-action-section');
        if (quickActionSection instanceof HTMLElement) {
            nnState.mobileNav.quickActionSection = quickActionSection;
        }
    }
}

function ensureMobileNavReady() {
    const existingOverlay = document.getElementById('sb-mobile-nav');
    if (existingOverlay instanceof HTMLElement) {
        syncExistingMobileNavQuickActions(existingOverlay);
        return existingOverlay;
    }

    buildMobileNav();
    const overlay = document.getElementById('sb-mobile-nav');
    syncExistingMobileNavQuickActions(overlay);
    return overlay;
}

function getThemeOption(themeId) {
    return NN_THEMES.find(theme => theme.id === themeId) ?? NN_THEMES[0];
}

function normalizeMessageStyle(styleId) {
    const select = getMessageStyleSelect();
    const fallbackValue = select?.options?.[0]?.value ?? NN_MESSAGE_STYLES[0].id;
    const value = String(styleId ?? fallbackValue);

    if (!select) {
        return value;
    }

    return Array.from(select.options).some(option => option.value === value) ? value : fallbackValue;
}

function getMessageStyleSelect() {
    const select = document.getElementById('chat_display');
    return select instanceof HTMLSelectElement ? select : null;
}

function getCurrentMessageStyle() {
    return normalizeMessageStyle(getMessageStyleSelect()?.value);
}

function setMessageStyle(styleId) {
    const select = getMessageStyleSelect();
    if (!select) {
        return;
    }

    const nextStyle = normalizeMessageStyle(styleId);
    if (select.value !== nextStyle) {
        select.value = nextStyle;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    updateThemePickerUi();
}

function stripAvatarOrigin(url) {
    const normalizedUrl = String(url ?? '').trim();
    if (!normalizedUrl) {
        return '';
    }

    return normalizedUrl.startsWith(window.location.origin)
        ? normalizedUrl.slice(window.location.origin.length)
        : normalizedUrl;
}

function isAbsoluteAvatarUrl(path) {
    return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(String(path ?? ''));
}

function ensureAvatarPath(path) {
    const normalizedPath = String(path ?? '').trim();
    if (!normalizedPath || isAbsoluteAvatarUrl(normalizedPath)) {
        return normalizedPath;
    }

    return normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;
}

function getChatAvatarSources(rawSrc) {
    const source = ensureAvatarPath(stripAvatarOrigin(rawSrc));
    const avatarInfo = parseAvatarSource(source);
    if (!avatarInfo) {
        return { display: '', thumb: '', original: '' };
    }

    const { type, file, original } = avatarInfo;
    const isThumbnail = Object.prototype.hasOwnProperty.call(avatarInfo, 'preset');
    const thumb = type === 'avatar' || type === 'persona'
        ? (isThumbnail ? source : getThumbnailUrl(type, file))
        : ensureAvatarPath(file);

    return {
        display: source || thumb,
        thumb: stripAvatarOrigin(thumb),
        original: stripAvatarOrigin(ensureAvatarPath(original)),
    };
}

function formatAvatarCssUrl(url) {
    const normalizedUrl = stripAvatarOrigin(url);
    return normalizedUrl ? `url(${JSON.stringify(normalizedUrl)})` : '';
}

function updateChatAvatarVariables(root = document) {
    const messages = root instanceof HTMLElement && root.matches('.mes')
        ? [root]
        : Array.from(root.querySelectorAll?.('.mes') ?? []);

    for (const message of messages) {
        if (!(message instanceof HTMLElement)) {
            continue;
        }

        const avatarImg = message.querySelector('.avatar img');
        if (!(avatarImg instanceof HTMLImageElement)) {
            continue;
        }

        const src = avatarImg.getAttribute('src') || avatarImg.getAttribute('data-src') || avatarImg.currentSrc;
        const thumbnailSrc = avatarImg.getAttribute('data-thumbnail-src');
        const originalSrc = avatarImg.getAttribute('data-original-src');
        const cachedSources = nnState.chatAvatars.sourceCache.get(message);
        if (cachedSources?.src === src
            && cachedSources.thumbnailSrc === thumbnailSrc
            && cachedSources.originalSrc === originalSrc) {
            continue;
        }
        nnState.chatAvatars.sourceCache.set(message, { src, thumbnailSrc, originalSrc });

        const srcSources = getChatAvatarSources(src);
        const thumbnailSources = getChatAvatarSources(thumbnailSrc);
        const originalSources = getChatAvatarSources(originalSrc);
        const displayUrl = srcSources.display || thumbnailSources.display || originalSources.display;
        const thumbUrl = thumbnailSources.display || srcSources.thumb || displayUrl;
        const originalUrl = originalSources.display || srcSources.original || thumbnailSources.original || displayUrl;

        if (!displayUrl && !thumbUrl && !originalUrl) {
            continue;
        }

        message.dataset.avatarThumb = thumbUrl;
        message.dataset.avatarOriginal = originalUrl;
        message.dataset.avatar = displayUrl;
        message.style.setProperty('--sb-message-avatar', formatAvatarCssUrl(displayUrl));
        message.style.setProperty('--mes-avatar-thumb-url', formatAvatarCssUrl(thumbUrl));
        message.style.setProperty('--mes-avatar-original-url', formatAvatarCssUrl(originalUrl));
        message.style.setProperty('--mes-avatar-url', formatAvatarCssUrl(displayUrl));
    }
}

/**
 * @param {number} [delay]
 * @param {Iterable<HTMLElement>|null} [messages] Only these messages; null rescans the chat.
 */
function scheduleChatAvatarVariableUpdate(delay = 80, messages = null) {
    const queued = Boolean(nnState.chatAvatars.debounceTimer);
    if (!messages) {
        nnState.chatAvatars.pendingMessages = null;
    } else if (!queued) {
        nnState.chatAvatars.pendingMessages = new Set(messages);
    } else if (nnState.chatAvatars.pendingMessages) {
        for (const message of messages) nnState.chatAvatars.pendingMessages.add(message);
    }
    window.clearTimeout(nnState.chatAvatars.debounceTimer);
    nnState.chatAvatars.debounceTimer = window.setTimeout(() => {
        const pending = nnState.chatAvatars.pendingMessages;
        nnState.chatAvatars.debounceTimer = 0;
        nnState.chatAvatars.pendingMessages = null;
        if (!pending) {
            updateChatAvatarVariables();
            return;
        }
        for (const message of pending) {
            if (message.isConnected) updateChatAvatarVariables(message);
        }
    }, delay);
}

/** Phones redraw a streaming reply every 250 ms, longer than the delay, so each draw rescanned every message. */
function collectChatAvatarMessages(mutations) {
    const messages = new Set();
    for (const mutation of mutations) {
        const target = mutation.target instanceof Element ? mutation.target : null;
        if (target?.closest('.mes_text')) continue;
        const owner = target?.closest('.mes');
        if (owner instanceof HTMLElement) {
            messages.add(owner);
            continue;
        }
        for (const node of mutation.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            if (node.matches('.mes')) messages.add(node);
            for (const message of node.querySelectorAll('.mes')) messages.add(message);
        }
    }
    return messages;
}

function initChatAvatarVariables() {
    window.updateNeconyanChatAvatars = updateChatAvatarVariables;
    updateChatAvatarVariables();

    if (nnState.chatAvatars.observer instanceof MutationObserver) {
        return;
    }

    const chatContainer = document.getElementById('chat');
    if (!(chatContainer instanceof HTMLElement)) {
        if (!nnState.chatAvatars.retryTimer) {
            nnState.chatAvatars.retryTimer = window.setTimeout(() => {
                nnState.chatAvatars.retryTimer = 0;
                initChatAvatarVariables();
            }, NN_INIT_RETRY_DELAY_MS);
        }
        return;
    }

    window.clearTimeout(nnState.chatAvatars.retryTimer);
    nnState.chatAvatars.retryTimer = 0;

    const observer = new MutationObserver((mutations) => {
        const messages = collectChatAvatarMessages(mutations);
        if (messages.size) scheduleChatAvatarVariableUpdate(80, messages);
    });
    observer.observe(chatContainer, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'data-src', 'data-thumbnail-src', 'data-original-src'],
    });

    nnState.chatAvatars.observer = observer;
    document.addEventListener('sb:chat-style-updated', () => scheduleChatAvatarVariableUpdate(0));
}

const NN_KITTYLESS_STYLESHEET_HREF = styleUrl('css/neconyan-kittyless.css');

function getShellStyleStylesheetHref(themeId) {
    return styleUrl(`css/shell-styles/${themeId}.css`);
}

// Calico is the base look in the core sheets; every other shell style layers one lazy sheet on top.
// The inline head script in index.html inserts the same link before first paint for a saved style.
function syncShellStyleStylesheet(themeId) {
    const links = [...document.querySelectorAll('link[data-sb-shell-style]')];

    if (themeId === 'calico') {
        links.forEach(link => link.remove());
        return;
    }

    const href = getShellStyleStylesheetHref(themeId);
    const current = links.find(link => link.getAttribute('href') === href);

    if (current) {
        links.filter(link => link !== current).forEach(link => link.remove());
        // The head script may have started this sheet before start-up; its Panels defaults count once it loads.
        if (!current.sheet) current.addEventListener('load', () => applyPanelLook(), { once: true });
        return;
    }

    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = href;
    stylesheet.dataset.sbShellStyle = themeId;

    const settle = () => {
        if (document.documentElement.dataset.sbTheme !== themeId) {
            stylesheet.remove();
            return;
        }
        document.querySelectorAll('link[data-sb-shell-style]').forEach(link => {
            if (link !== stylesheet) link.remove();
        });
        // The style's Panels defaults arrive with its sheet.
        applyPanelLook();
    };
    stylesheet.addEventListener('load', settle, { once: true });
    stylesheet.addEventListener('error', settle, { once: true });

    const userStylesheet = document.querySelector('link[href^="css/user.css"]');
    if (userStylesheet) {
        userStylesheet.before(stylesheet);
    } else {
        document.head.append(stylesheet);
    }
}

// The Starlight Conservatory night sky is a sizeable canvas module, so it arrives through a
// dynamic import only while that style is selected. Every other style never downloads it.
let starlightConservatoryModule = null;
let starlightConservatoryLoading = null;

function ensureStarlightConservatoryModule() {
    if (starlightConservatoryModule) return Promise.resolve(starlightConservatoryModule);
    if (!starlightConservatoryLoading) {
        starlightConservatoryLoading = import('./neconyan-starlight-conservatory.js')
            .then(module => {
                starlightConservatoryModule = module;
                return module;
            })
            .catch(() => {
                starlightConservatoryLoading = null;
                return null;
            });
    }
    return starlightConservatoryLoading;
}

function syncStarlightConservatoryStage(themeId) {
    if (themeId !== 'starlight-conservatory') {
        starlightConservatoryModule?.unmountStarlightConservatory();
        return;
    }
    ensureStarlightConservatoryModule().then(module => {
        if (!module || nnState.theme !== 'starlight-conservatory') return;
        module.mountStarlightConservatory();
    });
}

let sunkenReefModule = null;
let sunkenReefLoading = null;

function ensureSunkenReefModule() {
    if (sunkenReefModule) return Promise.resolve(sunkenReefModule);
    if (!sunkenReefLoading) {
        sunkenReefLoading = import('./neconyan-sunken-reef.js')
            .then(module => {
                sunkenReefModule = module;
                return module;
            })
            .catch(() => {
                sunkenReefLoading = null;
                return null;
            });
    }
    return sunkenReefLoading;
}

function syncSunkenReefStage(themeId) {
    if (themeId !== 'sunken-reef') {
        sunkenReefModule?.unmountSunkenReef();
        return;
    }
    ensureSunkenReefModule().then(module => {
        if (!module || nnState.theme !== 'sunken-reef') return;
        module.mountSunkenReef();
    });
}

// An explicit selection made before account settings arrive must survive hydration.
let pendingShellTheme = null;

function getEstablishedShellThemeAccount() {
    return currentUser?.handle || (settingsReady ? getCurrentUserHandle() : null);
}

function isValidShellTheme(themeId) {
    return NN_THEMES.some(theme => theme.id === themeId);
}

function rememberShellThemeMirror(themeId, account) {
    safeSetItem(NN_STORAGE_KEYS.theme, themeId);
    if (account) safeSetItem(NN_STORAGE_KEYS.themeAccount, account);
    flushNnStorageWrites();
}

function reconcileShellThemeSettings() {
    if (!settingsReady) return;

    const account = getEstablishedShellThemeAccount();
    let ignoreLegacy = false;
    if (pendingShellTheme) {
        const pending = pendingShellTheme;
        pendingShellTheme = null;
        if (!pending.account || pending.account === account) {
            power_user.neconyan_shell_style = pending.theme;
            rememberShellThemeMirror(pending.theme, account);
            setShellTheme(pending.theme, { persist: false });
            saveSettingsDebounced();
            return;
        }
        // The pending choice belongs to a different established account.
        ignoreLegacy = true;
        safeRemoveItem(NN_STORAGE_KEYS.theme);
        flushNnStorageWrites();
    }

    const savedTheme = power_user.neconyan_shell_style;
    const legacyTheme = safeGetItem(NN_STORAGE_KEYS.theme);
    const legacyAccount = safeGetItem(NN_STORAGE_KEYS.themeAccount);
    const canMigrate = !ignoreLegacy && (savedTheme === null || savedTheme === undefined)
        && isValidShellTheme(legacyTheme) && (!legacyAccount || legacyAccount === account);
    const nextTheme = canMigrate ? legacyTheme : normalizeTheme(savedTheme);

    if (canMigrate) {
        power_user.neconyan_shell_style = nextTheme;
    }
    // Do not create a legacy value for an absent preference: a later settings
    // event could otherwise mistake the provisional default for a user choice.
    if (canMigrate || (savedTheme !== null && savedTheme !== undefined)) {
        rememberShellThemeMirror(nextTheme, account);
    }
    setShellTheme(nextTheme, { persist: false });
    if (canMigrate) saveSettingsDebounced();
}

function setShellTheme(themeId, { persist = true } = {}) {
    const nextTheme = normalizeTheme(themeId);

    nnState.theme = nextTheme;
    document.documentElement.dataset.sbTheme = nextTheme;
    syncShellStyleStylesheet(nextTheme);
    syncStarlightConservatoryStage(nextTheme);
    syncSunkenReefStage(nextTheme);
    syncKittylessStylesheet();

    if (persist) {
        const account = getEstablishedShellThemeAccount();
        rememberShellThemeMirror(nextTheme, settingsReady ? account : null);
        if (settingsReady) {
            power_user.neconyan_shell_style = nextTheme;
            saveSettingsDebounced();
        } else {
            pendingShellTheme = { theme: nextTheme, account };
        }
    }

    updateThemePickerUi();
    updateThemeBadge();
    syncShellStyleAssistantArt();
    applyPanelLook();
}

function isKittylessActive() {
    return typeof nnState.kittylessOverride === 'boolean' ? nnState.kittylessOverride : isKittylessChosen();
}

// What the Hide cats switch and the Kittyless style say, ignoring a Termeownal UI override.
function isKittylessChosen() {
    return nnState.theme === 'kittyless' || nnState.kittyless;
}

// Cat removal is its own sheet so Hide cats works on every Shell Style; the Kittyless style always turns it on.
// The inline head script in index.html applies the same attribute and link before first paint.
function syncKittylessStylesheet() {
    const active = isKittylessActive();
    const links = [...document.querySelectorAll('link[data-sb-kittyless]')];

    if (active) {
        document.documentElement.dataset.sbKittyless = 'true';
    } else {
        delete document.documentElement.dataset.sbKittyless;
        links.forEach(link => link.remove());
        return;
    }

    const current = links.find(link => link.getAttribute('href') === NN_KITTYLESS_STYLESHEET_HREF);
    links.filter(link => link !== current).forEach(link => link.remove());
    // It must load after the Shell Style sheet so its rules win ties against that style's cats.
    const followsStyle = link => [...document.querySelectorAll('link[data-sb-shell-style]')]
        .every(style => style.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (current && followsStyle(current)) {
        return;
    }

    const stylesheet = current ?? document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = NN_KITTYLESS_STYLESHEET_HREF;
    stylesheet.dataset.sbKittyless = 'true';

    const userStylesheet = document.querySelector('link[href^="css/user.css"]');
    if (userStylesheet) {
        userStylesheet.before(stylesheet);
    } else {
        document.head.append(stylesheet);
    }
}

function setKittylessEnabled(enabled, { persist = true } = {}) {
    nnState.kittyless = normalizeStoredBoolean(enabled, false);
    syncKittylessStylesheet();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.kittyless, String(nnState.kittyless));
    }

    updateThemePickerUi();
}

// Termeownal UI is the only caller: it hands over its own Hide cats choice while it is on (null follows the app-wide one).
function setKittylessOverride(value) {
    const next = typeof value === 'boolean' ? value : null;
    if (nnState.kittylessOverride === next) {
        return;
    }

    nnState.kittylessOverride = next;
    syncKittylessStylesheet();
    updateThemePickerUi();
}

// Registered at module level so the functions exist before any extension activates.
globalThis.NeconyanShell = Object.assign(/** @type {any} */ (globalThis.NeconyanShell || {}), { setKittylessOverride, isKittylessChosen });

// Tour buttons are created by several lazy modules, so one injected rule hides them wherever they appear.
const NN_TOUR_BUTTON_SELECTOR = '.neconyan-tool-tour-button, .neconyan-lorebook-tour-button, .neconyan-bk-tour-button, .neconyan-tool-tour-invite, .neconyan-lorebook-tour-invite, .neconyan-bk-tour-invite, [data-action="replay-tutorial"]';

function setTourButtonsHidden(hidden, { persist = true } = {}) {
    nnState.tourButtonsHidden = normalizeStoredBoolean(hidden, false);
    let style = document.getElementById('sb-tour-buttons-hidden-style');
    if (nnState.tourButtonsHidden) {
        document.documentElement.dataset.sbTourButtonsHidden = 'true';
        if (!style) {
            style = document.createElement('style');
            style.id = 'sb-tour-buttons-hidden-style';
            style.textContent = `:root[data-sb-tour-buttons-hidden='true'] :is(${NN_TOUR_BUTTON_SELECTOR}) { display: none !important; }`;
            document.head.append(style);
        }
    } else {
        delete document.documentElement.dataset.sbTourButtonsHidden;
        style?.remove();
    }

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.tourButtonsHidden, String(nnState.tourButtonsHidden));
    }

    updateThemePickerUi();
}

const NN_WINDOWS_98_ASSISTANT_IDS = new Set(['miso', 'taro', 'nori'].flatMap(name => ['male', 'female', 'neutral'].map(gender => `${name}-${gender}`)));
let nnShellStyleAssistantArtBound = false;

// Installed assistants are ordinary character files, so their avatars need rules built from the loaded character list.
function buildWindows98AssistantArtCss(characterList) {
    const rules = [];
    for (const character of Array.isArray(characterList) ? characterList : []) {
        const assistantId = character?.data?.extensions?.neconyan_assistant?.id;
        const avatar = character?.avatar;
        if (!NN_WINDOWS_98_ASSISTANT_IDS.has(assistantId) || typeof avatar !== 'string' || !avatar || avatar === 'none') continue;
        const file = encodeURIComponent(avatar);
        rules.push(`:root[data-sb-theme='windows-98'] body.neconyan img:is([src$="type=avatar&file=${file}"], [src*="type=avatar&file=${file}&"], [src$="/characters/${file}"], [src*="/characters/${file}?"]) { content: url('img/neconyan/win98/portrait-${assistantId}.webp?v=20260930a'); }`);
    }
    return rules.join('\n');
}

function syncShellStyleAssistantArt() {
    let style = document.getElementById('sb-shell-style-assistant-art');
    if (nnState.theme !== 'windows-98') {
        style?.remove();
        return;
    }
    if (!nnShellStyleAssistantArtBound && eventSource?.on) {
        nnShellStyleAssistantArtBound = true;
        for (const eventName of [event_types.CHARACTER_PAGE_LOADED, event_types.CHARACTER_EDITED, event_types.CHARACTER_RENAMED, event_types.CHARACTER_DELETED]) {
            if (eventName) eventSource.on(eventName, () => syncShellStyleAssistantArt());
        }
    }
    const css = buildWindows98AssistantArtCss(characters);
    if (!style) {
        style = document.createElement('style');
        style.id = 'sb-shell-style-assistant-art';
        document.head.append(style);
    }
    if (style.textContent !== css) style.textContent = css;
}

/**
 * Reads a bridge object the native app puts on window. An element whose id or name matches (DOM clobbering)
 * is never treated as the bridge.
 * @param {string} name
 * @returns {any}
 */
function readNativeHostGlobal(name) {
    const value = globalThis[name];
    if (typeof Node !== 'undefined' && value instanceof Node) return undefined;
    if (typeof HTMLCollection !== 'undefined' && value instanceof HTMLCollection) return undefined;
    return value;
}

function applyFrontendIcon(iconId = nnState.frontendIcon) {
    const normalizedIconId = normalizeFrontendIcon(iconId);
    const iconController = readNativeHostGlobal('NeconyanFrontendIcon');

    if (iconController?.apply) {
        iconController.apply(normalizedIconId);
        return;
    }

    const iconSrc = getFrontendIconSrc(normalizedIconId);

    document.documentElement.dataset.sbFrontendIcon = normalizedIconId;

    for (const image of document.querySelectorAll('img[data-sb-frontend-icon]')) {
        image.setAttribute('src', iconSrc);
    }

    for (const link of document.querySelectorAll('link[rel~="icon"]')) {
        link.setAttribute('href', iconSrc);
        link.setAttribute('type', 'image/png');
    }
}

function setFrontendIconPreference(iconId, { persist = true } = {}) {
    const nextIconId = normalizeFrontendIcon(iconId);

    nnState.frontendIcon = nextIconId;

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.frontendIcon, nextIconId);
    }

    applyFrontendIcon(nextIconId);
    updateThemePickerUi();
}

const NN_PANEL_THEME_IDS = Object.freeze(NN_THEMES.map(theme => theme.id));
let panelLookObserversBound = false;
let panelLookNoticePending = false;

// Registered so getComputedStyle returns evaluated numbers and lengths, and an invalid value falls back to solid and unblurred.
function registerPanelLookProperties() {
    if (typeof CSS === 'undefined' || typeof CSS.registerProperty !== 'function') {
        return;
    }
    for (const surface of NN_PANEL_SURFACES) {
        try {
            CSS.registerProperty({ name: `--sb-${surface}-opacity`, syntax: '<number>', inherits: true, initialValue: '1' });
        } catch {
            // Already registered.
        }
        try {
            CSS.registerProperty({ name: `--sb-${surface}-blur`, syntax: '<length>', inherits: true, initialValue: '0px' });
        } catch {
            // Already registered.
        }
    }
}

function persistPanelLook() {
    safeSetItem(NN_STORAGE_KEYS.panelLook, JSON.stringify(nnState.panelLook));
}

// Runs once per start-up. A missing store means this is the first start of the Panels release on this device.
function initPanelLookStore() {
    const stored = safeGetItem(NN_STORAGE_KEYS.panelLook);
    if (stored !== null) {
        nnState.panelLook = normalizePanelLookStore(stored, NN_PANEL_THEME_IDS);
        persistPanelLook();
        return;
    }
    const oldValue = safeGetItem(NN_STORAGE_KEYS.surfaceTransparency);
    nnState.panelLook = migratePanelLookStore(oldValue, nnState.hadDeviceTheme, NN_PANEL_THEME_IDS);
    if (oldValue !== null && !Number.isFinite(oldValue.trim() === '' ? Number.NaN : Number(oldValue))) {
        safeRemoveItem(NN_STORAGE_KEYS.surfaceTransparency);
    }
    persistPanelLook();
    panelLookNoticePending = true;
}

function getPanelLookStyleEntry(themeId = nnState.theme) {
    return nnState.panelLook?.styles?.[themeId] || {};
}

function isPanelLookPhone() {
    return window.matchMedia?.(NN_MOBILE_MEDIA_QUERY).matches === true;
}

function readPanelLookNumber(style, name, fallback) {
    const value = Number.parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
}

function readPanelLookResolved() {
    const style = window.getComputedStyle(document.body);
    return Object.fromEntries(NN_PANEL_SURFACES.map(surface => [surface, {
        opacity: readPanelLookNumber(style, `--sb-${surface}-opacity`, 1),
        blur: readPanelLookNumber(style, `--sb-${surface}-blur`, 0),
    }]));
}

// The style's own values; side panels on phones start solid and unblurred in every style.
function readPanelLookDefaults() {
    const style = window.getComputedStyle(document.body);
    const phone = isPanelLookPhone();
    return Object.fromEntries(NN_PANEL_SURFACES.map(surface => [surface, {
        opacity: phone && surface === 'side' ? 1 : readPanelLookNumber(style, `--sb-panel-${surface}-opacity`, 1),
        blur: phone && surface === 'side' ? 0 : readPanelLookNumber(style, `--sb-panel-${surface}-blur`, 0),
    }]));
}

function getEffectiveTextOutline(entry = getPanelLookStyleEntry()) {
    const outline = entry.outline || {};
    return {
        on: outline.on === true,
        width: Number.isFinite(outline.width) ? outline.width : NN_TEXT_OUTLINE.defaultWidth,
        colour: outline.colour || 'auto',
    };
}

// Surfaces the main Panel opacity slider moves: not set separately, and never side panels on phones.
function getPanelLookMainSurfaces(entry = getPanelLookStyleEntry()) {
    const phone = isPanelLookPhone();
    return NN_PANEL_SURFACES.filter(surface => !(phone && surface === 'side') && !panelLookHasOwnOpacity(entry[surface]));
}

function formatPanelLookNumber(value) {
    return String(Number(value.toFixed(4)));
}

function syncPanelBlurGate() {
    if (!document.body) return;
    const resolved = readPanelLookResolved();
    const noBlur = document.body.classList.contains('no-blur');
    const surfaces = noBlur ? [] : NN_PANEL_SURFACES.filter(surface => resolved[surface].blur > 0 && resolved[surface].opacity < 1);
    const next = surfaces.join(' ');
    if (document.documentElement.dataset.sbPanelBlur !== next) {
        document.documentElement.dataset.sbPanelBlur = next;
    }
}

function applyPanelLook() {
    if (!nnState.panelLook) return;
    const root = document.documentElement;
    const entry = getPanelLookStyleEntry();
    const setToken = (name, value) => {
        if (value === null) {
            root.style.removeProperty(name);
        } else {
            root.style.setProperty(name, value);
        }
    };
    const position = Number.isFinite(entry.position) ? entry.position : 0;
    setToken('--sb-user-panel-k', position === 0 ? null : formatPanelLookNumber(position < 0 ? 1 + position / 100 : 1 - position / 100));
    setToken('--sb-user-panel-m', position === 0 ? null : formatPanelLookNumber(position > 0 ? position / 100 : 0));
    setToken('--sb-user-panel-blur', Number.isFinite(entry.blur) ? `${entry.blur}px` : null);
    const defaults = readPanelLookDefaults();
    for (const surface of NN_PANEL_SURFACES) {
        const own = entry[surface] || {};
        const opacity = own.opacity === 'default' ? defaults[surface].opacity : Number.isFinite(own.opacity) ? own.opacity / 100 : null;
        setToken(`--sb-user-panel-${surface}-opacity`, opacity === null ? null : formatPanelLookNumber(opacity));
        setToken(`--sb-user-panel-${surface}-blur`, Number.isFinite(own.blur) ? `${own.blur}px` : null);
    }
    const outline = getEffectiveTextOutline(entry);
    if (outline.on) {
        root.dataset.sbTextOutline = outline.colour;
        root.style.setProperty('--sb-user-text-outline-width', `${outline.width}px`);
    } else {
        delete root.dataset.sbTextOutline;
        root.style.removeProperty('--sb-user-text-outline-width');
    }
    syncPanelBlurGate();
    updatePanelLookUi();
    bindPanelLookObservers();
    syncAccentTextToken();
}

function updatePanelLookStyle(mutate) {
    if (!nnState.panelLook) return;
    const themeId = nnState.theme;
    const entry = JSON.parse(JSON.stringify(getPanelLookStyleEntry(themeId)));
    mutate(entry);
    const normalized = normalizePanelLookStyle(entry);
    const styles = { ...nnState.panelLook.styles };
    if (normalized) {
        styles[themeId] = normalized;
    } else {
        delete styles[themeId];
    }
    nnState.panelLook = { ...nnState.panelLook, styles };
    persistPanelLook();
    applyPanelLook();
}

function setPanelLook(surface, values = {}) {
    if (surface !== null && !NN_PANEL_SURFACES.includes(surface)) return;
    updatePanelLookStyle(entry => {
        if (surface !== null && !entry[surface]) entry[surface] = {};
        const target = surface === null ? entry : entry[surface];
        if (surface === null && values.position !== undefined) target.position = values.position;
        if (surface !== null && values.opacity !== undefined) target.opacity = values.opacity;
        if (values.blur !== undefined) target.blur = values.blur;
    });
}

// Clears the main value and that property's per-surface values for the current style (property null: both).
function resetPanelLook(surface = null, property = null) {
    if (surface !== null && !NN_PANEL_SURFACES.includes(surface)) return;
    const properties = property === null ? ['opacity', 'blur'] : [property];
    updatePanelLookStyle(entry => {
        if (surface !== null) {
            for (const name of properties) delete entry[surface]?.[name];
            return;
        }
        for (const name of properties) {
            delete entry[name === 'opacity' ? 'position' : 'blur'];
            for (const each of NN_PANEL_SURFACES) delete entry[each]?.[name];
        }
    });
}

function setTextOutline(values = {}) {
    updatePanelLookStyle(entry => {
        const outline = entry.outline || {};
        if (values.on !== undefined) outline.on = Boolean(values.on);
        if (values.width !== undefined) outline.width = values.width;
        if (values.colour !== undefined) outline.colour = values.colour;
        entry.outline = outline;
    });
}

// The knob's mark is taken over the surfaces the main slider moves; when it moves none, over every surface that applies.
function getPanelLookKnob(entry, defaults, mainSurfaces) {
    const phone = isPanelLookPhone();
    const surfaces = mainSurfaces.length ? mainSurfaces : NN_PANEL_SURFACES.filter(surface => !(phone && surface === 'side'));
    const mark = panelLookKnobMark(surfaces.map(surface => defaults[surface].opacity));
    const position = Number.isFinite(entry.position) ? entry.position : 0;
    return { steps: NN_PANEL_LOOK.knobSteps, mark, index: panelLookPositionToIndex(position, mark) };
}

function getPanelLook() {
    const entry = getPanelLookStyleEntry();
    const defaults = readPanelLookDefaults();
    const mainSurfaces = getPanelLookMainSurfaces(entry);
    return {
        style: nnState.theme,
        stored: JSON.parse(JSON.stringify(entry)),
        defaults,
        resolved: readPanelLookResolved(),
        mainSurfaces,
        knob: getPanelLookKnob(entry, defaults, mainSurfaces),
        outline: { stored: entry.outline ? { ...entry.outline } : null, effective: getEffectiveTextOutline(entry) },
    };
}

function getPanelLookNotice() {
    return nnState.panelLook?.notice || null;
}

function answerPanelLookNotice(answer) {
    if (!nnState.panelLook || !['seen', 'keep', 'defaults'].includes(answer)) return;
    nnState.panelLook = applyPanelLookNoticeAnswer(nnState.panelLook, answer);
    persistPanelLook();
    safeRemoveItem(NN_STORAGE_KEYS.surfaceTransparency);
    flushNnStorageWrites();
    applyPanelLook();
    window.dispatchEvent(new CustomEvent('sb:panel-look-notice'));
}

// Reveals the first control inside the drawer, so the drawer itself expands (as editNeconyanRailQuickActions does).
function openPanelLookSettings() {
    const element = document.getElementById('sb-panel-opacity-group') || document.getElementById('sb-panel-look-drawer');
    if (element) {
        revealSearchMatch('right', { tabId: 'settings', element });
    }
}

// Re-resolve when anything the CSS defaults depend on changes: tone, viewport, No Blur Effect.
function bindPanelLookObservers() {
    if (panelLookObserversBound || !document.body) return;
    panelLookObserversBound = true;
    let noBlur = document.body.classList.contains('no-blur');
    new MutationObserver(() => applyPanelLook()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-sb-surface-tone'] });
    new MutationObserver(() => {
        const next = document.body.classList.contains('no-blur');
        if (next !== noBlur) {
            noBlur = next;
            applyPanelLook();
        }
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    window.matchMedia?.(NN_MOBILE_MEDIA_QUERY).addEventListener?.('change', () => applyPanelLook());
    document.getElementById('fast_ui_mode')?.addEventListener('change', () => window.requestAnimationFrame(() => applyPanelLook()));
}

function applyPaperTextureOpacity() {
    const enabled = nnState.paperTextureEnabled;
    const opacity = enabled ? normalizePaperTextureOpacity(nnState.paperTextureOpacity) / 100 : 0;
    document.documentElement.style.setProperty('--sb-paper-texture-opacity', opacity.toFixed(2));
    // The texture layers are position:fixed blend layers. Creating them while the
    // texture is off (the default) costs paint and compositing on every phone.
    document.documentElement.toggleAttribute('data-nn-paper-texture', enabled && opacity > 0);
}

function setPaperTextureEnabled(enabled, { persist = true } = {}) {
    const nextEnabled = normalizeStoredBoolean(enabled, false);
    nnState.paperTextureEnabled = nextEnabled;
    applyPaperTextureOpacity();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.paperTextureEnabled, String(nextEnabled));
    }

    updateThemePickerUi();
}

function setPaperTextureOpacity(value, { persist = true } = {}) {
    const nextOpacity = normalizePaperTextureOpacity(value);
    nnState.paperTextureOpacity = nextOpacity;
    applyPaperTextureOpacity();

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.paperTextureOpacity, String(nextOpacity));
    }

    updateThemePickerUi();
}

function setDesktopTopbarLabelPart(partId, enabled) {
    const normalizedPart = normalizeTopbarLabelPart(partId);
    if (!normalizedPart) {
        return;
    }

    const nextParts = new Set(normalizeTopbarLabelParts(nnState.topbarLabel.desktopParts));
    if (enabled) {
        nextParts.add(normalizedPart);
    } else {
        nextParts.delete(normalizedPart);
    }

    setDesktopTopbarLabelParts(Array.from(nextParts));
}

function setDesktopTopbarLabelParts(parts) {
    nnState.topbarLabel.desktopParts = normalizeTopbarLabelParts(parts, []);
    safeSetItem(NN_STORAGE_KEYS.topbarLabelDesktopParts, JSON.stringify(nnState.topbarLabel.desktopParts));
    flushNnStorageWrites();
    updateThemePickerUi();
    updateTopBarBrand();
    scheduleTopbarContextRefresh(0);
}

function readTopbarLabelMobileParts(raw) {
    // The stored value is one bare part for a single selection (the legacy shape) or a JSON
    // array once several parts are picked, so old saved settings keep loading cleanly.
    const value = String(raw ?? '').trim();
    if (!value) {
        return ['char'];
    }
    if (value.startsWith('[')) {
        try {
            return normalizeTopbarLabelParts(JSON.parse(value), ['char']);
        } catch {
            return ['char'];
        }
    }
    return normalizeTopbarLabelParts([value], ['char']);
}

function setMobileTopbarLabelParts(parts) {
    const nextParts = normalizeTopbarLabelParts(Array.isArray(parts) ? parts : [], []);
    const same = nextParts.length === nnState.topbarLabel.mobileParts.length
        && nextParts.every(partId => nnState.topbarLabel.mobileParts.includes(partId));
    if (same) {
        return;
    }

    nnState.topbarLabel.mobileParts = nextParts;
    safeSetItem(NN_STORAGE_KEYS.topbarLabelMobilePart, nextParts.length === 1 ? nextParts[0] : JSON.stringify(nextParts));
    flushNnStorageWrites();
    updateThemePickerUi();
    updateTopBarBrand();
    scheduleTopbarContextRefresh(0);
}

function setMobileTopbarLabelPart(partId, enabled) {
    const normalizedPart = normalizeTopbarLabelPart(partId);
    const nextParts = new Set(nnState.topbarLabel.mobileParts);
    if (enabled && normalizedPart) {
        nextParts.add(normalizedPart);
    } else {
        nextParts.delete(normalizedPart);
    }
    setMobileTopbarLabelParts(Array.from(nextParts));
}

function setTopbarCustomText(value) {
    const nextText = normalizeTopbarCustomText(value);
    if (nnState.topbarLabel.customText === nextText) {
        return;
    }

    nnState.topbarLabel.customText = nextText;
    safeSetItem(NN_STORAGE_KEYS.topbarLabelCustomText, nextText);
    flushNnStorageWrites();
    updateThemePickerUi();
    updateTopBarBrand();
}

function readTopbarLabelMarquee() {
    return normalizeStoredBoolean(safeGetItem(NN_STORAGE_KEYS.topbarLabelMarquee), true);
}

function setTopbarLabelMarquee(enabled) {
    nnState.topbarLabel.marquee = enabled;
    safeSetItem(NN_STORAGE_KEYS.topbarLabelMarquee, String(enabled));
    flushNnStorageWrites();
    updateThemePickerUi();
    syncTopBarLabelMarquee(document.querySelector('#sb-topbar-title .sb-brand-title-text'));
}

function setTopbarLabelClickCycle(enabled) {
    const mode = isMobileViewport() ? 'mobile' : 'desktop';
    const nextValue = Boolean(enabled);
    if (nnState.topbarLabel.clickCycle[mode] === nextValue) {
        return;
    }

    nnState.topbarLabel.clickCycle[mode] = nextValue;
    const storageKey = mode === 'mobile'
        ? NN_STORAGE_KEYS.topbarLabelClickCycleMobile
        : NN_STORAGE_KEYS.topbarLabelClickCycleDesktop;
    safeSetItem(storageKey, String(nextValue));
    flushNnStorageWrites();
    updateThemePickerUi();
    updateTopBarBrand();
}

function updateThemeBadge() {
    const badge = document.getElementById('sb-theme-current-label');
    if (!badge) {
        return;
    }

    badge.textContent = getThemeOption(nnState.theme).label;
}

function getSillyTavernContext() {
    // SillyTavern.getContext() throws a TDZ ReferenceError on slow boots when
    // it is called before script.js finishes initializing its module-level
    // `chat` binding. Treat that the same as "context not ready yet".
    try {
        return globalThis.SillyTavern?.getContext?.() ?? null;
    } catch {
        return null;
    }
}

function isExtensionEnabled(name) {
    const context = getSillyTavernContext();
    const disabledExtensions = context?.extensionSettings?.disabledExtensions;

    if (!Array.isArray(disabledExtensions)) {
        return true;
    }

    const normalizedName = normalizeExtensionName(name);
    const aliases = new Set(NN_EXTENSION_ALIASES[normalizedName] ?? [normalizedName]);
    return !disabledExtensions.some(disabled => {
        const normalizedDisabled = normalizeExtensionName(disabled);
        return aliases.has(normalizedDisabled);
    });
}

function normalizeExtensionName(name) {
    return String(name || '').replace(/^third-party\//i, '').toLowerCase();
}

function getDisabledExtensionsSignature() {
    const disabledExtensions = getSillyTavernContext()?.extensionSettings?.disabledExtensions;
    if (!Array.isArray(disabledExtensions)) {
        return '';
    }

    return disabledExtensions.map(normalizeExtensionName).sort().join('\u001f');
}

function syncMessageActionExtensionVisibility(root = document) {
    if (typeof root === 'number') {
        root = document.querySelector(`.mes[mesid="${root}"]`) || document;
    }

    if (!root?.querySelectorAll) {
        return;
    }

    if (root === document) {
        // A settings save usually leaves extension enablement alone. Walking every
        // message button for an unchanged list is pure work, so remember the list.
        const signature = getDisabledExtensionsSignature();
        if (signature === nnMessageActionExtensionSignature) {
            return;
        }
        nnMessageActionExtensionSignature = signature;
    }

    root.querySelectorAll('[data-requires-extension]').forEach(button => {
        if (!(button instanceof HTMLElement)) {
            return;
        }

        const requiredExtension = button.dataset.requiresExtension;
        const isEnabled = isExtensionEnabled(requiredExtension);
        button.classList.toggle('displayNone', !isEnabled);
        button.toggleAttribute('aria-hidden', !isEnabled);
        if (!isEnabled) {
            button.setAttribute('tabindex', '-1');
        } else if (button.getAttribute('tabindex') === '-1') {
            button.removeAttribute('tabindex');
        }
    });
}

function bindMessageActionExtensionEvents() {
    if (nnMessageActionEventsBound) {
        return;
    }

    const context = getSillyTavernContext();
    if (!context?.eventSource || !context?.event_types) {
        return;
    }

    nnMessageActionEventsBound = true;
    context.eventSource.on(context.event_types.EXTENSION_SETTINGS_LOADED, () => syncMessageActionExtensionVisibility());
    context.eventSource.on(context.event_types.SETTINGS_UPDATED, () => syncMessageActionExtensionVisibility());
    context.eventSource.on(context.event_types.USER_MESSAGE_RENDERED, data => syncMessageActionExtensionVisibility(data?.element || data));
    context.eventSource.on(context.event_types.CHARACTER_MESSAGE_RENDERED, data => syncMessageActionExtensionVisibility(data?.element || data));
}

function getChatScriptModule() {
    if (!nnChatScriptModulePromise) {
        nnChatScriptModulePromise = import('../script.js');
    }

    return nnChatScriptModulePromise;
}

function getMainScriptModule() {
    if (!nnMainScriptModulePromise) {
        nnMainScriptModulePromise = import('../script.js');
    }

    return nnMainScriptModulePromise;
}

function getCookieClearDomains(hostname) {
    if (!hostname || hostname === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
        return [''];
    }

    const parts = hostname.split('.').filter(Boolean);
    const domains = [''];

    for (let index = 0; index < parts.length - 1; index++) {
        const domain = parts.slice(index).join('.');
        domains.push(domain, `.${domain}`);
    }

    return [...new Set(domains)];
}

function getCookieClearPaths(pathname) {
    const paths = new Set(['/']);
    const segments = pathname.split('/').filter(Boolean);
    let currentPath = '';

    for (const segment of segments) {
        currentPath += `/${segment}`;
        paths.add(currentPath);
        paths.add(`${currentPath}/`);
    }

    return [...paths];
}

function getCookieClearNames(cookieName) {
    const names = new Set([cookieName]);

    try {
        names.add(encodeURIComponent(decodeURIComponent(cookieName)));
    } catch {
        names.add(encodeURIComponent(cookieName));
    }

    return [...names];
}

// Neconyan: iOS WebKit keeps cookies outside cache/storage APIs, so expire them explicitly.
function clearAllBrowserCookies() {
    if (!document.cookie) {
        return 0;
    }

    const cookieNames = document.cookie
        .split(';')
        .map(cookie => cookie.trim().split('=')[0])
        .filter(Boolean);
    const domains = getCookieClearDomains(window.location.hostname);
    const paths = getCookieClearPaths(window.location.pathname);
    const expires = 'expires=Thu, 01 Jan 1970 00:00:00 GMT';

    for (const cookieName of cookieNames) {
        for (const clearName of getCookieClearNames(cookieName)) {
            for (const path of paths) {
                document.cookie = `${clearName}=; ${expires}; max-age=0; path=${path}; SameSite=Lax`;

                for (const domain of domains) {
                    if (!domain) {
                        continue;
                    }

                    document.cookie = `${clearName}=; ${expires}; max-age=0; path=${path}; domain=${domain}; SameSite=Lax`;
                }
            }
        }
    }

    return cookieNames.length;
}

async function confirmClearCookiesAndCache() {
    const context = getSillyTavernContext();
    if (!context?.Popup?.show?.confirm) {
        return window.confirm(t`Clear cookies & cache? This removes browser-accessible Neconyan cookies and cached UI data, then reloads the page.`);
    }

    const result = await context?.Popup?.show?.confirm?.(
        'Clear cookies & cache?',
        t`This removes browser-accessible Neconyan cookies, browser cache, temporary session data, and IndexedDB cache stores, then reloads the page. Saved settings and account data stay intact, but you may need to sign in again if your setup uses browser cookies.`,
        {
            okButton: 'Clear cookies & cache',
            cancelButton: 'Cancel',
        },
    );

    if (context?.POPUP_RESULT) {
        return result === context.POPUP_RESULT.AFFIRMATIVE;
    }

    return result === true || result === 1;
}

async function clearServerCookies() {
    const response = await fetch('/api/cookies/clear', {
        method: 'POST',
        headers: getRequestHeadersFromContext(),
        cache: 'no-store',
    });

    if (!response.ok) {
        throw new Error(`Server cookie clear failed: ${response.status} ${response.statusText}`);
    }

    try {
        return await response.json();
    } catch {
        return { success: true };
    }
}

async function handleClearCookiesAndCacheClick(event) {
    event?.preventDefault();

    const button = document.getElementById('clear_cookies_cache_button');
    if (!(button instanceof HTMLButtonElement) || button.disabled) {
        return;
    }

    button.disabled = true;
    button.classList.add('disabled');
    button.setAttribute('aria-busy', 'true');

    try {
        const confirmed = await confirmClearCookiesAndCache();
        if (!confirmed) {
            button.disabled = false;
            button.classList.remove('disabled');
            button.removeAttribute('aria-busy');
            return;
        }

        const clearFrontendCache = window.NeconyanClearFrontendCache;
        if (typeof clearFrontendCache !== 'function') {
            throw new Error(uiText('Cache clear helper is not available yet. Reload the page and try again.'));
        }

        const didClear = await clearFrontendCache({ skipConfirmation: true });
        if (!didClear) {
            button.disabled = false;
            button.classList.remove('disabled');
            button.removeAttribute('aria-busy');
            return;
        }

        const serverCookieResult = await clearServerCookies();
        const clearedCookieCount = clearAllBrowserCookies();
        globalThis.toastr?.success?.('Cookies and cache cleared. Reloading Neconyan...', 'Cookies cleared');
        console.info(`[Cache] Expired ${clearedCookieCount} browser cookies and queued ${serverCookieResult?.expirationAttempts ?? 0} server cookie expirations before reload`);
        window.setTimeout(() => {
            globalThis.NeconyanCrashDiagnostics?.noteReload?.({ reason: 'cache-cleared' });
            window.location.reload();
        }, 1000);
    } catch (error) {
        console.error('Failed to clear cookies and cache', error);
        globalThis.toastr?.error?.(shownError(error), 'Clear failed');
        button.disabled = false;
        button.classList.remove('disabled');
        button.removeAttribute('aria-busy');
    }
}

function bindClearCookiesAndCacheButton() {
    const button = document.getElementById('clear_cookies_cache_button');
    if (!(button instanceof HTMLButtonElement) || button.dataset.sbCookiesCacheBound === 'true') {
        return;
    }

    button.dataset.sbCookiesCacheBound = 'true';
    button.addEventListener('click', event => {
        void handleClearCookiesAndCacheClick(event);
    });
}

function hasActiveTopBarChat(context = getSillyTavernContext()) {
    return Boolean(context && (context.groupId || context.standaloneStory || (context.characterId !== undefined && context.characterId !== null)));
}

function getTopBarCharacterLabel(context = getSillyTavernContext()) {
    if (!context) {
        return '';
    }

    if (context.groupId) {
        const activeGroup = context.groups?.find(group => String(group?.id) === String(context.groupId));
        return activeGroup?.name?.trim() || '';
    }

    if (context.characterId !== undefined && context.characterId !== null) {
        const activeCharacter = context.characters?.[context.characterId];
        return activeCharacter?.name?.trim() || context.name2?.trim() || '';
    }

    return context.standaloneStory?.title ?? '';
}

function getDefaultTopBarLabel(context = getSillyTavernContext()) {
    return getTopBarCharacterLabel(context) || NN_IDLE_BRAND_LABEL;
}

function formatTopbarContextTokens(value) {
    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        return '';
    }

    return Math.max(0, Math.round(numericValue)).toLocaleString();
}

function getPromptManagerTokenUsage(promptManager) {
    const directValue = Number(promptManager?.tokenUsage);
    if (Number.isFinite(directValue)) {
        return Math.max(0, Math.round(directValue));
    }

    const tokenHandler = promptManager?.getTokenHandler?.();
    const total = Number(tokenHandler?.getTotal?.());
    return Number.isFinite(total) ? Math.max(0, Math.round(total)) : null;
}

function setTopbarContextTokens(tokens) {
    const normalizedValue = Number.isFinite(Number(tokens)) ? Math.max(0, Math.round(Number(tokens))) : null;
    if (nnState.topbarLabel.contextTokens === normalizedValue) {
        return;
    }

    nnState.topbarLabel.contextTokens = normalizedValue;
    updateTopBarBrand();
}

function isTopbarContextLabelEnabled() {
    return nnState.topbarLabel.desktopParts.includes('ctx')
        || nnState.topbarLabel.mobileParts.includes('ctx');
}

function syncTopbarContextTokensFromPromptManager() {
    const context = getSillyTavernContext();
    const promptManager = context?.promptManager;

    if (!hasActiveTopBarChat(context) || context?.mainApi !== 'openai') {
        setTopbarContextTokens(null);
        return;
    }

    setTopbarContextTokens(getPromptManagerTokenUsage(promptManager));
}

function scheduleTopbarContextRefresh(delay = NN_TOPBAR_CONTEXT_REFRESH_DEBOUNCE) {
    window.clearTimeout(nnState.topbarLabel.refreshTimer);

    if (!isTopbarContextLabelEnabled()) {
        syncTopbarContextTokensFromPromptManager();
        return;
    }

    nnState.topbarLabel.refreshTimer = window.setTimeout(() => {
        void refreshTopbarContextTokens();
    }, delay);
}

async function refreshTopbarContextTokens() {
    const context = getSillyTavernContext();
    const promptManager = context?.promptManager;

    if (!hasActiveTopBarChat(context) || context?.mainApi !== 'openai') {
        setTopbarContextTokens(null);
        return;
    }

    if (!promptManager || typeof promptManager.tryGenerate !== 'function') {
        syncTopbarContextTokensFromPromptManager();
        return;
    }

    if (nnState.topbarLabel.refreshInFlight) {
        nnState.topbarLabel.refreshPending = true;
        return;
    }

    nnState.topbarLabel.refreshInFlight = true;
    nnState.topbarLabel.refreshPending = false;
    const refreshToken = ++nnState.topbarLabel.refreshToken;
    syncTopbarContextTokensFromPromptManager();

    try {
        await promptManager.tryGenerate();
    } catch {
        // Ignore dry-run failures and keep the most recent known value.
    } finally {
        nnState.topbarLabel.refreshInFlight = false;
    }

    if (refreshToken !== nnState.topbarLabel.refreshToken) {
        return;
    }

    syncTopbarContextTokensFromPromptManager();

    if (nnState.topbarLabel.refreshPending) {
        nnState.topbarLabel.refreshPending = false;
        scheduleTopbarContextRefresh(80);
    }
}

function getConfiguredTopbarLabelParts() {
    if (isMobileViewport()) {
        return normalizeTopbarLabelParts(nnState.topbarLabel.mobileParts);
    }

    return normalizeTopbarLabelParts(nnState.topbarLabel.desktopParts);
}

function getTopbarLabelCycleParts(context = getSillyTavernContext()) {
    const cycleParts = ['char'];
    if (hasActiveTopBarChat(context) && context?.mainApi === 'openai') {
        cycleParts.push('ctx');
    }
    if (getTopBarModelLabel()) {
        cycleParts.push('model');
    }
    if (nnState.topbarLabel.customText) {
        cycleParts.push('custom');
    }

    return cycleParts;
}

function getTopBarModelLabel() {
    let model = '';
    try {
        model = String(getGeneratingModel() ?? '').trim();
    } catch {
        return '';
    }

    if (!model || model === 'no_connection') {
        return '';
    }

    return power_user?.timestamp_model_name_short ? getShortModelName(model) : model;
}

function getTopBarLabelPartText(partId, context = getSillyTavernContext()) {
    switch (partId) {
        case 'model':
            return getTopBarModelLabel();
        case 'ctx':
            if (!hasActiveTopBarChat(context) || context?.mainApi !== 'openai') {
                return '';
            }

            return formatTopbarContextTokens(nnState.topbarLabel.contextTokens) || '...';
        case 'char':
            return getTopBarCharacterLabel(context);
        case 'custom':
            return nnState.topbarLabel.customText;
        default:
            return '';
    }
}

function cycleTopBarLabel() {
    // Neconyan: a tap on the title switches the configured label and saves it for this device,
    // so the choice survives chat changes and reloads instead of snapping back after a preview.
    const cycleParts = getTopbarLabelCycleParts();
    const configuredParts = getConfiguredTopbarLabelParts();
    const currentIndex = cycleParts.findIndex(partId => configuredParts.includes(partId));
    const nextPart = cycleParts[(currentIndex + 1) % cycleParts.length];

    if (isMobileViewport()) {
        setMobileTopbarLabelParts([nextPart]);
    } else {
        setDesktopTopbarLabelParts([nextPart]);
    }
}

function returnToChatSurface() {
    // Close every overlay surface without touching the active chat itself.
    window.dispatchEvent(new CustomEvent('sb:close-conversation-workspace'));
    closeShell('left');
    closeShell('right');
    closeCharacterPanelUnlessPinned();
    closeMobileNav();
    closeMobileChatTools();
    setConnectionStripOpenState(false);
    queueLandingPageStateSync();
}

function handleTopBarTitleActivation() {
    if (isTopbarLabelClickCycleEnabled()) {
        cycleTopBarLabel();
        return;
    }

    returnToChatSurface();
}

function bindTopBarTitleCycle(title) {
    if (!(title instanceof HTMLElement) || title.dataset.sbTopbarTitleCycleBound === 'true') {
        return;
    }

    title.dataset.sbTopbarTitleCycleBound = 'true';
    title.addEventListener('click', event => {
        event.stopPropagation();
        handleTopBarTitleActivation();
    });
    title.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        handleTopBarTitleActivation();
    });
}

function getTopBarLabel() {
    if (getActualNeconyanMode() === 'kamige-maker') return KAMIGE_MAKER_NAME;
    const context = getSillyTavernContext();
    const parts = getConfiguredTopbarLabelParts()
        .map(partId => normalizeTopbarLabelPart(partId))
        .filter(Boolean);
    const labelParts = NN_TOPBAR_LABEL_PART_ORDER
        .filter(partId => parts.includes(partId))
        .map(partId => getTopBarLabelPartText(partId, context))
        .filter(Boolean);

    return labelParts.length ? labelParts.join(' · ') : getDefaultTopBarLabel(context);
}

function syncTopBarLabelMarquee(text) {
    if (!text) return;

    const width = text.parentElement.clientWidth;
    const overflow = width && nnState.topbarLabel.marquee ? text.scrollWidth - width : 0;
    if (overflow <= 0) {
        text.removeAttribute('data-sb-marquee');
        return;
    }

    const distance = `${overflow}px`;
    if (text.style.getPropertyValue('--sb-title-overflow') !== distance) {
        text.style.setProperty('--sb-title-overflow', distance);
        // Keep longer labels readable without making a few missing pixels crawl.
        text.style.setProperty('--sb-title-slide-time', `${Math.max(2800, 1600 + overflow * 30)}ms`);
    }
    text.toggleAttribute('data-sb-marquee', true);
}

function updateTopBarBrand() {
    const title = document.getElementById('sb-topbar-title');
    const brand = document.querySelector('.sb-topbar-brand');

    if (!(title instanceof HTMLElement) || !(brand instanceof HTMLElement)) {
        return;
    }

    const context = getSillyTavernContext();
    const label = getTopBarLabel();
    const isActiveChat = hasActiveTopBarChat(context);

    bindTopBarTitleCycle(title);
    const text = title.querySelector('.sb-brand-title-text') ?? title;
    const labelChanged = text.textContent !== label;
    if (labelChanged) text.textContent = label;
    if (title.title !== label) title.title = label;
    const accessibleLabel = isTopbarLabelClickCycleEnabled()
        ? t`${label}. Tap to switch the top bar label.`
        : t`${label}. Tap to return to the chat.`;
    if (title.getAttribute('aria-label') !== accessibleLabel) title.setAttribute('aria-label', accessibleLabel);
    title.classList.toggle('is-chat', isActiveChat);
    if (labelChanged && text !== title) {
        // Start a new label at its beginning, even when its width matches the old one.
        text.removeAttribute('data-sb-marquee');
        syncTopBarLabelMarquee(text);
    }
    const brandState = isActiveChat ? 'chat' : 'idle';
    if (brand.dataset.brandState !== brandState) brand.dataset.brandState = brandState;
    queueTopbarBrandFit();
}

function queueTopBarBrandUpdate() {
    if (nnState.topbarLabel.renderFrame) return;
    nnState.topbarLabel.renderFrame = window.requestAnimationFrame(() => {
        nnState.topbarLabel.renderFrame = 0;
        updateTopBarBrand();
    });
}

function scheduleTopBarBrandBindingRetry(delay = 240) {
    window.clearTimeout(nnState.topbarLabel.bindingRetryTimer);
    nnState.topbarLabel.bindingRetryTimer = window.setTimeout(() => {
        bindTopBarBrand();
    }, delay);
}

function bindTopBarBrandWindowEvents() {
    if (nnState.topbarLabel.windowBindingsAttached) {
        return;
    }

    const refreshWithContext = () => {
        queueTopBarBrandUpdate();
        scheduleTopbarContextRefresh(0);
        bindTopBarBrand();
    };
    // Foreground signals arrive in bursts (focus, visibilitychange and pageshow
    // for one resume). The first runs at once; the rest of the burst are ignored.
    const requestForegroundRefresh = nnMobileShellLifecycle.foreground.createRefreshCoalescer({
        refresh: refreshWithContext,
        coalesceMs: NN_FOREGROUND_REFRESH_COALESCE_MS,
        isActive: () => !document.hidden,
    }).request;

    document.addEventListener('input', event => {
        const targetId = event.target instanceof HTMLElement ? event.target.id : '';
        if (targetId === 'messageModelNameShortEnabled' || targetId.endsWith('_model_id')) {
            queueTopBarBrandUpdate();
        }
    });
    window.addEventListener('pageshow', requestForegroundRefresh, { passive: true });
    window.addEventListener('focus', requestForegroundRefresh, { passive: true });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            requestForegroundRefresh();
        }
    });

    nnState.topbarLabel.windowBindingsAttached = true;
}

function bindTopBarBrand() {
    const context = getSillyTavernContext();
    const eventSource = context?.eventSource;
    const eventTypes = context?.eventTypes ?? context?.event_types;
    bindTopBarBrandWindowEvents();

    if (!eventSource || !eventTypes) {
        queueTopBarBrandUpdate();
        scheduleTopbarContextRefresh(0);
        scheduleTopBarBrandBindingRetry();
        return;
    }

    window.clearTimeout(nnState.topbarLabel.bindingRetryTimer);

    if (nnState.topbarLabel.boundEventSource === eventSource) {
        queueTopBarBrandUpdate();
        scheduleTopbarContextRefresh(0);
        return;
    }

    const refresh = queueTopBarBrandUpdate;
    const refreshWithContext = () => {
        refresh();
        scheduleTopbarContextRefresh();
    };
    const events = [
        eventTypes.APP_READY,
        eventTypes.CHAT_CHANGED,
        eventTypes.CHAT_RENAMED,
        eventTypes.CHAT_CREATED,
        eventTypes.GROUP_CHAT_CREATED,
        eventTypes.MESSAGE_EDITED,
        eventTypes.MESSAGE_DELETED,
        eventTypes.MESSAGE_UPDATED,
        eventTypes.CHARACTER_EDITED,
        eventTypes.CHARACTER_RENAMED,
        eventTypes.CHARACTER_DELETED,
        eventTypes.GROUP_UPDATED,
        eventTypes.PERSONA_CHANGED,
        eventTypes.MAIN_API_CHANGED,
        eventTypes.SETTINGS_UPDATED,
        eventTypes.WORLDINFO_SETTINGS_UPDATED,
    ].filter(Boolean);

    for (const eventName of new Set(events)) {
        eventSource.on(eventName, refreshWithContext);
    }

    const modelEvents = [
        eventTypes.CHATCOMPLETION_MODEL_CHANGED,
        eventTypes.CHATCOMPLETION_SOURCE_CHANGED,
        eventTypes.ONLINE_STATUS_CHANGED,
    ].filter(Boolean);

    for (const eventName of new Set(modelEvents)) {
        eventSource.on(eventName, refresh);
    }

    if (eventTypes.CHAT_COMPLETION_PROMPT_READY) {
        eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, () => {
            syncTopbarContextTokensFromPromptManager();
            refresh();
        });
    }

    nnState.topbarLabel.boundEventSource = eventSource;
    refresh();
    scheduleTopbarContextRefresh(0);
}

function stopProxyPointerPropagation(element) {
    if (!(element instanceof HTMLElement)) {
        return;
    }

    const stop = event => {
        event.stopPropagation();
    };

    element.addEventListener('mousedown', stop);
    element.addEventListener('pointerdown', stop);
    // Passive: the handler never calls preventDefault, and a non-passive touchstart on every
    // button pulls WebKit off its compositor scrolling path, which stalls the icons-only rail.
    element.addEventListener('touchstart', stop, { passive: true });
}

function createProxyButton({ id, icon, label, title, className = '', shouldBypassDebounce = null }, onClick) {
    const button = createElement('button', {
        id,
        className: `sb-proxy-button ${className}`.trim(),
        attrs: {
            type: 'button',
            title,
            'aria-label': title,
            'aria-expanded': 'false',
            'data-sb-proxy-button': 'true',
        },
    });

    button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i><span>${label}</span>`;
    stopProxyPointerPropagation(button);
    button.addEventListener('click', debounceAction(onClick, NN_MOBILE_ACTION_DEBOUNCE_MS, { shouldBypass: shouldBypassDebounce }));

    return button;
}

function getTopbarPageConfig(page) {
    if (isSearchShortcutTarget(page.value)) {
        return getShortcutConfig(page.value);
    }

    if (page.shellKey === 'characters') {
        return getCharacterPanelTabConfig(page.tabId);
    }

    const shellConfig = getShellConfig(page.shellKey);

    return [
        shellConfig?.baseTab,
        ...(shellConfig?.embeddedTabs ?? []),
        ...(shellConfig?.customTabs ?? []),
    ].find(tab => tab?.id === page.tabId) ?? null;
}

function createTopbarPageButton(page) {
    const config = getTopbarPageConfig(page);
    const label = config?.label ?? page.tabId;
    const button = createProxyButton(
        {
            id: '',
            icon: config?.icon ?? 'fa-circle-dot',
            label,
            title: label,
            className: 'sb-proxy-button-icon-only sb-topbar-page-button',
        },
        () => activateShortcutTarget(page.value),
    );

    button.dataset.sbTopbarPage = page.value;

    return button;
}

function createDesktopQuickActionButton(item) {
    const action = normalizeMobileQuickAction(item);
    if (!action) return null;
    const button = createElement('button', {
        className: 'sb-proxy-button sb-topbar-quick-action',
        attrs: {
            type: 'button',
            title: t`Open ${translate(action.label)}`,
            'aria-label': t`Open ${translate(action.label)}`,
        },
    });
    const icon = document.createElement('i');
    icon.className = 'fa-solid';
    const iconTokens = String(action.icon || NN_MOBILE_QUICK_ACTION_ICON_FALLBACK).split(/\s+/).filter(token => /^[a-z0-9-]+$/i.test(token));
    icon.classList.add(...(iconTokens.length ? iconTokens : [NN_MOBILE_QUICK_ACTION_ICON_FALLBACK]));
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = String(action.label ?? '');
    button.replaceChildren(icon, label);
    button.addEventListener('click', () => activateMobileQuickAction(action));
    return button;
}

function refreshDesktopTopbarQuickActions() {
    const container = document.getElementById('sb-topbar-quick-actions');
    if (!(container instanceof HTMLElement)) return;
    container.replaceChildren();
    container.hidden = !nnState.desktopNav.showQuickActions;
    if (container.hidden) return;
    for (const action of nnState.desktopQuickActions) {
        const button = createDesktopQuickActionButton(action);
        if (button) container.appendChild(button);
    }
}

function buildTopbarPageRail(railId, pages) {
    const rail = createElement('div', {
        id: railId,
        className: 'sb-topbar-pages',
        attrs: { role: 'group' },
    });

    for (const page of pages) {
        rail.appendChild(createTopbarPageButton(page));
    }

    return rail;
}

// Neconyan: a 1px rule between two clusters, visible at every size while icons-only mode is on
// so the boundaries read the same with or without the brand label between them.
function createTopbarClusterDivider(id) {
    return createElement('span', {
        id,
        className: 'sb-topbar-cluster-divider',
        attrs: { 'aria-hidden': 'true' },
    });
}

// Neconyan: the whole bar has one canonical child order per group per mode, and the layout is
// applied by replaying that order rather than by moving individual buttons and remembering where
// each came from. appendChild on a node the group already holds is a move, so replaying is
// idempotent and no remembered reference node can go stale.
//
// The cluster rails are display:none while the mode is off, so the "off" order renders exactly as
// the bar always has: the button sequence never changes between modes, only labels and the added
// clusters do. Phones fold the Characters pages into the single scrolling left strip, because the
// right group is pinned at its natural width there and would otherwise starve the strip.
function getTopbarGroupOrder({ mobile }) {
    const [workspace, customize, characters] = NN_TOPBAR_CLUSTERS;
    const quickAccessIds = NN_SHORTCUT_SLOTS.map(side => getShortcutButtonId(side));
    // The divider spans ride the order too; CSS decides when they are visible.
    const left = [
        'sb-hamburger',
        'sb-topbar-clock',
        workspace.leadId,
        workspace.railId,
        'sb-topbar-divider-customize',
        customize.leadId,
        customize.railId,
    ];
    // The extension slot leads the right group in every mode: syncTopbarGroupOrder() re-appends
    // every listed id, so an unlisted element would be pushed to the front of the group as a side
    // effect. It stays out of the left group because that one scrolls in cramped mode, which would
    // clip an adopted extension's dropdown.
    const right = [
        TOPBAR_EXTENSION_SLOT_ID,
        'sb-topbar-quick-actions',
        ...quickAccessIds,
        'sb-home-toggle',
        'sb-topbar-divider-home',
    ];

    if (mobile) {
        // The characters pages ride the strip, so the divider marks where they start there;
        // the anchor stays pinned right beside Home.
        right.push(characters.leadId);
        left.push('sb-topbar-divider-characters', characters.railId);
    } else {
        // The characters divider rides along hidden here; the home divider above carries the
        // Home|Characters boundary on desktop.
        right.push('sb-topbar-divider-characters', characters.leadId, characters.railId);
    }

    return { left, right };
}

function syncTopbarGroupOrder() {
    const leftGroup = document.querySelector('#sb-topbar-inner > .sb-topbar-group-left');
    const rightGroup = document.querySelector('#sb-topbar-inner > .sb-topbar-group-right');

    if (!(leftGroup instanceof HTMLElement) || !(rightGroup instanceof HTMLElement)) {
        return;
    }

    const order = getTopbarGroupOrder({
        mobile: isMobileViewport(),
    });

    for (const [group, ids] of [[leftGroup, order.left], [rightGroup, order.right]]) {
        for (const id of ids) {
            const element = document.getElementById(id);

            if (element instanceof HTMLElement) {
                group.appendChild(element);
            }
        }
    }
}

function syncTopbarIconsOnlyLayout() {
    for (const buttonId of NN_TOPBAR_ANCHOR_IDS) {
        document.getElementById(buttonId)?.classList.add('sb-proxy-button-icon-only');
    }

    syncTopbarGroupOrder();
    syncTopbarIconsOnlyDedupe();
    syncTopbarBrandFit();

    for (const cluster of NN_TOPBAR_CLUSTERS) {
        document.getElementById(cluster.railId)?.removeAttribute('inert');
    }
}

// Neconyan: the complete clusters keep their canonical positions. A Quick Access slot pointed at
// one of those pages yields in icons-only mode; non-cluster actions such as Search remain visible.
function syncTopbarIconsOnlyDedupe() {
    const clusterButtons = document.querySelectorAll('.sb-topbar-page-button[data-sb-topbar-page]');
    const claimedByClusters = new Set(Array.from(clusterButtons).filter(isActuallyVisible).map(button => button.dataset.sbTopbarPage));

    for (const side of NN_SHORTCUT_SLOTS) {
        const button = document.getElementById(getShortcutButtonId(side));

        if (button instanceof HTMLElement) {
            button.classList.toggle(
                'sb-topbar-shortcut-duplicate',
                claimedByClusters.has(getShortcutTarget(side)),
            );
        }
    }
}

// Neconyan: once the icon count outgrows the bar the brand label is the least useful thing on
// it, so it yields its width to the rails. The decision is made from the rails' full content
// width plus a fixed label reservation, never from the label's current state, so showing and
// hiding it cannot feed back into itself and oscillate.
function syncTopbarBrandFit() {
    const inner = document.getElementById('sb-topbar-inner');
    const brand = document.querySelector('.sb-topbar-brand');

    if (!(inner instanceof HTMLElement) || !(brand instanceof HTMLElement)) {
        return;
    }

    // Phones drop the label unconditionally, so only the overflow verdict matters there.
    const labelCanFit = !isMobileViewport();

    if (isActuallyVisible(brand)) {
        nnState.topbarPages.brandWidth = Math.max(brand.scrollWidth, NN_TOPBAR_BRAND_MIN_WIDTH);
    }

    const groups = [...inner.querySelectorAll(':scope > .sb-topbar-group')];
    const gap = Number.parseFloat(getComputedStyle(inner).columnGap) || 0;
    let needed = 0;

    for (const group of groups) {
        for (const child of group.children) {
            if (!(child instanceof HTMLElement) || !isActuallyVisible(child)) {
                continue;
            }

            // Rails are scroll containers, so their laid-out width understates what they hold.
            needed += child.classList.contains('sb-topbar-pages') ? child.scrollWidth : child.offsetWidth;
            // The cluster seams and divider centring live in margins, which offsetWidth omits.
            // Leaving them uncounted opens a dead band where the bar overflows its grid tracks
            // -- the groups visibly overlap -- yet the scroll verdict never trips.
            const childStyle = getComputedStyle(child);
            needed += (Number.parseFloat(childStyle.marginInlineStart) || 0) + (Number.parseFloat(childStyle.marginInlineEnd) || 0);
            needed += gap;
        }
    }

    const reservation = nnState.topbarPages.brandWidth || NN_TOPBAR_BRAND_MIN_WIDTH;
    const available = inner.clientWidth;

    if (labelCanFit && needed + reservation + gap > available) {
        document.documentElement.dataset.sbTopbarBrandCramped = 'true';
    } else {
        delete document.documentElement.dataset.sbTopbarBrandCramped;
    }

    // Even with the label gone the icons can outrun the bar. Rather than let a rail clip a
    // button to an unreadable sliver, hand the whole bar one scroll axis and pin the trailing
    // controls so Quick Actions, Search, Home and Characters stay reachable at any width.
    if (needed > available) {
        document.documentElement.dataset.sbTopbarScroll = 'true';
    } else {
        delete document.documentElement.dataset.sbTopbarScroll;
    }
}

function queueTopbarBrandFit() {
    if (nnState.topbarPages.fitFrame) {
        return;
    }

    nnState.topbarPages.fitFrame = window.requestAnimationFrame(() => {
        nnState.topbarPages.fitFrame = 0;
        syncTopbarBrandFit();
    });
}

function bindSearchShortcutPreFocus(button, targetGetter) {
    if (!(button instanceof HTMLElement) || typeof targetGetter !== 'function') {
        return;
    }

    const openAndFocusSearch = (event) => {
        if (!isSearchShortcutTarget(targetGetter())) {
            return;
        }

        const searchState = getUniversalSearchState();
        if (searchState.expanded) {
            // A fresh press on open search closes it on click. touchstart belongs to
            // the same press as the pointerdown before it, so only pointerdown resets.
            if (event?.type === 'pointerdown') {
                nnSearchShortcutPreFocusPending = false;
            }
            return;
        }

        closeAllDropdowns({ except: 'search' });
        setUniversalSearchOpenState(true, { focusInput: true });
        nnSearchShortcutPreFocusPending = true;
    };

    const cancelPreFocus = () => {
        nnSearchShortcutPreFocusPending = false;
    };

    button.addEventListener('pointerdown', openAndFocusSearch, { passive: true });
    button.addEventListener('touchstart', openAndFocusSearch, { passive: true });
    button.addEventListener('pointercancel', cancelPreFocus, { passive: true });
    button.addEventListener('touchcancel', cancelPreFocus, { passive: true });
}

function createTopBarIconButton({ id = '', icon, title, className = '', label = '' }, onClick) {
    const button = createElement('button', {
        id,
        className: `sb-chatbar-button ${className}`.trim(),
        attrs: {
            type: 'button',
            title,
            'aria-label': title,
        },
    });

    button.innerHTML = `
        <i class="fa-solid ${icon}" aria-hidden="true"></i>
        ${label ? `<span>${label}</span>` : ''}
    `;

    // Only stop mousedown/pointerdown propagation — stopping touchstart
    // interferes with mobile click synthesis and causes double-tap issues.
    const stop = event => event.stopPropagation();
    button.addEventListener('mousedown', stop);
    button.addEventListener('pointerdown', stop);
    button.addEventListener('click', onClick);

    return button;
}

function getChatbarState() {
    return nnState.chatbar;
}

function setTopbarUtilityButtonIcon(button, icon, title) {
    if (!(button instanceof HTMLButtonElement)) {
        return;
    }

    button.title = title;
    button.setAttribute('aria-label', title);

    const iconElement = button.querySelector('i');
    if (iconElement instanceof HTMLElement) {
        iconElement.className = `fa-solid ${icon}`;
    }
}

function updateTopbarUtilityButtons() {
    const state = getChatbarState();
    const toggleButton = state.chatbarToggleButton;
    const dragHandleButton = state.dragHandleButton;
    const isVisible = state.visible;

    if (toggleButton instanceof HTMLButtonElement) {
        setTopbarUtilityButtonIcon(
            toggleButton,
            isVisible ? 'fa-eye-slash' : 'fa-eye',
            isVisible ? t`Hide top chat bar` : t`Show top chat bar`,
        );
        setButtonPressed(toggleButton, isVisible);
    }

    if (dragHandleButton instanceof HTMLButtonElement) {
        const dragTitle = isMobileViewport()
            ? t`Drag to move the chat info bar on mobile.`
            : t`Drag to move the chat info bar. Double-click to reset.`;
        setTopbarUtilityButtonIcon(dragHandleButton, 'fa-grip-lines', dragTitle);
        setButtonDisabled(dragHandleButton, false);
    }
}

function syncTopbarLayoutState() {
    const stack = document.getElementById('sb-topbar-stack');
    const hasVisibleChatbar = stack?.querySelector('#sb-chatbar-layer') instanceof HTMLElement
        && getChatbarState().visible;

    document.body.classList.toggle('sb-topbar-compact', !hasVisibleChatbar);
}

function applyChatbarVisibility(shouldShow, { persist = true, syncChrome = true } = {}) {
    const nextVisible = Boolean(shouldShow);
    const state = getChatbarState();
    const wasHidden = document.body.classList.contains('sb-chatbar-hidden');
    if (!nextVisible && state.connectionStripOpen) {
        setConnectionStripOpenState(false);
    }

    const changed = state.visible !== nextVisible || wasHidden !== !nextVisible;
    if (changed) {
        state.visible = nextVisible;
        document.body.classList.toggle('sb-chatbar-hidden', !nextVisible);

        if (persist) {
            safeSetItem(NN_STORAGE_KEYS.chatbarVisible, String(nextVisible));
        }
    }

    if (changed || syncChrome) {
        updateTopbarUtilityButtons();
        syncTopbarLayoutState();
    }
}

function setChatbarVisible(shouldShow, { persist = true } = {}) {
    const visibilityChanged = getChatbarState().visible !== Boolean(shouldShow);
    applyChatbarVisibility(shouldShow, { persist, syncChrome: visibilityChanged });
    if (visibilityChanged) {
        scheduleChatbarRefresh(0);
    }
}

function toggleChatbarVisibility() {
    setChatbarVisible(!getChatbarState().visible);
}

// A pure placement sync: repaint the stored visibility without fetching the
// chat list or refreshing topbar chrome. The full plan opts into the chrome
// update it needs when the viewport mode changes.
function syncChatbarVisibilityState({ syncChrome = false } = {}) {
    applyChatbarVisibility(getChatbarState().visible, { persist: false, syncChrome });
}

function getTopbarDragKey(event) {
    if (!event) {
        return null;
    }

    if (event.changedTouches?.length) {
        return `touch:${event.changedTouches[0].identifier}`;
    }

    if (event.touches?.length) {
        return `touch:${event.touches[0].identifier}`;
    }

    if (typeof event.pointerType === 'string') {
        if (event.pointerType === 'mouse') {
            return 'mouse';
        }

        if (Number.isFinite(event.pointerId)) {
            return `pointer:${event.pointerId}`;
        }
    }

    if (Number.isFinite(event.pointerId)) {
        return `pointer:${event.pointerId}`;
    }

    if (event.type?.startsWith?.('mouse')) {
        return 'mouse';
    }

    return null;
}

function getTopbarDragPoint(event) {
    if (!event) {
        return null;
    }

    if (event.changedTouches?.length) {
        return event.changedTouches[0];
    }

    if (event.touches?.length) {
        return event.touches[0];
    }

    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        return event;
    }

    return null;
}

function updateTopbarDrag(event) {
    const state = getChatbarState();
    const point = getTopbarDragPoint(event);

    if (!state.dragging || !point || getTopbarDragKey(event) !== state.dragging.key) {
        return;
    }

    setTopbarOffset({
        x: state.dragging.startX + (point.clientX - state.dragging.originX),
        y: state.dragging.startY + (point.clientY - state.dragging.originY),
    }, { persist: false });

    if (event.cancelable) {
        event.preventDefault();
    }
}

function endTopbarDrag(event) {
    const state = getChatbarState();

    if (!state.dragging || getTopbarDragKey(event) !== state.dragging.key) {
        return;
    }

    document.getElementById('sb-chatbar-layer')?.classList.remove('is-dragging');
    document.body.classList.remove('sb-topbar-dragging');

    const finalOffset = clampTopbarOffset(getChatbarState().renderedTopbarOffset);
    state.dragging = null;
    setTopbarOffset(finalOffset, { persist: true });

    unbindTopbarDragEvents();
}

function unbindTopbarDragEvents() {
    const state = getChatbarState();

    if (!state.dragListenersBound) {
        return;
    }

    state.dragListenersBound = false;
    window.removeEventListener('pointermove', updateTopbarDrag);
    window.removeEventListener('pointerup', endTopbarDrag);
    window.removeEventListener('pointercancel', endTopbarDrag);
    window.removeEventListener('mousemove', updateTopbarDrag);
    window.removeEventListener('mouseup', endTopbarDrag);
    window.removeEventListener('touchmove', updateTopbarDrag);
    window.removeEventListener('touchend', endTopbarDrag);
    window.removeEventListener('touchcancel', endTopbarDrag);
}

function bindTopbarDragEvents() {
    const state = getChatbarState();

    if (state.dragListenersBound) {
        return;
    }

    state.dragListenersBound = true;
    window.addEventListener('pointermove', updateTopbarDrag);
    window.addEventListener('pointerup', endTopbarDrag);
    window.addEventListener('pointercancel', endTopbarDrag);
    window.addEventListener('mousemove', updateTopbarDrag);
    window.addEventListener('mouseup', endTopbarDrag);
    window.addEventListener('touchmove', updateTopbarDrag, { passive: false });
    window.addEventListener('touchend', endTopbarDrag);
    window.addEventListener('touchcancel', endTopbarDrag);
}

function getChatDesktopRefs() {
    return getChatbarState().desktop;
}

function getChatMobileRefs() {
    return getChatbarState().mobileTools;
}

function getChatSidebarRefs() {
    return getChatbarState().sidebar;
}

function escapeSelectorValue(value) {
    if (globalThis.CSS?.escape) {
        return globalThis.CSS.escape(String(value ?? ''));
    }

    return String(value ?? '').replace(/["\\]/g, '\\$&');
}

function stripDecoratedOptionText(value) {
    return String(value ?? '').replace(/[[(].*?[\])]/g, '').trim();
}

function getRequestHeadersFromContext(context = getSillyTavernContext()) {
    if (typeof context?.getRequestHeaders === 'function') {
        return context.getRequestHeaders();
    }

    return {
        'Content-Type': 'application/json',
    };
}

function getCsrfTokenFromHeaders(headers) {
    if (!headers || typeof headers !== 'object') {
        return '';
    }

    const rawToken = headers['X-CSRF-Token'] ?? headers['x-csrf-token'] ?? '';
    const token = String(rawToken ?? '').trim();

    if (!token || token === 'undefined' || token === 'null') {
        return '';
    }

    return token;
}

async function waitForAuthorizedRequestHeaders(timeoutMs = 15000, context = getSillyTavernContext()) {
    const timeoutAt = Date.now() + timeoutMs;

    while (Date.now() < timeoutAt) {
        const headers = getRequestHeadersFromContext(context);

        if (getCsrfTokenFromHeaders(headers)) {
            return headers;
        }

        await wait(50);
    }

    return getRequestHeadersFromContext(context);
}

async function getAuthorizedRequestHeadersOrNull(timeoutMs = 1500, context = getSillyTavernContext()) {
    const headers = await waitForAuthorizedRequestHeaders(timeoutMs, context);
    return getCsrfTokenFromHeaders(headers) ? headers : null;
}

function normalizeChatFileName(value) {
    return String(value ?? '').replace(/\.jsonl$/i, '').trim();
}

function getChatUiContext() {
    const context = getSillyTavernContext();

    if (!context) {
        return {
            context: null,
            chatId: '',
            group: null,
            character: null,
            hasChat: false,
            canBrowseChats: false,
            canStartNewChat: false,
            label: '',
        };
    }

    const group = context.groupId
        ? context.groups?.find(item => String(item?.id) === String(context.groupId)) ?? null
        : null;
    const character = context.characterId !== undefined && context.characterId !== null
        ? context.characters?.[context.characterId] ?? null
        : null;
    const chatId = normalizeChatFileName(context.getCurrentChatId?.() ?? context.chatId ?? '');
    const canBrowseChats = Boolean(group || character);

    return {
        context,
        chatId,
        group,
        character,
        hasChat: Boolean(chatId),
        canBrowseChats,
        canStartNewChat: canBrowseChats,
        label: String(group?.name ?? character?.name ?? '').trim(),
    };
}

function getChatSortTimestamp(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value > 1e12 ? value : value * 1000;
    }

    if (typeof value === 'string') {
        const numericValue = Number(value);

        if (Number.isFinite(numericValue) && numericValue > 0) {
            return numericValue > 1e12 ? numericValue : numericValue * 1000;
        }

        const parsedValue = Date.parse(value);
        if (Number.isFinite(parsedValue)) {
            return parsedValue;
        }
    }

    return 0;
}

function formatChatTimestamp(value) {
    const timestamp = getChatSortTimestamp(value);
    if (!timestamp) {
        return '';
    }

    try {
        return new Date(timestamp).toLocaleDateString();
    } catch {
        return '';
    }
}

function formatChatPreview(value) {
    return clampText(String(value ?? '').replace(/\s+/g, ' ').trim() || 'No preview yet.', 120);
}

function formatChatTokenEstimate(value) {
    const tokens = Math.round(Number(value) || 0);
    if (tokens <= 0) {
        return '';
    }

    if (tokens >= 1_000_000) {
        return t`~${(tokens / 1_000_000).toFixed(tokens < 10_000_000 ? 1 : 0).replace(/\.0$/, '')}m tokens`;
    }

    if (tokens >= 1_000) {
        return t`~${(tokens / 1_000).toFixed(tokens < 10_000 ? 1 : 0).replace(/\.0$/, '')}k tokens`;
    }

    return t`~${tokens} tokens`;
}

function formatChatSelectorLabel(fileName, tokenEstimate = 0) {
    const tokenLabel = formatChatTokenEstimate(tokenEstimate);
    return tokenLabel ? `${fileName} (${tokenLabel})` : fileName;
}

function normalizeChatInfo(chatInfo) {
    const rawFileName = chatInfo?.file_name ?? chatInfo?.id ?? chatInfo?.chat_id ?? chatInfo ?? '';
    const fileName = normalizeChatFileName(rawFileName);

    return {
        fileName,
        preview: formatChatPreview(chatInfo?.mes ?? chatInfo?.preview ?? chatInfo?.message ?? ''),
        lastMessage: chatInfo?.last_mes ?? chatInfo?.updated_at ?? chatInfo?.create_date ?? '',
        sortTimestamp: getChatSortTimestamp(chatInfo?.last_mes ?? chatInfo?.updated_at ?? chatInfo?.create_date ?? ''),
        chatItems: Number(chatInfo?.chat_items ?? chatInfo?.message_count ?? 0) || 0,
        tokenEstimate: Number(chatInfo?.token_estimate ?? chatInfo?.tokenEstimate ?? 0) || 0,
        fileSize: String(chatInfo?.file_size ?? '').trim(),
    };
}

function sortChatFiles(files) {
    return [...files].sort((left, right) => {
        if (right.sortTimestamp !== left.sortTimestamp) {
            return right.sortTimestamp - left.sortTimestamp;
        }

        return left.fileName.localeCompare(right.fileName);
    });
}

// With throwOnError a failed listing rejects instead of looking like an empty one.
function failChatFileListing(throwOnError, message) {
    if (throwOnError) {
        throw new Error(message);
    }

    return [];
}

// Neconyan: the chatbar and the bottom chat bar refresh on the same events and both list
// the same character's chats, so two concurrent listings for one avatar share a single
// request instead of racing duplicates. A generation counter drops shared entries when
// the chat listing changes, so a caller after a chat rename, create, delete or switch
// never receives a listing that was captured before the change.
let characterChatFileListingGeneration = 0;
let chatbarListingRevision = 0;
const characterChatFileListingsInFlight = new Map();

function invalidateInFlightCharacterChatFileListings() {
    characterChatFileListingGeneration += 1;
    chatbarListingRevision += 1;
    characterChatFileListingsInFlight.clear();
}

// A chat rename, create, delete or switch changes the chat listing, so it invalidates
// any shared in-flight chat file request and the next refresh cannot reuse a listing
// captured before the change. Plain in-place saves change no listing's set of chats and
// emit no event of their own.
function bindChatListingInvalidation(eventSource, eventTypes) {
    for (const eventName of new Set([
        eventTypes?.CHAT_CHANGED,
        eventTypes?.CHAT_RENAMED,
        eventTypes?.CHAT_LOADED,
        eventTypes?.CHAT_CREATED,
        eventTypes?.GROUP_CHAT_CREATED,
        eventTypes?.CHAT_DELETED,
        eventTypes?.GROUP_CHAT_DELETED,
    ].filter(Boolean))) {
        eventSource.on(eventName, invalidateInFlightCharacterChatFileListings);
    }
}

async function requestCharacterChatFiles(chatContext, avatarUrl) {
    const headers = await getAuthorizedRequestHeadersOrNull(2000, chatContext.context);
    if (!headers) {
        throw new Error('Chat list request is not authorised yet.');
    }

    const response = await fetch('/api/characters/chats', {
        method: 'POST',
        headers,
        body: JSON.stringify({ avatar_url: avatarUrl }),
    });

    if (!response.ok) {
        throw new Error(`Chat list request failed (${response.status}).`);
    }

    const data = await response.json();
    if (typeof data === 'object' && data?.error === true) {
        throw new Error('Chat list request was refused.');
    }

    const chats = Array.isArray(data) ? data : Object.values(data ?? {});
    return sortChatFiles(chats.map(normalizeChatInfo).filter(chat => chat.fileName));
}

async function fetchCharacterChatFiles(chatContext, { throwOnError = false } = {}) {
    const avatarUrl = chatContext.character?.avatar;

    if (!avatarUrl) {
        return [];
    }

    const generation = characterChatFileListingGeneration;
    let inFlight = characterChatFileListingsInFlight.get(avatarUrl);
    if (!inFlight || inFlight.generation !== generation) {
        const request = requestCharacterChatFiles(chatContext, avatarUrl);
        inFlight = { generation, request };
        characterChatFileListingsInFlight.set(avatarUrl, inFlight);
        const cleanup = () => {
            if (characterChatFileListingsInFlight.get(avatarUrl)?.request === request) {
                characterChatFileListingsInFlight.delete(avatarUrl);
            }
        };
        request.then(cleanup, cleanup);
    }

    try {
        return await inFlight.request;
    } catch (error) {
        if (throwOnError) {
            throw error;
        }
        console.error('Failed to fetch character chats', error);
        return [];
    }
}

async function fetchGroupChatFiles(chatContext, { throwOnError = false } = {}) {
    const groupChats = Array.isArray(chatContext.group?.chats) ? chatContext.group.chats : [];

    if (!groupChats.length) {
        return [];
    }

    try {
        const headers = await getAuthorizedRequestHeadersOrNull(2000, chatContext.context);
        if (!headers) {
            return failChatFileListing(throwOnError, 'Chat list request is not authorised yet.');
        }

        const chats = await Promise.all(groupChats.map(async chatId => {
            try {
                const response = await fetchWithCsrfRetry('/api/chats/group/info', () => ({
                    method: 'POST',
                    headers: getRequestHeadersFromContext(chatContext.context),
                    body: JSON.stringify({ id: chatId }),
                }), { refreshCsrfToken });

                if (!response.ok) {
                    if (response.status === 404) {
                        return null;
                    }

                    return normalizeChatInfo({ file_name: chatId });
                }

                const chatInfo = normalizeChatInfo(await response.json());
                return chatInfo.fileName ? chatInfo : normalizeChatInfo({ file_name: chatId });
            } catch {
                return normalizeChatInfo({ file_name: chatId });
            }
        }));

        return sortChatFiles(chats.filter(chat => chat?.fileName));
    } catch (error) {
        if (throwOnError) {
            throw error;
        }
        console.error('Failed to fetch group chats', error);
        return [];
    }
}

async function getChatFilesForContext(chatContext = getChatUiContext(), options = {}) {
    if (!chatContext.canBrowseChats) {
        return [];
    }

    return chatContext.group
        ? fetchGroupChatFiles(chatContext, options)
        : fetchCharacterChatFiles(chatContext, options);
}

/** The group or character whose chats a list shows, as `[groupId, avatar]`. */
function getChatListOwner(chatContext) {
    return JSON.stringify([chatContext.group?.id ?? null, chatContext.character?.avatar ?? null]);
}

function readChatListOwner(owner) {
    try {
        const parsed = JSON.parse(owner || 'null');
        const [groupId = null, avatar = null] = Array.isArray(parsed) ? parsed : [];
        return groupId || avatar ? [groupId, avatar] : null;
    } catch {
        return null;
    }
}

async function openChatById(chatId, { closeMobileTools = false, owner = '' } = {}) {
    const nextChatId = normalizeChatFileName(chatId);
    const chatContext = getChatUiContext();

    if (!nextChatId || !chatContext.context) {
        return;
    }

    // A list passes the group or character it was drawn for, since another open may have cleared or replaced
    // the selection before the tap.
    const currentOwner = getChatListOwner(chatContext);
    const [groupId, avatar] = readChatListOwner(owner) ?? JSON.parse(currentOwner);

    if (nextChatId === chatContext.chatId && JSON.stringify([groupId, avatar]) === currentOwner) {
        if (closeMobileTools) {
            closeMobileChatTools();
        }
        return;
    }

    try {
        if (groupId) {
            await chatContext.context.openGroupChat?.(String(groupId), nextChatId);
        } else {
            await chatContext.context.openCharacterChat?.(nextChatId, { avatar: avatar ? String(avatar) : undefined });
        }
    } finally {
        if (closeMobileTools) {
            closeMobileChatTools();
        }

        scheduleChatbarRefresh(80);
    }
}

async function handleRenameChat() {
    const chatContext = getChatUiContext();
    const currentChatId = chatContext.chatId;

    if (!currentChatId || typeof chatContext.context?.renameChat !== 'function') {
        return;
    }

    const newChatName = await chatContext.context.Popup?.show?.input?.('Rename chat', 'Enter a new chat name:', currentChatId);

    if (!newChatName || String(newChatName).trim() === currentChatId) {
        return;
    }

    try {
        await chatContext.context.renameChat(currentChatId, String(newChatName).trim());
    } catch {
        return;
    }
    scheduleChatbarRefresh(120);
}

async function handleDeleteChat() {
    const chatContext = getChatUiContext();

    if (!chatContext.chatId) {
        return;
    }

    const move = await confirmDelete({
        today: () => chatContext.context?.Popup?.show?.confirm?.('Delete chat?', 'This action cannot be undone.'),
        ask: { title: t`Move this chat to the Litterbox?`, lines: [String(chatContext.chatId)], gone: { kind: 'chat', label: String(chatContext.chatId) } },
    });
    if (!move) {
        return;
    }

    if (isLitterboxOn()) {
        const { deleteOpenChat } = await getChatScriptModule();
        if (await deleteOpenChat(move) === false) globalThis.toastr?.error?.(t`Could not delete the chat. Try again.`);
        await move.offerUndo();
    } else {
        await chatContext.context?.executeSlashCommandsWithOptions?.('/delchat');
    }
    scheduleChatbarRefresh(150);
}

function setBottomChatActionBusy(button, busy) {
    if (!(button instanceof HTMLElement)) {
        return;
    }

    button.classList.toggle('is-busy', Boolean(busy));
    setButtonDisabled(button, Boolean(busy));
}

async function handleAutoNameChat() {
    const chatContext = getChatUiContext();
    const button = getBottomChatBarState().autoNameButton;

    if (!chatContext.hasChat) {
        return;
    }

    setBottomChatActionBusy(button, true);
    try {
        const { autoLabelCurrentChat } = await getChatScriptModule();
        if (typeof autoLabelCurrentChat !== 'function') {
            throw new Error('Chat auto-name helper is unavailable.');
        }

        await autoLabelCurrentChat();
        scheduleBottomChatBarRefresh(160);
    } catch (error) {
        console.error('[Neconyan] Failed to auto-name current chat.', error);
        globalThis.toastr?.error?.(String(error?.message || error), 'Auto-name Chat');
    } finally {
        setBottomChatActionBusy(button, false);
    }
}

function getMassDeleteOlderThanDays(files, days, currentChatId) {
    const numericDays = Number(days);
    if (!Number.isFinite(numericDays) || numericDays <= 0) {
        return [];
    }

    const cutoff = Date.now() - (numericDays * 24 * 60 * 60 * 1000);
    return files.filter(chatFile => chatFile.fileName !== currentChatId && chatFile.sortTimestamp > 0 && chatFile.sortTimestamp < cutoff);
}

function bindChatDeleteVisualViewport(overlay) {
    const visualViewport = window.visualViewport;
    if (!(overlay instanceof HTMLElement) || !isMobileViewport() || !visualViewport) {
        return () => {};
    }

    let animationFrame = 0;

    function readViewportNumber(value, fallback = 0) {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? number : fallback;
    }

    function update() {
        animationFrame = 0;
        const fallbackWidth = window.innerWidth || document.documentElement.clientWidth || 0;
        const fallbackHeight = window.innerHeight || document.documentElement.clientHeight || 0;
        const isKeyboardClosed = Math.abs(readViewportNumber(visualViewport.height, fallbackHeight) - fallbackHeight) <= 2
            && Math.abs(readViewportNumber(visualViewport.offsetTop) || 0) <= 2
            && Math.abs(readViewportNumber(visualViewport.offsetLeft) || 0) <= 2;

        if (isKeyboardClosed) {
            overlay.style.removeProperty('--sb-chat-delete-vv-left');
            overlay.style.removeProperty('--sb-chat-delete-vv-top');
            overlay.style.removeProperty('--sb-chat-delete-vv-width');
            overlay.style.removeProperty('--sb-chat-delete-vv-height');
            overlay.style.removeProperty('--sb-chat-delete-safe-bottom');
            overlay.classList.remove('sb-chat-delete-overlay--keyboard-open');
            return;
        }

        const viewportLeft = Math.max(0, readViewportNumber(visualViewport.offsetLeft));
        const viewportTop = Math.max(0, readViewportNumber(visualViewport.offsetTop));
        const viewportWidth = Math.max(1, readViewportNumber(visualViewport.width, fallbackWidth));
        const viewportHeight = Math.max(1, readViewportNumber(visualViewport.height, fallbackHeight));

        overlay.classList.add('sb-chat-delete-overlay--keyboard-open');
        overlay.style.setProperty('--sb-chat-delete-vv-left', `${viewportLeft}px`);
        overlay.style.setProperty('--sb-chat-delete-vv-top', `${viewportTop}px`);
        overlay.style.setProperty('--sb-chat-delete-vv-width', `${viewportWidth}px`);
        overlay.style.setProperty('--sb-chat-delete-vv-height', `${viewportHeight}px`);
        // The keyboard hides the home indicator, so its safe area needs no gap.
        if (fallbackHeight - (viewportTop + viewportHeight) > MOBILE_IOS_KEYBOARD_MIN_HEIGHT_PX) {
            overlay.style.setProperty('--sb-chat-delete-safe-bottom', '0px');
        } else {
            overlay.style.removeProperty('--sb-chat-delete-safe-bottom');
        }
    }

    function scheduleUpdate() {
        if (animationFrame) {
            return;
        }

        animationFrame = window.requestAnimationFrame(update);
    }

    overlay.classList.add('sb-chat-delete-overlay--visual-viewport');
    update();
    visualViewport.addEventListener('resize', scheduleUpdate);
    visualViewport.addEventListener('scroll', scheduleUpdate);
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('orientationchange', scheduleUpdate);

    return () => {
        if (animationFrame) {
            window.cancelAnimationFrame(animationFrame);
        }

        visualViewport.removeEventListener('resize', scheduleUpdate);
        visualViewport.removeEventListener('scroll', scheduleUpdate);
        window.removeEventListener('resize', scheduleUpdate);
        window.removeEventListener('orientationchange', scheduleUpdate);
        overlay.classList.remove('sb-chat-delete-overlay--visual-viewport');
        overlay.style.removeProperty('--sb-chat-delete-vv-left');
        overlay.style.removeProperty('--sb-chat-delete-vv-top');
        overlay.style.removeProperty('--sb-chat-delete-vv-width');
        overlay.style.removeProperty('--sb-chat-delete-vv-height');
        overlay.style.removeProperty('--sb-chat-delete-safe-bottom');
    };
}

function showBottomChatMassDeleteDialog(files, currentChatId) {
    return new Promise(resolve => {
        const overlay = createElement('div', { className: 'sb-chat-delete-overlay' });
        const dialog = createElement('div', {
            className: 'sb-chat-delete-dialog',
            attrs: {
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': 'sb-chat-delete-title',
            },
        });
        const title = createElement('h3', { id: 'sb-chat-delete-title', text: 'Mass delete chats' });
        const note = createElement('p', {
            className: 'sb-chat-delete-note',
            text: 'Delete saved chats for the current character or group. The open chat is protected.',
        });
        const list = createElement('div', { className: 'sb-chat-delete-list' });
        const ageRow = createElement('div', { className: 'sb-chat-delete-age' });
        const ageLabel = createElement('label', { text: 'Older than' });
        const ageInput = createElement('input', {
            className: 'text_pole',
            attrs: { type: 'number', min: '1', step: '1', value: '30', inputmode: 'numeric' },
        });
        const dayText = createElement('span', { text: 'days' });
        const presets = createElement('div', { className: 'sb-chat-delete-presets' });
        const status = createElement('small', { className: 'sb-chat-delete-status' });
        const actions = createElement('div', { className: 'sb-chat-delete-actions' });
        const deleteSelectedButton = createElement('button', { className: 'menu_button', text: 'Delete selected', attrs: { type: 'button' } });
        const deleteOlderButton = createElement('button', { className: 'menu_button', text: 'Delete older', attrs: { type: 'button' } });
        const cancelButton = createElement('button', { className: 'menu_button', text: 'Cancel', attrs: { type: 'button' } });
        const checkboxes = [];
        let cleanupVisualViewport = () => {};
        let isFinished = false;

        function finish(result) {
            if (isFinished) {
                return;
            }

            isFinished = true;
            document.removeEventListener('keydown', handleKeydown);
            cleanupVisualViewport();
            overlay.remove();
            resolve(result);
        }

        function getSelectedNames() {
            return checkboxes.filter(checkbox => checkbox.checked).map(checkbox => checkbox.value);
        }

        function updateStatus() {
            const selectedCount = getSelectedNames().length;
            const olderCount = getMassDeleteOlderThanDays(files, ageInput.value, currentChatId).length;
            status.textContent = t`${selectedCount} selected. ${olderCount} older than ${ageInput.value || 0} day(s).`;
            deleteSelectedButton.disabled = selectedCount === 0;
            deleteOlderButton.disabled = olderCount === 0;
        }

        function handleKeydown(event) {
            if (event.key === 'Escape') {
                finish(null);
            }
        }

        for (const days of [7, 30, 90, 180]) {
            const button = createElement('button', { className: 'menu_button', text: String(days), attrs: { type: 'button' } });
            button.addEventListener('click', () => {
                ageInput.value = String(days);
                updateStatus();
            });
            presets.appendChild(button);
        }

        for (const chatFile of files) {
            const row = createElement('label', { className: 'sb-chat-delete-row' });
            const checkbox = createElement('input', {
                attrs: {
                    type: 'checkbox',
                    value: chatFile.fileName,
                },
            });
            checkbox.disabled = chatFile.fileName === currentChatId;
            const text = createElement('span', { className: 'sb-chat-delete-row-text' });
            const name = createElement('strong', { text: chatFile.fileName, attrs: { 'data-i18n-ignore': '' } });
            const meta = createElement('small', { text: [formatChatTimestamp(chatFile.lastMessage), chatFile.chatItems ? formatInterfaceCount('context_messages', chatFile.chatItems, { translate, getCurrentLocale }) : ''].filter(Boolean).join(' - ') });

            text.append(name, meta);
            row.append(checkbox, text);
            list.appendChild(row);
            if (checkbox instanceof HTMLInputElement && !checkbox.disabled) {
                checkbox.addEventListener('change', updateStatus);
                checkboxes.push(checkbox);
            }
        }

        ageInput.addEventListener('input', updateStatus);
        deleteSelectedButton.addEventListener('click', () => finish({ mode: 'selected', names: getSelectedNames() }));
        deleteOlderButton.addEventListener('click', () => finish({ mode: 'older', days: Number(ageInput.value) }));
        cancelButton.addEventListener('click', () => finish(null));
        overlay.addEventListener('click', event => {
            if (event.target === overlay) {
                finish(null);
            }
        });

        ageLabel.append(ageInput, dayText);
        ageRow.append(ageLabel, presets);
        actions.append(deleteSelectedButton, deleteOlderButton, cancelButton);
        dialog.append(title, note, ageRow, status, list, actions);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
        cleanupVisualViewport = bindChatDeleteVisualViewport(overlay);
        document.addEventListener('keydown', handleKeydown);
        updateStatus();
        if (!isMobileViewport()) {
            ageInput.focus({ preventScroll: true });
        }
    });
}

async function deleteChatFileForContext(chatContext, fileName, chatModule, move = null) {
    if (chatContext.group?.id) {
        const { deleteGroupChatByName } = await import('./group-chats.js');
        return deleteGroupChatByName(chatContext.group.id, fileName, { move });
    }

    if (chatContext.context?.characterId !== undefined && chatContext.context?.characterId !== null) {
        return chatModule.deleteCharacterChatByName(chatContext.context.characterId, fileName, { move });
    }

    return false;
}

async function handleMassDeleteChats() {
    const chatContext = getChatUiContext();
    const button = getBottomChatBarState().massDeleteButton;

    if (!chatContext.canBrowseChats) {
        return;
    }

    setBottomChatActionBusy(button, true);
    try {
        const files = await getChatFilesForContext(chatContext);
        const deletableFiles = files.filter(chatFile => chatFile.fileName !== chatContext.chatId);
        if (!deletableFiles.length) {
            globalThis.toastr?.info?.('No saved chats can be deleted for this character or group.', 'Mass Delete Chats');
            return;
        }

        const result = await showBottomChatMassDeleteDialog(files, chatContext.chatId);
        if (!result) {
            return;
        }

        const names = result.mode === 'older'
            ? getMassDeleteOlderThanDays(files, result.days, chatContext.chatId).map(chatFile => chatFile.fileName)
            : result.names;

        if (!names.length) {
            return;
        }

        const move = await confirmDelete({
            today: async () => await chatContext.context?.Popup?.show?.confirm?.('Delete chats?', `Delete ${names.length} chat(s)? This cannot be undone.`)
                ?? window.confirm(t`Delete ${names.length} chat(s)? This cannot be undone.`),
            ask: { title: formatInterfaceCount('litterbox_move_chats', names.length, { translate, getCurrentLocale }), count: names.length, gone: { kind: 'chat', count: names.length } },
        });
        if (!move) {
            return;
        }

        const chatModule = await getChatScriptModule();
        let deletedCount = 0;
        for (const fileName of names) {
            if (await deleteChatFileForContext(chatContext, fileName, chatModule, move)) deletedCount++;
        }

        const undoOffered = await move.offerUndo();
        if (deletedCount < names.length) globalThis.toastr?.warning?.(t`${deletedCount} of ${names.length} chats deleted. Try the rest again.`, 'Mass Delete Chats');
        else if (!undoOffered) globalThis.toastr?.success?.(`Deleted ${names.length} chat(s).`, 'Mass Delete Chats');
        scheduleBottomChatBarRefresh(160);
        scheduleChatbarRefresh(160);
        await chatModule.displayPastChats?.();
    } catch (error) {
        console.error('[Neconyan] Failed to mass delete chats.', error);
        globalThis.toastr?.error?.(String(error?.message || error), 'Mass Delete Chats');
    } finally {
        setBottomChatActionBusy(button, false);
    }
}

async function handleCloseChat() {
    const chatContext = getChatUiContext();

    if (typeof chatContext.context?.closeCurrentChat === 'function') {
        await chatContext.context.closeCurrentChat();
    } else {
        document.getElementById('option_close_chat')?.click();
    }

    scheduleChatbarRefresh(80);
}

function handleNewChat() {
    document.getElementById('option_start_new_chat')?.click();
    scheduleChatbarRefresh(100);
}

function handleChatManagerClick() {
    document.getElementById('option_select_chat')?.click();
}

function createChatField({ id = '', icon, title, tagName = 'label', className = '' }) {
    const field = createElement(tagName, {
        id,
        className: `sb-chatbar-field ${className}`.trim(),
        attrs: {
            title,
        },
    });
    const fieldIcon = createElement('i', { className: `fa-solid ${icon}` });

    field.appendChild(fieldIcon);
    return field;
}

function setButtonDisabled(button, disabled) {
    if (!(button instanceof HTMLElement)) {
        return;
    }

    button.toggleAttribute('disabled', Boolean(disabled));
    button.classList.toggle('is-disabled', Boolean(disabled));
}

function setButtonPressed(button, pressed) {
    if (!(button instanceof HTMLElement)) {
        return;
    }

    button.classList.toggle('is-active', Boolean(pressed));
    button.setAttribute('aria-pressed', String(Boolean(pressed)));
}

function setSearchStatusText(statusText) {
    const normalizedText = String(statusText ?? '').trim();

    for (const refs of [getChatDesktopRefs(), getChatMobileRefs(), getBottomChatBarState()]) {
        const status = refs?.searchStatus;
        if (!(status instanceof HTMLElement)) {
            continue;
        }

        status.textContent = normalizedText;
        status.title = normalizedText;
        status.hidden = !normalizedText;
    }
}

function getChatScrollElement() {
    const chatRoot = document.getElementById('chat');
    return chatRoot instanceof HTMLElement ? chatRoot : null;
}

function getReducedMotionScrollBehavior() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function cancelPendingBottomChatScroll() {
    if (typeof nnPendingBottomChatScrollCancel === 'function') {
        nnPendingBottomChatScrollCancel();
        nnPendingBottomChatScrollCancel = null;
    }
}

function scrollCurrentChatToTop() {
    cancelPendingBottomChatScroll();

    const chatRoot = getChatScrollElement();
    if (!(chatRoot instanceof HTMLElement)) {
        return;
    }

    chatRoot.scrollTo({
        top: 0,
        behavior: getReducedMotionScrollBehavior(),
    });
}

function scrollCurrentChatToBottom() {
    cancelPendingBottomChatScroll();

    const context = getSillyTavernContext();

    if (typeof context?.scrollChatToBottom === 'function') {
        context.scrollChatToBottom({ force: true });
    }

    const chatRoot = getChatScrollElement();
    nnPendingBottomChatScrollCancel = jumpScrollElementToEdge(chatRoot, 'bottom', {
        settleDelays: DEFAULT_SCROLL_EDGE_SETTLE_DELAYS,
    });
}

function countRegexMatches(value, regex) {
    const text = String(value ?? '');
    if (!text || !(regex instanceof RegExp)) {
        return 0;
    }

    regex.lastIndex = 0;
    return Array.from(text.matchAll(regex)).length;
}

function populateChatSelector(select, chatFiles, chatContext, placeholder) {
    if (!(select instanceof HTMLSelectElement)) {
        return;
    }

    const currentValue = String(chatContext.chatId ?? '').trim();
    const uniqueChats = Array.from(chatFiles.reduce((map, chatFile) => {
        const fileName = String(chatFile?.fileName ?? chatFile ?? '').trim();
        if (fileName && !map.has(fileName)) {
            map.set(fileName, {
                fileName,
                tokenEstimate: Number(chatFile?.tokenEstimate ?? 0) || 0,
            });
        }

        return map;
    }, new Map()).values()).sort((left, right) => left.fileName.localeCompare(right.fileName));

    select.dataset.nnChatOwner = getChatListOwner(chatContext);
    const signature = JSON.stringify([placeholder, currentValue, uniqueChats.map(chat => [chat.fileName, chat.tokenEstimate])]);
    if (select.dataset.nnChatSelectorSignature === signature) {
        return;
    }
    select.dataset.nnChatSelectorSignature = signature;

    select.replaceChildren();

    if (!uniqueChats.length) {
        const option = createElement('option', { text: placeholder });
        option.value = '';
        option.selected = true;
        select.appendChild(option);
        select.disabled = true;
        return;
    }

    for (const chat of uniqueChats) {
        const chatName = chat.fileName;
        const option = createElement('option', { text: formatChatSelectorLabel(chatName, chat.tokenEstimate) });
        // A chat's file name is data; the placeholder option above stays unmarked.
        option.setAttribute('data-i18n-ignore', '');
        option.value = chatName;
        option.selected = chatName === currentValue;
        select.appendChild(option);
    }

    if (currentValue && !uniqueChats.some(chat => chat.fileName === currentValue)) {
        const option = createElement('option', { text: currentValue });
        option.setAttribute('data-i18n-ignore', '');
        option.value = currentValue;
        option.selected = true;
        select.appendChild(option);
    }

    select.disabled = false;
    select.value = currentValue || uniqueChats[0].fileName;
}

function createChatFileButton(chatFile, currentChatId, onSelect, { compact = false } = {}) {
    const button = createElement('button', {
        className: `sb-chat-file ${compact ? 'is-compact' : ''}`.trim(),
        attrs: {
            type: 'button',
        },
    });

    const dateLabel = formatChatTimestamp(chatFile.lastMessage);
    button.classList.toggle('is-current', chatFile.fileName === currentChatId);
    // File names, previews and sizes come from saved chats, so they are set as text, never parsed as HTML.
    const head = createElement('div', { className: 'sb-chat-file-head' });
    const title = createElement('strong', { className: 'sb-chat-file-title' });
    title.textContent = String(chatFile.fileName ?? '');
    const date = createElement('small');
    date.textContent = String(dateLabel || '');
    head.append(title, date);
    const preview = createElement('span', { className: 'sb-chat-file-preview' });
    preview.textContent = String(chatFile.preview ?? '');
    const meta = createElement('div', { className: 'sb-chat-file-meta' });
    const count = createElement('small');
    count.textContent = chatFile.chatItems ? formatInterfaceCount('context_messages', chatFile.chatItems, { translate, getCurrentLocale }) : '';
    const size = createElement('small');
    size.textContent = String(chatFile.fileSize || '');
    meta.append(count, size);
    button.replaceChildren(head, preview, meta);

    button.addEventListener('click', () => {
        void onSelect(chatFile.fileName);
    });

    return button;
}

function renderChatFiles(listRoot, files, currentChatId, { compact = false, emptyTitle = 'No chats yet.', emptyBody = 'Start a chat to see it here.', onSelect } = {}) {
    if (!(listRoot instanceof HTMLElement)) {
        return;
    }

    listRoot.replaceChildren();

    if (!files.length) {
        const empty = createElement('div', { className: `sb-chat-files-empty ${compact ? 'is-compact' : ''}`.trim() });
        empty.innerHTML = `<strong>${emptyTitle}</strong><p>${emptyBody}</p>`;
        listRoot.appendChild(empty);
        return;
    }

    for (const chatFile of files) {
        listRoot.appendChild(createChatFileButton(chatFile, currentChatId, onSelect, { compact }));
    }
}

function buildChatSidebar() {
    const existingSidebar = getChatSidebarRefs();
    if (existingSidebar) {
        return existingSidebar;
    }

    const template = document.getElementById('generic_draggable_template');
    const movingDivs = document.getElementById('movingDivs');

    if (!(template instanceof HTMLTemplateElement) || !(movingDivs instanceof HTMLElement)) {
        return null;
    }

    const fragment = template.content.cloneNode(true);
    const root = fragment.querySelector('.draggable');
    const title = fragment.querySelector('.dragTitle');
    const closeButton = fragment.querySelector('.dragClose');

    if (!(root instanceof HTMLElement) || !(title instanceof HTMLElement) || !(closeButton instanceof HTMLElement)) {
        return null;
    }

    root.id = 'sb-chat-sidebar';
    root.classList.add('sb-chat-sidebar');
    root.style.top = 'calc(var(--sb-topbar-layout-offset) + 18px)';
    root.style.right = '16px';
    root.style.left = 'auto';
    root.style.bottom = 'auto';

    title.textContent = 'Recent Chats';

    const body = createElement('div', { className: 'sb-chat-sidebar-body' });
    const list = createElement('div', { className: 'sb-chat-sidebar-list' });
    const copyButton = createElement('button', { id: 'sb-desktop-chat-copy-link', className: 'menu_button', text: 'Copy chat link',
        attrs: { type: 'button', 'data-chat-link-copy': '', 'aria-disabled': 'true', 'aria-describedby': 'sb-desktop-chat-copy-note' } });
    copyButton.disabled = true;
    copyButton.addEventListener('click', () => { document.getElementById('option_copy_chat_link')?.click(); setChatSidebarOpenState(false); });
    const copyNote = createElement('small', { id: 'sb-desktop-chat-copy-note', text: 'Only saved chats have links. A link opens this chat in your account; it does not share it.' });
    const linkSwitches = createElement('div', { className: 'sb-chat-link-switches', attrs: { 'data-chat-link-switches': 'sb-desktop-chat' } });
    body.append(copyButton, copyNote, linkSwitches, list);
    root.appendChild(body);

    closeButton.addEventListener('click', () => setChatSidebarOpenState(false));

    movingDivs.appendChild(root);

    getChatbarState().sidebar = { root, title, list };
    window.dispatchEvent(new CustomEvent('neconyan:chat-tools-ready'));
    return getChatbarState().sidebar;
}

function isChatSidebarOpen() {
    return Boolean(getChatbarState().sidebarOpen);
}

function setChatSidebarOpenState(shouldOpen) {
    const refs = buildChatSidebar();

    if (!refs?.root) {
        return;
    }

    const isOpen = Boolean(shouldOpen);
    getChatbarState().sidebarOpen = isOpen;
    setUiVisibility(refs.root, isOpen, visible => {
        refs.root.style.display = visible ? 'flex' : 'none';
        refs.root.classList.toggle('sb-chat-sidebar-visible', visible);
    }, { edge: 'right' });
    setButtonPressed(getChatDesktopRefs()?.toggleSidebarButton, isOpen);

    if (isOpen) {
        scheduleChatbarRefresh(0);
    }
}

function toggleChatSidebar() {
    const chatContext = getChatUiContext();
    if (!chatContext.canBrowseChats) {
        return;
    }

    setConnectionStripOpenState(false);
    setChatSidebarOpenState(!isChatSidebarOpen());
}

function buildMobileChatTools() {
    const existingMobileTools = getChatMobileRefs();
    if (existingMobileTools) {
        return existingMobileTools;
    }

    const overlay = createElement('div', { id: 'sb-mobile-chat-tools' });
    const panel = createElement('div', { id: 'sb-mobile-chat-tools-panel' });
    const header = createElement('div', { className: 'sb-mobile-chat-header' });
    const dismissButton = createTopBarIconButton(
        {
            id: 'sb-mobile-chat-close',
            icon: 'fa-xmark',
            title: 'Close chat tools',
            className: 'sb-mobile-chat-close',
        },
        () => closeMobileChatTools(),
    );
    const chatSelectField = createChatField({
        id: 'sb-mobile-chat-select-field',
        icon: 'fa-comments',
        title: 'Switch chat',
        className: 'is-mobile',
    });
    const chatSelect = createElement('select', {
        id: 'sb-mobile-chat-select',
        className: 'text_pole',
        attrs: {
            'aria-label': 'Switch chat',
        },
    });
    const searchField = createChatField({
        id: 'sb-mobile-chat-search-field',
        icon: 'fa-magnifying-glass',
        title: 'Search all messages in this chat, including hidden messages',
        className: 'is-mobile',
    });
    const searchInput = createElement('input', {
        id: 'sb-mobile-chat-search',
        className: 'text_pole',
        attrs: {
            type: 'search',
            placeholder: 'Search this chat...',
            'aria-label': 'Search all messages in this chat',
        },
    });
    const searchStatus = createElement('small', { className: 'sb-chatbar-search-status' });
    const actions = createElement('div', { className: 'sb-mobile-chat-actions' });
    const recentSection = createElement('section', { className: 'sb-mobile-chat-section' });
    const recentTitle = createElement('strong', { className: 'sb-mobile-chat-section-title', text: 'Recent Chats' });
    const recentList = createElement('div', { className: 'sb-mobile-chat-files' });
    const connectionSection = createElement('section', { className: 'sb-mobile-chat-section sb-mobile-chat-connection' });
    const connectionTitle = createElement('strong', { className: 'sb-mobile-chat-section-title', text: 'Connection Profile' });
    const connectionField = createChatField({
        id: 'sb-mobile-chat-connection-field',
        icon: 'fa-plug',
        title: 'Switch connection profile',
        className: 'is-mobile',
    });
    const connectionSelect = createElement('select', {
        id: 'sb-mobile-chat-connection-select',
        className: 'text_pole',
        attrs: {
            'aria-label': 'Switch connection profile',
        },
    });
    const connectionStatus = createElement('small', { className: 'sb-mobile-chat-connection-status' });

    searchStatus.hidden = true;
    connectionSection.hidden = true;

    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');

    if ('inert' in overlay) {
        overlay.inert = true;
    }

    chatSelectField.appendChild(chatSelect);
    searchField.append(searchInput, searchStatus);
    connectionField.appendChild(connectionSelect);
    connectionSection.append(connectionTitle, connectionField, connectionStatus);
    header.append(searchField, dismissButton);

    const buttons = {
        managerButton: createTopBarIconButton({ icon: 'fa-address-book', title: 'View chat files', className: 'is-mobile-compact' }, handleChatManagerClick),
        newButton: createTopBarIconButton({ icon: 'fa-comments', title: 'Start a new chat', className: 'is-mobile-compact' }, handleNewChat),
        renameButton: createTopBarIconButton({ icon: 'fa-pen', title: 'Rename this chat', className: 'is-mobile-compact' }, () => { void handleRenameChat(); }),
        deleteButton: createTopBarIconButton({ icon: 'fa-trash', title: 'Delete this chat', className: 'is-mobile-compact' }, () => { void handleDeleteChat(); }),
        closeButton: createTopBarIconButton({ icon: 'fa-xmark', title: 'Close this chat', className: 'is-mobile-compact' }, () => { void handleCloseChat(); }),
    };

    actions.append(
        buttons.managerButton,
        buttons.newButton,
        buttons.renameButton,
        buttons.deleteButton,
        buttons.closeButton,
    );

    recentSection.append(recentTitle, recentList);
    const copyButton = createElement('button', { id: 'sb-mobile-chat-copy-link', className: 'menu_button sb-mobile-chat-copy-link', text: 'Copy chat link',
        attrs: { type: 'button', 'data-chat-link-copy': '', 'aria-disabled': 'true', 'aria-describedby': 'sb-mobile-chat-copy-note' } });
    copyButton.disabled = true;
    copyButton.addEventListener('click', () => { document.getElementById('option_copy_chat_link')?.click(); closeMobileChatTools(); });
    const copyNote = createElement('small', { id: 'sb-mobile-chat-copy-note', text: 'Only saved chats have links. A link opens this chat in your account; it does not share it.' });
    const linkSwitches = createElement('div', { className: 'sb-chat-link-switches', attrs: { 'data-chat-link-switches': 'sb-mobile-chat' } });
    panel.append(header, chatSelectField, actions, copyButton, copyNote, linkSwitches, connectionSection, recentSection);
    overlay.appendChild(panel);

    overlay.addEventListener('click', event => {
        if (event.target === overlay) {
            closeMobileChatTools();
        }
    });

    chatSelect.addEventListener('change', () => {
        void openChatById(chatSelect.value, { closeMobileTools: true, owner: chatSelect.dataset.nnChatOwner });
    });
    searchInput.addEventListener('input', () => setChatSearchQuery(searchInput.value, { source: searchInput }));
    connectionSelect.addEventListener('change', () => {
        syncConnectionProfileSelection(connectionSelect.value);
    });

    document.body.appendChild(overlay);

    getChatbarState().mobileTools = {
        overlay,
        panel,
        chatSelect,
        searchInput,
        searchStatus,
        recentList,
        connectionSection,
        connectionSelect,
        connectionStatus,
        ...buttons,
    };
    window.dispatchEvent(new CustomEvent('neconyan:chat-tools-ready'));

    return getChatbarState().mobileTools;
}

function setMobileChatToolsOpenState(shouldOpen) {
    const refs = buildMobileChatTools();
    const isOpen = Boolean(shouldOpen) && isMobileViewport();

    if (!refs?.overlay) {
        return;
    }

    getChatbarState().mobileToolsOpen = isOpen;
    setUiVisibility(refs.overlay, isOpen, visible => {
        refs.overlay.hidden = !visible;
        refs.overlay.classList.toggle('sb-chat-tools-open', visible);
        refs.overlay.setAttribute('aria-hidden', String(!visible));
        refs.overlay.inert = !visible;
        queueMobileModalStateSync();
    }, { edge: 'right', slideTarget: document.getElementById('sb-mobile-chat-tools-panel') });

    queueMobileModalStateSync();

    if (isOpen) {
        scheduleChatbarRefresh(0);
    }
}

function openMobileChatTools() {
    if (!isMobileViewport()) {
        return;
    }

    applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
        surface: nnMobileShellLifecycle.overlays.surface.CHAT_TOOLS,
        isMobileViewport: isMobileViewport(),
    }));
    setMobileChatToolsOpenState(true);
}

function closeMobileChatTools() {
    setMobileChatToolsOpenState(false);
}

function getMobileShellSurfaceForShell(shellKey) {
    if (shellKey === 'left') {
        return nnMobileShellLifecycle.overlays.surface.LEFT_SHELL;
    }

    if (shellKey === 'right') {
        return nnMobileShellLifecycle.overlays.surface.RIGHT_SHELL;
    }

    if (shellKey === 'characters') {
        return nnMobileShellLifecycle.overlays.surface.CHARACTER_PANEL;
    }

    return '';
}

function applyMobileSurfaceExclusivity(decision) {
    if (!decision || !Array.isArray(decision.closeSurfaces)) {
        return;
    }

    const surface = nnMobileShellLifecycle.overlays.surface;
    const closeSurface = {
        [surface.NAV]: () => closeMobileNav(),
        [surface.LEFT_SHELL]: () => closeShell('left'),
        [surface.RIGHT_SHELL]: () => closeShell('right'),
        [surface.CHARACTER_PANEL]: () => closeCharacterPanelUnlessPinned({ preserveCreator: true }),
        [surface.CHAT_TOOLS]: () => closeMobileChatTools(),
        [surface.CONNECTION_STRIP]: () => setConnectionStripOpenState(false),
    };

    for (const closeSurfaceKey of decision.closeSurfaces) {
        const close = closeSurface[closeSurfaceKey];
        if (typeof close !== 'function') {
            throw new Error(`Unknown mobile shell surface: ${closeSurfaceKey}`);
        }

        close();
    }
}

function toggleMobileChatTools() {
    const shouldOpen = !getChatbarState().mobileToolsOpen;

    if (shouldOpen) {
        applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
            surface: nnMobileShellLifecycle.overlays.surface.CHAT_TOOLS,
            isMobileViewport: isMobileViewport(),
        }));
    }

    setMobileChatToolsOpenState(shouldOpen);
}

function syncConnectionProfileSelection(value) {
    const sourceSelect = document.getElementById('connection_profiles');

    if (!(sourceSelect instanceof HTMLSelectElement)) {
        return;
    }

    const syncState = nnPresetApiSyncLifecycle.connectionProfiles.resolveSelectionSync({
        requestedValue: value,
        currentValue: sourceSelect.value,
    });
    if (!syncState.shouldSync) {
        return;
    }

    sourceSelect.value = syncState.nextValue;
    sourceSelect.dispatchEvent(new Event('change', { bubbles: true }));
}

function isConnectionStripOpen() {
    return Boolean(getChatbarState().connectionStripOpen);
}

function setConnectionStripOpenState(shouldOpen) {
    const desktopRefs = getChatDesktopRefs();
    const nextState = Boolean(shouldOpen);

    if (!desktopRefs?.connectionStrip) {
        return;
    }

    if (nextState) {
        applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
            surface: nnMobileShellLifecycle.overlays.surface.CONNECTION_STRIP,
            isMobileViewport: isMobileViewport(),
        }));
    }

    getChatbarState().connectionStripOpen = nextState;
    setUiVisibility(desktopRefs.connectionStrip, nextState, visible => {
        desktopRefs.connectionStrip.classList.toggle('is-open', visible);
        desktopRefs.connectionStrip.hidden = !visible;
    });
    setButtonPressed(desktopRefs.toggleConnectionButton, nextState);
}

function getCurrentMainApiValue() {
    const mainApiSelect = document.getElementById('main_api');
    const context = getSillyTavernContext();

    return nnPresetApiSyncLifecycle.api.resolveMainValue({
        selectValue: mainApiSelect instanceof HTMLSelectElement ? mainApiSelect.value : '',
        contextMainApi: context?.mainApi,
    });
}

function resolveActiveApiConnectButton() {
    const selector = nnPresetApiSyncLifecycle.api.resolveConnectButtonSelector(getCurrentMainApiValue());

    if (!selector) {
        return null;
    }

    const button = document.querySelector(selector);
    return button instanceof HTMLElement ? button : null;
}

function getSearchTerms(query = getChatbarState().searchQuery) {
    return String(query ?? '')
        .trim()
        .split(/\s+/)
        .map(term => term.trim())
        .filter(Boolean);
}

function createChatSearchRegex(terms = getSearchTerms()) {
    if (!terms.length) {
        return null;
    }

    return new RegExp(`(${terms.map(escapeRegex).join('|')})`, 'gi');
}

function addChatSearchTextSegment(segments, value) {
    const normalizedValue = String(value ?? '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (normalizedValue && !segments.includes(normalizedValue)) {
        segments.push(normalizedValue);
    }
}

function getChatSearchMessageText(message) {
    if (!message || typeof message !== 'object') {
        return '';
    }

    const segments = [];

    addChatSearchTextSegment(segments, message.extra?.display_text);
    addChatSearchTextSegment(segments, message.mes);
    addChatSearchTextSegment(segments, message.extra?.reasoning_display_text);
    addChatSearchTextSegment(segments, message.extra?.reasoning);

    return segments.join('\n');
}

function getChatSearchMatches(regex) {
    const context = getSillyTavernContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const matches = [];
    let totalMatches = 0;

    if (!(regex instanceof RegExp)) {
        return { matches, totalMatches };
    }

    chat.forEach((message, messageId) => {
        const count = countRegexMatches(getChatSearchMessageText(message), regex);
        if (!count) {
            return;
        }

        matches.push({ messageId, count, message });
        totalMatches += count;
    });

    return { matches, totalMatches };
}

function getChatMessageElement(messageId) {
    const chatRoot = getChatScrollElement();
    if (!(chatRoot instanceof HTMLElement) || !Number.isInteger(messageId)) {
        return null;
    }

    return chatRoot.querySelector(`.mes[mesid="${messageId}"]`);
}

async function waitForNextAnimationFrame() {
    await new Promise(resolve => window.requestAnimationFrame(resolve));
}

async function ensureChatMessageRendered(messageId) {
    if (!Number.isInteger(messageId) || messageId < 0) {
        return null;
    }

    let messageElement = getChatMessageElement(messageId);
    if (messageElement instanceof HTMLElement) {
        return messageElement;
    }

    const context = getSillyTavernContext();
    const chatLength = Array.isArray(context?.chat) ? context.chat.length : 0;
    const renderedMessages = Array.from(document.querySelectorAll('#chat .mes[mesid]'));
    const firstRenderedId = Number(renderedMessages.at(0)?.getAttribute('mesid') ?? NaN);
    const lastRenderedId = Number(renderedMessages.at(-1)?.getAttribute('mesid') ?? NaN);
    const chatModule = await getChatScriptModule().catch(() => null);
    const showMoreMessages = typeof context?.showMoreMessages === 'function'
        ? context.showMoreMessages
        : chatModule?.showMoreMessages;
    const showNewerMessages = typeof context?.showNewerMessages === 'function'
        ? context.showNewerMessages
        : chatModule?.showNewerMessages;
    const redisplayChat = typeof context?.redisplayChat === 'function'
        ? context.redisplayChat
        : chatModule?.redisplayChat;

    if (typeof showMoreMessages === 'function' && Number.isInteger(firstRenderedId) && messageId < firstRenderedId) {
        await showMoreMessages(firstRenderedId - messageId);
        await waitForNextAnimationFrame();
        messageElement = getChatMessageElement(messageId);
        if (messageElement instanceof HTMLElement) {
            return messageElement;
        }
    }

    if (typeof showNewerMessages === 'function' && Number.isInteger(lastRenderedId) && messageId > lastRenderedId) {
        await showNewerMessages(messageId - lastRenderedId);
        await waitForNextAnimationFrame();
        messageElement = getChatMessageElement(messageId);
        if (messageElement instanceof HTMLElement) {
            return messageElement;
        }
    }

    if (typeof redisplayChat === 'function' && chatLength > 0) {
        const fallbackStartIndex = Math.max(0, Math.min(messageId, chatLength - 1));
        if (!getChatMessageElement(fallbackStartIndex)) {
            getChatScrollElement()?.querySelectorAll('.mes, #show_more_messages, #show_newer_messages').forEach(element => element.remove());
        }

        await redisplayChat({ startIndex: fallbackStartIndex, fade: false });
        await waitForNextAnimationFrame();
        return getChatMessageElement(messageId);
    }

    return null;
}

function releaseChatSearchApply(chatbarState, applyToken) {
    window.setTimeout(() => {
        if (applyToken === chatbarState.searchApplyToken) {
            chatbarState.isApplyingSearch = false;
        }
    }, 0);
}

function getChatSearchStatusText(totalMatches, renderedMatches) {
    if (!totalMatches) {
        return 'No matches';
    }

    if (renderedMatches > 0 && renderedMatches < totalMatches) {
        return t`${renderedMatches}/${totalMatches} visible`;
    }

    if (!renderedMatches) {
        return formatInterfaceCount('hidden_matches', totalMatches, { translate, getCurrentLocale });
    }

    return formatInterfaceCount('matches', totalMatches, { translate, getCurrentLocale });
}

function clearChatSearchHighlights() {
    for (const mark of document.querySelectorAll(NN_CHAT_SEARCH_MARK_SELECTOR)) {
        if (!(mark instanceof HTMLElement) || !mark.parentNode) {
            continue;
        }

        mark.replaceWith(document.createTextNode(mark.textContent ?? ''));
    }

    document.querySelectorAll('#chat .sb-search-hit').forEach(element => {
        element.classList.remove('sb-search-hit');
    });
    document.getElementById('chat')?.normalize();
    setSearchStatusText('');
}

function highlightMessageText(root, regex) {
    if (!(root instanceof HTMLElement)) {
        return { count: 0, firstMatch: null };
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node.nodeValue?.trim()) {
                return NodeFilter.FILTER_REJECT;
            }

            const parent = node.parentElement;
            if (!parent
                || parent.closest(NN_CHAT_SEARCH_MARK_SELECTOR)
                || parent.closest('.mes_buttons, .extraMesButtons, .mes_edit_buttons, .mes_reasoning_actions, .mes_bias, .mes_avatar, .avatar, .timestamp, .tokenCounterDisplay, .mesIDDisplay, .swipes-counter')) {
                return NodeFilter.FILTER_REJECT;
            }

            return NodeFilter.FILTER_ACCEPT;
        },
    });

    const textNodes = [];
    while (walker.nextNode()) {
        textNodes.push(walker.currentNode);
    }

    let count = 0;
    let firstMatch = null;

    for (const textNode of textNodes) {
        const textValue = textNode.nodeValue ?? '';
        regex.lastIndex = 0;

        if (!regex.test(textValue)) {
            continue;
        }

        regex.lastIndex = 0;
        const fragment = document.createDocumentFragment();
        let previousIndex = 0;

        for (const match of textValue.matchAll(regex)) {
            const matchValue = match[0];
            const matchIndex = match.index ?? 0;

            if (!matchValue) {
                continue;
            }

            fragment.append(textValue.slice(previousIndex, matchIndex));

            const mark = createElement('mark', {
                className: 'sb-chat-search-hit',
                text: matchValue,
                attrs: {
                    'data-sb-chat-search': 'true',
                },
            });

            if (!firstMatch) {
                firstMatch = mark;
            }

            fragment.appendChild(mark);
            previousIndex = matchIndex + matchValue.length;
            count += 1;
        }

        fragment.append(textValue.slice(previousIndex));
        textNode.parentNode?.replaceChild(fragment, textNode);
    }

    return { count, firstMatch };
}

async function applyChatSearchHighlights({ scrollToFirst = false } = {}) {
    const chatbarState = getChatbarState();
    const terms = getSearchTerms();
    const applyToken = ++chatbarState.searchApplyToken;

    chatbarState.pendingSearchScroll = false;
    clearTimeout(chatbarState.searchTimer);
    chatbarState.isApplyingSearch = true;
    clearChatSearchHighlights();

    if (!terms.length || !getChatUiContext().hasChat) {
        chatbarState.isApplyingSearch = false;
        return;
    }

    const regex = createChatSearchRegex(terms);
    if (!(regex instanceof RegExp)) {
        chatbarState.isApplyingSearch = false;
        return;
    }

    const searchMatches = getChatSearchMatches(regex);
    const firstMatchId = searchMatches.matches[0]?.messageId;

    if (scrollToFirst && Number.isInteger(firstMatchId)) {
        setSearchStatusText('Loading match...');

        try {
            await ensureChatMessageRendered(firstMatchId);
        } catch (error) {
            console.warn('[Neconyan] Failed to reveal chat search match.', error);
        }

        if (applyToken !== chatbarState.searchApplyToken) {
            chatbarState.isApplyingSearch = false;
            return;
        }
    }

    let renderedMatches = 0;
    let firstMatch = null;

    try {
        for (const node of document.querySelectorAll('#chat .mes_text')) {
            const result = highlightMessageText(node, regex);
            renderedMatches += result.count;
            firstMatch ??= result.firstMatch;
        }
    } finally {
        releaseChatSearchApply(chatbarState, applyToken);
    }

    const totalMatches = Math.max(searchMatches.totalMatches, renderedMatches);
    setSearchStatusText(getChatSearchStatusText(totalMatches, renderedMatches));

    if (scrollToFirst && firstMatch instanceof HTMLElement) {
        scrollElementIntoManagedView(firstMatch, {
            block: 'center',
            behavior: getReducedMotionScrollBehavior(),
        });
    } else if (scrollToFirst && Number.isInteger(firstMatchId)) {
        const messageElement = getChatMessageElement(firstMatchId);
        if (messageElement instanceof HTMLElement) {
            messageElement.classList.add('sb-search-hit');
            window.setTimeout(() => messageElement.classList.remove('sb-search-hit'), 2400);
            scrollElementIntoManagedView(messageElement, {
                block: 'center',
                behavior: getReducedMotionScrollBehavior(),
            });
        }
    }
}

function scheduleChatSearchHighlight({ scrollToFirst = false } = {}) {
    const chatbarState = getChatbarState();
    chatbarState.pendingSearchScroll = chatbarState.pendingSearchScroll || scrollToFirst;

    clearTimeout(chatbarState.searchTimer);
    chatbarState.searchTimer = window.setTimeout(() => {
        const shouldScroll = chatbarState.pendingSearchScroll;
        chatbarState.pendingSearchScroll = false;
        void applyChatSearchHighlights({ scrollToFirst: shouldScroll });
    }, NN_CHATBAR_SEARCH_DEBOUNCE);
}

function setChatSearchQuery(value, { source = null } = {}) {
    const nextValue = String(value ?? '');
    const chatbarState = getChatbarState();

    chatbarState.searchQuery = nextValue;
    chatbarState.searchApplyToken += 1;

    for (const input of [getChatDesktopRefs()?.searchInput, getChatMobileRefs()?.searchInput, getBottomChatBarState()?.searchInput]) {
        if (!(input instanceof HTMLInputElement) || input === source) {
            continue;
        }

        input.value = nextValue;
    }

    if (!nextValue.trim()) {
        clearTimeout(chatbarState.searchTimer);
        chatbarState.pendingSearchScroll = false;
        chatbarState.isApplyingSearch = false;
        clearChatSearchHighlights();
        return;
    }

    scheduleChatSearchHighlight({ scrollToFirst: true });
}

function createBottomChatButton({ icon, title, className = '' }, onClick) {
    const button = createElement('button', {
        className: `sb-bottom-chat-btn ${className}`.trim(),
        attrs: {
            type: 'button',
            title,
            'aria-label': title,
        },
    });

    button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
    button.addEventListener('click', debounceAction(onClick));

    return button;
}

function createBottomChatSearchField() {
    const field = createElement('label', {
        id: 'sb-bottom-chat-search-field',
        className: 'sb-bottom-chat-search-field',
        attrs: {
            title: 'Search all messages in this chat, including hidden messages',
        },
    });
    const icon = createElement('i', {
        className: 'fa-solid fa-magnifying-glass',
        attrs: {
            'aria-hidden': 'true',
        },
    });
    const input = createElement('input', {
        id: 'sb-bottom-chat-search',
        className: 'text_pole',
        attrs: {
            type: 'search',
            placeholder: 'Search chat...',
            'aria-label': 'Search all messages in this chat',
            autocomplete: 'off',
            spellcheck: 'false',
        },
    });
    const status = createElement('small', { className: 'sb-chatbar-search-status sb-bottom-chat-search-status' });

    input.value = getChatbarState().searchQuery;
    status.hidden = true;
    field.append(icon, input, status);
    input.addEventListener('input', () => setChatSearchQuery(input.value, { source: input }));

    return { field, input, status };
}

function setBottomChatButtonIcon(button, iconClass) {
    if (!(button instanceof HTMLElement)) {
        return;
    }

    const icon = button.querySelector('i');
    if (icon instanceof HTMLElement) {
        icon.className = `fa-solid ${iconClass}`;
    }
}

function syncBottomChatBarSecondaryState() {
    const bottomChatBarState = getBottomChatBarState();
    const container = document.getElementById('sb-bottom-chat-bar');
    const isOpen = Boolean(bottomChatBarState.secondaryOpen);
    const isHiddenOnMobile = !isOpen && isMobileViewport();

    container?.classList.toggle('sb-bottom-chat-secondary-collapsed', !isOpen);

    if (bottomChatBarState.secondaryRow instanceof HTMLElement) {
        bottomChatBarState.secondaryRow.hidden = isHiddenOnMobile;
    }

    const button = bottomChatBarState.collapseToggleButton;
    if (button instanceof HTMLElement) {
        const title = isOpen ? t`Hide chat actions` : t`Show chat actions`;

        button.title = title;
        button.setAttribute('aria-label', title);
        button.setAttribute('aria-expanded', String(isOpen));
        setBottomChatButtonIcon(button, isOpen ? 'fa-chevron-up' : 'fa-chevron-down');
    }
}

function syncBottomChatBarSearchState({ focusInput = false } = {}) {
    const bottomChatBarState = getBottomChatBarState();
    const container = document.getElementById('sb-bottom-chat-bar');
    const isOpen = Boolean(bottomChatBarState.searchOpen);
    const isMobileHidden = !isOpen && isMobileViewport();

    container?.classList.toggle('sb-bottom-chat-search-open', isOpen);

    if (bottomChatBarState.searchField instanceof HTMLElement) {
        bottomChatBarState.searchField.hidden = isMobileHidden;
    }

    if (bottomChatBarState.searchInput instanceof HTMLElement) {
        if (isMobileHidden) {
            bottomChatBarState.searchInput.setAttribute('tabindex', '-1');
        } else {
            bottomChatBarState.searchInput.removeAttribute('tabindex');
        }
    }

    const button = bottomChatBarState.searchToggleButton;
    if (button instanceof HTMLElement) {
        const title = isOpen ? t`Hide chat search` : t`Search chat`;

        button.title = title;
        button.setAttribute('aria-label', title);
        setButtonPressed(button, isOpen);
    }

    if (focusInput && isOpen && bottomChatBarState.searchInput instanceof HTMLInputElement) {
        window.requestAnimationFrame(() => {
            bottomChatBarState.searchInput.focus({ preventScroll: true });
            bottomChatBarState.searchInput.select();
        });
    }
}

function setBottomChatSecondaryOpen(open, { focusSearch = false } = {}) {
    const bottomChatBarState = getBottomChatBarState();
    const searchInput = bottomChatBarState.searchInput;

    bottomChatBarState.secondaryOpen = Boolean(open);
    safeSetItem(NN_STORAGE_KEYS.bottomChatSecondaryOpen, String(bottomChatBarState.secondaryOpen));
    if (!bottomChatBarState.secondaryOpen) {
        bottomChatBarState.searchOpen = false;
        if (searchInput instanceof HTMLElement && searchInput === document.activeElement) {
            searchInput.blur();
        }
    } else if (focusSearch) {
        bottomChatBarState.searchOpen = true;
    }

    syncBottomChatBarSecondaryState();
    syncBottomChatBarSearchState({ focusInput: focusSearch });
}

function setBottomChatSearchOpen(open, { focusInput = false } = {}) {
    const bottomChatBarState = getBottomChatBarState();
    const searchInput = bottomChatBarState.searchInput;

    bottomChatBarState.searchOpen = Boolean(open);
    if (bottomChatBarState.searchOpen && !bottomChatBarState.secondaryOpen) {
        bottomChatBarState.secondaryOpen = true;
    } else if (!bottomChatBarState.searchOpen && searchInput instanceof HTMLElement && searchInput === document.activeElement) {
        searchInput.blur();
    }

    syncBottomChatBarSecondaryState();
    syncBottomChatBarSearchState({ focusInput });
}

function initChatSearchObserver() {
    const chatRoot = document.getElementById('chat');

    if (!(chatRoot instanceof HTMLElement) || getChatbarState().chatObserver) {
        return;
    }

    const observer = new MutationObserver(() => {
        if (getChatbarState().isApplyingSearch || !getSearchTerms().length) {
            return;
        }

        scheduleChatSearchHighlight({ scrollToFirst: false });
    });

    observer.observe(chatRoot, { childList: true, subtree: true });
    getChatbarState().chatObserver = observer;
}

async function getConnectionStatusText() {
    const context = getSillyTavernContext();

    if (!context) {
        return '';
    }

    if (context.onlineStatus === 'no_connection') {
        return 'No connection...';
    }

    let apiValue = String(context.mainApi ?? 'Connected').trim();
    let modelValue = String(context.onlineStatus ?? '').trim();

    try {
        const nextApiValue = await context.SlashCommandParser?.commands?.api?.callback?.({ quiet: 'true' }, '');
        if (nextApiValue) {
            apiValue = String(nextApiValue).trim();
        }
    } catch {
        // Ignore slash command lookup failures and use the current context values.
    }

    try {
        const nextModelValue = await context.SlashCommandParser?.commands?.model?.callback?.({ quiet: 'true' }, '');
        if (typeof nextModelValue === 'string' && nextModelValue.trim()) {
            modelValue = nextModelValue.trim();
        }
    } catch {
        // Ignore slash command lookup failures and use the current context values.
    }

    const apiBlock = document.getElementById('rm_api_block');

    if (apiBlock instanceof HTMLElement) {
        const apiOption = apiBlock.querySelector(`select:not(#main_api) option[value="${escapeSelectorValue(apiValue)}"]`)
            ?? apiBlock.querySelector(`select#main_api option[value="${escapeSelectorValue(apiValue)}"]`);
        const modelOption = apiBlock.querySelector(`option[value="${escapeSelectorValue(modelValue)}"]`);

        apiValue = stripDecoratedOptionText(apiOption?.textContent ?? apiValue);
        modelValue = stripDecoratedOptionText(modelOption?.textContent ?? modelValue);
    }

    return modelValue ? `${apiValue} - ${modelValue}` : apiValue;
}

function bindConnectionProfileSourceElement(sourceElement) {
    const chatbarState = getChatbarState();
    const normalizedSource = sourceElement instanceof HTMLSelectElement ? sourceElement : null;

    if (chatbarState.sourceObservedElement === normalizedSource) {
        return;
    }

    if (chatbarState.sourceObservedElement instanceof HTMLSelectElement && typeof chatbarState.sourceChangeHandler === 'function') {
        chatbarState.sourceObservedElement.removeEventListener('change', chatbarState.sourceChangeHandler);
    }

    chatbarState.sourceSelectObserver?.disconnect();
    chatbarState.sourceObservedElement = normalizedSource;
    chatbarState.sourceChangeHandler = null;

    if (!(normalizedSource instanceof HTMLSelectElement)) {
        return;
    }

    if (!chatbarState.sourceSelectObserver) {
        chatbarState.sourceSelectObserver = new MutationObserver(() => {
            scheduleChatbarRefresh(60);
        });
    }

    const handleSourceChange = () => {
        scheduleChatbarRefresh(0);
    };

    chatbarState.sourceChangeHandler = handleSourceChange;
    normalizedSource.addEventListener('change', handleSourceChange);
    chatbarState.sourceSelectObserver.observe(normalizedSource, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled'],
    });
}

function bindConnectionProfileSourceObserver() {
    const chatbarState = getChatbarState();
    if (chatbarState.sourceObserver) {
        bindConnectionProfileSourceElement(document.getElementById('connection_profiles'));
        return;
    }

    // A body-wide subtree observer sees every DOM change in the app, but the only thing
    // it must react to is the arrival, replacement or removal of #connection_profiles.
    // When the resolved element is the one already bound, the dedicated source observer
    // on the select is still attached and there is nothing to rebind.
    const observer = new MutationObserver(() => {
        const current = document.getElementById('connection_profiles');
        if (current === chatbarState.sourceObservedElement) {
            return;
        }

        bindConnectionProfileSourceElement(current);
        scheduleChatbarRefresh(60);
    });

    observer.observe(document.body, { childList: true, subtree: true });
    chatbarState.sourceObserver = observer;
    bindConnectionProfileSourceElement(document.getElementById('connection_profiles'));
}

function getChatbarContextKey(chatContext) {
    return JSON.stringify([
        chatContext.group?.id ?? null,
        chatContext.character?.avatar ?? null,
        chatContext.chatId ?? '',
        Boolean(chatContext.canBrowseChats),
        Boolean(chatContext.canStartNewChat),
        Boolean(chatContext.hasChat),
    ]);
}

function areChatFileListsVisible() {
    return isChatSidebarOpen() || (isMobileViewport() && Boolean(getChatbarState().mobileToolsOpen));
}

function syncChatbarConnectionMirror(desktopRefs, mobileRefs, connectionStatusText) {
    const connectionProfilesSource = document.getElementById('connection_profiles');
    const hasConnectionProfiles = connectionProfilesSource instanceof HTMLSelectElement;
    const connectionMirrorState = nnPresetApiSyncLifecycle.connectionProfiles.resolveMirrorState({
        hasConnectionProfiles,
        isConnectionStripOpen: isConnectionStripOpen(),
        hasActiveConnectButton: hasConnectionProfiles && Boolean(resolveActiveApiConnectButton()),
    });

    if (desktopRefs) {
        desktopRefs.toggleConnectionButton.hidden = !connectionMirrorState.shouldShowToggle;
        desktopRefs.connectionStrip.hidden = !connectionMirrorState.shouldShowDesktopStrip;
    }

    if (connectionMirrorState.shouldCloseDesktopStrip) {
        setConnectionStripOpenState(false);
    }

    if (connectionMirrorState.shouldClearMirrors) {
        if (desktopRefs) {
            if (desktopRefs.connectionSelect.childElementCount) {
                desktopRefs.connectionSelect.replaceChildren();
            }
            if (desktopRefs.connectionStatus.textContent) {
                desktopRefs.connectionStatus.textContent = '';
            }
            setButtonDisabled(desktopRefs.connectionConnectButton, connectionMirrorState.shouldDisableConnectButton);
        }

        if (mobileRefs?.connectionSection instanceof HTMLElement) {
            mobileRefs.connectionSection.hidden = !connectionMirrorState.shouldShowMobileSection;
            if (mobileRefs.connectionSelect.childElementCount) {
                mobileRefs.connectionSelect.replaceChildren();
            }
            if (mobileRefs.connectionStatus.textContent) {
                mobileRefs.connectionStatus.textContent = '';
            }
        }
    } else {
        const optionsMarkup = connectionProfilesSource.innerHTML;
        if (desktopRefs) {
            if (desktopRefs.connectionSelect.innerHTML !== optionsMarkup) {
                desktopRefs.connectionSelect.innerHTML = optionsMarkup;
            }
            desktopRefs.connectionSelect.value = connectionProfilesSource.value;
            if (desktopRefs.connectionStatus.textContent !== connectionStatusText) {
                desktopRefs.connectionStatus.textContent = connectionStatusText;
            }
            setButtonDisabled(desktopRefs.connectionConnectButton, connectionMirrorState.shouldDisableConnectButton);
        }

        if (mobileRefs?.connectionSection instanceof HTMLElement) {
            mobileRefs.connectionSection.hidden = !connectionMirrorState.shouldShowMobileSection;
            if (mobileRefs.connectionSelect.innerHTML !== optionsMarkup) {
                mobileRefs.connectionSelect.innerHTML = optionsMarkup;
            }
            mobileRefs.connectionSelect.value = connectionProfilesSource.value;
            if (mobileRefs.connectionStatus.textContent !== connectionStatusText) {
                mobileRefs.connectionStatus.textContent = connectionStatusText;
            }
        }
    }
}

async function refreshChatbarConnectionState() {
    const chatbarState = getChatbarState();
    const refreshToken = ++chatbarState.connectionRefreshToken;
    const desktopRefs = getChatDesktopRefs();
    const mobileRefs = getChatMobileRefs();

    if (!desktopRefs && !mobileRefs) {
        return;
    }

    const connectionStatusText = await getConnectionStatusText();

    if (refreshToken !== chatbarState.connectionRefreshToken) {
        return;
    }

    syncChatbarConnectionMirror(desktopRefs, mobileRefs, connectionStatusText);

    if (desktopRefs) {
        setButtonPressed(desktopRefs.toggleConnectionButton, isConnectionStripOpen());
    }
}

async function refreshChatbarState() {
    const chatbarState = getChatbarState();
    const refreshToken = ++chatbarState.refreshToken;
    const desktopRefs = getChatDesktopRefs();
    const mobileRefs = getChatMobileRefs();

    if (!desktopRefs && !mobileRefs) {
        return;
    }

    const chatContext = getChatUiContext();
    const contextKey = getChatbarContextKey(chatContext);
    const listsVisible = areChatFileListsVisible();

    // With both chat lists closed, the chat bar only shows the current chat name and
    // the buttons' enabled state. Neither changes while a reply streams, so a refresh
    // that would repeat the same list request and the same option rebuild can stop here.
    if (!listsVisible
        && chatbarState.renderedListing?.contextKey === contextKey
        && chatbarState.renderedListing?.revision === chatbarListingRevision) {
        return;
    }

    const files = await getChatFilesForContext(chatContext);
    const connectionStatusText = await getConnectionStatusText();

    if (refreshToken !== chatbarState.refreshToken) {
        return;
    }

    const chatNames = files.map(chat => chat.fileName);

    if (chatContext.chatId && !chatNames.includes(chatContext.chatId)) {
        files.unshift({ fileName: chatContext.chatId, tokenEstimate: 0 });
    }

    populateChatSelector(desktopRefs?.chatSelect, files, chatContext, chatContext.canBrowseChats ? 'No saved chats yet' : 'No chat selected');
    populateChatSelector(mobileRefs?.chatSelect, files, chatContext, chatContext.canBrowseChats ? 'No saved chats yet' : 'No chat selected');

    if (desktopRefs) {
        setButtonDisabled(desktopRefs.managerButton, !chatContext.canBrowseChats);
        setButtonDisabled(desktopRefs.toggleSidebarButton, !chatContext.canBrowseChats);
        setButtonDisabled(desktopRefs.newButton, !chatContext.canStartNewChat);
        setButtonDisabled(desktopRefs.renameButton, !chatContext.hasChat);
        setButtonDisabled(desktopRefs.deleteButton, !chatContext.hasChat);
        setButtonDisabled(desktopRefs.closeButton, !chatContext.hasChat);
        setButtonDisabled(desktopRefs.chatSelect, !chatContext.canBrowseChats);
        setButtonDisabled(desktopRefs.searchInput, !chatContext.hasChat);
    }

    if (mobileRefs) {
        setButtonDisabled(mobileRefs.managerButton, !chatContext.canBrowseChats);
        setButtonDisabled(mobileRefs.newButton, !chatContext.canStartNewChat);
        setButtonDisabled(mobileRefs.renameButton, !chatContext.hasChat);
        setButtonDisabled(mobileRefs.deleteButton, !chatContext.hasChat);
        setButtonDisabled(mobileRefs.closeButton, !chatContext.hasChat);
        setButtonDisabled(mobileRefs.chatSelect, !chatContext.canBrowseChats);
        setButtonDisabled(mobileRefs.searchInput, !chatContext.hasChat);
    }

    syncChatbarConnectionMirror(desktopRefs, mobileRefs, connectionStatusText);

    const listOwner = getChatListOwner(chatContext);
    const filesSignature = JSON.stringify([listOwner, chatContext.chatId, files.map(chat => [
        chat.fileName,
        chat.tokenEstimate,
        chat.preview,
        chat.lastMessage,
        chat.fileSize,
        chat.chatItems,
    ])]);
    const renderedFiles = chatbarState.renderedFiles ?? {};

    if (isChatSidebarOpen() && renderedFiles.sidebarSignature !== filesSignature) {
        renderChatFiles(getChatSidebarRefs()?.list, files, chatContext.chatId, {
            onSelect: chatId => openChatById(chatId, { owner: listOwner }),
        });
        renderedFiles.sidebarSignature = filesSignature;
    }

    if (isMobileViewport() && chatbarState.mobileToolsOpen && renderedFiles.mobileSignature !== filesSignature) {
        renderChatFiles(mobileRefs?.recentList, files, chatContext.chatId, {
            compact: true,
            onSelect: chatId => openChatById(chatId, { closeMobileTools: true, owner: listOwner }),
        });
        renderedFiles.mobileSignature = filesSignature;
    }

    chatbarState.renderedFiles = renderedFiles;

    chatbarState.renderedListing = { contextKey, revision: chatbarListingRevision };

    if (desktopRefs) {
        setButtonPressed(desktopRefs.toggleSidebarButton, isChatSidebarOpen());
        setButtonPressed(desktopRefs.toggleConnectionButton, isConnectionStripOpen());
    }

    if (!chatContext.canBrowseChats) {
        setChatSidebarOpenState(false);
    }

    if (!chatContext.hasChat) {
        clearChatSearchHighlights();
    } else if (getSearchTerms().length) {
        scheduleChatSearchHighlight({ scrollToFirst: false });
    }
}

function scheduleChatbarConnectionRefresh(delay = 0) {
    const chatbarState = getChatbarState();
    const safeDelay = Math.max(0, Number(delay) || 0);

    window.clearTimeout(chatbarState.connectionRefreshTimer);
    chatbarState.connectionRefreshTimer = window.setTimeout(() => {
        chatbarState.connectionRefreshTimer = 0;
        void refreshChatbarConnectionState().catch(error => {
            console.warn('[Neconyan] Failed to refresh chat tools connection state.', error);
        });
    }, safeDelay);
}

function scheduleChatbarRefresh(delay = 0) {
    const chatbarState = getChatbarState();
    const safeDelay = Math.max(0, Number(delay) || 0);

    window.clearTimeout(chatbarState.refreshTimer);
    chatbarState.refreshTimer = window.setTimeout(() => {
        chatbarState.refreshTimer = 0;
        void refreshChatbarState().catch(error => {
            console.warn('[Neconyan] Failed to refresh chat tools state.', error);
        });
    }, safeDelay);
}

function scheduleChatbarBindingRetry(delay = 240) {
    const chatbarState = getChatbarState();

    window.clearTimeout(chatbarState.bindingRetryTimer);
    chatbarState.bindingRetryTimer = window.setTimeout(() => {
        bindChatbarEvents();
    }, delay);
}

function bindChatbarWindowEvents() {
    const chatbarState = getChatbarState();

    if (chatbarState.windowBindingsAttached) {
        return;
    }

    const refreshWithContext = () => {
        window.requestAnimationFrame(() => scheduleChatbarRefresh(0));
        bindChatbarEvents();
    };
    // Refresh at the first foreground signal, without repeating the same chat
    // list request for the remaining signals in the burst.
    const requestForegroundRefresh = nnMobileShellLifecycle.foreground.createRefreshCoalescer({
        refresh: refreshWithContext,
        coalesceMs: NN_FOREGROUND_REFRESH_COALESCE_MS,
        isActive: () => !document.hidden,
    }).request;

    window.addEventListener('pageshow', requestForegroundRefresh, { passive: true });
    window.addEventListener('focus', requestForegroundRefresh, { passive: true });
    window.addEventListener('neconyan:litterbox-restored', () => scheduleChatbarRefresh(0));
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            requestForegroundRefresh();
        }
    });

    chatbarState.windowBindingsAttached = true;
}

function bindChatbarEvents() {
    const chatbarState = getChatbarState();
    const context = getSillyTavernContext();
    const eventSource = context?.eventSource;
    const eventTypes = context?.eventTypes ?? context?.event_types;

    bindChatbarWindowEvents();
    initChatSearchObserver();
    bindConnectionProfileSourceObserver();

    if (!eventSource || !eventTypes) {
        scheduleChatbarRefresh(0);
        scheduleChatbarBindingRetry();
        return;
    }

    window.clearTimeout(chatbarState.bindingRetryTimer);

    if (chatbarState.boundEventSource === eventSource) {
        scheduleChatbarRefresh(0);
        return;
    }

    const refresh = () => scheduleChatbarRefresh(0);
    const refreshConnection = () => scheduleChatbarConnectionRefresh(0);
    const events = [
        eventTypes.APP_READY,
        eventTypes.CHAT_CHANGED,
        eventTypes.CHAT_RENAMED,
        eventTypes.CHAT_LOADED,
        eventTypes.CHAT_CREATED,
        eventTypes.GROUP_CHAT_CREATED,
        eventTypes.CHAT_DELETED,
        eventTypes.GROUP_CHAT_DELETED,
        eventTypes.MESSAGE_RECEIVED,
        eventTypes.MESSAGE_UPDATED,
        eventTypes.MESSAGE_EDITED,
        eventTypes.MESSAGE_DELETED,
        eventTypes.MESSAGE_SWIPED,
        eventTypes.MESSAGE_SWIPE_DELETED,
    ].filter(Boolean);
    // These change only the connection mirror. They used to reload the chat list too,
    // which rebuilds every chat row for a profile switch or a settings save.
    const connectionEvents = [
        eventTypes.CONNECTION_PROFILE_LOADED,
        eventTypes.CONNECTION_PROFILE_CREATED,
        eventTypes.CONNECTION_PROFILE_UPDATED,
        eventTypes.CONNECTION_PROFILE_DELETED,
        eventTypes.MAIN_API_CHANGED,
        eventTypes.ONLINE_STATUS_CHANGED,
        eventTypes.SETTINGS_UPDATED,
    ].filter(Boolean);

    for (const eventName of new Set(events)) {
        eventSource.on(eventName, refresh);
    }

    for (const eventName of new Set(connectionEvents)) {
        eventSource.on(eventName, refreshConnection);
    }

    bindChatListingInvalidation(eventSource, eventTypes);

    chatbarState.boundEventSource = eventSource;
    scheduleChatbarRefresh(0);
}

function getCanonicalTopSettingsHolder() {
    return Array.from(document.querySelectorAll('#top-settings-holder'))
        .find(element => element instanceof HTMLElement && element.parentElement === document.body)
        ?? document.getElementById('top-settings-holder');
}

function getCharacterDrawerHost() {
    const topSettingsHolder = getCanonicalTopSettingsHolder();
    const hosts = Array.from(document.querySelectorAll('#rightNavHolder')).filter(element => element instanceof HTMLElement);
    const host = hosts.find(element => element.classList.contains('sb-drawer-host') && element.closest('#top-settings-holder') === topSettingsHolder)
        ?? hosts.find(element => element.classList.contains('sb-drawer-host'))
        ?? hosts.find(element => element.closest('#top-settings-holder') === topSettingsHolder)
        ?? document.getElementById('rightNavHolder');

    if (host instanceof HTMLElement && topSettingsHolder instanceof HTMLElement && host.parentElement === topSettingsHolder && topSettingsHolder.firstElementChild !== host) {
        topSettingsHolder.insertBefore(host, topSettingsHolder.firstElementChild);
    }

    return host instanceof HTMLElement ? host : null;
}

function getCharacterPanel() {
    const panel = getCharacterDrawerHost()?.querySelector(':scope > #right-nav-panel')
        ?? document.querySelector('#right-nav-panel.sb-character-drawer-root')
        ?? document.getElementById('right-nav-panel');

    return panel instanceof HTMLElement ? panel : null;
}

function getDrawerRoot(drawerRootOrId) {
    if (drawerRootOrId === 'right-nav-panel') {
        return getCharacterPanel();
    }

    return typeof drawerRootOrId === 'string'
        ? document.getElementById(drawerRootOrId)
        : drawerRootOrId;
}

function getDrawerIcon(drawerIconOrSelector) {
    if (typeof drawerIconOrSelector === 'string') {
        return document.querySelector(drawerIconOrSelector);
    }

    return drawerIconOrSelector;
}

function syncDrawerIconState(drawerIconOrSelector, shouldOpen) {
    const icon = getDrawerIcon(drawerIconOrSelector);

    if (!(icon instanceof HTMLElement)) {
        return;
    }

    icon.classList.toggle('openIcon', Boolean(shouldOpen));
    icon.classList.toggle('closedIcon', !shouldOpen);
}

function isDrawerActuallyOpen(drawerRootOrId) {
    const el = getDrawerRoot(drawerRootOrId);

    if (!(el instanceof HTMLElement) || !el.classList.contains('openDrawer') || isUiClosing(el)) {
        return false;
    }

    const styles = getComputedStyle(el);
    // checkVisibility answers from styles alone instead of forcing a layout.
    const rendered = typeof el.checkVisibility === 'function'
        ? el.checkVisibility()
        : el.getClientRects().length > 0;
    return styles.display !== 'none'
        && styles.visibility !== 'hidden'
        && styles.pointerEvents !== 'none'
        && rendered;
}

function isMobileOverlayActuallyOpen(overlayRootOrId, openClass) {
    const el = getDrawerRoot(overlayRootOrId);

    if (!(el instanceof HTMLElement) || !el.classList.contains(openClass)) {
        return false;
    }

    const isExplicitlyHidden = el.hidden || el.getAttribute('aria-hidden') === 'true';
    if (isExplicitlyHidden) {
        return false;
    }

    const styles = getComputedStyle(el);
    // checkVisibility answers from styles alone instead of forcing a layout.
    const rendered = typeof el.checkVisibility === 'function'
        ? el.checkVisibility()
        : el.getClientRects().length > 0;
    return styles.display !== 'none'
        && styles.visibility !== 'hidden'
        && styles.pointerEvents !== 'none'
        && rendered;
}

function getMobileModalRootCandidates() {
    const chatTools = getChatbarState().mobileTools?.overlay ?? document.getElementById('sb-mobile-chat-tools');
    return [
        document.getElementById(getShellConfig('left').rootPanelId),
        document.getElementById(getShellConfig('right').rootPanelId),
        getCharacterPanel(),
        document.getElementById('sb-mobile-nav'),
        chatTools,
    ].filter(element => element instanceof HTMLElement);
}

function isMobileModalRootOpen(root) {
    if (!(root instanceof HTMLElement)) {
        return false;
    }

    if (root.id === 'sb-mobile-nav') {
        return isMobileOverlayActuallyOpen(root, 'sb-nav-open');
    }

    if (root.id === 'sb-mobile-chat-tools') {
        return isMobileOverlayActuallyOpen(root, 'sb-chat-tools-open');
    }

    return isDrawerActuallyOpen(root);
}

function getActiveMobileModalRoots() {
    if (!isMobileViewport()) {
        return [];
    }

    return getMobileModalRootCandidates().filter(root => isMobileModalRootOpen(root));
}

function setElementInertForMobileModal(element, shouldInert) {
    if (!(element instanceof HTMLElement)) {
        return;
    }

    if (shouldInert) {
        if (!element.hasAttribute('data-sb-mobile-modal-prev-aria-hidden')) {
            element.setAttribute(
                'data-sb-mobile-modal-prev-aria-hidden',
                element.getAttribute('aria-hidden') ?? '',
            );
        }

        element.setAttribute('aria-hidden', 'true');
        if ('inert' in element) {
            element.inert = true;
        }
        return;
    }

    const previousAriaHidden = element.getAttribute('data-sb-mobile-modal-prev-aria-hidden');
    if (previousAriaHidden !== null) {
        if (previousAriaHidden) {
            element.setAttribute('aria-hidden', previousAriaHidden);
        } else {
            element.removeAttribute('aria-hidden');
        }
        element.removeAttribute('data-sb-mobile-modal-prev-aria-hidden');
    }

    if ('inert' in element) {
        element.inert = false;
    }
}

function setMobileModalRootA11y(root, isActiveRoot) {
    if (!(root instanceof HTMLElement)) {
        return;
    }

    const hasManagedAriaState = root.id === 'sb-mobile-nav' || root.id === 'sb-mobile-chat-tools';

    if (isActiveRoot) {
        if (hasManagedAriaState) {
            root.setAttribute('aria-hidden', 'false');
            if ('inert' in root) {
                root.inert = false;
            }
            return;
        }

        if (!root.hasAttribute('data-sb-mobile-modal-root-prev-aria-hidden')) {
            root.setAttribute(
                'data-sb-mobile-modal-root-prev-aria-hidden',
                root.getAttribute('aria-hidden') ?? '',
            );
        }

        root.setAttribute('aria-hidden', 'false');
        if ('inert' in root) {
            root.inert = false;
        }
        return;
    }

    if (hasManagedAriaState) {
        return;
    }

    const previousAriaHidden = root.getAttribute('data-sb-mobile-modal-root-prev-aria-hidden');
    if (previousAriaHidden !== null) {
        if (previousAriaHidden) {
            root.setAttribute('aria-hidden', previousAriaHidden);
        } else {
            root.removeAttribute('aria-hidden');
        }
        root.removeAttribute('data-sb-mobile-modal-root-prev-aria-hidden');
    }
}

function syncMobileModalState() {
    const activeRoots = getActiveMobileModalRoots();
    const activeRootSet = new Set(activeRoots);
    const modalState = nnMobileShellLifecycle.modal.resolveA11yState({
        activeRootIds: activeRoots.map(root => root.id),
    });

    document.body?.classList.toggle('sb-mobile-modal-open', modalState.hasActiveMobileModal);

    for (const root of getMobileModalRootCandidates()) {
        setMobileModalRootA11y(root, activeRootSet.has(root));
    }

    // Neconyan: only the chat is inerted. Mobile panels dock below the top bar instead of
    // covering it, so its proxy buttons stay reachable and re-tapping one closes the panel,
    // same as on desktop.
    // A phone or full-width Scratchpad also covers the chat. Combine these reasons
    // here so closing another panel cannot make the covered chat interactive again.
    const body = document.body?.classList;
    const scratchpadCoversChat = body?.contains('neconyan-scratchpad-open') && !body.contains('neconyan-scratchpad-beside');
    setElementInertForMobileModal(document.getElementById('sheld'), modalState.shouldInertShell || scratchpadCoversChat);
}

function queueMobileModalStateSync() {
    if (nnState.mobileModal.syncFrame) {
        return;
    }

    nnState.mobileModal.syncFrame = window.requestAnimationFrame(() => {
        nnState.mobileModal.syncFrame = 0;
        syncMobileModalState();
    });
}

function isTopbarPageActive(page) {
    return page.shellKey === 'characters'
        ? isCharacterPanelTabOpen(page.tabId)
        : isShellTabOpen(page.shellKey, page.tabId);
}

function syncTopbarPageButtonStates() {
    syncTopbarEditCardButton();
    for (const page of NN_TOPBAR_PAGE_TARGETS) {
        const button = document.querySelector(`[data-sb-topbar-page="${CSS.escape(page.value)}"]`);

        if (!(button instanceof HTMLElement)) {
            continue;
        }

        const isActive = isTopbarPageActive(page);
        button.classList.toggle('is-current', isActive);
        button.setAttribute('aria-expanded', String(isActive));

        if (isActive) {
            button.setAttribute('aria-current', 'page');
        } else {
            button.removeAttribute('aria-current');
        }
    }

    syncCharacterTopbarButtonState();
    syncNeconyanRailSelection();
}

function syncNeconyanRailSelection() {
    const openPanel = ['notes', 'scratchpad'].find(name => document.body.classList.contains(`neconyan-${name}-open`));
    const route = openPanel ? openPanel
        : isCharacterPanelOpen()
            ? ({
                'world-info': 'lorebooks',
                persona: 'persona',
            }[getActiveCharacterPanelTab()] ?? 'characters')
            : isShellOpen('left') ? ({
                presets: 'presets',
                sampling: 'sampling',
                'advanced-formatting': 'formatting',
                agents: 'agents',
                mewmory: 'mewmory',
            }[getShellState('left')?.activeTabId] ?? 'model')
                : isShellOpen('right') ? ({
                    extensions: 'extensions',
                    background: 'background',
                    server: 'server',
                    'console-logs': 'console-logs',
                    'included-tool': getIncludedToolRailRoute(),
                }[getShellState('right')?.activeTabId] ?? 'settings')
                    : isLandingPageVisible() ? 'home' : '';
    for (const button of document.querySelectorAll('#neconyan-workspace-rail [data-neconyan-route]')) {
        if (button.dataset.neconyanRoute === route) {
            button.setAttribute('aria-current', 'page');
        } else {
            button.removeAttribute('aria-current');
        }
    }
    syncNeconyanModeControls();
}

function queueTopbarPageStateSync() {
    if (nnState.topbarPages.syncFrame) {
        return;
    }

    nnState.topbarPages.syncFrame = window.requestAnimationFrame(() => {
        nnState.topbarPages.syncFrame = 0;
        syncTopbarPageButtonStates();
    });
}

let neconyanTopbarClockTimer = 0;
let neconyanTopbarStateBound = false;

function refreshNeconyanTopbarClock() {
    const clock = document.getElementById('sb-topbar-clock');
    if (!(clock instanceof HTMLElement)) {
        return;
    }
    const now = new Date();
    const label = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    // The clock ticks every 15 s; writing the same minute again still dirties the
    // top bar and starts a style pass.
    if (clock.textContent !== label) {
        clock.textContent = label;
    }
    const stamp = now.toISOString();
    if (clock.getAttribute('datetime') !== stamp) {
        clock.setAttribute('datetime', stamp);
    }
}

function startNeconyanTopbarClock() {
    window.clearInterval(neconyanTopbarClockTimer);
    refreshNeconyanTopbarClock();
    neconyanTopbarClockTimer = window.setInterval(refreshNeconyanTopbarClock, 15000);
}

function syncTopbarEditCardButton() {
    const button = document.getElementById('sb-topbar-edit-card');
    if (!(button instanceof HTMLElement)) {
        return;
    }
    const visible = document.body.classList.contains('neconyan')
        && getActualNeconyanMode() === 'roleplay'
        && hasActiveCharacterChat()
        && !isLandingPageVisible();
    if (button.hidden === visible) button.hidden = !visible;
}

function queueTopbarEditCardSync() {
    // Body classes flip many times while a chat redraws; checking visibility on each flip
    // forced a style recalculation every time, so check once per frame instead.
    if (nnState.topbarPages.editCardFrame) return;
    nnState.topbarPages.editCardFrame = window.requestAnimationFrame(() => {
        nnState.topbarPages.editCardFrame = 0;
        syncTopbarEditCardButton();
    });
}

function bindNeconyanTopbarStateEvents() {
    if (neconyanTopbarStateBound || !eventSource?.on) {
        return;
    }
    neconyanTopbarStateBound = true;
    const refresh = () => queueTopbarPageStateSync();
    for (const name of [event_types?.CHAT_CHANGED, event_types?.CHAT_LOADED, event_types?.CHAT_CREATED, event_types?.GROUP_CHAT_CREATED, event_types?.CHAT_DELETED].filter(Boolean)) {
        eventSource.on(name, refresh);
    }
    if (typeof MutationObserver !== 'undefined') {
        new MutationObserver(records => {
            if (hasChangedAttributeValue(records)) {
                queueTopbarEditCardSync();
            }
        }).observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'data-neconyan-chat-mode'],
            attributeOldValue: true,
        });
    }
}

function forceDrawerState(drawerRootOrId, shouldOpen, drawerIconOrSelector = null) {
    const el = typeof drawerRootOrId === 'string'
        ? document.getElementById(drawerRootOrId)
        : drawerRootOrId;
    if (!(el instanceof HTMLElement)) return;
    // The Neconyan frame has one inspector slot, so replace its current panel.
    if (shouldOpen && document.body.classList.contains('neconyan')
        && ['left-nav-panel', 'user-settings-block', 'right-nav-panel'].includes(el.id)) {
        if (el.id !== 'left-nav-panel') closeShell('left');
        if (el.id !== 'user-settings-block') closeShell('right');
        if (el.id !== 'right-nav-panel') displaceCharacterPanel();
        for (const id of ['left-nav-panel', 'user-settings-block', 'right-nav-panel']) {
            if (id !== el.id) finishUiMotion(document.getElementById(id));
        }
    }
    setUiVisibility(el, Boolean(shouldOpen), visible => {
        el.classList.toggle('openDrawer', visible);
        el.classList.toggle('closedDrawer', !visible);
        queueMobileModalStateSync();
        queueTopbarPageStateSync();
        // A closing drawer keeps its open class until the exit motion ends, which
        // can be after the caller's own bounds checks have already run.
        queueMobileShellDrawerBoundsSync();
    }, { edge: getUiDrawerEdge(el, Boolean(shouldOpen), el.classList.contains('fillLeft') ? 'left' : 'right') });
    syncDrawerIconState(drawerIconOrSelector, shouldOpen);
    queueMobileModalStateSync();
    queueTopbarPageStateSync();
}

function isShellOpen(shellKey) {
    return isDrawerActuallyOpen(getShellConfig(shellKey).rootPanelId);
}

function isShellTabOpen(shellKey, tabId) {
    const shellState = getShellState(shellKey);
    return Boolean(shellState && isShellOpen(shellKey) && shellState.activeTabId === tabId);
}

function isCharacterPanelOpen() {
    return isDrawerActuallyOpen('right-nav-panel');
}

function getActiveCharacterPanelTab() {
    const menuType = getCharacterPanel()?.dataset.menuType;

    if (['persona', 'creator', 'import', 'world-info', 'groups'].includes(menuType)) {
        return menuType;
    }

    if (['character_edit', 'group_edit', 'create', 'group_create', 'editor_empty'].includes(menuType)) {
        return 'editor';
    }

    return 'characters';
}

function isCharacterPanelTabOpen(tabId) {
    return isCharacterPanelOpen() && getActiveCharacterPanelTab() === normalizeCharacterPanelTab(tabId);
}

function hasActiveCharacterChat(context = getSillyTavernContext()) {
    if (context?.groupId) {
        return true;
    }

    return Boolean(
        context
        && context.characterId !== undefined
        && context.characterId !== null
        && context.characters?.[context.characterId],
    );
}

async function setCharacterListEntityView(view) {
    try {
        const module = await getMainScriptModule();
        module.setCharacterMenuEntityView?.(view);
    } catch (error) {
        console.warn('[Neconyan] Could not set character list entity view.', error);
    }
}

function syncCharacterListControls(view) {
    const normalizedView = view === 'groups' ? 'groups' : 'characters';
    const createCharacterButton = document.getElementById('rm_button_create');
    const importButton = document.getElementById('character_import_button');
    const createGroupButton = document.getElementById('rm_button_group_chats');
    const bulkEditButton = document.getElementById('bulkEditButton');
    const bulkSelectAllButton = document.getElementById('bulkSelectAllButton');
    const bulkDeleteButton = document.getElementById('bulkDeleteButton');
    const hotSwap = document.getElementById('CharListButtonAndHotSwaps');

    if (createCharacterButton instanceof HTMLElement) {
        createCharacterButton.hidden = normalizedView === 'groups';
    }

    if (importButton instanceof HTMLElement) {
        importButton.hidden = normalizedView === 'groups';
    }

    if (createGroupButton instanceof HTMLElement) {
        createGroupButton.hidden = normalizedView !== 'groups';
    }

    if (hotSwap instanceof HTMLElement) {
        const actualFavorites = hotSwap.querySelectorAll('.hotswap .avatar, .hotswap [data-chid]').length > 0;
        const hasFavoriteCharacters = characters.some(character => character?.fav === true || character?.fav === 'true');
        const hasFavorites = actualFavorites || (normalizedView === 'characters' && hasFavoriteCharacters);
        hotSwap.hidden = !hasFavorites;
        hotSwap.classList.toggle('has-favorites', hasFavorites);
    }

    for (const button of [bulkEditButton, bulkSelectAllButton, bulkDeleteButton]) {
        if (button instanceof HTMLElement) {
            button.hidden = false;
        }
    }

    for (const actionId of ['character_context_menu_favorite', 'character_context_menu_duplicate', 'character_context_menu_persona']) {
        const action = document.getElementById(actionId)?.closest('li');
        if (action instanceof HTMLElement) {
            action.hidden = normalizedView === 'groups';
        }
    }

    if (bulkEditButton instanceof HTMLElement) {
        bulkEditButton.title = normalizedView === 'groups'
            ? t`Bulk actions for group chats`
            : translate('Bulk edit characters\n\nClick to toggle characters\nShift + Click to select/deselect a range of characters\nRight-click for actions', 'Bulk_edit_characters');
    }
}

function ensureCharacterEditorLayout() {
    const form = document.getElementById('form_create');
    const basics = document.getElementById('sb_character_editor_panel_char_info');
    const advanced = document.getElementById('sb_character_editor_panel_metadata');
    const commitBar = document.getElementById('sb_character_commit_bar');

    if (!(form instanceof HTMLElement) || !(basics instanceof HTMLElement) || !(advanced instanceof HTMLElement)) {
        return;
    }

    const description = document.getElementById('descriptionWrapper');
    const personality = document.getElementById('personality_div');
    if (description instanceof HTMLElement && description.parentElement !== basics) {
        basics.append(description);
    }
    if (personality instanceof HTMLElement && personality.parentElement !== basics) {
        basics.append(personality);
    }

    const tags = document.getElementById('tags_div');
    if (tags instanceof HTMLElement && tags.parentElement !== basics) {
        basics.append(tags);
    }

    const promptOverrides = basics.querySelector('.sb-character-editor-prompt-overrides');
    if (promptOverrides instanceof HTMLElement && promptOverrides.parentElement !== advanced) {
        advanced.prepend(promptOverrides);
    }

    if (commitBar instanceof HTMLElement) {
        const commitActions = commitBar.querySelector('.sb-character-commit-actions');
        const createButton = document.getElementById('create_button_label');
        const backButton = document.getElementById('rm_button_back');
        if (commitActions instanceof HTMLElement) {
            if (backButton instanceof HTMLElement && backButton.parentElement !== commitActions) {
                commitActions.append(backButton);
            }
            if (createButton instanceof HTMLElement && createButton.parentElement !== commitActions) {
                commitActions.append(createButton);
            }
        }
    }
}

function ensureCharacterListToolbarLayout() {
    const fixedTop = document.getElementById('charListFixedTop');
    const buttonBar = document.getElementById('rm_button_bar');
    const createButton = document.getElementById('rm_button_create');
    const importButton = document.getElementById('character_import_button');
    const createGroupButton = document.getElementById('rm_button_group_chats');
    const searchButton = document.getElementById('rm_button_search');
    const pagination = document.getElementById('rm_print_characters_pagination');

    if (!(fixedTop instanceof HTMLElement) || !(buttonBar instanceof HTMLElement)) {
        return;
    }

    let primaryActions = fixedTop.parentElement.querySelector('.sb-character-library-primary-actions');
    if (!(primaryActions instanceof HTMLElement)) {
        primaryActions = createElement('div', { className: 'sb-character-library-primary-actions' });
        fixedTop.prepend(primaryActions);
    }

    for (const button of [createButton, importButton, createGroupButton]) {
        if (button instanceof HTMLElement && button.parentElement !== primaryActions) {
            primaryActions.append(button);
        }
    }

    // Character-list extension buttons (for example Chat Archive) belong in the main tool
    // row; the shared slot would otherwise stay parked inside the collapsed filter drawer.
    const extensionButtons = document.getElementById('rm_buttons_container');
    if (extensionButtons instanceof HTMLElement && extensionButtons.parentElement !== primaryActions) {
        primaryActions.append(extensionButtons);
    }

    let secondaryActions = fixedTop.parentElement.querySelector('.sb-character-library-secondary-actions');
    if (!(secondaryActions instanceof HTMLElement)) {
        secondaryActions = createElement('div', { className: 'sb-character-library-secondary-actions' });
        fixedTop.append(secondaryActions);
    }

    if (buttonBar.parentElement !== secondaryActions) {
        secondaryActions.append(buttonBar);
    }

    const footer = fixedTop.parentElement?.querySelector('.neconyan-character-library-footer');
    const paginationHost = footer || fixedTop.parentElement;
    if (pagination instanceof HTMLElement && pagination.parentElement !== paginationHost) {
        paginationHost?.append(pagination);
    }

    // The list buttons are icon-only in the markup; CSS shows these labels beside the icons.
    for (const [id, label] of [['charListGridToggle', t`Grid`], ['bulkEditButton', t`Bulk edit`],
        ['bulkSelectAllButton', t`Select all`], ['bulkDeleteButton', t`Delete`]]) {
        const node = document.getElementById(id);
        if (node && node.dataset.label !== label) node.dataset.label = label;
    }

    // Phones: Create/Import lead the single scrolling tool row under the search field.
    // Desktop keeps them beside the search field in #charListFixedTop.
    const primaryHost = isMobileViewport() && footer instanceof HTMLElement ? footer : fixedTop;
    if (primaryActions.parentElement !== primaryHost) {
        primaryHost.prepend(primaryActions);
    }

    if (searchButton instanceof HTMLElement && searchButton.parentElement !== buttonBar) {
        buttonBar.appendChild(searchButton);
    }
}

function advanceCharacterDrawerNavigationEpoch() {
    nnState.characterDrawer.navigationEpoch += 1;
    return nnState.characterDrawer.navigationEpoch;
}

function isCharacterDrawerNavigationCurrent(epoch) {
    return epoch === nnState.characterDrawer.navigationEpoch;
}

async function showCharacterListView(view = 'characters') {
    const navEpoch = advanceCharacterDrawerNavigationEpoch();
    setCharacterEditorEmptyState(false);
    setCharacterPersonaPanelVisible(false);
    setCharacterImportPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);
    const panel = getCharacterPanel();
    const normalizedView = view === 'groups' ? 'groups' : 'characters';
    nnState.characterDrawer.lastTab = normalizedView;

    setCharacterPanelMenuType(panel, normalizedView);

    syncCharacterListControls(normalizedView);
    await setCharacterListEntityView(normalizedView);

    // A tab opened while the library loads, such as Catelier, wins over this restore.
    if (panel instanceof HTMLElement && panel.dataset.menuType !== normalizedView) {
        return false;
    }
    if (!isCharacterDrawerNavigationCurrent(navEpoch)) {
        return false;
    }

    const backButton = document.getElementById('rm_button_back');

    if (backButton instanceof HTMLElement) {
        backButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        setCharacterPanelMenuType(panel, normalizedView);
        syncCharacterListControls(normalizedView);
        syncCharacterShellTabs(normalizedView);
        return true;
    }

    resetCharacterPanelView();
    setCharacterPanelMenuType(panel, normalizedView);
    syncCharacterListControls(normalizedView);
    syncCharacterShellTabs(normalizedView);
    return true;
}

function showCharacterEditorEmptyState() {
    const panel = getCharacterPanel();
    const infoPanel = document.getElementById('result_info');
    const pinAndTabs = document.getElementById('rm_PinAndTabs');
    const characterEditor = document.getElementById('rm_ch_create_block');
    const groupEditor = document.getElementById('rm_group_chats_block');
    const characterList = document.getElementById('rm_characters_block');

    setCharacterPanelMenuType(panel, 'editor_empty');
    setCharacterPersonaPanelVisible(false);
    setCharacterImportPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);
    syncCharacterListControls('characters');
    setCharacterEditorEmptyState(true);

    if (infoPanel instanceof HTMLElement) {
        infoPanel.style.display = 'none';
    }

    if (pinAndTabs instanceof HTMLElement) {
        pinAndTabs.style.display = 'none';
    }

    if (characterEditor instanceof HTMLElement) {
        characterEditor.classList.remove('sb-active-right-menu');
        characterEditor.style.display = 'none';
        characterEditor.style.visibility = 'hidden';
        characterEditor.style.pointerEvents = 'none';
    }

    if (groupEditor instanceof HTMLElement) {
        groupEditor.classList.remove('sb-active-right-menu');
        groupEditor.style.display = 'none';
        groupEditor.style.visibility = 'hidden';
        groupEditor.style.pointerEvents = 'none';
    }

    if (characterList instanceof HTMLElement) {
        characterList.classList.remove('sb-active-right-menu');
        characterList.style.display = 'none';
        characterList.style.visibility = 'hidden';
        characterList.style.pointerEvents = 'none';
    }

    syncCharacterShellTabs('editor');
}

function setCharacterEditorEmptyState(visible) {
    const emptyState = document.getElementById('sb_character_editor_empty');

    if (emptyState instanceof HTMLElement) {
        emptyState.hidden = !visible;
    }

    syncCharacterTitlebarVisibility();
}

function syncCharacterTitlebarVisibility() {
    const panel = getCharacterPanel();
    const pinAndTabs = document.getElementById('rm_PinAndTabs');

    if (!(panel instanceof HTMLElement) || !(pinAndTabs instanceof HTMLElement)) {
        return;
    }

    const shouldHide = ['characters', 'groups', 'editor_empty', 'world-info', 'persona', 'creator', 'import', 'conversation'].includes(panel.dataset.menuType ?? '');
    pinAndTabs.style.display = shouldHide ? 'none' : '';
    // Phones: the name/token titlebar scrolls away with the editor body instead of pinning
    // another 100px of chrome above it. Desktop keeps it as a direct panel child.
    const scroller = panel.querySelector(':scope > .scrollableInner');
    if (scroller instanceof HTMLElement) {
        if (isMobileViewport()) {
            if (pinAndTabs.parentElement !== scroller) scroller.prepend(pinAndTabs);
        } else if (pinAndTabs.parentElement !== panel) {
            scroller.before(pinAndTabs);
        }
    }
    syncCharacterEditorFullscreenAvailability();
}

function ensureCharacterPersonaPanel() {
    const host = document.getElementById('sb_character_persona_panel');
    const drawer = document.getElementById('persona-management-button');
    const content = document.getElementById('PersonaManagement');

    if (!(host instanceof HTMLElement) || !(drawer instanceof HTMLElement) || !(content instanceof HTMLElement)) {
        return null;
    }

    host.setAttribute('role', 'tabpanel');
    host.setAttribute('aria-labelledby', 'sb_character_tab_persona');
    drawer.classList.add('sb-embedded-drawer');
    drawer.querySelector(':scope > .drawer-toggle')?.classList.add('sb-hidden-toggle');
    content.classList.remove('drawer-content', 'openDrawer', 'closedDrawer', 'fillLeft', 'fillRight', 'pinnedOpen');
    content.classList.add('sb-managed', 'sb-shell-embedded-content');
    content.removeAttribute('style');
    content.setAttribute('aria-hidden', String(host.hidden));

    if (drawer.parentElement !== host) {
        host.appendChild(drawer);
    }

    return host;
}

function ensureCharacterWorldInfoPanel() {
    const host = document.getElementById('sb_character_world_info_panel');
    const drawer = document.getElementById('WI-SP-button');
    const content = document.getElementById('WorldInfo');

    if (!(host instanceof HTMLElement) || !(drawer instanceof HTMLElement) || !(content instanceof HTMLElement)) {
        return null;
    }

    host.setAttribute('role', 'tabpanel');
    host.setAttribute('aria-labelledby', 'sb_character_tab_world_info');
    drawer.classList.add('sb-embedded-drawer');
    drawer.querySelector(':scope > .drawer-toggle')?.classList.add('sb-hidden-toggle');
    content.classList.remove('drawer-content', 'openDrawer', 'closedDrawer', 'fillLeft', 'fillRight', 'pinnedOpen');
    content.classList.add('sb-managed', 'sb-shell-embedded-content');
    content.removeAttribute('style');
    content.removeAttribute('data-dragged');
    content.setAttribute('role', 'tabpanel');
    content.setAttribute('aria-labelledby', 'sb_character_tab_world_info');
    content.setAttribute('aria-hidden', String(host.hidden));

    if (drawer.parentElement !== host) {
        host.appendChild(drawer);
    }

    drawer.querySelector('#WI_panel_pin_div')?.classList.add('sb-shell-hidden-control');
    preloadPanelStylesheets('characters', 'world-info');
    return host;
}

function setCharacterPersonaPanelVisible(visible) {
    const host = ensureCharacterPersonaPanel() ?? document.getElementById('sb_character_persona_panel');

    if (host instanceof HTMLElement) {
        host.hidden = !visible;
        host.setAttribute('aria-hidden', String(!visible));
    }

    const content = document.getElementById('PersonaManagement');
    if (content instanceof HTMLElement) {
        content.setAttribute('aria-hidden', String(!visible));
    }
}

function setCharacterImportPanelVisible(visible) {
    const host = document.getElementById('sb_character_import_panel');

    if (host instanceof HTMLElement) {
        const consent = document.getElementById('sb_character_import_new_instance');
        if (consent instanceof HTMLInputElement && (host.hidden || !visible)) consent.checked = false;
        const selected = !selected_group && characters[this_chid];
        const target = document.getElementById('sb_character_chat_import_target');
        if (target) target.textContent = selected ? t`Selected character: ${selected.name}` : t`Select or import a character first.`;
        const action = document.getElementById('sb_character_chat_import_action');
        if (action instanceof HTMLButtonElement) action.disabled = !selected;
        host.hidden = !visible;
        host.setAttribute('aria-hidden', String(!visible));
    }
}

function setCharacterWorldInfoPanelVisible(visible) {
    const host = ensureCharacterWorldInfoPanel() ?? document.getElementById('sb_character_world_info_panel');
    const content = document.getElementById('WorldInfo');

    if (host instanceof HTMLElement) {
        host.hidden = !visible;
        host.setAttribute('aria-hidden', String(!visible));
    }

    if (content instanceof HTMLElement) {
        content.setAttribute('aria-hidden', String(!visible));
    }
}

function getCharacterEditorSubTabState() {
    const storedTab = safeGetItem(NN_STORAGE_KEYS.characterEditorSubTab);
    return normalizeCharacterEditorSubTab(storedTab);
}

function saveCharacterEditorSubTab(tabId) {
    safeSetItem(NN_STORAGE_KEYS.characterEditorSubTab, normalizeCharacterEditorSubTab(tabId));
}

function updateCharacterEditorSubTabButtons(activeTabId) {
    const activeSubTab = resolveCharacterEditorSubTab(activeTabId);

    for (const tabButton of document.querySelectorAll('#sb_character_editor_subtabs [data-sb-character-editor-tab]')) {
        if (!(tabButton instanceof HTMLElement)) {
            continue;
        }

        const isActive = tabButton.dataset.sbCharacterEditorTab === activeSubTab;
        tabButton.classList.toggle('is-active', isActive);
        tabButton.setAttribute('aria-selected', String(isActive));
        tabButton.setAttribute('tabindex', isActive ? '0' : '-1');
        // Dimmed, not disabled: tapping a spoiler-hidden tab reveals the fields (see bindCharacterEditorSubTabs).
        tabButton.classList.toggle('is-spoiler-hidden', isCharacterEditorSubTabSpoilerHidden(tabButton.dataset.sbCharacterEditorTab));
    }

    syncNeconyanSectionSelect(document.getElementById('sb_character_editor_subtabs'), 'data-sb-character-editor-tab', 'Editor section');
}

function updateCharacterEditorSubTabPanels(activeTabId) {
    const activeSubTab = resolveCharacterEditorSubTab(activeTabId);

    for (const panel of document.querySelectorAll('#form_create [data-sb-character-editor-panel]')) {
        if (!(panel instanceof HTMLElement)) {
            continue;
        }

        const isActive = panel.dataset.sbCharacterEditorPanel === activeSubTab;
        panel.hidden = !isActive;
        panel.setAttribute('aria-hidden', String(!isActive));
    }
}

function syncCharacterEditorSubTabs(activeTabId = getCharacterEditorSubTabState()) {
    const normalizedTab = resolveCharacterEditorSubTab(activeTabId);
    saveCharacterEditorSubTab(normalizedTab);
    updateCharacterEditorSubTabButtons(normalizedTab);
    updateCharacterEditorSubTabPanels(normalizedTab);
}

function focusCharacterEditorSubTab(tabId) {
    const button = document.querySelector(`#sb_character_editor_subtabs [data-sb-character-editor-tab="${tabId}"]`);
    if (button instanceof HTMLElement) {
        button.focus({ preventScroll: true });
    }
}

function setCharacterEditorSubTab(tabId, { focusButton = false } = {}) {
    const normalizedTab = normalizeCharacterEditorSubTab(tabId);
    syncCharacterEditorSubTabs(normalizedTab);

    if (focusButton) {
        focusCharacterEditorSubTab(normalizedTab);
    }
}

function setCharacterEditorFullscreenState(expanded, { focusButton = false } = {}) {
    const panel = getCharacterPanel();
    const toggleButton = document.getElementById('sb_character_editor_fullscreen_toggle');
    const wasExpanded = panel instanceof HTMLElement && panel.classList.contains('sb-character-editor-fullscreen');
    const canExpand = panel instanceof HTMLElement
        && panel.classList.contains('openDrawer')
        && isCharacterEditorMenuType(panel.dataset.menuType);
    const isExpanded = Boolean(expanded) && canExpand;

    if (panel instanceof HTMLElement) {
        panel.classList.toggle('sb-character-editor-fullscreen', isExpanded);
        panel.dataset.sbCharacterEditorFullscreen = String(isExpanded);
    }

    if (toggleButton instanceof HTMLButtonElement) {
        setButtonPressed(toggleButton, isExpanded);
        toggleButton.title = isExpanded ? 'Exit editor fullscreen' : 'Enter editor fullscreen';
        toggleButton.setAttribute('aria-label', toggleButton.title);
        toggleButton.setAttribute('aria-expanded', String(isExpanded));
        toggleButton.dataset.i18n = isExpanded
            ? '[title]Exit editor fullscreen;[aria-label]Exit editor fullscreen'
            : '[title]Enter editor fullscreen;[aria-label]Enter editor fullscreen';

        if (focusButton) {
            toggleButton.focus({ preventScroll: true });
        }
    }

    if (isExpanded && !wasExpanded) {
        scrollElementIntoManagedView(document.getElementById('sb_character_editor_subtabs'), { block: 'nearest' });
    }
}

function setCharacterPanelMenuType(panel, menuType) {
    if (!(panel instanceof HTMLElement)) {
        return;
    }

    if (!isCharacterEditorMenuType(menuType)) {
        setCharacterEditorFullscreenState(false);
    }

    panel.dataset.menuType = menuType;
    if (panel.dataset.menuType !== menuType) {
        panel.setAttribute('data-menu-type', menuType);
    }
}

function toggleCharacterEditorFullscreen() {
    const panel = getCharacterPanel();
    if (!(panel instanceof HTMLElement) || !panel.classList.contains('openDrawer') || !isCharacterEditorMenuType(panel.dataset.menuType)) {
        return;
    }

    setCharacterEditorFullscreenState(!panel.classList.contains('sb-character-editor-fullscreen'), { focusButton: true });
}

function syncCharacterEditorFullscreenAvailability() {
    const panel = getCharacterPanel();
    const toggleButton = document.getElementById('sb_character_editor_fullscreen_toggle');
    const canUseFullscreen = panel instanceof HTMLElement
        && isCharacterEditorMenuType(panel.dataset.menuType)
        && panel.classList.contains('openDrawer');

    if (toggleButton instanceof HTMLButtonElement) {
        toggleButton.hidden = !canUseFullscreen;
    }

    if (!canUseFullscreen) {
        setCharacterEditorFullscreenState(false);
    }
}

function bindCharacterEditorFullscreenToggle() {
    const toggleButton = document.getElementById('sb_character_editor_fullscreen_toggle');
    if (!(toggleButton instanceof HTMLButtonElement) || toggleButton.dataset.sbBound === 'true') {
        return;
    }

    toggleButton.dataset.sbBound = 'true';
    toggleButton.addEventListener('click', () => toggleCharacterEditorFullscreen());

    const panel = getCharacterPanel();
    if (panel instanceof HTMLElement && panel.dataset.sbEditorFullscreenKeyBound !== 'true') {
        panel.dataset.sbEditorFullscreenKeyBound = 'true';
        panel.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || !panel.classList.contains('sb-character-editor-fullscreen')) {
                return;
            }

            setCharacterEditorFullscreenState(false, { focusButton: true });
            event.preventDefault();
            event.stopPropagation();
        });
    }

    syncCharacterEditorFullscreenAvailability();
}

async function openCreatorNotesFullscreen() {
    const context = getSillyTavernContext();
    const spoiler = document.getElementById('creator_notes_spoiler');

    if (!context?.callGenericPopup || !spoiler) {
        return;
    }

    // Move the rendered node instead of re-rendering it: formatCreatorNotes() scopes embedded
    // <custom-style> rules to '#creator_notes_spoiler ', and the live textarea sync keeps writing
    // to this same element while the popup is open.
    const anchor = document.createComment('sb-creator-notes-fullscreen');
    spoiler.replaceWith(anchor);

    const wrapper = document.createElement('div');
    wrapper.className = 'sb-creator-notes-fullscreen';
    wrapper.append(spoiler);

    try {
        await context.callGenericPopup(wrapper, context.POPUP_TYPE.TEXT, '', { wide: true, large: true });
    } finally {
        if (anchor.isConnected) {
            anchor.replaceWith(spoiler);
        } else {
            document.querySelector('.sb-character-creator-notes-preview-body')?.prepend(spoiler);
        }
    }
}

function bindCreatorNotesFullscreen() {
    const button = document.getElementById('sb_creator_notes_maximize');
    if (!(button instanceof HTMLButtonElement) || button.dataset.sbBound === 'true') {
        return;
    }

    button.dataset.sbBound = 'true';
    button.addEventListener('click', () => openCreatorNotesFullscreen());

    // The preview is a short excerpt, so tapping it opens the whole note; links inside it keep working.
    const previewBody = button.closest('.sb-character-creator-notes-preview')?.querySelector('.sb-character-creator-notes-preview-body');
    previewBody?.addEventListener('click', (event) => {
        const preview = previewBody.closest('.sb-character-creator-notes-preview');
        const notes = document.getElementById('creator_notes_spoiler');
        if (preview?.classList.contains('flex1') || !notes?.innerHTML.trim()) {
            return;
        }
        if (event.target instanceof Element && event.target.closest('a, button, summary, input, select, textarea')) {
            return;
        }
        openCreatorNotesFullscreen();
    });
}

function focusCharacterPanelTab(tabId) {
    const normalizedTabId = normalizeCharacterPanelTab(tabId);
    const button = getCharacterPanel()?.querySelector(`[data-sb-character-tab="${CSS.escape(normalizedTabId)}"]`);

    if (button instanceof HTMLElement) {
        button.focus({ preventScroll: true });
    }
}

function bindCharacterEditorSubTabs() {
    const tablist = document.getElementById('sb_character_editor_subtabs');
    if (!(tablist instanceof HTMLElement) || tablist.dataset.sbBound === 'true') {
        return;
    }

    tablist.dataset.sbBound = 'true';
    if (typeof tablist.setAttribute === 'function') {
        tablist.setAttribute('aria-orientation', 'vertical');
    }

    tablist.addEventListener('click', (event) => {
        const target = event.target instanceof HTMLElement ? event.target.closest('[data-sb-character-editor-tab]') : null;
        if (!(target instanceof HTMLButtonElement)) {
            return;
        }

        const tabId = target.dataset.sbCharacterEditorTab;
        // Spoiler-free mode hides Definitions/Greetings; a deliberate tap on one of them is the same request as the eye
        // button's peek, so reveal the fields first instead of silently landing on Metadata.
        if (isCharacterEditorSubTabSpoilerHidden(tabId)) {
            setCharacterSpoilerFreeFieldsHidden(false);
        }

        setCharacterEditorSubTab(tabId, { focusButton: false });
    });

    tablist.addEventListener('keydown', (event) => {
        if (!(event.target instanceof HTMLElement)) {
            return;
        }

        const targetButton = event.target.closest('[data-sb-character-editor-tab]');
        if (!(targetButton instanceof HTMLButtonElement)) {
            return;
        }

        const buttons = Array.from(tablist.querySelectorAll('[data-sb-character-editor-tab]')).filter(isTabDisplayed);
        const currentIndex = buttons.indexOf(targetButton);
        if (currentIndex === -1) {
            return;
        }

        const lastIndex = buttons.length - 1;
        let nextIndex = currentIndex;

        const isVertical = tablist.getAttribute('aria-orientation') === 'vertical';
        if (event.key === 'ArrowDown' || (!isVertical && event.key === 'ArrowRight')) {
            nextIndex = currentIndex === lastIndex ? 0 : currentIndex + 1;
        } else if (event.key === 'ArrowUp' || (!isVertical && event.key === 'ArrowLeft')) {
            nextIndex = currentIndex === 0 ? lastIndex : currentIndex - 1;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = lastIndex;
        } else {
            return;
        }

        event.preventDefault();
        const nextButton = buttons[nextIndex];
        if (nextButton instanceof HTMLButtonElement) {
            setCharacterEditorSubTab(nextButton.dataset.sbCharacterEditorTab, { focusButton: true });
        }
    });

    syncCharacterEditorSubTabs();
}

function hideCharacterMainPanels() {
    const infoPanel = document.getElementById('result_info');
    const pinAndTabs = document.getElementById('rm_PinAndTabs');
    const characterEditor = document.getElementById('rm_ch_create_block');
    const groupEditor = document.getElementById('rm_group_chats_block');
    const characterList = document.getElementById('rm_characters_block');

    if (infoPanel instanceof HTMLElement) {
        infoPanel.style.display = 'none';
    }

    if (pinAndTabs instanceof HTMLElement) {
        pinAndTabs.style.display = 'none';
    }

    if (characterEditor instanceof HTMLElement) {
        characterEditor.style.display = 'none';
        characterEditor.style.visibility = 'hidden';
        characterEditor.style.pointerEvents = 'none';
    }

    if (groupEditor instanceof HTMLElement) {
        groupEditor.style.display = 'none';
        groupEditor.style.visibility = 'hidden';
        groupEditor.style.pointerEvents = 'none';
    }

    if (characterList instanceof HTMLElement) {
        characterList.style.display = 'none';
        characterList.style.visibility = 'hidden';
        characterList.style.pointerEvents = 'none';
    }
}

function openCharacterWorldInfoTab() {
    const navEpoch = advanceCharacterDrawerNavigationEpoch();
    const panel = getCharacterPanel();
    nnState.characterDrawer.lastTab = 'world-info';

    applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
        surface: nnMobileShellLifecycle.overlays.surface.CHARACTER_PANEL,
        isMobileViewport: isMobileViewport(),
    }));
    setCharacterPanelMenuType(panel, 'world-info');
    preloadPanelStylesheets('characters', 'world-info');
    setCharacterEditorEmptyState(false);
    setCharacterPersonaPanelVisible(false);
    setCharacterImportPanelVisible(false);
    syncCharacterListControls('characters');
    setCharacterWorldInfoPanelVisible(true);
    mountNeconyanLorebookWorkspace(panel ?? document);
    hideCharacterMainPanels();

    syncDrawerIconState('#WIDrawerIcon', true);
    syncCharacterShellTabs('world-info');
    syncCharacterTitlebarVisibility();
    window.requestAnimationFrame(() => {
        if (isCharacterDrawerNavigationCurrent(navEpoch)) {
            focusCharacterPanelTab('world-info');
        }
    });
}

function openCharacterPersonaTab({ editAvatarId } = {}) {
    advanceCharacterDrawerNavigationEpoch();
    const panel = getCharacterPanel();
    nnState.characterDrawer.lastTab = 'persona';

    const personaStylesReady = preloadPanelStylesheets('characters', 'persona', { priority: 'high' });
    holdPanelUntilStyled(document.getElementById('PersonaManagement'), personaStylesReady);
    setCharacterPanelMenuType(panel, 'persona');
    setCharacterEditorEmptyState(false);
    setCharacterImportPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);
    syncCharacterListControls('characters');
    setCharacterPersonaPanelVisible(true);
    hideCharacterMainPanels();
    syncCharacterShellTabs('persona');
    syncCharacterTitlebarVisibility();

    if (editAvatarId) {
        // The editor works on the active persona. setUserAvatar updates its fields
        // synchronously, before any chat refresh, so navigation needn't wait for it.
        void setUserAvatar(editAvatarId, { toastPersonaNameChange: false }).catch(error => {
            console.error('[Neconyan] Could not finish selecting persona for editing.', error);
        });
        document.getElementById('persona_workspace_tab_edit')?.click();
        document.getElementById('persona_editor_tab_prompt')?.click();

        void Promise.resolve(personaStylesReady).then(() => {
            if (isCharacterPanelOpen() && panel?.dataset.menuType === 'persona'
                && document.activeElement === document.body) {
                document.getElementById('persona_rename_button')?.focus({ preventScroll: true });
            }
        });
    }
}

function openCharacterCreatorTab({ avatar = null, draftId = null } = {}) {
    const navEpoch = advanceCharacterDrawerNavigationEpoch();
    const panel = getCharacterPanel();
    const creatorStylesReady = preloadPanelStylesheets('characters', 'creator', { priority: 'high' });
    holdPanelUntilStyled(document.getElementById('sb_character_creator_panel'), creatorStylesReady);
    setCharacterPanelMenuType(panel, 'creator');
    setCharacterEditorEmptyState(false);
    setCharacterPersonaPanelVisible(false);
    setCharacterImportPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);
    hideCharacterMainPanels();
    syncCharacterShellTabs('creator');
    syncCharacterTitlebarVisibility();
    void import('./creator/index.js')
        .then(module => {
            if (!isCharacterDrawerNavigationCurrent(navEpoch)) {
                return;
            }
            return module.mountCreator(document.getElementById('sb_character_creator_panel'), { avatar, draftId });
        })
        .catch(error => { console.error('[Creator]', error); toastr.error('Catelier could not open. Try again.'); });
}

async function openEditedCharacterInCreator() {
    const context = getSillyTavernContext();
    const avatar = context?.groupId ? null : context?.characters?.[context.characterId]?.avatar;
    if (getCharacterPanel()?.dataset.menuType !== 'character_edit' || !avatar) {
        toastr.info('Save this character first, or start a new draft in Catelier.');
        return;
    }
    const navEpoch = advanceCharacterDrawerNavigationEpoch();
    if (await flushCharacterSaveDebounced() === false) {
        toastr.error('Save the editor changes before opening Catelier.');
        return;
    }
    if (!isCharacterDrawerNavigationCurrent(navEpoch)) {
        return;
    }
    openCharacterCreatorTab({ avatar });
}

function openCharacterImportTab() {
    advanceCharacterDrawerNavigationEpoch();
    const panel = getCharacterPanel();
    nnState.characterDrawer.lastTab = 'import';

    setCharacterPanelMenuType(panel, 'import');
    setCharacterEditorEmptyState(false);
    setCharacterPersonaPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);
    syncCharacterListControls('characters');
    setCharacterImportPanelVisible(true);
    hideCharacterMainPanels();

    syncCharacterShellTabs('import');
    syncCharacterTitlebarVisibility();
}

function preserveCharacterImportTab() {
    const panel = getCharacterPanel();

    if (panel instanceof HTMLElement && panel.dataset.menuType !== 'import') {
        return;
    }

    setCharacterEditorEmptyState(false);
    setCharacterPersonaPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);
    syncCharacterListControls('characters');
    setCharacterImportPanelVisible(true);
    hideCharacterMainPanels();
    syncCharacterShellTabs('import');
    syncCharacterTitlebarVisibility();
}

function syncCharacterModeToggle() {
    const toggle = document.getElementById('sb_character_mode_toggle');

    if (!(toggle instanceof HTMLElement)) {
        return;
    }

    const activeMode = conversationState.conversationWorkspaceOpen ? 'conversation' : 'roleplay';
    toggle.dataset.activeMode = activeMode;
    toggle.querySelectorAll('[data-sb-character-mode]').forEach((button) => {
        if (!(button instanceof HTMLButtonElement)) {
            return;
        }

        const isActive = button.dataset.sbCharacterMode === activeMode;
        button.classList.toggle('is-active', isActive);
        button.setAttribute('aria-checked', String(isActive));
        button.setAttribute('aria-label', button.dataset.sbCharacterMode === 'conversation' ? t`Conversation` : t`Roleplay`);
    });
}

function setCharacterShellMode(mode) {
    const normalizedMode = mode === 'conversation' ? 'conversation' : 'roleplay';
    const isConversationMode = normalizedMode === 'conversation';
    const mobileViewport = isMobileViewport();

    if (conversationState.conversationWorkspaceOpen === isConversationMode) {
        syncCharacterModeToggle();
        if (mobileViewport) {
            closeCharacterPanel();
        }
        return;
    }

    if (isConversationMode) {
        window.dispatchEvent(new CustomEvent('sb:open-conversation-workspace', {
            detail: {
                avatar: characters[this_chid]?.avatar || '',
                showToast: false,
            },
        }));
    } else {
        window.dispatchEvent(new CustomEvent('sb:close-conversation-workspace'));
    }

    syncCharacterModeToggle();

    if (mobileViewport) {
        closeCharacterPanel();
    }
}

function openCharacterPanelTab(tabId, options = {}) {
    const navEpoch = advanceCharacterDrawerNavigationEpoch();
    const normalizedTabId = normalizeCharacterPanelTab(tabId);
    nnState.characterDrawer.lastTab = normalizedTabId;

    if (normalizedTabId !== 'editor') {
        setCharacterEditorFullscreenState(false);
    }

    if (normalizedTabId === 'world-info' || normalizedTabId === 'persona') {
        preloadPanelStylesheets('characters', normalizedTabId);
    }

    if (!isCharacterPanelOpen()) {
        // This call activates its own tab once the drawer is open. An implicit
        // restore can start an async library render that later replaces it.
        toggleCharacterPanel({ restoreView: false });
    } else {
        applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
            surface: nnMobileShellLifecycle.overlays.surface.CHARACTER_PANEL,
            isMobileViewport: isMobileViewport(),
        }));
    }

    const activateRequestedTab = () => {
        if (!isCharacterDrawerNavigationCurrent(navEpoch) || !isCharacterPanelOpen()) {
            return;
        }
        const panel = getCharacterPanel();
        if (normalizedTabId === 'persona') {
            setCharacterPanelMenuType(panel, 'persona');
            openCharacterPersonaTab(options);
        } else if (normalizedTabId === 'creator') {
            openCharacterCreatorTab(options);
        } else if (normalizedTabId === 'import') {
            setCharacterPanelMenuType(panel, 'import');
            openCharacterImportTab();
        } else if (normalizedTabId === 'groups') {
            setCharacterPanelMenuType(panel, 'groups');
            void showCharacterListView('groups');
        } else if (normalizedTabId === 'editor') {
            setCharacterPanelMenuType(panel, getSillyTavernContext()?.groupId ? 'group_edit' : 'character_edit');
            void openCharacterEditorTab();
        } else if (normalizedTabId === 'world-info') {
            setCharacterPanelMenuType(panel, 'world-info');
            openCharacterWorldInfoTab();
        } else {
            setCharacterPanelMenuType(panel, 'characters');
            void showCharacterListView();
        }
    };

    window.requestAnimationFrame(() => {
        window.requestAnimationFrame(activateRequestedTab);
    });
}

function restoreLastCharacterPanelView() {
    const rememberedTab = nnState.characterDrawer.lastTab || 'characters';
    // Simple Mode tucks the Groups and Catelier tabs away, so it does not reopen on them.
    const lastTab = isSimpleModeEnabled() && ['creator', 'groups'].includes(rememberedTab) ? 'characters' : rememberedTab;

    if (lastTab === 'persona') {
        openCharacterPersonaTab();
    } else if (lastTab === 'creator') {
        openCharacterCreatorTab();
    } else if (lastTab === 'import') {
        openCharacterImportTab();
    } else if (lastTab === 'world-info') {
        openCharacterWorldInfoTab();
    } else if (lastTab === 'groups') {
        void showCharacterListView('groups');
    } else if (lastTab === 'editor') {
        void openCharacterEditorTab();
    } else {
        void showCharacterListView('characters');
    }
}

async function openCharacterEditorTab() {
    const navEpoch = advanceCharacterDrawerNavigationEpoch();
    nnState.characterDrawer.lastTab = 'editor';
    setCharacterEditorEmptyState(false);
    setCharacterPersonaPanelVisible(false);
    setCharacterImportPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);

    if (await showActiveCharacterEditor({ navEpoch })) {
        if (!isCharacterDrawerNavigationCurrent(navEpoch)) {
            return false;
        }
        syncCharacterShellTabs('editor');
        return true;
    }

    if (!isCharacterDrawerNavigationCurrent(navEpoch)) {
        return false;
    }
    showCharacterEditorEmptyState();
    return false;
}

function syncCharacterShellTabs(activeTab = null) {
    const panel = getCharacterPanel();
    const menuType = panel?.dataset.menuType;
    const normalizedTab = activeTab
        ?? (menuType === 'creator' ? 'creator' : menuType === 'persona'
            ? 'persona'
            : menuType === 'import'
                ? 'import'
                : menuType === 'world-info'
                    ? 'world-info'
                    : menuType === 'groups'
                        ? 'groups'
                        : ['character_edit', 'group_edit', 'create', 'group_create', 'editor_empty'].includes(menuType) ? 'editor' : 'characters');

    nnState.characterDrawer.lastTab = normalizedTab;

    const creatorPanel = document.getElementById('sb_character_creator_panel');
    if (creatorPanel) {
        creatorPanel.hidden = normalizedTab !== 'creator';
        creatorPanel.setAttribute('aria-hidden', String(normalizedTab !== 'creator'));
    }

    const editorSubtabsWrapper = panel?.querySelector('.sb-character-editor-subtabs-wrapper');
    if (editorSubtabsWrapper instanceof HTMLElement) {
        editorSubtabsWrapper.hidden = normalizedTab !== 'editor';
    }

    if (menuType === 'characters' || menuType === 'groups') {
        syncCharacterListControls(menuType);
    }

    syncCharacterHeaderCopy(normalizedTab);
    syncCharacterModeToggle();
    const nativePage = NN_CHARACTER_NATIVE_PAGES[normalizedTab] ?? '';
    if (panel instanceof HTMLElement) panel.dataset.neconyanNativePage = nativePage;
    if (normalizedTab === 'persona') mountNeconyanNativePage('persona', document.getElementById('sb_character_persona_panel'));
    else if (normalizedTab === 'import') mountNeconyanNativePage(nativePage, document.getElementById('sb_character_import_panel'));
    else if (normalizedTab === 'creator') mountNeconyanNativePage(nativePage, document.getElementById('sb_character_creator_panel'));
    else if (nativePage) mountNeconyanNativePage(nativePage, document.getElementById('rm_characters_block'));

    panel?.querySelectorAll('[data-sb-character-tab]').forEach(tab => {
        if (!(tab instanceof HTMLElement)) {
            return;
        }

        const isActive = tab.dataset.sbCharacterTab === normalizedTab;
        tab.classList.toggle('is-active', isActive);
        tab.setAttribute('aria-selected', String(isActive));
        tab.setAttribute('tabindex', isActive ? '0' : '-1');
    });

    document.querySelectorAll('[data-sb-rail-shell-key="characters"]').forEach(button => {
        if (!(button instanceof HTMLElement)) {
            return;
        }

        const isActive = button.dataset.sbRailTabId === normalizedTab;
        button.classList.toggle('is-active', isActive);
        if (isActive) {
            button.setAttribute('aria-current', 'page');
        } else {
            button.removeAttribute('aria-current');
        }
    });

    queueTopbarPageStateSync();

    if (panel instanceof HTMLElement && panel.classList.contains('openDrawer')) {
        const tabConfig = getCharacterPanelTabConfig(normalizedTab);
        document.dispatchEvent(new CustomEvent('sb:shell-tab-activated', {
            detail: {
                shellKey: 'characters',
                tabId: normalizedTab,
                label: tabConfig?.label || normalizedTab,
            },
        }));
    }
}

function syncCharacterHeaderCopy(activeTab = 'characters') {
    const copy = NN_CHARACTER_TAB_COPY[activeTab] ?? NN_CHARACTER_TAB_COPY.characters;
    const panel = getCharacterPanel();
    const title = panel?.querySelector('.sb-character-shell-header .sb-shell-title');
    const subtitle = panel?.querySelector('.sb-character-shell-header .sb-shell-subtitle');
    const description = panel?.querySelector('.sb-character-shell-header .sb-shell-description');
    // The static data-i18n markers only describe the first tab; left in place they stop the
    // page localiser from translating the copy written here for every other tab.
    for (const element of [title, subtitle, description]) element?.removeAttribute('data-i18n');

    if (title instanceof HTMLElement) {
        title.textContent = '';
        title.append(document.createTextNode(translate(copy.title)));
        if (activeTab === 'persona') {
            title.insertAdjacentHTML('beforeend', NN_PERSONA_HELP_LINK_HTML);
        }
    }

    if (subtitle instanceof HTMLElement) {
        renderShellSubtitle(subtitle, copy.subtitleIsHtml ? copy.subtitle : translate(copy.subtitle), { isHtml: copy.subtitleIsHtml === true });
    }

    if (description instanceof HTMLElement) {
        description.textContent = translate(copy.description);
    }
}

async function refreshActiveCharacterBeforeEditorOpen() {
    const context = getSillyTavernContext();
    const characterId = context?.characterId;
    const avatar = context?.groupId ? null : context?.characters?.[characterId]?.avatar;

    if (!avatar) {
        return true;
    }

    try {
        if (await flushCharacterSaveDebounced() === false) {
            return false;
        }
        const refreshedContext = getSillyTavernContext();
        const refreshedCharacterId = refreshedContext?.characterId;
        const refreshedAvatar = refreshedContext?.groupId ? null : refreshedContext?.characters?.[refreshedCharacterId]?.avatar;
        await getOneCharacter(refreshedAvatar || avatar);
        return true;
    } catch (error) {
        console.warn('Failed to refresh character before opening editor.', error);
        return false;
    }
}

async function showActiveCharacterEditor({ navEpoch = null } = {}) {
    if (!hasActiveCharacterChat()) {
        return false;
    }

    const selectedCharacterButton = document.getElementById('rm_button_selected_ch');
    if (!(selectedCharacterButton instanceof HTMLElement)) {
        return false;
    }

    const activeEpoch = navEpoch ?? advanceCharacterDrawerNavigationEpoch();
    const refreshed = await refreshActiveCharacterBeforeEditorOpen();
    if (!isCharacterDrawerNavigationCurrent(activeEpoch)) {
        return false;
    }

    const editorMenuType = getSillyTavernContext()?.groupId ? 'group_edit' : 'character_edit';
    if (refreshed) {
        setCharacterPanelMenuType(getCharacterPanel(), editorMenuType);
        selectedCharacterButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    } else {
        selectRightMenuWithAnimation('rm_ch_create_block');
        setCharacterPanelMenuType(getCharacterPanel(), editorMenuType);
    }
    setCharacterEditorEmptyState(false);
    setCharacterPersonaPanelVisible(false);
    setCharacterImportPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);
    syncCharacterShellTabs('editor');
    return true;
}

function resetCharacterPanelView() {
    advanceCharacterDrawerNavigationEpoch();
    const panel = getCharacterPanel();
    const listButton = document.getElementById('rm_button_characters');
    const selectedTitle = document.querySelector('#rm_button_selected_ch h2');

    if (selectedTitle instanceof HTMLElement) {
        selectedTitle.textContent = '';
    }

    setCharacterEditorEmptyState(false);
    setCharacterPersonaPanelVisible(false);
    setCharacterImportPanelVisible(false);
    setCharacterWorldInfoPanelVisible(false);

    if (listButton instanceof HTMLElement) {
        listButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        setCharacterPanelMenuType(panel, 'characters');
        syncCharacterListControls('characters');
        syncCharacterShellTabs('characters');
        return;
    }

    setCharacterPanelMenuType(panel, 'characters');

    const infoPanel = document.getElementById('result_info');
    const characterEditor = document.getElementById('rm_ch_create_block');
    const characterList = document.getElementById('rm_characters_block');

    if (infoPanel instanceof HTMLElement) {
        infoPanel.style.display = 'none';
    }

    if (characterEditor instanceof HTMLElement) {
        characterEditor.style.display = 'none';
        characterEditor.style.visibility = 'hidden';
        characterEditor.style.pointerEvents = 'none';
    }

    if (characterList instanceof HTMLElement) {
        characterList.style.display = 'flex';
        characterList.style.visibility = 'visible';
        characterList.style.pointerEvents = 'auto';
    }

    syncCharacterShellTabs('characters');
}

function setCharacterDrawerHostOverflow(shouldOpen) {
    const host = getCharacterDrawerHost();

    if (host instanceof HTMLElement) {
        host.style.overflow = shouldOpen ? 'visible' : '';
    }
}

function syncCharacterDrawerStateFromDom({ force = false } = {}) {
    const panel = getCharacterPanel();

    if (!(panel instanceof HTMLElement)) {
        return;
    }

    const isOpen = panel.classList.contains('openDrawer');
    if (!force && nnState.characterDrawer.observedOpen === isOpen) {
        return;
    }

    const wasOpen = nnState.characterDrawer.observedOpen;
    nnState.characterDrawer.observedOpen = isOpen;
    rememberCharacterPanelOpenState(wasOpen, isOpen);
    setCharacterDrawerHostOverflow(isOpen);
    syncDrawerIconState('#rightNavDrawerIcon', isOpen);
    syncDrawerIconState('#WIDrawerIcon', isOpen && panel.dataset.menuType === 'world-info');
    syncCharacterEditorFullscreenAvailability();

    if (!isOpen && document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)) {
        document.activeElement.blur();
    }

    syncChatbarVisibilityState();
    queueMobileModalStateSync();
    queueTopbarPageStateSync();
}

function bindCharacterDrawerStateObserver() {
    const panel = getCharacterPanel();

    if (!(panel instanceof HTMLElement)) {
        return;
    }

    nnState.characterDrawer.stateObserver?.disconnect();
    nnState.characterDrawer.stateObserver = new MutationObserver((mutations) => {
        syncCharacterDrawerStateFromDom();

        if (mutations.some(mutation => mutation.attributeName === 'data-menu-type')) {
            setCharacterEditorEmptyState(panel.dataset.menuType === 'editor_empty');
            setCharacterPersonaPanelVisible(panel.dataset.menuType === 'persona');
            setCharacterImportPanelVisible(panel.dataset.menuType === 'import');
            setCharacterWorldInfoPanelVisible(panel.dataset.menuType === 'world-info');
            syncCharacterEditorFullscreenAvailability();
            syncCharacterTitlebarVisibility();
            syncCharacterShellTabs();
        }
    });
    nnState.characterDrawer.stateObserver.observe(panel, {
        attributes: true,
        attributeFilter: ['class', 'data-menu-type'],
    });
    syncCharacterDrawerStateFromDom({ force: true });
}

function cancelPendingCharacterPanelOpenFrame() {
    if (!nnState.characterDrawer.openFrame) {
        return;
    }

    window.cancelAnimationFrame?.(nnState.characterDrawer.openFrame);
    nnState.characterDrawer.openFrame = 0;
}

function closeCharacterPanel() {
    advanceCharacterDrawerNavigationEpoch();
    cancelPendingCharacterPanelOpenFrame();
    nnState.characterDrawer.displacedCreator = false;
    const panel = getCharacterPanel();
    const shouldResetViewport = panel instanceof HTMLElement
        && (panel.classList.contains('openDrawer') || (document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)));

    setCharacterEditorFullscreenState(false);

    if (panel instanceof HTMLElement && panel.classList.contains('openDrawer')) {
        forceDrawerState(panel, false, '#rightNavDrawerIcon');
    } else if (panel instanceof HTMLElement && document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)) {
        document.activeElement.blur();
    }

    syncDrawerIconState('#WIDrawerIcon', false);
    setCharacterDrawerHostOverflow(false);
    syncChatbarVisibilityState();
    syncMobileShellDrawerBounds();
    queueMobileShellDrawerBoundsSync();
    queueMobileModalStateSync();

    if (shouldResetViewport) {
        requestMobileViewportReset();
    }
}

function isCharacterPanelPinned() {
    // Pinning docks the panel beside chat, a layout that only exists at desktop widths.
    return !isMobileViewport() && document.getElementById('rm_button_panel_pin')?.checked === true;
}

// Opening a chat, going Home and popovers tidy the workspace away. A pinned panel is part of the
// layout rather than an overlay, so it stays; the user still closes it with its own buttons.
function closeCharacterPanelUnlessPinned({ preserveCreator = false } = {}) {
    if (preserveCreator && getCharacterPanel()?.dataset.menuType === 'creator') {
        displaceCharacterPanel();
        return;
    }
    if (!isCharacterPanelPinned()) {
        closeCharacterPanel();
    }
}

// Settings and the left shell share the panel's inspector slot, so they replace a pinned panel
// while open and hand the slot back when they close. Creator also resumes its draft
// after a temporary visit to another page, including on phones.
function displaceCharacterPanel() {
    const displacedCreator = nnState.characterDrawer.displacedCreator
        || (isCharacterPanelOpen() && getCharacterPanel()?.dataset.menuType === 'creator');
    if (isCharacterPanelPinned() && isCharacterPanelOpen()) {
        nnState.characterDrawer.displacedWhilePinned = true;
    }
    closeCharacterPanel();
    nnState.characterDrawer.displacedCreator = displacedCreator;
}

// The shell intercepts the native toggle, so the native NavOpened flag is written here instead;
// OpenNavPanels() calls restorePinnedCharacterPanel() on the next load, which reads it.
function rememberCharacterPanelOpenState(wasOpen, isOpen) {
    if (wasOpen === null || isMobileViewport()) {
        return;
    }

    // A displaced pinned panel comes back when Settings closes, so it still counts as open.
    if (!isOpen && nnState.characterDrawer.displacedWhilePinned) {
        return;
    }

    getShellAccountStorage()?.setItem('NavOpened', String(isOpen));
}

function restorePinnedCharacterPanel() {
    if (!isCharacterPanelPinned() || isCharacterPanelOpen()) {
        return;
    }

    if (getShellAccountStorage()?.getItem('NavOpened') === 'true') {
        toggleCharacterPanel();
    }
}

function queuePinnedCharacterPanelRestore() {
    if ((!nnState.characterDrawer.displacedWhilePinned && !nnState.characterDrawer.displacedCreator) || nnState.characterDrawer.restoreFrame) {
        return;
    }

    // Deferred so a shell that closes only to make room for another one keeps the slot.
    nnState.characterDrawer.restoreFrame = window.requestAnimationFrame(() => {
        nnState.characterDrawer.restoreFrame = 0;
        if (isShellOpen('left') || isShellOpen('right')) {
            return;
        }

        const restoreCreator = nnState.characterDrawer.displacedCreator && getCharacterPanel()?.dataset.menuType === 'creator';
        const shouldRestore = (isCharacterPanelPinned() || restoreCreator) && !isCharacterPanelOpen();
        nnState.characterDrawer.displacedWhilePinned = false;
        nnState.characterDrawer.displacedCreator = false;
        if (shouldRestore) {
            // Catelier is still mounted; a library restore would replace it in Simple Mode.
            toggleCharacterPanel({ restoreView: !restoreCreator });
        }
    });
}

function ensureCharacterResizeHandle() {
    const panel = getCharacterPanel();
    if (!(panel instanceof HTMLElement)) {
        return null;
    }

    let handle = panel.querySelector(':scope > .sb-shell-resize-handle');
    if (handle instanceof HTMLElement) {
        return handle;
    }

    handle = createElement('div', {
        className: 'sb-shell-resize-handle',
        attrs: {
            title: 'Resize Characters panel',
        },
    });

    bindShellResizeHandle(handle, 'characters');
    panel.appendChild(handle);
    return handle;
}

let characterToggleDispatchGuard = false;
let characterToggleSkipExtensionIntercept = false;

function syncCharacterToggleGhostRect() {
    const nativeToggle = getCharacterDrawerHost()?.querySelector(':scope > .drawer-toggle');
    const proxyButton = document.getElementById('sb-character-toggle');
    if (!(nativeToggle instanceof HTMLElement)) return;
    if (!(proxyButton instanceof HTMLElement)) return;
    const proxyRect = proxyButton.getBoundingClientRect();
    nativeToggle.style.left = proxyRect.left + 'px';
    nativeToggle.style.top = proxyRect.top + 'px';
    nativeToggle.style.width = proxyRect.width + 'px';
    nativeToggle.style.height = proxyRect.height + 'px';
}

let characterToggleGhostObserver = null;
function scheduleCharacterToggleGhostSync() {
    window.requestAnimationFrame(syncCharacterToggleGhostRect);
    if (characterToggleGhostObserver) return;
    const observer = new ResizeObserver(syncCharacterToggleGhostRect);
    const attach = () => {
        const proxyButton = document.getElementById('sb-character-toggle');
        if (!proxyButton) return false;
        observer.observe(proxyButton);
        characterToggleGhostObserver = observer;
        return true;
    };
    if (!attach()) {
        const intervalId = window.setInterval(() => {
            if (attach()) window.clearInterval(intervalId);
        }, 250);
        window.setTimeout(() => window.clearInterval(intervalId), 5000);
    }
}
window.addEventListener('resize', syncCharacterToggleGhostRect, { passive: true });
window.addEventListener('resize', queueTopbarBrandFit, { passive: true });
window.matchMedia(NN_MOBILE_MEDIA_QUERY).addEventListener('change', () => {
    // Crossing the breakpoint can change which device's icons-only setting is in force, so the
    // whole preference re-applies rather than just the group order.
    applyTopbarIconsOnlyPreference();
    updateThemePickerUi();
    updateTopBarBrand();
    // Crossing the breakpoint also decides which rail third-party composer buttons belong in.
    queueComposerControlPlacement();
    // ...and where the character library's Create/Import buttons live.
    ensureCharacterListToolbarLayout();
    // ...and whether the bar's gear counts as a visible chat action.
    applyBottomChatBarButtonLayout();
});

document.addEventListener('click', (e) => {
    if (characterToggleDispatchGuard) return;
    const nativeToggle = getCharacterDrawerHost()?.querySelector(':scope > .drawer-toggle');
    if (!(nativeToggle instanceof HTMLElement)) return;
    if (!nativeToggle.contains(e.target)) return;
    e.stopPropagation();
    e.preventDefault();
    characterToggleSkipExtensionIntercept = true;
    toggleCharacterPanel();
    characterToggleSkipExtensionIntercept = false;
}, true);

function toggleCharacterPanel({ restoreView = true } = {}) {
    injectCharacterDrawerControls();
    ensureCharacterResizeHandle();

    if (isCharacterPanelOpen()) {
        closeCharacterPanel();
        return;
    }

    applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
        surface: nnMobileShellLifecycle.overlays.surface.CHARACTER_PANEL,
        isMobileViewport: isMobileViewport(),
    }));
    closeAllDropdowns({ except: 'characters', closeSurfaces: false });
    if (restoreView) restoreLastCharacterPanelView();

    // iOS Safari clips position:fixed inside overflow:hidden ancestors.
    // Temporarily allow overflow on the parent so the panel renders.
    setCharacterDrawerHostOverflow(true);

    // Neconyan: dispatch a cancelable click on the native Characters toggle to give
    // extensions like CharacterLibrary a chance to intercept. If they preventDefault(),
    // they handle the UI themselves and we yield. Otherwise, we proceed with shell's
    // normal open flow (Sillyanonymous/SillyTavern-CharacterLibrary#28).
    if (characterToggleSkipExtensionIntercept) {
        characterToggleSkipExtensionIntercept = false;
    } else {
        syncCharacterToggleGhostRect();
        const nativeToggle = getCharacterDrawerHost()?.querySelector(':scope > .drawer-toggle');
        if (nativeToggle instanceof HTMLElement) {
            const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
            characterToggleDispatchGuard = true;
            nativeToggle.dispatchEvent(clickEvent);
            characterToggleDispatchGuard = false;
            if (clickEvent.defaultPrevented) {
                setCharacterDrawerHostOverflow(false);
                return;
            }
        }
    }

    // No extension intercepted — proceed with shell's normal open flow.
    // Neconyan: open the character drawer directly via forceDrawerState instead of
    // synthetic-clicking the hidden native toggle. The old approach triggered handlers
    // anchored to the hidden toggle's zero-size bounding rect, breaking extensions that
    // anchor dropdowns/popups to native toggle positions (e.g. CharacterLibrary).
    forceDrawerState('right-nav-panel', true, '#rightNavDrawerIcon');
    syncMobileShellDrawerBounds();
    queueMobileShellDrawerBoundsSync();

    cancelPendingCharacterPanelOpenFrame();
    const openEpoch = nnState.characterDrawer.navigationEpoch;
    nnState.characterDrawer.openFrame = window.requestAnimationFrame(() => {
        nnState.characterDrawer.openFrame = 0;
        if (!isCharacterDrawerNavigationCurrent(openEpoch) || !isCharacterPanelOpen()) {
            return;
        }

        if (restoreView) restoreLastCharacterPanelView();

        syncChatbarVisibilityState();
        syncMobileShellDrawerBounds();
        queueMobileShellDrawerBoundsSync();
        syncDesktopShellSizing();
        queueMobileModalStateSync();
    });
}

function closeAllDropdowns({ except = '', closeSurfaces = true } = {}) {
    if (closeSurfaces) {
        const exemptSurface = getMobileShellSurfaceForShell(except);

        if (exemptSurface) {
            applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
                surface: exemptSurface,
                isMobileViewport: isMobileViewport(),
            }));
        } else {
            applyMobileSurfaceExclusivity({
                closeSurfaces: nnMobileShellLifecycle.overlays.closeAllSurfaces,
            });
        }
    }

    if (except !== 'search') setUniversalSearchOpenState(false);

    // Close persona picker
    document.getElementById('sb-persona-picker')?.remove();
}

function toggleShellPanel(shellKey, tabId = null) {
    if (shellKey === 'characters') {
        if (isCharacterPanelTabOpen(tabId)) {
            closeCharacterPanel();
            return;
        }

        openCharacterPanelTab(tabId);
        return;
    }

    if (shellKey === 'left' && tabId === 'world-info') {
        // Neconyan: final guard for old code paths that still ask for the
        // removed left-shell World Info route.
        openCharacterPanelTab('world-info');
        return;
    }

    if (!ensureShellReady(shellKey)) {
        return;
    }

    preloadPanelStylesheets(shellKey, tabId);

    if (tabId ? isShellTabOpen(shellKey, tabId) : isShellOpen(shellKey)) {
        if (wasShellJustOpened(shellKey)) {
            return;
        }

        closeShell(shellKey);
        return;
    }

    rememberShellFocusOrigin(shellKey);
    const shellSurface = getMobileShellSurfaceForShell(shellKey);
    if (shellSurface) {
        applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
            surface: shellSurface,
            isMobileViewport: isMobileViewport(),
        }));
        closeAllDropdowns({ except: shellKey, closeSurfaces: false });
    } else {
        closeAllDropdowns({ except: shellKey });
    }
    window.requestAnimationFrame(() => openShell(shellKey, tabId));
}

/**
 * @param {string} shellKey
 * @param {string|null} [tabId]
 * @param {{ priority?: 'auto'|'high' }} [options]
 * @returns {Promise<void>|null} Settles once every sheet has loaded or failed; null when the panel has none.
 */
function preloadPanelStylesheets(shellKey, tabId = null, { priority = 'auto' } = {}) {
    // Neconyan: old saved/configured left-shell World Info routes should only
    // preload assets for the relocated Characters tab, never recreate a left tab.
    const normalizedTabId = shellKey === 'left' && tabId === 'world-info' ? 'world-info' : tabId;
    const normalizedShellKey = shellKey === 'left' && tabId === 'world-info' ? 'characters' : shellKey;
    const key = `${shellKey}:${tabId || ''}`;
    const normalizedKey = `${normalizedShellKey}:${normalizedTabId || ''}`;
    const stylesheets = NN_PANEL_STYLESHEETS[normalizedKey] ?? NN_PANEL_STYLESHEETS[key];

    if (!stylesheets || !window.NeconyanAssets?.loadStylesheetAsync) {
        return null;
    }

    return Promise.all(stylesheets.map(stylesheet => window.NeconyanAssets.loadStylesheetAsync(stylesheet.href, { id: stylesheet.id, priority }).catch(error => {
        console.warn('Failed to load panel stylesheet:', stylesheet.href, error);
    }))).then(() => undefined);
}

/**
 * Keeps a panel invisible until its stylesheets apply, so it never shows unstyled.
 * A timeout reveals it anyway if a sheet is slow or fails.
 * @param {Element|null} element
 * @param {Promise<void>|null} stylesheetsReady
 */
function holdPanelUntilStyled(element, stylesheetsReady) {
    if (!(element instanceof HTMLElement) || !stylesheetsReady) {
        return;
    }

    // An attribute, not an inline style: ensureCharacterPersonaPanel() strips the style attribute.
    const token = String(++nnPanelStyleHoldCounter);
    element.dataset.nnStylesPending = token;

    const reveal = () => {
        if (element.dataset.nnStylesPending === token) {
            delete element.dataset.nnStylesPending;
        }
    };

    stylesheetsReady.finally(reveal);
    window.setTimeout(reveal, NN_PANEL_STYLE_HOLD_TIMEOUT_MS);
}

// Panels whose sheets are fetched once the app is idle, before anyone opens them.
const NN_IDLE_WARM_PANEL_STYLESHEETS = Object.freeze([['characters', 'persona']]);

function scheduleIdlePanelStylesheetWarmup() {
    const warm = () => {
        for (const [shellKey, tabId] of NN_IDLE_WARM_PANEL_STYLESHEETS) {
            preloadPanelStylesheets(shellKey, tabId, { priority: 'high' });
        }
        // Page introductions then mount in the frame their drawer opens.
        void loadNeconyanToolTour().catch(() => { neconyanToolTourLoad = null; });
    };

    if ('requestIdleCallback' in window) {
        window.requestIdleCallback(warm, { timeout: 4000 });
        return;
    }

    window.setTimeout(warm, 2000);
}

function isLandingPageVisible() {
    const panel = document.querySelector('.welcomePanel');
    // Body class watchers call this often; checkVisibility needs up-to-date styles
    // but, unlike getClientRects, does not also force a layout pass.
    return typeof panel?.checkVisibility === 'function'
        ? panel.checkVisibility()
        : isActuallyVisible(panel);
}

function syncHomeButtonState() {
    syncNeconyanRailSelection();
    const homeButton = document.getElementById('sb-home-toggle');
    if (!(homeButton instanceof HTMLButtonElement)) {
        return;
    }

    const isHomeVisible = isLandingPageVisible();
    setButtonPressed(homeButton, isHomeVisible);
    homeButton.classList.toggle('is-current', isHomeVisible);

    if (isHomeVisible) {
        homeButton.setAttribute('aria-current', 'page');
    } else {
        homeButton.removeAttribute('aria-current');
    }
}

function queueLandingPageStateSync() {
    if (nnState.landingPageSyncFrame) {
        return;
    }

    nnState.landingPageSyncFrame = window.requestAnimationFrame(() => {
        nnState.landingPageSyncFrame = 0;
        syncHomeButtonState();
    });
}

function bindLandingPageObserver() {
    nnState.landingPageObserver?.disconnect();

    const observer = new MutationObserver(records => {
        if (hasChangedAttributeValue(records)) {
            queueLandingPageStateSync();
        }
    });

    observer.observe(document.body, {
        attributes: true,
        attributeFilter: ['class'],
        attributeOldValue: true,
    });

    nnState.landingPageObserver = observer;
    queueLandingPageStateSync();
}

async function returnToLandingPage() {
    if (isNeconyanModeBusy()) {
        toastr.warning('Finish the current reply or save before switching chats.');
        return;
    }
    if (!await flushPendingChatSavesForNavigation()) return;
    const sync = await import('./neconyan-conversation/store-sync.js');
    if (!await sync.waitForConversationEdits(getCurrentUserHandle())) return;
    setUniversalSearchOpenState(false);
    closeShell('left');
    closeShell('right');
    closeCharacterPanelUnlessPinned();
    closeMobileNav();
    closeMobileChatTools();
    setConnectionStripOpenState(false);

    if (isLandingPageVisible()) {
        queueLandingPageStateSync();
        document.getElementById('neconyan-home-host')?.scrollTo({
            top: 0,
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        });
        window.dispatchEvent(new CustomEvent('neconyan:navigate-home'));
        return;
    }

    const welcomeScreen = await import('./welcome-screen.js');
    await welcomeScreen.openWelcomeScreen({ force: true });
    queueLandingPageStateSync();
    window.dispatchEvent(new CustomEvent('neconyan:navigate-home'));
}

function syncProxyButtonState(proxyButton, sourceIcon) {
    if (!(proxyButton instanceof HTMLElement) || !(sourceIcon instanceof HTMLElement)) {
        return;
    }

    const isOpen = sourceIcon.classList.contains('openIcon');
    const isPinned = sourceIcon.classList.contains('drawerPinnedOpen');
    const isCharacterButton = proxyButton.id === 'sb-character-toggle';

    if (isCharacterButton) {
        const isCurrent = isCharacterPanelTabOpen(NN_CHARACTER_PANEL_DEFAULT_TAB);
        proxyButton.classList.remove('is-open', 'is-pinned');
        proxyButton.classList.toggle('is-current', isCurrent);
        proxyButton.setAttribute('aria-expanded', String(isCurrent));

        if (isCurrent) {
            proxyButton.setAttribute('aria-current', 'page');
        } else {
            proxyButton.removeAttribute('aria-current');
        }
        return;
    }

    proxyButton.classList.toggle('is-open', isOpen);
    proxyButton.classList.toggle('is-pinned', isPinned);
    proxyButton.setAttribute('aria-expanded', String(isOpen));
}

function syncCharacterTopbarButtonState() {
    syncProxyButtonState(
        document.getElementById('sb-character-toggle'),
        document.querySelector('#rightNavDrawerIcon'),
    );
}

function observeProxyButton(buttonId, iconSelector) {
    const proxyButton = document.getElementById(buttonId);
    const sourceIcon = document.querySelector(iconSelector);

    if (!(proxyButton instanceof HTMLElement) || !(sourceIcon instanceof HTMLElement)) {
        return;
    }

    syncProxyButtonState(proxyButton, sourceIcon);

    const observer = new MutationObserver(() => {
        syncProxyButtonState(proxyButton, sourceIcon);
        queueTopbarPageStateSync();
    });

    observer.observe(sourceIcon, { attributes: true, attributeFilter: ['class'] });
}

function activateCharacterTopbarButton() {
    openCharacterPanelTab(NN_CHARACTER_PANEL_DEFAULT_TAB);
}

function wasShellJustOpened(shellKey) {
    const shellState = getShellState(shellKey);
    if (!shellState) {
        return false;
    }

    return (performance.now() - Number(shellState.lastOpenedAt || 0)) < NN_SHELL_TOGGLE_GUARD_MS;
}

function buildUniversalSearchRow() {
    const row = createElement('div', { id: 'sb-topbar-search-row' });
    const search = createElement('div', { id: 'sb-universal-search', className: 'sb-universal-search' });
    const field = createElement('label', { className: 'sb-universal-search-field' });
    const searchIcon = createElement('i', {
        className: 'fa-solid fa-magnifying-glass',
        attrs: {
            'aria-hidden': 'true',
        },
    });
    const searchInput = createElement('input', {
        className: 'text_pole',
        attrs: {
            id: 'sb-universal-search-input',
            type: 'search',
            placeholder: NN_UNIVERSAL_SEARCH_PLACEHOLDER,
            'aria-label': NN_UNIVERSAL_SEARCH_PLACEHOLDER,
            autocomplete: 'off',
            enterkeyhint: 'search',
            spellcheck: 'false',
            role: 'combobox',
            'aria-expanded': 'false',
            'aria-controls': 'sb-universal-search-results',
        },
    });
    const panel = createElement('div', { className: 'sb-universal-search-panel' });
    const searchResults = createElement('div', {
        id: 'sb-universal-search-results',
        className: 'sb-search-results',
        attrs: {
            role: 'listbox',
            'aria-label': 'Universal search results',
        },
    });

    field.append(searchIcon, searchInput);
    panel.appendChild(searchResults);
    search.append(field, panel);
    row.appendChild(search);

    row.setAttribute('aria-hidden', 'true');
    search.setAttribute('aria-expanded', 'false');
    searchInput.tabIndex = -1;

    nnState.universalSearch.row = row;
    nnState.universalSearch.root = search;
    nnState.universalSearch.input = searchInput;
    nnState.universalSearch.results = searchResults;
    nnState.universalSearch.expanded = false;

    stopProxyPointerPropagation(search);

    field.addEventListener('click', () => {
        setUniversalSearchOpenState(true, { focusInput: true });
    });

    searchInput.addEventListener('focus', () => {
        setUniversalSearchOpenState(true);
    });

    searchInput.addEventListener('input', () => {
        setUniversalSearchOpenState(true);
    });

    searchInput.addEventListener('keydown', event => {
        const resultButtons = Array.from(searchResults.querySelectorAll('.sb-search-result'));

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!resultButtons.length) {
                return;
            }

            const direction = event.key === 'ArrowDown' ? 1 : -1;
            const nextIndex = (nnState.universalSearch.activeIndex + direction + resultButtons.length) % resultButtons.length;
            setUniversalSearchActiveIndex(nextIndex);
            return;
        }

        if (event.key === 'Enter') {
            const firstMatch = resultButtons[nnState.universalSearch.activeIndex] ?? resultButtons[0];
            if (firstMatch instanceof HTMLButtonElement) {
                event.preventDefault();
                firstMatch.click();
            }
        }

        if (event.key === 'Escape') {
            event.preventDefault();
            clearUniversalSearch({ blur: true });
        }
    });

    if (!nnState.universalSearch.dismissBound) {
        document.addEventListener('click', event => {
            // Delayed editor activation clicks hidden controls after navigation.
            // Only a person's outside click should dismiss a newly opened search.
            if (!event.isTrusted) return;
            const searchState = getUniversalSearchState();

            if (!searchState.expanded || !(searchState.root instanceof HTMLElement)) {
                return;
            }

            const searchTrigger = event.target instanceof Element
                ? event.target.closest('[data-sb-universal-search-trigger="true"]')
                : null;
            if (searchTrigger instanceof HTMLElement) {
                return;
            }

            if (event.target instanceof Node && searchState.root.contains(event.target)) {
                return;
            }

            setUniversalSearchOpenState(false);
        });

        nnState.universalSearch.dismissBound = true;
    }

    return row;
}

function buildTopBar() {
    const topBar = document.getElementById('top-bar');
    if (!(topBar instanceof HTMLElement)) {
        return;
    }

    // Neconyan: preserve children injected by third-party extensions before wiping
    // the bar. They are adopted into the extension slot once the shell layout exists, so
    // extensions targeting #top-bar (e.g. CharacterLibrary in standalone mode) aren't orphaned.
    const preservedExtensionChildren = Array.from(topBar.children)
        .filter(child => child instanceof HTMLElement && !isNeconyanOwnedElement(child));

    topBar.replaceChildren();

    const stack = createElement('div', { id: 'sb-topbar-stack' });
    const primaryRow = createElement('div', { id: 'sb-topbar-primary' });
    const searchRow = buildUniversalSearchRow();
    const topBarInner = createElement('div', { id: 'sb-topbar-inner' });
    const leftGroup = createElement('div', { className: 'sb-topbar-group sb-topbar-group-left' });
    const centerGroup = createElement('div', { className: 'sb-topbar-brand' });
    const rightGroup = createElement('div', { className: 'sb-topbar-group sb-topbar-group-right' });
    const clock = createElement('time', {
        id: 'sb-topbar-clock',
        className: 'sb-topbar-clock',
        attrs: { datetime: '', title: 'Current time' },
    });
    const extensionSlot = createElement('div', {
        id: TOPBAR_EXTENSION_SLOT_ID,
        attrs: { 'data-sb-topbar-slot-empty': 'true' },
    });

    const mobileButton = createElement('button', {
        id: 'sb-hamburger',
        className: 'sb-proxy-button sb-mobile-toggle',
        attrs: {
            type: 'button',
            title: 'Open navigation',
            'aria-label': 'Open navigation',
            'aria-expanded': 'false',
        },
    });
    const closedIcon = document.body?.classList.contains('neconyan')
        ? NN_NECONYAN_MOBILE_NAV_CLOSED_ICON
        : NN_MOBILE_NAV_CLOSED_ICON;
    mobileButton.innerHTML = `<i class="fa-solid ${closedIcon}" aria-hidden="true"></i>`;
    stopProxyPointerPropagation(mobileButton);
    mobileButton.addEventListener('click', toggleMobileNav);

    const leftButton = createProxyButton(
        {
            id: 'sb-left-shell-toggle',
            icon: getShellConfig('left').proxyIcon,
            label: getShellConfig('left').proxyLabel,
            title: 'Open connections',
        },
        () => toggleShellPanel('left'),
    );

    const homeButton = createProxyButton(
        {
            id: 'sb-home-toggle',
            icon: 'fa-house',
            label: 'Home',
            title: 'Return to the landing page',
        },
        () => {
            closeMobileNav();
            void returnToLandingPage();
        },
    );

    const rightButton = createProxyButton(
        {
            id: 'sb-right-shell-toggle',
            icon: getShellConfig('right').proxyIcon,
            label: getShellConfig('right').proxyLabel,
            title: 'Open settings',
        },
        () => toggleShellPanel('right'),
    );

    const charactersButton = createProxyButton(
        {
            id: 'sb-character-toggle',
            icon: 'fa-address-card',
            label: 'Characters',
            title: 'Open character management',
        },
        activateCharacterTopbarButton,
    );

    const editCardButton = createProxyButton(
        {
            id: 'sb-topbar-edit-card',
            icon: 'fa-pen-to-square',
            label: 'Edit card',
            title: 'Edit this character card',
        },
        () => {
            if (!hasActiveCharacterChat()) {
                globalThis.toastr?.info?.('Open a character chat before editing a card.', 'Edit card');
                return;
            }
            openCharacterPanelTab('editor');
        },
    );
    editCardButton.hidden = true;

    const leftShortcutConfig = getShortcutConfig(getShortcutTarget('left'));
    const leftShortcut = createProxyButton(
        {
            id: 'sb-shortcut-left',
            icon: leftShortcutConfig.icon,
            label: leftShortcutConfig.label,
            title: t`Quick access: ${translate(leftShortcutConfig.label)}`,
            className: 'sb-proxy-button-icon-only',
            shouldBypassDebounce: () => isPendingSearchShortcutPreFocus(getShortcutTarget('left')),
        },
        () => activateShortcutTarget(getShortcutTarget('left')),
    );
    bindSearchShortcutPreFocus(leftShortcut, () => getShortcutTarget('left'));

    const rightShortcutConfig = getShortcutConfig(getShortcutTarget('right'));
    const rightShortcut = createProxyButton(
        {
            id: 'sb-shortcut-right',
            icon: rightShortcutConfig.icon,
            label: rightShortcutConfig.label,
            title: t`Quick access: ${translate(rightShortcutConfig.label)}`,
            className: 'sb-proxy-button-icon-only',
            shouldBypassDebounce: () => isPendingSearchShortcutPreFocus(getShortcutTarget('right')),
        },
        () => activateShortcutTarget(getShortcutTarget('right')),
    );
    bindSearchShortcutPreFocus(rightShortcut, () => getShortcutTarget('right'));

    const desktopShortcutButtons = {};
    for (const side of NN_SHORTCUT_DESKTOP_SLOTS) {
        const shortcutConfig = getShortcutConfig(getShortcutTarget(side));
        const shortcut = createProxyButton(
            {
                id: getShortcutButtonId(side),
                icon: shortcutConfig.icon,
                label: shortcutConfig.label,
                title: t`Quick access: ${translate(shortcutConfig.label)}`,
                className: 'sb-proxy-button-icon-only sb-desktop-setting',
                shouldBypassDebounce: () => isPendingSearchShortcutPreFocus(getShortcutTarget(side)),
            },
            () => activateShortcutTarget(getShortcutTarget(side)),
        );
        bindSearchShortcutPreFocus(shortcut, () => getShortcutTarget(side));
        desktopShortcutButtons[side] = shortcut;
    }

    centerGroup.innerHTML = `
        <div id="sb-topbar-title" class="sb-brand-title" role="button" tabindex="0" aria-label="Tap to switch the top bar label"><span class="sb-brand-title-clip"><span class="sb-brand-title-text">${NN_IDLE_BRAND_LABEL}</span></span></div>
    `;
    const marqueeClip = centerGroup.querySelector('.sb-brand-title-clip');
    const marqueeText = marqueeClip.firstElementChild;
    nnState.topbarLabel.marqueeObserver?.disconnect();
    nnState.topbarLabel.marqueeObserver = new ResizeObserver(() => syncTopBarLabelMarquee(marqueeText));
    nnState.topbarLabel.marqueeObserver.observe(marqueeClip);
    nnState.topbarLabel.marqueeObserver.observe(marqueeText);

    // Neconyan: each cluster rail is built beside the Layer 2 anchor it belongs to and stays
    // display:none until icons-only mode is on, so one static child order serves both modes and the
    // button sequence never shifts when the option is toggled. Search gets no dedicated button: it
    // rides a Quick Access slot here exactly as it does with the option off.
    const [workspaceCluster, customizeCluster, charactersCluster] = NN_TOPBAR_CLUSTERS;
    const workspaceRail = buildTopbarPageRail(workspaceCluster.railId, workspaceCluster.pages);
    const customizeRail = buildTopbarPageRail(customizeCluster.railId, customizeCluster.pages);
    const charactersRail = buildTopbarPageRail(charactersCluster.railId, charactersCluster.pages);
    const desktopQuickActions = createElement('div', {
        id: 'sb-topbar-quick-actions',
        className: 'sb-topbar-quick-actions',
        attrs: { role: 'group', 'aria-label': 'Custom Quick Actions' },
    });
    const customizeDivider = createTopbarClusterDivider('sb-topbar-divider-customize');
    const homeDivider = createTopbarClusterDivider('sb-topbar-divider-home');
    const charactersDivider = createTopbarClusterDivider('sb-topbar-divider-characters');

    leftGroup.append(mobileButton, clock, leftButton, workspaceRail, customizeDivider, rightButton, customizeRail, leftShortcut, desktopShortcutButtons.slot3, desktopShortcutButtons.slot4);
    rightGroup.append(extensionSlot, desktopQuickActions, desktopShortcutButtons.slot6, desktopShortcutButtons.slot5, editCardButton, rightShortcut, homeButton, homeDivider, charactersDivider, charactersButton, charactersRail);
    topBarInner.append(leftGroup, centerGroup, rightGroup);
    primaryRow.appendChild(topBarInner);

    stack.append(primaryRow, searchRow);
    topBar.append(stack);
    adoptTopbarExtensionNodes(preservedExtensionChildren);

    // The anchor that leads a cluster carries the wider seam that separates the clusters.
    for (const cluster of NN_TOPBAR_CLUSTERS) {
        document.getElementById(cluster.leadId)?.classList.add('sb-topbar-cluster-lead');
    }

    startNeconyanTopbarClock();
    bindNeconyanTopbarStateEvents();
    ensureNeconyanRailDrawerBindings();

    observeProxyButton('sb-left-shell-toggle', getShellConfig('left').hostIconSelector);
    observeProxyButton('sb-right-shell-toggle', getShellConfig('right').hostIconSelector);
    observeProxyButton('sb-character-toggle', '#rightNavDrawerIcon');
    bindTopbarExtensionAdoption();
    bindTopBarBrand();
    updateTopBarBrand();
    updateTopbarUtilityButtons();
    updateShortcutButton('left');
    updateShortcutButton('right');
    updateShortcutButton('slot3');
    updateShortcutButton('slot4');
    updateShortcutButton('slot5');
    updateShortcutButton('slot6');
    refreshDesktopTopbarQuickActions();
    syncTopbarLayoutState();
    queueLandingPageStateSync();
    scheduleCharacterToggleGhostSync();
    queueTopbarPageStateSync();
}

function hideHostToggles() {
    for (const shellConfig of Object.values(NN_SHELLS)) {
        const hostDrawer = document.getElementById(shellConfig.hostDrawerId);
        const hostToggle = hostDrawer?.querySelector(':scope > .drawer-toggle');

        hostDrawer?.classList.add('sb-drawer-host');
        hostToggle?.classList.add('sb-hidden-toggle');
    }

    // Neconyan: use sb-ghost-toggle (not sb-hidden-toggle) so the native Characters toggle
    // retains a real bounding rect. Extensions like CharacterLibrary anchor dropdowns to this
    // toggle's or its icon child's getBoundingClientRect(); display:none produces a zero rect
    // and sends their dropdowns off-screen (Sillyanonymous/SillyTavern-CharacterLibrary#28).
    const characterDrawer = getCharacterDrawerHost();
    characterDrawer?.classList.add('sb-drawer-host');
    const characterToggle = characterDrawer?.querySelector(':scope > .drawer-toggle');
    characterToggle?.classList.add('sb-ghost-toggle');
    // Apply critical hiding via inline styles to avoid !important budget inflation
    if (characterToggle instanceof HTMLElement) {
        characterToggle.style.visibility = 'hidden';
        characterToggle.style.pointerEvents = 'none';
    }

    // Neconyan: World Info is no longer a left/top-level drawer, but keeping
    // the upstream drawer ID preserves legacy selectors until runtime reparents it.
    const worldInfoDrawer = document.getElementById('WI-SP-button');
    worldInfoDrawer?.classList.add('sb-drawer-host');
    worldInfoDrawer?.querySelector(':scope > .drawer-toggle')?.classList.add('sb-hidden-toggle');
}

function getTopbarExtensionSlot() {
    const slot = document.getElementById(TOPBAR_EXTENSION_SLOT_ID);

    return slot instanceof HTMLElement ? slot : null;
}

function getNativeCharacterDrawerIcon() {
    const icon = getCharacterDrawerHost()?.querySelector(':scope #rightNavDrawerIcon')
        ?? document.getElementById('rightNavDrawerIcon');

    return icon instanceof HTMLElement ? icon : null;
}

/**
 * Describes a DOM node for the pure adoption rules. Keeping the DOM reads here lets the
 * decision logic in topbar-extension-slot/index.js stay importable and unit testable.
 */
function describeTopbarNode(node, index) {
    const isElement = node instanceof Element;

    return {
        node,
        key: isElement && node.id ? `id:${node.id}` : `index:${index}`,
        isElement,
        id: isElement ? node.id : '',
        tagName: isElement ? node.tagName : '',
        classNames: isElement ? Array.from(node.classList) : [],
        adoptAttribute: isElement ? node.getAttribute(TOPBAR_ADOPTION_ATTRIBUTE) : null,
        isNeconyanOwned: isNeconyanOwnedElement(node),
    };
}

function describeCharacterBadge(node, index) {
    const descriptor = describeTopbarNode(node, index);

    return {
        ...descriptor,
        key: `badge:${index}`,
        signature: `${descriptor.tagName}:${descriptor.classNames.join(' ')}`,
    };
}

/**
 * Mirrors extension badges from the ghosted native Characters icon onto the visible proxy
 * button. CharacterLibrary appends its chevron to #rightNavDrawerIcon, which lives inside
 * .sb-ghost-toggle and is therefore invisible, so the affordance never reaches the user.
 * The badges are moved rather than copied: the extension flips visibility through a global
 * document.querySelector, which only ever reaches the first copy.
 */
function syncCharacterToggleBadges() {
    const drawerIcon = getNativeCharacterDrawerIcon();
    const legacyButton = document.getElementById('sb-character-toggle');
    const proxyButton = document.querySelector('#neconyan-workspace-rail [data-neconyan-route="characters"]') ?? legacyButton;

    if (!(drawerIcon instanceof HTMLElement) || !(proxyButton instanceof HTMLElement)) {
        return;
    }

    const iconNodes = [...(legacyButton && legacyButton !== proxyButton
        ? legacyButton.querySelectorAll(`:scope > [${TOPBAR_ADOPTED_MARKER_ATTRIBUTE}='true']`) : []), ...drawerIcon.children];
    const hostNodes = Array.from(proxyButton.querySelectorAll(`:scope > [${TOPBAR_ADOPTED_MARKER_ATTRIBUTE}='true']`));
    const iconBadges = iconNodes.map((node, index) => describeCharacterBadge(node, index));
    const hostBadges = hostNodes.map((node, index) => describeCharacterBadge(node, `host-${index}`));
    const plan = resolveCharacterBadgeMirrorPlan({ iconBadges, hostBadges });
    const byKey = new Map([...iconBadges, ...hostBadges].map(badge => [badge.key, badge.node]));

    for (const key of plan.removeKeys) {
        byKey.get(key)?.remove();
    }

    for (const key of plan.moveKeys) {
        const badge = byKey.get(key);

        if (badge instanceof HTMLElement) {
            badge.setAttribute(TOPBAR_ADOPTED_MARKER_ATTRIBUTE, 'true');
            proxyButton.appendChild(badge);
        }
    }

    proxyButton.classList.toggle(
        'sb-has-adopted-badge',
        proxyButton.querySelector(`:scope > [${TOPBAR_ADOPTED_MARKER_ATTRIBUTE}='true']`) !== null,
    );
    if (legacyButton !== proxyButton) legacyButton?.classList.remove('sb-has-adopted-badge');
}

function syncTopbarExtensionSlotEmptyState() {
    const slot = getTopbarExtensionSlot();

    if (!slot) {
        return;
    }

    slot.dataset.sbTopbarSlotEmpty = String(slot.children.length === 0);
}

/**
 * Moves third-party top-bar controls into the shell's own bar. Upstream's bare
 * `.drawer { width: 100% }` plus this fork's fixed, click-through #top-settings-holder means an
 * injected button otherwise stretches across the whole strip and eats every click meant for the
 * bar underneath it (Sillyanonymous/SillyTavern-CharacterLibrary).
 */
function adoptTopbarExtensionNodes(extraNodes = []) {
    const slot = getTopbarExtensionSlot();

    if (!slot || nnState.topbarExtensions.adopting) {
        return;
    }

    nnState.topbarExtensions.adopting = true;

    try {
        const candidates = [...extraNodes];

        for (const source of [getCanonicalTopSettingsHolder(), document.getElementById('top-bar')]) {
            if (source instanceof HTMLElement) {
                candidates.push(...source.children);
            }
        }

        const descriptors = candidates.map((node, index) => describeTopbarNode(node, index));
        // Only id-bearing slot children can be matched by key; id-less descriptors fall back to a
        // per-pass index, which would collide across the two lists. Those are covered by the
        // parentElement check below instead.
        const slotChildKeys = Array.from(slot.children)
            .filter(node => node instanceof Element && node.id)
            .map(node => `id:${node.id}`);
        const plan = resolveTopbarAdoptionPlan({ nodes: descriptors, slotChildKeys });
        const byKey = new Map(descriptors.map(descriptor => [descriptor.key, descriptor.node]));

        for (const key of plan.adoptKeys) {
            const node = byKey.get(key);

            // The parent check -- not a "already in place" helper -- is what terminates repeated
            // passes: appendChild on a node the slot already holds still mutates childList.
            if (node instanceof HTMLElement && node.parentElement !== slot) {
                slot.appendChild(node);
            }
        }

        syncCharacterToggleBadges();
        syncTopbarExtensionSlotEmptyState();
    } finally {
        nnState.topbarExtensions.adopting = false;
        // Drop the records our own moves just produced before they reach the callback.
        nnState.topbarExtensions.observer?.takeRecords();
    }

    queueTopbarBrandFit();
}

function queueTopbarExtensionAdoption() {
    if (nnState.topbarExtensions.syncFrame) {
        return;
    }

    nnState.topbarExtensions.syncFrame = window.requestAnimationFrame(() => {
        nnState.topbarExtensions.syncFrame = 0;
        adoptTopbarExtensionNodes();
    });
}

function bindTopbarExtensionAdoption() {
    if (!getTopbarExtensionSlot()) {
        return;
    }

    window.addEventListener('neconyan:rail-ready', bindTopbarExtensionAdoption);

    if (!(nnState.topbarExtensions.observer instanceof MutationObserver)) {
        nnState.topbarExtensions.observer = new MutationObserver(() => queueTopbarExtensionAdoption());
    }

    const observer = nnState.topbarExtensions.observer;

    observer.disconnect();

    // childList only: extensions inject direct children, and subtree on #top-bar would fire on
    // every chatbar and search re-render inside #sb-topbar-stack. The slot itself is watched so a
    // control that removes itself flips the empty flag back and the slot stops holding a gap.
    for (const target of [getCanonicalTopSettingsHolder(), document.getElementById('top-bar'), getNativeCharacterDrawerIcon(), getTopbarExtensionSlot(), document.querySelector('#neconyan-workspace-rail [data-neconyan-route="characters"]')]) {
        if (target instanceof HTMLElement) {
            observer.observe(target, { childList: true });
        }
    }

    queueTopbarExtensionAdoption();
}

function createShellPanel(tabConfig) {
    const panel = createElement('section', {
        className: 'sb-shell-panel',
        attrs: {
            role: 'tabpanel',
            'data-sb-panel': tabConfig.id,
            'aria-hidden': 'true',
        },
    });

    const scroller = createElement('div', { className: 'sb-shell-panel-scroller' });
    panel.appendChild(scroller);

    return { panel, scroller };
}

function closeFocusedShell() {
    const activeElement = document.activeElement;

    if (!(activeElement instanceof HTMLElement)) {
        return false;
    }

    const shellRoot = activeElement.closest('.sb-shell-root.openDrawer');
    if (!(shellRoot instanceof HTMLElement)) {
        return false;
    }

    const shellKey = shellRoot.dataset.sbShellKey;
    if (!shellKey || !getShellState(shellKey)) {
        return false;
    }

    closeShell(shellKey);
    return true;
}

function moveChildrenIntoContainer(sourceElement, targetElement) {
    const nodes = Array.from(sourceElement.childNodes);

    for (const node of nodes) {
        targetElement.appendChild(node);
    }
}

function prepareEmbeddedDrawer(drawerId, root = document) {
    const drawer = root.querySelector?.(`#${CSS.escape(drawerId)}`) ?? document.getElementById(drawerId);
    if (!(drawer instanceof HTMLElement)) {
        return null;
    }

    const drawerToggle = drawer.querySelector(':scope > .drawer-toggle');
    const drawerContent = drawer.querySelector(':scope > .drawer-content');

    if (!(drawerContent instanceof HTMLElement)) {
        return null;
    }

    drawer.classList.add('sb-embedded-drawer');
    drawerToggle?.classList.add('sb-hidden-toggle');
    drawerContent.classList.remove('drawer-content');
    drawerContent.classList.remove('openDrawer', 'closedDrawer', 'fillLeft', 'fillRight', 'pinnedOpen');
    drawerContent.classList.add('sb-managed', 'sb-shell-embedded-content');

    // Clean up any persistent inline styles or state
    drawerContent.removeAttribute('style');
    drawer.style.display = '';
    drawer.style.visibility = '';
    drawer.style.opacity = '';

    if (drawerId === 'WI-SP-button') {
        drawer.querySelector('#WI_panel_pin_div')?.classList.add('sb-shell-hidden-control');
    }

    return { drawer, drawerContent };
}

const NN_SAMPLING_BACKENDS = Object.freeze([
    {
        id: 'openai',
        apiIds: ['openai'],
        title: 'Chat Completions',
        description: 'Uses the active Chat Completions provider and its provider-specific sampler support.',
        controls: [
            '#seed_openai',
            '#openai_logit_bias_preset',
            '#temp_openai',
            '#claude_disable_temperature',
            '#top_p_openai',
            '#claude_disable_top_p',
            '#repetition_penalty_openai',
            '#freq_pen_openai',
            '#pres_pen_openai',
            '#top_k_openai',
            '#min_p_openai',
            '#top_a_openai',
            '#typical_p_openai',
        ],
    },
    {
        id: 'textgenerationwebui',
        apiIds: ['textgenerationwebui'],
        title: 'Text Completions',
        description: 'Uses the selected Text Completions backend and sampler visibility rules.',
        controls: [
            '#seed_textgenerationwebui',
            '#n_textgenerationwebui',
            '#samplerResetButton',
            '#sampler_order_block_kcpp',
            '#sampler_order_block_lcpp',
            '#sampler_priority_block_ooba',
            '#sampler_priority_block_aphrodite',
            '#json_schema_block',
            '#banned_tokens_block_ooba',
            '#logit_bias_block_ooba',
            '#temp_textgenerationwebui',
            '#top_k_textgenerationwebui',
            '#top_p_textgenerationwebui',
            '#typical_p_textgenerationwebui',
            '#min_p_textgenerationwebui',
            '#top_a_textgenerationwebui',
            '#tfs_textgenerationwebui',
            '#epsilon_cutoff_textgenerationwebui',
            '#nsigma_textgenerationwebui',
            '#min_keep_textgenerationwebui',
            '#eta_cutoff_textgenerationwebui',
            '#rep_pen_textgenerationwebui',
            '#rep_pen_range_textgenerationwebui',
            '#rep_pen_slope_textgenerationwebui',
            '#rep_pen_decay_textgenerationwebui',
            '#encoder_rep_pen_textgenerationwebui',
            '#freq_pen_textgenerationwebui',
            '#presence_pen_textgenerationwebui',
            '#no_repeat_ngram_size_textgenerationwebui',
            '#skew_textgenerationwebui',
            '#min_length_textgenerationwebui',
            '#max_tokens_second_textgenerationwebui',
            '#adaptive_p_block',
            '#smoothingBlock',
            '#xtc_block',
            '#dryBlock',
            '#dynatemp_block_ooba',
            '#mirostat_block_ooba',
            '#beamSearchBlock',
            '#contrastiveSearchBlock',
            '#do_sample_textgenerationwebui',
            '#add_bos_token_textgenerationwebui',
            '#ignore_eos_token_textgenerationwebui',
            '#include_reasoning_textgenerationwebui',
            '#temperature_last_textgenerationwebui',
            '#speculative_ngram_textgenerationwebui',
            '#spaces_between_special_tokens_textgenerationwebui',
            '#cfg_block_ooba',
            '#grammar_block_ooba',
        ],
    },
    {
        id: 'kobold',
        apiIds: ['kobold', 'koboldhorde'],
        title: 'Kobold / Horde',
        description: 'Kobold Horde reuses Kobold sampler settings; Horde still requires a non-GUI preset.',
        controls: ['#temp', '#top_p', '#rep_pen'],
    },
    {
        id: 'novel',
        apiIds: ['novel'],
        title: 'NovelAI',
        description: 'Uses NovelAI preset sampling fields without changing the backend request format.',
        controls: [
            '#temp_novel',
            '#rep_pen_novel',
            '#rep_pen_size_novel',
            '#rep_pen_slope_novel',
            '#rep_pen_freq_novel',
            '#rep_pen_presence_novel',
            '#min_p_novel',
            '#tail_free_sampling_novel',
            '#top_p_novel',
            '#top_a_novel',
            '#top_k_novel',
            '#mirostat_tau_novel',
            '#mirostat_lr_novel',
            '#typical_p_novel',
            '#math1_temp_novel',
            '#math1_quad_novel',
            '#math1_quad_entropy_scale_novel',
            '#min_length_novel',
        ],
    },
]);

const NN_LARGE_SAMPLING_CONTROLS = Object.freeze(new Set([
    '#seed_openai',
    '#openai_logit_bias_preset',
    '#samplerResetButton',
    '#n_textgenerationwebui',
    '#seed_textgenerationwebui',
    '#banned_tokens_block_ooba',
    '#logit_bias_block_ooba',
    '#json_schema_block',
    '#sampler_order_block_kcpp',
    '#sampler_order_block_lcpp',
    '#sampler_priority_block_ooba',
    '#sampler_priority_block_aphrodite',
]));

const NN_COMPACT_PRIORITY_SAMPLING_CONTROLS = Object.freeze(new Set([
    '#samplerResetButton',
    '#n_textgenerationwebui',
    '#seed_textgenerationwebui',
    '#json_schema_block',
]));

const NN_WIDE_PRIORITY_SAMPLING_CONTROLS = Object.freeze(new Set([
    '#sampler_order_block_kcpp',
    '#sampler_order_block_lcpp',
    '#sampler_priority_block_ooba',
    '#sampler_priority_block_aphrodite',
]));

const NN_AFTER_SAMPLER_CONTROLS = Object.freeze(new Set([
    '#sampler_order_block_kcpp',
    '#sampler_order_block_lcpp',
    '#sampler_priority_block_ooba',
    '#sampler_priority_block_aphrodite',
    '#json_schema_block',
]));

const NN_BOTTOM_PRIORITY_SAMPLING_CONTROLS = Object.freeze(new Set([
    '#banned_tokens_block_ooba',
    '#logit_bias_block_ooba',
]));

const NN_MULTI_SAMPLING_CONTROLS = Object.freeze(new Set([
    '#adaptive_p_block',
    '#smoothingBlock',
    '#xtc_block',
    '#dryBlock',
    '#dynatemp_block_ooba',
    '#mirostat_block_ooba',
    '#beamSearchBlock',
    '#contrastiveSearchBlock',
]));

function getSamplingPriorityTier(selector) {
    if (NN_AFTER_SAMPLER_CONTROLS.has(selector)) {
        return 'after';
    }

    if (NN_BOTTOM_PRIORITY_SAMPLING_CONTROLS.has(selector)) {
        return 'bottom';
    }

    if (NN_LARGE_SAMPLING_CONTROLS.has(selector)) {
        return 'top';
    }

    return '';
}

function getSpecialTokenControlBlock() {
    const controls = [
        document.getElementById('ban_eos_token_textgenerationwebui')?.closest('.checkbox_label'),
        document.getElementById('skip_special_tokens_textgenerationwebui')?.closest('.checkbox_label'),
    ].filter(control => control instanceof HTMLElement);

    if (!controls.length) {
        return null;
    }

    const block = createElement('div', { className: 'sb-sampling-special-token-controls' });
    controls.forEach(control => block.appendChild(control));
    return block;
}

function getSamplerToolbarControlBlock() {
    const toolbar = getSamplingControlBlock('#samplerResetButton');
    if (!(toolbar instanceof HTMLElement)) {
        return null;
    }

    const block = createElement('div', { className: 'sb-sampling-sampler-tools-card' });
    block.appendChild(toolbar);

    const specialTokenControls = getSpecialTokenControlBlock();
    if (specialTokenControls) {
        block.appendChild(specialTokenControls);
    }

    return block;
}

function neutralizeChatCompletionSamplers() {
    const values = {
        '#temp_openai': 1,
        '#top_p_openai': 1,
        '#top_k_openai': 0,
        '#min_p_openai': 0,
        '#top_a_openai': 0,
        '#typical_p_openai': 1,
        '#repetition_penalty_openai': 1,
        '#freq_pen_openai': 0,
        '#pres_pen_openai': 0,
    };

    for (const [selector, value] of Object.entries(values)) {
        const input = document.querySelector(selector);
        if (input instanceof HTMLInputElement) {
            input.value = String(value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }

    ['#claude_disable_temperature', '#claude_disable_top_p'].forEach(selector => {
        const input = document.querySelector(selector);
        if (input instanceof HTMLInputElement) {
            input.checked = false;
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
}

function decorateSamplingControlCard(card, selector) {
    if (!(card instanceof HTMLElement)) {
        return;
    }

    if (selector === '#seed_textgenerationwebui') {
        const seedLabel = card.querySelector('label');
        seedLabel?.classList.add('range-block-title', 'justifyLeft', 'sb-sampling-seed-title');
        seedLabel?.insertAdjacentElement('afterend', createElement('small', {
            className: 'sb-sampling-card-help',
            text: 'Set to get deterministic results. Use -1 for a random seed.',
        }));
    }

    if (selector === '#seed_openai') {
        const row = createElement('small', { className: 'sb-chat-neutralize-row flex-container alignitemscenter' });
        const button = createElement('button', {
            className: 'menu_button menu_button_icon sb-neutralize-chat-samplers',
            text: 'Neutralize Samplers',
            attrs: { type: 'button' },
        });
        const info = createElement('div', {
            className: 'fa-solid fa-circle-info opacity50p',
            attrs: {
                title: 'Set all samplers to their neutral/disabled state.',
                'data-i18n': '[title]Set all samplers to their neutral/disabled state.',
            },
        });
        button.addEventListener('click', neutralizeChatCompletionSamplers);
        row.append(button, info);
        card.appendChild(row);
    }
}

function getSamplingControlBlock(selector) {
    const input = document.querySelector(selector);
    if (!(input instanceof HTMLElement)) {
        return null;
    }

    if (input.id === 'samplerResetButton' || input.id === 'samplerSelectButton') {
        return input.closest('.flex-container.justifyCenter') ?? input.parentElement;
    }

    return input.closest('.range-block')
        ?? input.closest('[data-tg-samplers]')
        ?? input.parentElement;
}

function buildSamplingControlCard(selector) {
    const controlBlock = selector === '#samplerResetButton'
        ? getSamplerToolbarControlBlock()
        : getSamplingControlBlock(selector);
    if (!(controlBlock instanceof HTMLElement)) {
        return null;
    }

    const isTextGenSampler = controlBlock.hasAttribute('data-tg-samplers') || controlBlock.querySelector('[data-tg-samplers]');
    const card = createElement('div', {
        className: [
            'sb-sampling-control-card',
            isTextGenSampler ? 'sb-sampling-textgen-card' : '',
            NN_LARGE_SAMPLING_CONTROLS.has(selector) ? 'sb-sampling-large-card' : '',
            NN_COMPACT_PRIORITY_SAMPLING_CONTROLS.has(selector) ? 'sb-sampling-compact-priority-card' : '',
            NN_WIDE_PRIORITY_SAMPLING_CONTROLS.has(selector) ? 'sb-sampling-wide-priority-card' : '',
            NN_MULTI_SAMPLING_CONTROLS.has(selector) ? 'sb-sampling-multi-card' : '',
            getSamplingPriorityTier(selector) ? `sb-sampling-priority-${getSamplingPriorityTier(selector)}` : '',
        ].filter(Boolean).join(' '),
    });
    card.dataset.sbSamplingControl = selector;
    for (const attributeName of ['data-source', 'data-source-mode']) {
        if (controlBlock.hasAttribute(attributeName)) {
            card.setAttribute(attributeName, controlBlock.getAttribute(attributeName));
        }
    }

    card.appendChild(controlBlock);
    decorateSamplingControlCard(card, selector);
    return card;
}

function drawerHasControls(drawer) {
    if (!(drawer instanceof HTMLElement)) {
        return false;
    }

    const content = drawer.querySelector('.inline-drawer-content');
    if (!(content instanceof HTMLElement)) {
        return false;
    }

    return Boolean(content.querySelector([
        '.range-block',
        '[data-tg-samplers]',
        'select',
        'textarea',
        'button',
        '.menu_button',
        'input:not([type="hidden"])',
    ].join(',')));
}

function hideEmptyGroupedSettingsDrawers() {
    document.querySelectorAll('#range_block_openai .sb-openai-settings-drawer, #textgenerationwebui_api-settings .sb-textgen-drawers > .inline-drawer').forEach(drawer => {
        if (!(drawer instanceof HTMLElement)) {
            return;
        }

        drawer.style.display = drawerHasControls(drawer) ? '' : 'none';
    });
}

function updateSamplingCardVisibility(section) {
    if (!(section instanceof HTMLElement)) {
        return;
    }

    section.querySelectorAll('[data-sb-sampling-control]').forEach(card => {
        if (!(card instanceof HTMLElement)) {
            return;
        }

        // The Seed card also contains a neutralise button. It cannot keep the
        // card alive when its sampler was hidden before the move to this tab.
        const hasVisibleContent = Array.from(card.children).some(child => child instanceof HTMLElement
            && !child.classList.contains('sb-chat-neutralize-row') && getComputedStyle(child).display !== 'none');
        card.hidden = !hasVisibleContent;
    });

    section.querySelectorAll('.sb-sampling-priority-row').forEach(row => {
        if (!(row instanceof HTMLElement)) {
            return;
        }

        row.hidden = !Array.from(row.children).some(child => child instanceof HTMLElement && !child.hidden);
    });

    section.querySelectorAll('.sb-sampling-multi-grid').forEach(row => {
        if (!(row instanceof HTMLElement)) {
            return;
        }

        row.hidden = !Array.from(row.children).some(child => child instanceof HTMLElement && !child.hidden);
    });
}

function syncSamplingPanelControls(root) {
    if (!(root instanceof HTMLElement)) {
        return;
    }

    for (const backend of NN_SAMPLING_BACKENDS) {
        const section = root.querySelector(`#sb-sampling-${backend.id}`);
        const priorityRows = {
            top: section?.querySelector('.sb-sampling-priority-row[data-sb-priority-tier="top"]'),
            bottom: section?.querySelector('.sb-sampling-priority-row[data-sb-priority-tier="bottom"]'),
            after: section?.querySelector('.sb-sampling-after-row[data-sb-priority-tier="after"]'),
        };
        const grid = section?.querySelector('.sb-sampling-grid');
        const multiGrid = section?.querySelector('.sb-sampling-multi-grid');
        if (!Object.values(priorityRows).every(row => row instanceof HTMLElement) || !(grid instanceof HTMLElement) || !(multiGrid instanceof HTMLElement)) {
            continue;
        }

        section.querySelector('.sb-sampling-note')?.remove();
        if (backend.id === 'openai') {
            const hint = document.querySelector('#sb-openai-sampling-source .sb-chat-sampling-empty');
            if (hint && !section.querySelector('.sb-chat-sampling-empty')) section.appendChild(hint);
        }

        for (const selector of backend.controls) {
            const tier = getSamplingPriorityTier(selector);
            const target = tier ? priorityRows[tier] : (NN_MULTI_SAMPLING_CONTROLS.has(selector) ? multiGrid : grid);
            const existingCard = Array.from(section.querySelectorAll('[data-sb-sampling-control]'))
                .find(card => card instanceof HTMLElement && card.dataset.sbSamplingControl === selector);
            if (existingCard instanceof HTMLElement && existingCard.children.length > 0) {
                if (existingCard.parentElement !== target) {
                    target.appendChild(existingCard);
                }
                continue;
            }

            existingCard?.remove();

            const card = buildSamplingControlCard(selector);
            if (card) {
                target.appendChild(card);
            }
        }

        if (!Object.values(priorityRows).some(row => row.children.length) && !grid.children.length && !multiGrid.children.length) {
            grid.appendChild(createElement('p', {
                className: 'sb-sampling-note',
                text: 'Sampler controls are not ready yet. Reopen the Model menu after settings finish loading.',
            }));
        }

        updateSamplingCardVisibility(section);
    }

    hideEmptyGroupedSettingsDrawers();
}

function updateSamplingPanelVisibility(root) {
    if (!(root instanceof HTMLElement)) {
        return;
    }

    syncSamplingPanelControls(root);

    const activeApi = getCurrentMainApiValue();
    let activeSection = null;

    for (const section of root.querySelectorAll('[data-sb-sampling-apis]')) {
        if (!(section instanceof HTMLElement)) {
            continue;
        }

        const apiIds = String(section.dataset.sbSamplingApis ?? '').split(',');
        const isActive = apiIds.includes(activeApi);
        section.hidden = !isActive;

        if (isActive) {
            activeSection = section;
        }
    }

    const empty = root.querySelector('#sb-sampling-empty');
    if (empty instanceof HTMLElement) {
        empty.hidden = Boolean(activeSection);
    }
}

function buildSamplingPanel() {
    const { panel, scroller } = createShellPanel({ id: 'sampling' });
    const column = createElement('div', { className: 'sb-shell-column sb-sampling-panel' });

    const sections = createElement('div', { className: 'sb-sampling-sections' });

    for (const backend of NN_SAMPLING_BACKENDS) {
        const section = createElement('section', {
            id: `sb-sampling-${backend.id}`,
            className: 'sb-sampling-section',
            attrs: {
                'data-sb-sampling-apis': backend.apiIds.join(','),
            },
        });
        const header = createElement('div', { className: 'sb-sampling-section-header' });
        const titleRow = createElement('div', { className: 'sb-sampling-title-row' });
        const title = createElement('strong', { text: 'Sampling Backend' });
        const mode = createElement('span', { className: 'sb-sampling-mode-pill', text: backend.title });
        const description = createElement('p', { text: `Active backend samplers are shown here. ${backend.description}` });
        const priorityStack = createElement('div', { className: 'sb-sampling-priority-stack' });
        const priorityTop = createElement('div', { className: 'sb-sampling-priority-row sb-sampling-priority-row-top', attrs: { 'data-sb-priority-tier': 'top' } });
        const priorityBottom = createElement('div', { className: 'sb-sampling-priority-row sb-sampling-priority-row-bottom', attrs: { 'data-sb-priority-tier': 'bottom' } });
        const grid = createElement('div', { className: 'sb-sampling-grid' });
        const multiGrid = createElement('div', { className: 'sb-sampling-multi-grid' });
        const afterRow = createElement('div', { className: 'sb-sampling-priority-row sb-sampling-after-row', attrs: { 'data-sb-priority-tier': 'after' } });

        titleRow.append(title, mode);
        header.append(titleRow, description);

        priorityStack.append(priorityTop, priorityBottom);
        section.append(header, priorityStack, grid, multiGrid, afterRow);
        sections.appendChild(section);
    }

    const empty = createElement('div', {
        id: 'sb-sampling-empty',
        className: 'sb-sampling-empty sb-shell-callout',
        html: '<strong>No unified samplers for this backend yet</strong><p>This page currently supports Chat Completion, Text Completion, Kobold/Kobold Horde and NovelAI.</p>',
    });

    column.append(sections, empty);
    scroller.appendChild(column);

    $('#main_api').on('change.sbSamplingPanel', () => updateSamplingPanelVisibility(column));
    window.requestAnimationFrame(() => updateSamplingPanelVisibility(column));
    window.setTimeout(() => updateSamplingPanelVisibility(column), 250);
    window.setTimeout(() => updateSamplingPanelVisibility(column), 1000);

    return {
        id: 'sampling',
        panel,
        button: null,
        searchRoot: column,
        onActivate: () => updateSamplingPanelVisibility(column),
    };
}

function buildInChatAgentsPanel() {
    const { panel, scroller } = createShellPanel({
        id: 'agents',
    });

    const column = createElement('div', { className: 'sb-shell-column' });
    const inChatAgentsContainer = createElement('div', { id: 'in_chat_agents_container' });

    column.append(inChatAgentsContainer);
    scroller.appendChild(column);

    return {
        id: 'agents',
        panel,
        button: null,
        searchRoot: column,
    };
}

function buildMewmoryPanel() {
    const { panel, scroller } = createShellPanel({ id: 'mewmory' });
    const root = createElement('section', { id: 'mewmory-workspace', className: 'sb-shell-column' });
    scroller.append(root);
    return {
        id: 'mewmory', panel, button: null, searchRoot: root,
        onActivate: () => {
            void import('./mewmory/ui.js').then(module => module.mountMewmory(root))
                .catch(error => { root.textContent = t`Mewmory could not open: ${shownError(error)}`; });
        },
    };
}

function getServerAdminState() {
    return nnState.serverAdmin;
}

function getServerAdminRefs() {
    return getServerAdminState().refs;
}

function getConsoleLogsState() {
    return nnState.consoleLogs;
}

function getConsoleLogsRefs() {
    return getConsoleLogsState().refs;
}

function isConsoleLogsTabActive() {
    return isShellTabOpen('right', 'console-logs');
}

function formatConsoleLogTime(timestamp) {
    const date = new Date(Number(timestamp));
    if (Number.isNaN(date.getTime())) {
        return '00:00:00';
    }

    return date.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    });
}

function formatConsoleLogDateTime(timestamp) {
    const date = new Date(Number(timestamp));
    if (Number.isNaN(date.getTime())) {
        return 'Unknown';
    }

    return date.toLocaleString([], {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    });
}

function formatConsoleLogEntry(entry) {
    const stream = String(entry?.stream ?? 'stdout').toUpperCase().padEnd(6);
    const message = String(entry?.message ?? '');
    return `[${formatConsoleLogTime(entry?.timestamp)}] ${stream} ${message}`;
}

function isScrolledNearBottom(element, threshold = NN_CONSOLE_LOG_STICKY_THRESHOLD) {
    if (!(element instanceof HTMLElement)) {
        return true;
    }

    return (element.scrollHeight - element.scrollTop - element.clientHeight) <= threshold;
}

function updateConsoleLogsInteractivity() {
    const state = getConsoleLogsState();
    const refs = getConsoleLogsRefs();

    if (!refs) {
        return;
    }

    refs.pauseButton.textContent = state.paused ? 'Resume Live' : 'Pause Live';
    refs.pauseButton.setAttribute('aria-pressed', String(state.paused));
    setButtonDisabled(refs.refreshButton, state.busy || state.paused);
    setButtonDisabled(refs.copyButton, state.entries.length === 0);
    setButtonDisabled(refs.verboseLoggingActionButton, state.busy || state.configBusy || !state.configLoaded);
    refs.output?.setAttribute('aria-busy', String(state.busy));
}

function setConsoleLogsVerboseLoggingUI(value) {
    const state = getConsoleLogsState();
    const refs = getConsoleLogsRefs();
    const enabled = Number(value) === 0;

    state.verboseLoggingEnabled = enabled;

    if (refs?.verboseLoggingStatus instanceof HTMLElement) {
        refs.verboseLoggingStatus.textContent = enabled
            ? 'Verbose logging is enabled.'
            : 'Standard logging is enabled.';
        refs.verboseLoggingStatus.dataset.state = enabled ? 'warn' : 'neutral';
    }

    if (refs?.verboseLoggingActionButton instanceof HTMLButtonElement) {
        refs.verboseLoggingActionButton.textContent = enabled
            ? 'Debug Logging: Enabled'
            : 'Debug Logging: Disabled';
    }

    updateConsoleLogsInteractivity();
}

function getLoggingConfigTextFromYaml(content) {
    if (typeof content !== 'string' || !content.trim()) {
        return 1;
    }

    const match = content.match(/^\s*minLogLevel:\s*(\d+)\s*$/m);
    return match ? Number(match[1]) : 1;
}

function replaceLoggingMinLogLevel(content, nextLevel) {
    const desiredLevel = Number(nextLevel) === 0 ? 0 : 1;
    const minLogLevelPattern = /^(\s*minLogLevel:\s*)(\d+)\s*$/m;

    if (minLogLevelPattern.test(content)) {
        return content.replace(minLogLevelPattern, `$1${desiredLevel}`);
    }

    const loggingHeaderPattern = /^(logging:\s*\n)(?:\s*#.*\n)*?/m;
    if (loggingHeaderPattern.test(content)) {
        return content.replace(loggingHeaderPattern, (match) => `${match}  minLogLevel: ${desiredLevel}\n`);
    }

    return `${content.trimEnd()}\n\nlogging:\n  minLogLevel: ${desiredLevel}\n`;
}

async function refreshConsoleLogsConfig() {
    const state = getConsoleLogsState();
    const refs = getConsoleLogsRefs();

    if (!refs) {
        return;
    }

    state.configBusy = true;
    updateConsoleLogsInteractivity();

    try {
        const data = await requestServerAdmin('/api/server-admin/config/get');
        const content = String(data?.content ?? '');
        const enabled = getLoggingConfigTextFromYaml(content) === 0;

        state.configLoaded = true;
        state.configPath = String(data?.path ?? '');
        state.configLastModifiedMs = Number(data?.lastModifiedMs ?? 0) || 0;
        setConsoleLogsVerboseLoggingUI(enabled ? 0 : 1);
    } catch (error) {
        state.configLoaded = false;
        state.verboseLoggingEnabled = false;
        if (refs?.verboseLoggingStatus instanceof HTMLElement) {
            refs.verboseLoggingStatus.textContent = error?.message || 'Failed to load config.yaml.';
            refs.verboseLoggingStatus.dataset.state = 'danger';
        }
        console.error('Failed to load logging config for Console Logs.', error);
    } finally {
        state.configBusy = false;
        updateConsoleLogsInteractivity();
    }
}

async function toggleConsoleLogsVerboseLogging() {
    const state = getConsoleLogsState();
    const refs = getConsoleLogsRefs();

    if (!refs || !state.configLoaded || state.configBusy || state.busy) {
        return;
    }

    state.configBusy = true;
    updateConsoleLogsInteractivity();

    try {
        const data = await requestServerAdmin('/api/server-admin/config/get');
        const content = String(data?.content ?? '');
        const nextEnabled = !state.verboseLoggingEnabled;
        const nextContent = replaceLoggingMinLogLevel(content, nextEnabled ? 0 : 1);
        const result = await requestServerAdmin('/api/server-admin/config/save', {
            content: nextContent,
            expectedLastModifiedMs: Number(data?.lastModifiedMs ?? 0) || state.configLastModifiedMs,
            restart: false,
        });

        state.configPath = String(result?.path ?? state.configPath);
        state.configLastModifiedMs = Number(result?.lastModifiedMs ?? 0) || state.configLastModifiedMs;
        setConsoleLogsVerboseLoggingUI(nextEnabled ? 0 : 1);
        if (refs.verboseLoggingStatus instanceof HTMLElement) {
            refs.verboseLoggingStatus.textContent = result?.message || 'Logging config saved.';
            refs.verboseLoggingStatus.dataset.state = 'saved';
        }
        globalThis.toastr?.success?.('Logging config saved. Restart Neconyan to apply it.', 'Console logs');
    } catch (error) {
        console.error('Failed to save logging config for Console Logs.', error);
        if (refs?.verboseLoggingStatus instanceof HTMLElement) {
            refs.verboseLoggingStatus.textContent = shownServerMessage(error?.message || 'Failed to save logging config.');
            refs.verboseLoggingStatus.dataset.state = 'danger';
        }
        globalThis.toastr?.error?.(shownServerMessage(error?.message || 'Failed to save logging config.'), 'Console logs');
    } finally {
        state.configBusy = false;
        updateConsoleLogsInteractivity();
    }
}

function renderConsoleLogsStatus() {
    const state = getConsoleLogsState();
    const refs = getConsoleLogsRefs();

    if (!refs) {
        return;
    }

    if (state.busy) {
        setServerAdminPill(refs.statusPill, 'Loading…', 'neutral');
        setServerAdminMessage(refs.statusNote, state.entries.length
            ? 'Refreshing recent console output.'
            : 'Loading recent console output.', 'neutral');
        return;
    }

    if (state.lastError) {
        const retainedOutput = state.entries.length > 0 || state.lastUpdatedAt > 0;
        setServerAdminPill(refs.statusPill, retainedOutput ? 'Refresh failed' : 'Unavailable', 'danger');
        setServerAdminMessage(refs.statusNote, retainedOutput
            ? `Could not refresh the logs. Showing the previous ${state.entries.length} entries.`
            : state.lastError, 'danger');
        return;
    }

    if (!state.lastUpdatedAt) {
        setServerAdminPill(refs.statusPill, 'Ready', 'neutral');
        setServerAdminMessage(refs.statusNote, 'Open this tab to load recent console output.', 'neutral');
        return;
    }

    if (!state.entries.length) {
        setServerAdminPill(refs.statusPill, 'Empty', 'neutral');
        setServerAdminMessage(refs.statusNote, 'No console output has been captured yet for this server process.', 'neutral');
        return;
    }

    const linesShown = state.entries.length;
    const totalBuffered = state.totalBuffered || linesShown;
    const noteParts = [
        totalBuffered === 1
            ? t`Showing ${linesShown} of ${totalBuffered} recent console line.`
            : t`Showing ${linesShown} of ${totalBuffered} recent console lines.`,
    ];

    if (state.captureStartedAt) {
        noteParts.push(`Capture started ${formatConsoleLogDateTime(state.captureStartedAt)}.`);
    }

    if (state.lastUpdatedAt) {
        noteParts.push(`Last updated ${formatConsoleLogTime(state.lastUpdatedAt)}.`);
    }

    noteParts.push(state.paused
        ? 'Live polling is paused.'
        : `Refreshes every ${(NN_CONSOLE_LOG_REFRESH_MS / 1000).toFixed(1).replace(/\.0$/, '')} seconds while this tab is open.`);

    setServerAdminPill(refs.statusPill, state.paused ? 'Paused' : 'Live', state.paused ? 'warn' : 'good');
    setServerAdminMessage(refs.statusNote, noteParts, state.paused ? 'warn' : 'neutral', ' ');
}

function renderConsoleLogsOutput({ preserveScroll = true } = {}) {
    const state = getConsoleLogsState();
    const refs = getConsoleLogsRefs();
    const output = refs?.output;

    if (!(output instanceof HTMLElement)) {
        return;
    }

    const shouldStickToBottom = !preserveScroll || isScrolledNearBottom(output);
    const formatted = state.entries.length
        ? state.entries.map(formatConsoleLogEntry).join('\n')
        : 'No console output has been captured yet for this server process.';
    if (output.textContent !== formatted) {
        output.textContent = formatted;
    }
    output.classList.toggle('is-empty', state.entries.length === 0);
    output.setAttribute('aria-busy', String(state.busy));

    if (shouldStickToBottom) {
        output.scrollTop = output.scrollHeight;
    }

    renderConsoleLogsStatus();
}

function scheduleConsoleLogsRefresh(delay = NN_CONSOLE_LOG_REFRESH_MS) {
    const state = getConsoleLogsState();
    window.clearTimeout(state.refreshTimer);
    state.refreshTimer = 0;

    if (state.paused || !isConsoleLogsTabActive()) {
        return;
    }

    state.refreshTimer = window.setTimeout(() => {
        void refreshConsoleLogs();
    }, delay);
}

async function refreshConsoleLogs({ forceFull = false } = {}) {
    const state = getConsoleLogsState();
    const refs = getConsoleLogsRefs();

    if (!refs) {
        return;
    }

    window.clearTimeout(state.refreshTimer);
    state.refreshTimer = 0;

    if (state.busy || state.paused) {
        if (state.busy && !state.paused) {
            scheduleConsoleLogsRefresh();
        }
        return;
    }

    state.busy = true;
    state.lastError = '';
    updateConsoleLogsInteractivity();
    renderConsoleLogsOutput();

    const requestBody = {
        limit: NN_CONSOLE_LOG_LIMIT,
    };

    if (!forceFull && state.latestId > 0) {
        requestBody.afterId = state.latestId;
    }

    try {
        const data = await requestServerAdmin('/api/server-admin/logs', requestBody);
        if (state.paused) {
            return;
        }
        const nextEntries = Array.isArray(data?.entries)
            ? data.entries.map(entry => ({
                id: Number(entry?.id ?? 0) || 0,
                timestamp: Number(entry?.timestamp ?? 0) || 0,
                stream: String(entry?.stream ?? 'stdout'),
                message: String(entry?.message ?? ''),
            })).filter(entry => entry.id > 0)
            : [];

        if (forceFull || !requestBody.afterId || data?.truncated) {
            state.entries = nextEntries.slice(-NN_CONSOLE_LOG_LIMIT);
        } else if (nextEntries.length > 0) {
            const mergedEntries = new Map(state.entries.map(entry => [entry.id, entry]));

            for (const entry of nextEntries) {
                mergedEntries.set(entry.id, entry);
            }

            state.entries = Array.from(mergedEntries.values())
                .sort((left, right) => left.id - right.id)
                .slice(-NN_CONSOLE_LOG_LIMIT);
        }

        state.latestId = Number(data?.latestId ?? state.latestId) || state.latestId;
        state.captureStartedAt = Number(data?.captureStartedAt ?? state.captureStartedAt) || state.captureStartedAt;
        state.totalBuffered = Number(data?.totalBuffered ?? state.totalBuffered) || state.totalBuffered;
        state.lastUpdatedAt = Date.now();
    } catch (error) {
        console.error('Failed to refresh console logs panel.', error);
        state.lastError = error.message || 'Could not read the logs. Try reloading the page.';
    } finally {
        state.busy = false;
        updateConsoleLogsInteractivity();
        renderConsoleLogsOutput();
        scheduleConsoleLogsRefresh();
    }
}

function toggleConsoleLogsPolling() {
    const state = getConsoleLogsState();
    state.paused = !state.paused;

    if (state.paused) {
        window.clearTimeout(state.refreshTimer);
        state.refreshTimer = 0;
    }

    updateConsoleLogsInteractivity();
    renderConsoleLogsStatus();

    if (!state.paused) {
        void refreshConsoleLogs({ forceFull: state.latestId === 0 });
    }
}

function getImporterState() {
    return nnState.importer;
}

function getImporterRefs() {
    return getImporterState().refs;
}

async function requestServerAdmin(endpoint, body = {}, { signal } = {}) {
    const headers = await waitForAuthorizedRequestHeaders();
    const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
    });

    const text = await response.text();
    let data = null;

    try {
        data = text ? JSON.parse(text) : {};
    } catch {
        data = { message: text };
    }

    if (!response.ok) {
        const message = response.status === 403
            ? 'Server tools are only available after an admin session is ready.'
            : data?.error || data?.message || text || `Request failed with status ${response.status}.`;
        const error = new Error(message);
        error.status = response.status;
        error.data = data;
        throw error;
    }

    return data;
}

const NN_UPDATE_TOAST_STORAGE_KEY = 'neconyan:update-toast-commit';
const NN_UPDATE_TOAST_INTERVAL_MS = 30 * 60 * 1000;
const NN_UPDATE_TOAST_DURATION_MS = 8000;
let nnUpdateToastTimer = null;
let nnUpdateToastDismissTimer = null;
let nnUpdateToastChecking = false;
let nnUpdateToastLastCheckAt = 0;
let nnUpdateToastSkippedWhileHidden = false;

function readNotifiedUpdateCommit() {
    try {
        return localStorage.getItem(NN_UPDATE_TOAST_STORAGE_KEY) || '';
    } catch {
        return '';
    }
}

function rememberNotifiedUpdateCommit(commit) {
    try {
        localStorage.setItem(NN_UPDATE_TOAST_STORAGE_KEY, commit);
    } catch {
        /* storage unavailable; the toast may show again next check */
    }
}

function dismissUpdateToast() {
    clearTimeout(nnUpdateToastDismissTimer);
    nnUpdateToastDismissTimer = null;
    document.getElementById('nn-update-toast')?.remove();
}

function scheduleUpdateToastDismissal(toast) {
    clearTimeout(nnUpdateToastDismissTimer);
    nnUpdateToastDismissTimer = setTimeout(() => {
        if (toast.matches(':hover') || toast.contains(document.activeElement)) {
            scheduleUpdateToastDismissal(toast);
            return;
        }
        dismissUpdateToast();
    }, NN_UPDATE_TOAST_DURATION_MS);
}

let nnUpdateToastStyles = null;

function loadUpdateToastStyles() {
    nnUpdateToastStyles ??= new Promise(resolve => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = styleUrl('css/neconyan-update-toast.css');
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
        document.head.append(link);
    });
    return nnUpdateToastStyles;
}

async function showUpdateToast(repository) {
    const commit = String(repository.remoteCommit || '');
    dismissUpdateToast();
    await loadUpdateToastStyles();
    if (document.hidden) {
        nnUpdateToastSkippedWhileHidden = true;
        return;
    }

    const behind = Number(repository.behind) || 0;
    const toast = document.createElement('div');
    toast.id = 'nn-update-toast';
    toast.className = 'nn-update-toast';
    toast.setAttribute('role', 'status');
    toast.innerHTML = `
        <button type="button" class="nn-update-toast-open">
            <i class="fa-solid fa-arrow-up-from-bracket" aria-hidden="true"></i>
            <span class="nn-update-toast-text">
                <strong>Update available</strong>
                <span></span>
            </span>
        </button>
        <button type="button" class="nn-update-toast-close" aria-label="Dismiss" title="Dismiss">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>`;
    let updateMessage = formatInterfaceCount('new_changes', behind, { translate, getCurrentLocale });
    if (repository.kind === 'apk') updateMessage = t`APK v${repository.latestVersion} is ready. Open Server to update.`;
    if (repository.kind === 'ipa') updateMessage = t`IPA v${repository.latestVersion} is ready. Open Server to get it.`;
    toast.querySelector('.nn-update-toast-text > span').textContent = updateMessage;
    toast.querySelector('.nn-update-toast-open').addEventListener('click', () => {
        dismissUpdateToast();
        openShell('right', 'server');
    });
    toast.querySelector('.nn-update-toast-close').addEventListener('click', dismissUpdateToast);
    document.body.append(toast);
    rememberNotifiedUpdateCommit(commit);
    scheduleUpdateToastDismissal(toast);
}

/**
 * The short notice after Neconyan reloaded the page by itself for an update. It has no action, so its body is
 * plain text and only Dismiss is a button. An 'Update available' notice that is already up (or arrives later) wins.
 */
async function showReloadNotice() {
    await loadUpdateToastStyles();
    if (document.getElementById('nn-update-toast')) return;
    const toast = document.createElement('div');
    toast.id = 'nn-update-toast';
    toast.className = 'nn-update-toast';
    toast.setAttribute('role', 'status');
    toast.innerHTML = `
        <div class="nn-update-toast-open">
            <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
            <span class="nn-update-toast-text">
                <strong>Neconyan updated</strong>
                <span>The page reloaded to load the new version.</span>
            </span>
        </div>
        <button type="button" class="nn-update-toast-close" aria-label="Dismiss" title="Dismiss">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>`;
    toast.querySelector('.nn-update-toast-close').addEventListener('click', dismissUpdateToast);
    document.body.append(toast);
    scheduleUpdateToastDismissal(toast);
}

/** Once per automatic update reload. A page that is still hidden waits until it is seen. */
function announceReloadAfterUpdate() {
    const diagnostics = globalThis.NeconyanCrashDiagnostics;
    if (typeof diagnostics?.claimReloadNotice !== 'function') return;
    if (document.hidden) {
        const announceWhenSeen = () => {
            if (document.hidden) return;
            document.removeEventListener('visibilitychange', announceWhenSeen);
            announceReloadAfterUpdate();
        };
        document.addEventListener('visibilitychange', announceWhenSeen);
        return;
    }
    if (diagnostics.claimReloadNotice()) void showReloadNotice();
}

async function checkForNeconyanUpdate() {
    if (document.hidden) {
        nnUpdateToastSkippedWhileHidden = true;
        return;
    }
    if (nnUpdateToastChecking) return;
    nnUpdateToastChecking = true;
    nnUpdateToastLastCheckAt = Date.now();
    nnUpdateToastSkippedWhileHidden = false;
    try {
        const status = await requestServerAdmin('/api/server-admin/status');
        if (document.hidden) {
            nnUpdateToastSkippedWhileHidden = true;
            return;
        }
        const androidRelease = status?.androidRelease;
        if (androidRelease?.supported) {
            if (!androidRelease.checked || !androidRelease.assetAvailable || !androidRelease.canUpdate || !androidRelease.latestVersion) return;
            const notificationKey = `apk:${androidRelease.architecture}:${androidRelease.latestVersion}`;
            if (notificationKey === readNotifiedUpdateCommit()) return;
            await showUpdateToast({ ...androidRelease, kind: 'apk', remoteCommit: notificationKey });
            return;
        }
        const iosRelease = status?.iosRelease;
        if (iosRelease?.supported) {
            if (!iosRelease.checked || !iosRelease.assetAvailable || !iosRelease.canUpdate || !iosRelease.latestVersion) return;
            const notificationKey = `ipa:${iosRelease.latestVersion}`;
            if (notificationKey === readNotifiedUpdateCommit()) return;
            await showUpdateToast({ ...iosRelease, kind: 'ipa', remoteCommit: notificationKey });
            return;
        }
        const repository = status?.repository;
        if (!repository?.isRepo || !repository.remoteCommit || !(Number(repository.behind) > 0)) return;
        if (repository.remoteCommit === readNotifiedUpdateCommit()) return;
        await showUpdateToast(repository);
    } catch (error) {
        if (error?.status === 401 || error?.status === 403) {
            clearInterval(nnUpdateToastTimer);
            nnUpdateToastTimer = null;
            document.removeEventListener('visibilitychange', handleNeconyanUpdateVisibilityChange);
        }
    } finally {
        nnUpdateToastChecking = false;
    }
}

function handleNeconyanUpdateVisibilityChange() {
    if (document.hidden) return;
    const wasSkippedWhileHidden = nnUpdateToastSkippedWhileHidden;
    const checkIsDue = Date.now() - nnUpdateToastLastCheckAt >= NN_UPDATE_TOAST_INTERVAL_MS;
    if (!wasSkippedWhileHidden && !checkIsDue) return;
    nnUpdateToastSkippedWhileHidden = false;
    void checkForNeconyanUpdate();
}

function startNeconyanUpdateToast() {
    if (nnUpdateToastTimer) return;
    document.addEventListener('visibilitychange', handleNeconyanUpdateVisibilityChange);
    nnUpdateToastTimer = setInterval(() => void checkForNeconyanUpdate(), NN_UPDATE_TOAST_INTERVAL_MS);
    void checkForNeconyanUpdate();
}

function setServerAdminPill(element, label, tone = 'neutral') {
    if (!(element instanceof HTMLElement)) {
        return;
    }

    element.textContent = label;
    element.dataset.tone = tone;
}

/** A setting refused on a phone comes with its reason: two sentences, each with its own translation. */
function shownServerMessage(message) {
    const text = String(message ?? '').trim();
    const [, refused, reason] = text.match(/^(Cannot use .+? in the (?:Android|iPhone) app\.) (.+)$/s) ?? [];
    return refused ? `${localizeMessage(refused)} ${localizeMessage(reason)}` : text;
}

/** Several sentences come as a list: each gets a text node of its own, so that each can be matched against its key. */
function setServerAdminMessage(element, message, tone = 'neutral', separator = '\n') {
    if (!(element instanceof HTMLElement)) {
        return;
    }

    const texts = [message].flat().map(shownServerMessage).filter(Boolean);
    element.replaceChildren(...texts.flatMap((text, index) => index ? [separator, text] : [text]));
    element.dataset.tone = tone;
    element.hidden = !texts.length;
}

function setServerAdminButtonLabel(button, isBusy, busyLabel) {
    if (!(button instanceof HTMLButtonElement)) {
        return;
    }

    if (!button.dataset.idleLabel) {
        button.dataset.idleLabel = button.textContent || '';
    }

    button.textContent = isBusy ? busyLabel : button.dataset.idleLabel;
}

function setServerAdminIdleButtonLabel(button, label, state = getServerAdminState()) {
    if (!(button instanceof HTMLButtonElement)) return;
    const updateInProgress = (state.busy || state.restarting) && button.textContent === 'Updating…';
    if (!updateInProgress) button.textContent = label;
    button.dataset.idleLabel = label;
}

function describeAutoStashState(result) {
    if (!result?.stashed) {
        return '';
    }

    if (result?.stashPopWarning) {
        return result.stashPopWarning;
    }

    return 'Local tracked and untracked changes were auto-stashed and restored.';
}

function getThumbnailSettingsFromRefs(refs = getServerAdminRefs()) {
    const parseSize = (input, fallback) => {
        const value = Number.parseInt(input?.value, 10);
        return Number.isFinite(value) ? Math.min(4096, Math.max(1, value)) : fallback;
    };

    return {
        settings: {
            enabled: Boolean(refs?.thumbnailEnabled?.checked),
            format: refs?.thumbnailFormat?.value === 'jpg' ? 'jpg' : 'png',
            quality: parseSize(refs?.thumbnailQuality, 100),
            dimensions: {
                bg: [
                    parseSize(refs?.thumbnailBgWidth, 240),
                    parseSize(refs?.thumbnailBgHeight, 135),
                ],
                avatar: [
                    parseSize(refs?.thumbnailAvatarWidth, 864),
                    parseSize(refs?.thumbnailAvatarHeight, 1280),
                ],
                persona: [
                    parseSize(refs?.thumbnailPersonaWidth, 864),
                    parseSize(refs?.thumbnailPersonaHeight, 1280),
                ],
            },
        },
        mobileSettings: {
            enabled: Boolean(refs?.thumbnailMobileEnabled?.checked),
            format: refs?.thumbnailMobileFormat?.value === 'jpg' ? 'jpg' : 'png',
            quality: parseSize(refs?.thumbnailMobileQuality, 82),
            dimensions: {
                bg: [
                    parseSize(refs?.thumbnailMobileBgWidth, 240),
                    parseSize(refs?.thumbnailMobileBgHeight, 135),
                ],
                avatar: [
                    parseSize(refs?.thumbnailMobileAvatarWidth, 320),
                    parseSize(refs?.thumbnailMobileAvatarHeight, 480),
                ],
                persona: [
                    parseSize(refs?.thumbnailMobilePersonaWidth, 320),
                    parseSize(refs?.thumbnailMobilePersonaHeight, 480),
                ],
            },
        },
    };
}

function setThumbnailInputValues({ settings = {}, mobileSettings = {} } = {}, refs = getServerAdminRefs()) {
    if (!refs) {
        return;
    }

    refs.thumbnailEnabled.checked = Boolean(settings.enabled);
    refs.thumbnailFormat.value = settings.format === 'jpg' ? 'jpg' : 'png';
    refs.thumbnailQuality.value = String(settings.quality ?? 100);
    refs.thumbnailBgWidth.value = String(settings.dimensions?.bg?.[0] ?? 240);
    refs.thumbnailBgHeight.value = String(settings.dimensions?.bg?.[1] ?? 135);
    refs.thumbnailAvatarWidth.value = String(settings.dimensions?.avatar?.[0] ?? 864);
    refs.thumbnailAvatarHeight.value = String(settings.dimensions?.avatar?.[1] ?? 1280);
    refs.thumbnailPersonaWidth.value = String(settings.dimensions?.persona?.[0] ?? 864);
    refs.thumbnailPersonaHeight.value = String(settings.dimensions?.persona?.[1] ?? 1280);

    refs.thumbnailMobileEnabled.checked = Boolean(mobileSettings.enabled);
    refs.thumbnailMobileFormat.value = mobileSettings.format === 'jpg' ? 'jpg' : 'png';
    refs.thumbnailMobileQuality.value = String(mobileSettings.quality ?? 82);
    refs.thumbnailMobileBgWidth.value = String(mobileSettings.dimensions?.bg?.[0] ?? 240);
    refs.thumbnailMobileBgHeight.value = String(mobileSettings.dimensions?.bg?.[1] ?? 135);
    refs.thumbnailMobileAvatarWidth.value = String(mobileSettings.dimensions?.avatar?.[0] ?? 320);
    refs.thumbnailMobileAvatarHeight.value = String(mobileSettings.dimensions?.avatar?.[1] ?? 480);
    refs.thumbnailMobilePersonaWidth.value = String(mobileSettings.dimensions?.persona?.[0] ?? 320);
    refs.thumbnailMobilePersonaHeight.value = String(mobileSettings.dimensions?.persona?.[1] ?? 480);
}

function setThumbnailInputsDisabled(disabled, refs = getServerAdminRefs()) {
    const controls = [
        refs?.thumbnailEnabled,
        refs?.thumbnailFormat,
        refs?.thumbnailQuality,
        refs?.thumbnailBgWidth,
        refs?.thumbnailBgHeight,
        refs?.thumbnailAvatarWidth,
        refs?.thumbnailAvatarHeight,
        refs?.thumbnailPersonaWidth,
        refs?.thumbnailPersonaHeight,
        refs?.thumbnailUseRecommendedButton,
        refs?.thumbnailUseRecommendedMobileButton,
        refs?.thumbnailSaveButton,
        refs?.thumbnailSaveClearButton,
        refs?.thumbnailClearButton,
        refs?.thumbnailMobileEnabled,
        refs?.thumbnailMobileFormat,
        refs?.thumbnailMobileQuality,
        refs?.thumbnailMobileBgWidth,
        refs?.thumbnailMobileBgHeight,
        refs?.thumbnailMobileAvatarWidth,
        refs?.thumbnailMobileAvatarHeight,
        refs?.thumbnailMobilePersonaWidth,
        refs?.thumbnailMobilePersonaHeight,
    ];

    for (const control of controls) {
        if (control instanceof HTMLElement) {
            control.disabled = disabled;
        }
    }
}

function appendServerAdminStat(target, label, value) {
    if (!(target instanceof HTMLElement)) {
        return;
    }

    const item = createElement('div', { className: 'sb-server-stat' });
    const title = createElement('small', { className: 'sb-server-stat-label', text: label });
    const content = createElement('strong', { className: 'sb-server-stat-value', text: value || 'Not available' });
    item.append(title, content);
    target.appendChild(item);
}

function renderServerAdminFolders(target, data) {
    if (!(target instanceof HTMLElement)) {
        return;
    }

    const folders = [
        { label: 'Neconyan folder', copyLabel: 'Copy Neconyan folder path', path: data?.installPath },
        { label: 'Your data folder', copyLabel: 'Copy your data folder path', path: data?.dataPath },
    ].filter(folder => typeof folder.path === 'string' && folder.path);

    target.replaceChildren();
    target.hidden = folders.length === 0;

    for (const folder of folders) {
        const item = createElement('div', { className: 'sb-server-stat sb-server-folder' });
        const copy = createElement('div', { className: 'sb-server-folder-copy' });
        const title = createElement('small', { className: 'sb-server-stat-label', text: folder.label });
        const value = createElement('code', { className: 'sb-server-stat-value sb-server-folder-path', text: folder.path });
        const copyButton = createElement('button', {
            className: 'menu_button menu_button_icon sb-server-folder-copy-button',
            html: '<i class="fa-solid fa-copy" aria-hidden="true"></i>',
            attrs: {
                type: 'button',
                title: folder.copyLabel,
                'aria-label': folder.copyLabel,
            },
        });
        copyButton.addEventListener('click', async () => {
            try {
                await copyText(folder.path);
                toastr.success('Path copied.', folder.label);
            } catch (error) {
                toastr.error(error?.message || 'Unable to copy the path.', folder.label);
            }
        });
        copy.append(title, value);
        item.append(copy, copyButton);
        target.appendChild(item);
    }
}

function updateServerConfigDirtyState() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs?.configEditor || !refs.configState) {
        return false;
    }

    const isDirty = refs.configEditor.value !== state.originalConfig;
    refs.configState.textContent = isDirty ? 'Unsaved changes' : 'Saved';
    refs.configState.dataset.state = isDirty ? 'dirty' : 'saved';
    return isDirty;
}

function updateServerAdminInteractivity() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs) {
        return;
    }

    const locked = state.busy || state.restarting;
    const thumbnailLocked = locked || !state.thumbnailSettingsLoaded;
    const memoryLocked = locked || !state.memorySettingsLoaded;
    const canUpdate = refs.updateButton?.dataset.sbCanUpdate === 'true';
    const hasConfigContent = Boolean(refs.configEditor?.value.trim());

    setButtonDisabled(refs.refreshButton, locked);
    setButtonDisabled(refs.reloadConfigButton, locked);
    setButtonDisabled(refs.updateButton, locked || !canUpdate);
    setButtonDisabled(refs.restartButton, locked);
    setButtonDisabled(refs.saveConfigButton, locked || !hasConfigContent);
    setButtonDisabled(refs.saveConfigRestartButton, locked || !hasConfigContent);
    if (refs.memorySelect instanceof HTMLSelectElement) {
        refs.memorySelect.disabled = memoryLocked;
    }
    setButtonDisabled(refs.memorySaveButton, memoryLocked);
    setButtonDisabled(refs.memorySaveRestartButton, memoryLocked);
    setThumbnailInputsDisabled(thumbnailLocked);
    if (refs.autoStashCheckbox) {
        const data = state.lastStatusData;
        refs.autoStashCheckbox.disabled = locked || Boolean(data?.androidRelease?.supported || data?.iosRelease?.supported)
            || !data?.repository?.supported || !data?.repository?.isRepo;
    }

    if (refs.configEditor instanceof HTMLTextAreaElement) {
        refs.configEditor.disabled = locked;
    }
}

function renderServerAdminStatus(data) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs) {
        return;
    }

    const repository = data?.repository ?? {};
    const release = data?.release ?? null;
    const androidRelease = data?.androidRelease ?? null;
    const iosRelease = data?.iosRelease ?? null;
    const version = data?.version ?? {};
    const isAndroidInstall = Boolean(androidRelease?.supported);
    const isIosInstall = !isAndroidInstall && Boolean(iosRelease?.supported);
    const appRelease = isAndroidInstall ? androidRelease : isIosInstall ? iosRelease : null;
    const appPackage = isAndroidInstall ? 'APK' : 'IPA';
    const isGitInstall = !appRelease && Boolean(repository?.supported && repository?.isRepo);
    const canRestart = data?.canRestart !== false;
    for (const button of [refs.restartButton, refs.saveConfigRestartButton, document.getElementById('sb-chat-completion-config-save-restart')]) {
        if (!(button instanceof HTMLElement)) continue;
        // The iPhone app runs its server inside the app, so it cannot restart it on its own.
        button.hidden = !canRestart;
        button.style.display = canRestart ? '' : 'none';
    }
    setElementVisible(refs.memorySaveRestartButton, canRestart && state.memoryState?.supervised !== false);
    const statusGrid = refs.statusGrid;
    const sourceDetailsGrid = refs.sourceDetailsGrid ?? statusGrid;
    statusGrid.replaceChildren();
    if (sourceDetailsGrid !== statusGrid) {
        sourceDetailsGrid.replaceChildren();
    }

    appendServerAdminStat(statusGrid, 'Runtime', data?.runtime || 'Unknown');
    appendServerAdminStat(statusGrid, 'Version', version?.pkgVersion ? `v${version.pkgVersion}` : 'Unknown');

    const branchContainer = createElement('div', { className: 'sb-server-stat sb-advanced-only' });
    const branchLabel = createElement('small', {
        className: 'sb-server-stat-label',
        text: isGitInstall ? 'Git branch' : 'Release source',
    });
    const branchValue = createElement('div', { className: 'sb-server-stat-value' });
    const branchSelect = createElement('select', {
        id: 'sb-branch-select',
        className: 'text_pole',
        attrs: { style: 'width: 100%; max-width: 200px;', 'aria-label': isGitInstall ? 'Git branch' : 'Release source' },
    });
    branchSelect.disabled = !isGitInstall;
    const currentBranch = isGitInstall ? (repository?.displayBranch || repository?.branch || version?.gitBranch || '') : appRelease ? `GitHub ${appPackage}` : 'Release ZIP';
    const currentOptionAttributes = { value: currentBranch, selected: 'selected' };
    if (!currentBranch || !isGitInstall) {
        currentOptionAttributes.disabled = 'disabled';
    }
    const currentOption = createElement('option', { attrs: currentOptionAttributes });
    currentOption.textContent = currentBranch || 'Unknown';
    branchSelect.appendChild(currentOption);
    branchValue.appendChild(branchSelect);
    branchContainer.append(branchLabel, branchValue);
    statusGrid.appendChild(branchContainer);

    if (isGitInstall) {
        loadServerAdminBranches(branchSelect, currentBranch);
    }

    if (isAndroidInstall) {
        appendServerAdminStat(statusGrid, 'Latest APK', androidRelease?.latestVersion ? `v${androidRelease.latestVersion}` : 'Unknown');
        appendServerAdminStat(sourceDetailsGrid, 'APK architecture', androidRelease?.architecture || 'Unknown');
    } else if (isIosInstall) {
        appendServerAdminStat(statusGrid, 'Latest IPA', iosRelease?.latestVersion ? `v${iosRelease.latestVersion}` : 'Unknown');
    } else {
        appendServerAdminStat(statusGrid, 'Commit', repository?.currentCommit || version?.gitRevision || 'Unknown');
        appendServerAdminStat(sourceDetailsGrid, 'Tracking', repository?.trackingBranch || 'Not set');
        appendServerAdminStat(sourceDetailsGrid, 'Ahead', String(repository?.ahead ?? 0));
        appendServerAdminStat(sourceDetailsGrid, 'Behind', String(repository?.behind ?? 0));
    }
    if (release) {
        appendServerAdminStat(sourceDetailsGrid, 'Latest ZIP', release?.latestVersion ? `v${release.latestVersion}` : 'Unknown');
    }
    appendServerAdminStat(sourceDetailsGrid, 'Config', data?.configPath || 'Unknown');
    renderServerAdminFolders(refs.folderList, data);

    state.lastStatusData = {
        runtime: data?.runtime || '',
        configPath: data?.configPath || '',
        installPath: data?.installPath || '',
        dataPath: data?.dataPath || '',
        version,
        repository,
        release,
        androidRelease,
        iosRelease,
        canRestart,
    };

    let pillLabel = 'Unavailable';
    let pillTone = 'neutral';

    if (appRelease) {
        pillLabel = appRelease.canUpdate ? t`${appPackage} update available` : !appRelease.checked ? 'Check failed'
            : !appRelease.assetAvailable ? formatLocaleSlots(translate('${0} unavailable', 'scoped.server.package_unavailable'), appPackage) : 'Up to date';
        pillTone = appRelease.checked && appRelease.assetAvailable && !appRelease.canUpdate ? 'good' : 'warn';
    } else if (isGitInstall) {
        if (!repository?.trackingBranch) {
            pillLabel = 'Local project';
            pillTone = 'neutral';
        } else if (repository?.ahead > 0 && repository?.behind > 0) {
            pillLabel = 'Update Blocked';
            pillTone = 'danger';
        } else if (repository?.hasLocalChanges && !repository?.autoStash) {
            pillLabel = 'Update Blocked';
            pillTone = 'danger';
        } else if (repository?.hasLocalChanges && repository?.autoStash) {
            pillLabel = (repository?.behind ?? 0) > 0 ? 'Update Ready (Auto-stash)' : 'Auto-stash Enabled';
            pillTone = 'warn';
        } else if ((repository?.behind ?? 0) > 0) {
            pillLabel = 'Update Ready';
            pillTone = 'warn';
        } else if ((repository?.ahead ?? 0) > 0) {
            pillLabel = 'Patched Local';
            pillTone = 'neutral';
        } else {
            pillLabel = 'Up To Date';
            pillTone = 'good';
        }
    } else if (release?.canUpdate) {
        pillLabel = release?.latestVersion ? `Update Available (v${release.latestVersion})` : 'Update Available';
        pillTone = 'warn';
    } else if (release?.checked && release?.assetAvailable && release?.latestVersion === release?.currentVersion) {
        pillLabel = 'Up To Date';
        pillTone = 'good';
    } else if (release?.checked && release?.assetAvailable) {
        pillLabel = 'ZIP Install';
        pillTone = 'neutral';
    } else if (release?.checked && !release?.assetAvailable) {
        pillLabel = 'ZIP Unavailable';
        pillTone = 'warn';
    } else if (release?.supported && !release?.checked) {
        pillLabel = 'Check Failed';
        pillTone = 'warn';
    }

    setServerAdminPill(refs.statusPill, pillLabel, pillTone);
    const hasAndroidInstaller = typeof readNativeHostGlobal('NeconyanAndroid')?.installUpdate === 'function';
    const updateMode = isAndroidInstall ? (androidRelease.canUpdate && hasAndroidInstaller ? 'apk' : '')
        : isIosInstall ? (iosRelease.canUpdate && iosRelease.releaseUrl ? 'ipa' : '')
            : repository?.canUpdate ? 'git' : release?.canUpdate ? 'zip' : '';
    refs.updateButton.dataset.sbCanUpdate = String(Boolean(updateMode));
    refs.updateButton.dataset.sbUpdateMode = updateMode;
    setServerAdminIdleButtonLabel(refs.updateButton, isAndroidInstall ? 'Update APK' : isIosInstall ? 'Get the IPA' : 'Update & Restart', state);
    if (refs.updateDescription) refs.updateDescription.textContent = isAndroidInstall
        ? 'Download the official GitHub APK, then approve installation in Android. Your saved data stays on this device.'
        : isIosInstall
            ? 'Open the GitHub release page in Safari, then install the new IPA with the sideloading tool you used before.'
            : 'Check upstream status, update the app, and relaunch automatically when it is safe to do so.';
    if (refs.autoStashLabel) {
        refs.autoStashLabel.hidden = Boolean(appRelease);
        refs.autoStashLabel.style.display = appRelease ? 'none' : '';
    }
    if (isAndroidInstall) {
        setServerAdminMessage(refs.updateNote, 'Android checks the APK before installing it. You may need to allow app installation in Android settings.');
    } else if (isIosInstall) {
        setServerAdminMessage(refs.updateNote, 'Install the IPA over this copy with the same tool and Apple ID, or the iPhone treats it as a different app.');
    }

    const noteParts = [String((appRelease ? appRelease.message : isGitInstall ? repository?.message : release?.message || repository?.message) ?? '').trim()].filter(Boolean);
    if (isAndroidInstall && androidRelease.canUpdate && !hasAndroidInstaller) {
        noteParts.push('Open the Neconyan Android app to install this APK update.');
    }

    if (isGitInstall && repository?.hasLocalChanges && !repository?.autoStash) {
        noteParts.push('Update blocked while this checkout has local changes.');
    }

    if (refs.changedFiles) {
        refs.changedFiles.hidden = !isGitInstall || !(repository?.changedFilesCount > 0);
        refs.changedFiles.replaceChildren();
        if (!refs.changedFiles.hidden) {
            refs.changedFiles.append(createElement('strong', { text: `Changed files: ${repository.changedFilesCount}` }));
            for (const file of repository.changedFiles ?? []) {
                // Filenames are text, never HTML or translation keys.
                refs.changedFiles.append(createElement('div', { text: file.path, attrs: { translate: 'no' } }));
            }
        }
    }

    setServerAdminMessage(refs.statusNote, noteParts, pillTone);

    if (refs.autoStashCheckbox) {
        refs.autoStashCheckbox.checked = Boolean(repository?.autoStash);
        refs.autoStashCheckbox.disabled = !isGitInstall;
    }
    updateServerAdminInteractivity();
}

function renderServerAdminConfig(data, { overwrite = true } = {}) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs) {
        return;
    }

    refs.configPath.textContent = data?.path || 'config.yaml';
    state.configLoaded = true;

    if (overwrite && refs.configEditor instanceof HTMLTextAreaElement) {
        refs.configEditor.value = String(data?.content ?? '');
        state.originalConfig = refs.configEditor.value;
        state.lastModifiedMs = Number(data?.lastModifiedMs ?? 0) || 0;
        updateServerConfigDirtyState();
    }
}

function renderServerThumbnailSettings(data) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs) {
        return;
    }

    setThumbnailInputValues({ settings: data?.settings ?? {}, mobileSettings: data?.mobileSettings ?? {} });
    state.thumbnailLastModifiedMs = Number(data?.lastModifiedMs ?? 0) || state.thumbnailLastModifiedMs;
    state.thumbnailRecommended = data?.recommended ?? state.thumbnailRecommended;
    state.thumbnailRecommendedMobile = data?.recommendedMobile ?? state.thumbnailRecommendedMobile;
    state.thumbnailSettingsLoaded = true;
    setServerAdminMessage(refs.thumbnailNote, 'Thumbnail settings loaded. Saving applies to new thumbnails immediately.', 'neutral');
}

function setElementVisible(element, visible) {
    if (!(element instanceof HTMLElement)) {
        return;
    }

    element.hidden = !visible;
    element.style.display = visible ? '' : 'none';
}

function setMemoryStatValue(element, formattedText) {
    if (!(element instanceof HTMLElement)) {
        return;
    }

    const text = String(formattedText ?? 'Unknown');
    element.textContent = text;
    if (text !== 'Unknown') {
        element.setAttribute('translate', 'no');
    } else {
        element.removeAttribute('translate');
    }
}

function renderServerMemoryNote(lines, tone = 'neutral') {
    const refs = getServerAdminRefs();

    if (!(refs?.memoryNote instanceof HTMLElement)) {
        return;
    }

    const entries = (Array.isArray(lines) ? lines : [lines])
        .map(line => String(line ?? '').trim())
        .filter(Boolean);

    refs.memoryNote.replaceChildren();
    refs.memoryNote.dataset.tone = tone;
    refs.memoryNote.hidden = entries.length === 0;
    for (const line of entries) {
        refs.memoryNote.appendChild(createElement('div', { text: line }));
    }
}

function formatMemoryMb(mb, { preferGb = false } = {}) {
    if (typeof mb !== 'number' || !Number.isFinite(mb) || mb <= 0) {
        return 'Unknown';
    }

    if (preferGb && mb >= 1024) {
        return `${Number((mb / 1024).toFixed(1))} GB`;
    }

    return `${mb} MB`;
}

function getServerMemoryWarnings(memoryState = getServerAdminState().memoryState, selectedValue = getServerAdminRefs()?.memorySelect?.value ?? '') {
    const warnings = [];

    if (memoryState?.externalOverride) {
        warnings.push('An external NODE_OPTIONS or --max-old-space-size flag is active and overrides this setting.');
    }

    if (memoryState?.supervised === false) {
        warnings.push(uiText('This server\'s supervisor can\'t apply this setting yet. Stop Neconyan completely and start it again. If you start it with NECONYAN_SUPERVISED=1, set NODE_OPTIONS instead.'));
    }

    const selectedMb = selectedValue === '' ? null : Number(selectedValue);
    const totalMemoryMb = Number(memoryState?.totalMemoryMb ?? 0);
    const heapLimitMb = Number(memoryState?.heapLimitMb ?? 0);

    if (selectedMb !== null && Number.isFinite(selectedMb) && totalMemoryMb > 0 && selectedMb > totalMemoryMb * 0.5) {
        warnings.push('This cap is over half of device RAM. The OS or Android may close Neconyan if memory runs low.');
    }

    if (selectedMb !== null && Number.isFinite(selectedMb) && heapLimitMb > 0 && selectedMb + 256 < heapLimitMb) {
        warnings.push('This cap is lower than the current heap limit and will reduce available JavaScript memory after restart.');
    }

    return warnings;
}

function updateServerMemoryWarningNote() {
    const warnings = getServerMemoryWarnings();
    if (warnings.length > 0) {
        renderServerMemoryNote(warnings, 'warn');
    } else {
        renderServerMemoryNote(['Auto uses Node.js defaults on desktop and scales automatically on Android.'], 'neutral');
    }
}

function renderServerMemorySettings(data, { preserveSelection = false } = {}) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs) {
        return;
    }

    if (!data || data.supported === false) {
        setElementVisible(refs.memoryCard, false);
        state.memorySettingsLoaded = false;
        state.memoryState = null;
        return;
    }

    const previousSelection = preserveSelection && refs.memorySelect ? refs.memorySelect.value : null;
    setElementVisible(refs.memoryCard, true);
    state.memoryState = data;
    state.memoryLastModifiedMs = Number(data.lastModifiedMs ?? 0) || state.memoryLastModifiedMs;
    state.memorySettingsLoaded = true;

    setMemoryStatValue(refs.memoryHeapLimit, formatMemoryMb(data.heapLimitMb));
    setMemoryStatValue(refs.memoryDeviceRam, formatMemoryMb(data.totalMemoryMb, { preferGb: true }));

    const presets = Array.isArray(data.presetsMb) ? data.presetsMb : [];
    const options = [createElement('option', { text: 'Auto', attrs: { value: '' } })];
    for (const mb of presets) {
        options.push(createElement('option', { text: `${mb} MB`, attrs: { value: String(mb) } }));
    }

    if (typeof data.configuredMb === 'number' && !presets.includes(data.configuredMb)) {
        options.push(createElement('option', { text: t`${data.configuredMb} MB (custom)`, attrs: { value: String(data.configuredMb) } }));
    }

    refs.memorySelect.replaceChildren(...options);

    const desiredValue = data.configuredMb === null || data.configuredMb === undefined ? '' : String(data.configuredMb);
    if (preserveSelection && previousSelection !== null && [...refs.memorySelect.options].some(option => option.value === previousSelection)) {
        refs.memorySelect.value = previousSelection;
    } else {
        refs.memorySelect.value = desiredValue;
    }

    const canSaveAndRestart = data.canRestart !== false && data.supervised !== false && state.lastStatusData?.canRestart !== false;
    setElementVisible(refs.memorySaveRestartButton, canSaveAndRestart);
    updateServerMemoryWarningNote();
}

async function waitForServerReturn(expectedRevision = '', { clearCacheBeforeReload = false, expectedVersion = '', previousServerBootId = '' } = {}) {
    let sawOffline = false;

    async function reloadAfterOptionalCacheClear() {
        if (clearCacheBeforeReload && typeof window.NeconyanClearFrontendCache === 'function') {
            await window.NeconyanClearFrontendCache({ skipConfirmation: true, saveBeforeClear: false });
        }
        globalThis.NeconyanCrashDiagnostics?.noteReload?.({ reason: 'server-restarted' });
        location.reload();
    }
    const timeoutAt = Date.now() + 180000;

    while (Date.now() < timeoutAt) {
        try {
            const response = await fetch('/version', { cache: 'no-store' });

            if (!response.ok) {
                throw new Error('Server is not ready yet.');
            }

            const version = await response.json().catch(() => ({}));
            if (hasServerReturnedAfterRestart(version, { expectedRevision, expectedVersion, previousServerBootId, sawOffline })) {
                await reloadAfterOptionalCacheClear();
                return true;
            }
        } catch {
            sawOffline = true;
        }

        await wait(1500);
    }

    return false;
}

async function refreshServerAdminPanel({ includeConfig = false, forceConfig = false, forceUpdateCheck = false } = {}) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();
    const shouldLoadConfig = includeConfig || forceConfig || !state.configLoaded;
    const shouldLoadThumbnails = forceConfig || !state.thumbnailSettingsLoaded;
    const shouldLoadMemory = forceConfig || !state.memorySettingsLoaded;

    if (!refs || state.busy || state.restarting) {
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminMessage(refs.statusNote, 'Loading server status…');
    if (shouldLoadConfig) {
        refs.configState.textContent = state.configLoaded ? 'Refreshing…' : 'Loading…';
        refs.configState.dataset.state = 'loading';
    }

    const statusPromise = requestServerAdmin('/api/server-admin/status', { forceRefresh: forceUpdateCheck, autoStash: state.autoStashOverride });
    const configPromise = shouldLoadConfig ? requestServerAdmin('/api/server-admin/config/get') : null;
    const thumbnailPromise = shouldLoadThumbnails
        ? requestServerAdmin('/api/server-admin/config/thumbnail-settings/get')
        : null;
    const memoryPromise = shouldLoadMemory
        ? requestServerAdmin('/api/server-admin/config/memory/get')
        : null;

    // Handle parallel failures before awaiting each result for its own panel.
    await Promise.allSettled([statusPromise, configPromise, thumbnailPromise, memoryPromise]);

    if (configPromise) {
        try {
            const configData = await configPromise;
            const configIsDirty = refs.configEditor.value !== state.originalConfig;

            if (forceConfig || !configIsDirty) {
                renderServerAdminConfig(configData, { overwrite: true });
            } else {
                renderServerAdminConfig(configData, { overwrite: false });
                state.lastModifiedMs = Number(configData?.lastModifiedMs ?? 0) || state.lastModifiedMs;
                refs.configPath.textContent = configData?.path || refs.configPath.textContent;
                setServerAdminMessage(refs.configNote, 'The file was refreshed on disk, but your unsaved draft was kept locally.', 'warn');
            }
        } catch (error) {
            state.configLoaded = false;
            const tone = error?.status === 403 ? 'warn' : 'danger';
            refs.configState.textContent = error?.status === 403 ? 'Admin Only' : 'Unavailable';
            refs.configState.dataset.state = tone;
            setServerAdminMessage(refs.configNote, error.message || 'Failed to load config.yaml.', tone);
            if (error?.status !== 403) {
                console.error('Failed to load config.yaml.', error);
            }
        }
    }

    if (thumbnailPromise) {
        try {
            renderServerThumbnailSettings(await thumbnailPromise);
        } catch (error) {
            state.thumbnailSettingsLoaded = false;
            const tone = error?.status === 403 ? 'warn' : 'danger';
            setServerAdminMessage(refs.thumbnailNote, error.message || 'Failed to load thumbnail settings.', tone);
            if (error?.status !== 403) {
                console.error('Failed to load thumbnail settings.', error);
            }
        }
    }

    if (memoryPromise) {
        try {
            renderServerMemorySettings(await memoryPromise);
        } catch (error) {
            state.memorySettingsLoaded = false;
            state.memoryState = null;
            setElementVisible(refs.memoryCard, false);
            if (error?.status !== 403) {
                console.error('Failed to load server memory settings.', error);
            }
        }
    }

    try {
        const statusData = await statusPromise;
        renderServerAdminStatus(statusData);
    } catch (error) {
        const tone = error?.status === 403 ? 'warn' : 'danger';
        if (error?.status !== 403) {
            console.error('Failed to refresh server admin panel.', error);
        }
        refs.updateButton.dataset.sbCanUpdate = 'false';
        refs.updateButton.dataset.sbUpdateMode = '';
        refs.statusGrid.replaceChildren();
        refs.sourceDetailsGrid?.replaceChildren();
        setServerAdminPill(getServerAdminRefs()?.statusPill, error?.status === 403 ? 'Admin Only' : 'Unavailable', tone);
        setServerAdminMessage(getServerAdminRefs()?.statusNote, error.message || 'Failed to load server tools.', tone);
    } finally {
        state.busy = false;
        updateServerAdminInteractivity();
    }
}

async function handleServerAdminReloadConfig() {
    const refs = getServerAdminRefs();

    if (!refs) {
        return;
    }

    if (updateServerConfigDirtyState() && !window.confirm(t`Discard your unsaved config edits and reload config.yaml from disk?`)) {
        return;
    }

    await refreshServerAdminPanel({ includeConfig: true, forceConfig: true });
}

async function handleServerAdminSaveConfig({ restart = false } = {}) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs || state.busy || state.restarting) {
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminMessage(refs.configNote, restart ? 'Saving config and preparing restart…' : 'Saving config…');

    try {
        const normalizedContent = refs.configEditor.value.endsWith('\n')
            ? refs.configEditor.value
            : `${refs.configEditor.value}\n`;
        const result = await requestServerAdmin('/api/server-admin/config/save', {
            content: normalizedContent,
            expectedLastModifiedMs: state.lastModifiedMs,
            restart,
        });

        refs.configEditor.value = normalizedContent;
        state.originalConfig = normalizedContent;
        state.lastModifiedMs = Number(result?.lastModifiedMs ?? 0) || state.lastModifiedMs;
        updateServerConfigDirtyState();
        setServerAdminMessage(refs.configNote, result?.message || 'Config saved.', restart ? 'warn' : 'good');
        toastr.success(result?.message || 'Config saved.', 'Server config');

        // The iPhone app saves without restarting: its server runs inside the app.
        if (restart && result?.restarting !== false) {
            state.busy = false;
            state.restarting = true;
            updateServerAdminInteractivity();
            const restarted = await waitForServerReturn();

            if (!restarted) {
                state.restarting = false;
                setServerAdminMessage(refs.configNote, 'Restart is taking longer than expected. Refresh the page once the server is back.', 'warn');
                toastr.warning('Restart is taking longer than expected. Reload this page once Neconyan is back online.', 'Restart pending');
            }
        } else {
            try {
                renderServerMemorySettings(await requestServerAdmin('/api/server-admin/config/memory/get'));
            } catch (memoryError) {
                console.warn('Saved config.yaml, but could not refresh server memory settings.', memoryError);
            }
        }
    } catch (error) {
        console.error('Failed to save config.yaml.', error);
        setServerAdminMessage(refs.configNote, error.message || 'Could not save config.yaml.', 'danger');
        toastr.error(shownServerMessage(error.message || 'Could not save config.yaml.'), 'Server config');
    } finally {
        if (!state.restarting) {
            state.busy = false;
            updateServerAdminInteractivity();
        }
    }
}

async function handleServerThumbnailSave({ clearCache = false } = {}) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs || state.busy || state.restarting) {
        return;
    }

    if (updateServerConfigDirtyState()) {
        setServerAdminMessage(refs.thumbnailNote, 'Save or reload the config.yaml editor before changing thumbnail settings.', 'warn');
        toastr.warning('Save or reload the config.yaml editor before changing thumbnail settings.', 'Thumbnails');
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminMessage(refs.thumbnailNote, clearCache ? 'Saving settings and clearing thumbnail cache…' : 'Saving thumbnail settings…');

    try {
        const { settings, mobileSettings } = getThumbnailSettingsFromRefs(refs);
        const sentMtime = state.thumbnailLastModifiedMs;
        const result = await requestServerAdmin('/api/server-admin/config/thumbnail-settings/save', {
            settings,
            mobileSettings,
            expectedLastModifiedMs: sentMtime,
            clearCache,
        });

        const nextMtime = Number(result?.lastModifiedMs ?? 0) || sentMtime;
        if (sentMtime && state.memoryLastModifiedMs === sentMtime) {
            state.memoryLastModifiedMs = nextMtime;
        }
        renderServerThumbnailSettings(result);
        setServerAdminMessage(refs.thumbnailNote, result?.message || 'Thumbnail settings saved.', 'good');
        toastr.success(result?.message || 'Thumbnail settings saved.', 'Thumbnails');
        renderServerAdminConfig(await requestServerAdmin('/api/server-admin/config/get'), { overwrite: true });
    } catch (error) {
        console.error('Failed to save thumbnail settings.', error);
        setServerAdminMessage(refs.thumbnailNote, error.message || 'Could not save thumbnail settings.', 'danger');
        toastr.error(error.message || 'Could not save thumbnail settings.', 'Thumbnails');
    } finally {
        state.busy = false;
        updateServerAdminInteractivity();
    }
}

async function handleServerMemorySave({ restart = false } = {}) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs || state.busy || state.restarting) {
        return;
    }

    if (updateServerConfigDirtyState()) {
        renderServerMemoryNote(['Save or reload the config.yaml editor before changing server memory.'], 'warn');
        toastr.warning('Save or reload the config.yaml editor before changing server memory.', 'Server memory');
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();

    const sentMtime = state.memoryLastModifiedMs;
    const selectedValue = refs.memorySelect?.value ?? '';
    const maxOldSpaceSizeMb = selectedValue === '' ? null : Number(selectedValue);

    try {
        const result = await requestServerAdmin('/api/server-admin/config/memory/save', {
            maxOldSpaceSizeMb,
            expectedLastModifiedMs: sentMtime,
            restart,
        });

        const nextMtime = Number(result?.lastModifiedMs ?? 0) || sentMtime;
        if (sentMtime && state.thumbnailLastModifiedMs === sentMtime) {
            state.thumbnailLastModifiedMs = nextMtime;
        }

        renderServerMemorySettings(result);
        toastr.success(result?.message || 'Server memory limit saved.', 'Server memory');

        if (restart && result?.restarting !== false) {
            state.busy = false;
            state.restarting = true;
            updateServerAdminInteractivity();
            const restarted = await waitForServerReturn('', { previousServerBootId: result?.serverBootId });
            if (!restarted) {
                state.restarting = false;
                updateServerAdminInteractivity();
                renderServerMemoryNote(['Restart is taking longer than expected. Refresh the page once the server is back.'], 'warn');
                toastr.warning('Restart is taking longer than expected. Reload this page once Neconyan is back online.', 'Restart pending');
            }
        } else {
            try {
                renderServerAdminConfig(await requestServerAdmin('/api/server-admin/config/get'), { overwrite: true });
            } catch (reloadError) {
                console.warn('Saved server memory limit, but could not refresh config.yaml editor.', reloadError);
            }
        }
    } catch (error) {
        if (error?.status === 409) {
            const conflictNotice = uiText('config.yaml changed on disk. The latest server state was loaded while keeping your selection; save again to apply it.');
            try {
                const latest = await requestServerAdmin('/api/server-admin/config/memory/get');
                renderServerMemorySettings(latest, { preserveSelection: true });
                const warnings = getServerMemoryWarnings();
                renderServerMemoryNote([conflictNotice, ...warnings], 'warn');
                toastr.warning(conflictNotice, 'Server memory');
            } catch {
                renderServerMemoryNote([error.message || uiText('config.yaml changed on disk. Reload the Server panel before saving again.')], 'danger');
                toastr.error(error.message || 'Could not save server memory limit.', 'Server memory');
            }
        } else {
            console.error('Failed to save server memory limit.', error);
            renderServerMemoryNote([error.message || 'Could not save server memory limit.'], 'danger');
            toastr.error(error.message || 'Could not save server memory limit.', 'Server memory');
        }
    } finally {
        if (!state.restarting) {
            state.busy = false;
            updateServerAdminInteractivity();
        }
    }
}

async function handleServerThumbnailClearCache() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs || state.busy || state.restarting) {
        return;
    }

    if (!window.confirm(t`Clear cached thumbnails for this user? They will be rebuilt as images are loaded.`)) {
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminMessage(refs.thumbnailNote, 'Clearing thumbnail cache…');

    try {
        const result = await requestServerAdmin('/api/server-admin/thumbnails/clear-cache');
        setServerAdminMessage(refs.thumbnailNote, result?.message || 'Thumbnail cache cleared.', 'good');
        toastr.success(result?.message || 'Thumbnail cache cleared.', 'Thumbnails');
    } catch (error) {
        console.error('Failed to clear thumbnail cache.', error);
        setServerAdminMessage(refs.thumbnailNote, error.message || 'Could not clear thumbnail cache.', 'danger');
        toastr.error(error.message || 'Could not clear thumbnail cache.', 'Thumbnails');
    } finally {
        state.busy = false;
        updateServerAdminInteractivity();
    }
}

function handleUseRecommendedThumbnailSettings() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();
    const recommended = state.thumbnailRecommended ?? {
        enabled: true,
        format: 'png',
        quality: 100,
        dimensions: {
            bg: [240, 135],
            avatar: [864, 1280],
            persona: [864, 1280],
        },
    };

    setThumbnailInputValues({ settings: recommended, mobileSettings: getThumbnailSettingsFromRefs(refs).mobileSettings }, refs);
    setServerAdminMessage(refs.thumbnailNote, 'Recommended desktop thumbnail settings are staged. Save them when ready.', 'warn');
}

function handleUseRecommendedMobileThumbnailSettings() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();
    const recommendedMobile = state.thumbnailRecommendedMobile ?? {
        enabled: true,
        format: 'jpg',
        quality: 82,
        dimensions: {
            bg: [240, 135],
            avatar: [320, 480],
            persona: [320, 480],
        },
    };

    setThumbnailInputValues({ settings: getThumbnailSettingsFromRefs(refs).settings, mobileSettings: recommendedMobile }, refs);
    setServerAdminMessage(refs.thumbnailNote, 'Recommended mobile thumbnail settings are staged. Save them when ready.', 'warn');
}

function createThumbnailSizeRow(label, key) {
    const row = createElement('div', { className: 'sb-thumbnail-size-row' });
    const rowLabel = createElement('span', { className: 'sb-thumbnail-size-label', text: label });
    const widthInput = createElement('input', {
        className: 'text_pole sb-thumbnail-number',
        attrs: {
            type: 'number',
            inputmode: 'numeric',
            min: '1',
            max: '4096',
            step: '1',
            'aria-label': t`${translate(label)} thumbnail width`,
        },
    });
    const separator = createElement('span', { className: 'sb-thumbnail-size-separator', text: 'x' });
    const heightInput = createElement('input', {
        className: 'text_pole sb-thumbnail-number',
        attrs: {
            type: 'number',
            inputmode: 'numeric',
            min: '1',
            max: '4096',
            step: '1',
            'aria-label': t`${translate(label)} thumbnail height`,
        },
    });

    row.dataset.thumbnailSize = key;
    row.append(rowLabel, widthInput, separator, heightInput);
    return { row, widthInput, heightInput };
}

async function handleServerAdminRestart() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs || state.busy || state.restarting) {
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminMessage(refs.updateNote, 'Restarting Neconyan…');

    try {
        const result = await requestServerAdmin('/api/server-admin/restart');
        state.busy = false;
        state.restarting = true;
        updateServerAdminInteractivity();
        setServerAdminMessage(refs.updateNote, result?.message || 'Restarting Neconyan…', 'warn');
        toastr.info(result?.message || 'Restarting Neconyan…', 'Server');

        const restarted = await waitForServerReturn('', { previousServerBootId: result?.serverBootId });
        if (!restarted) {
            state.restarting = false;
            setServerAdminMessage(refs.updateNote, 'Restart is taking longer than expected. Refresh the page once the server is back.', 'warn');
            toastr.warning('Restart is taking longer than expected. Reload this page once Neconyan is back online.', 'Restart pending');
        }
    } catch (error) {
        console.error('Failed to restart Neconyan.', error);
        state.busy = false;
        updateServerAdminInteractivity();
        setServerAdminMessage(refs.updateNote, error.message || 'Could not restart Neconyan.', 'danger');
        toastr.error(error.message || 'Could not restart Neconyan.', 'Server');
    }
}

async function handleServerAdminUpdate() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs || state.busy || state.restarting || refs.updateButton?.dataset.sbCanUpdate !== 'true') {
        return;
    }

    if (refs.updateButton?.dataset.sbUpdateMode === 'apk') {
        const version = state.lastStatusData?.androidRelease?.latestVersion;
        try {
            if (typeof readNativeHostGlobal('NeconyanAndroid')?.installUpdate !== 'function' || !version) {
                throw new Error('Open the Neconyan Android app to install this APK update.');
            }
            if (requestAndroidUpdate(version) !== true) throw new Error(t`Android controls are not ready. Reload this page and try again.`);
            setServerAdminMessage(refs.updateNote, 'Follow the Android prompts to download and install the APK. Cancelling leaves your current app and saved data unchanged.');
        } catch (error) {
            setServerAdminMessage(refs.updateNote, error.message || 'Could not open the Android APK updater.', 'danger');
        }
        return;
    }

    if (refs.updateButton?.dataset.sbUpdateMode === 'ipa') {
        const releaseUrl = String(state.lastStatusData?.iosRelease?.releaseUrl || '');
        // The iPhone app opens links to other sites in Safari.
        if (/^https:\/\/github\.com\//.test(releaseUrl)) window.open(releaseUrl, '_blank', 'noopener,noreferrer');
        setServerAdminMessage(refs.updateNote, 'Download the IPA from the release page, then install it over this copy with your sideloading tool.');
        return;
    }

    if (refs.updateButton?.dataset.sbUpdateMode === 'zip') {
        await handleServerAdminZipUpdate();
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminButtonLabel(refs.updateButton, true, 'Updating…');
    setServerAdminMessage(refs.updateNote, 'Checking Git status and applying the latest update…');
    refs.updateOutput.hidden = true;
    refs.updateOutput.textContent = '';

    try {
        const result = await requestServerAdmin('/api/server-admin/update', { autoStash: refs.autoStashCheckbox.checked });
        const nextStatus = {
            ...(state.lastStatusData ?? {}),
            configPath: refs.configPath?.textContent || state.lastStatusData?.configPath || '',
            version: result?.version ?? state.lastStatusData?.version ?? {},
            repository: result?.repository ?? state.lastStatusData?.repository ?? {},
        };

        if (!result?.updated) {
            renderServerAdminStatus(nextStatus);
            const stashMessage = describeAutoStashState(result);
            setServerAdminMessage(refs.updateNote, [result?.message || 'Already up to date.', stashMessage], stashMessage ? 'warn' : 'good');
            if (stashMessage) {
                toastr.info(stashMessage, 'Auto-stash');
            }
            toastr.success(result?.message || 'Already up to date.', 'Server update');
            return;
        }

        renderServerAdminStatus(nextStatus);

        const stashMessage = describeAutoStashState(result);
        if (result?.stashPopWarning) {
            toastr.warning(stashMessage, 'Auto-stash warning', { timeOut: 10000 });
        } else if (stashMessage) {
            toastr.info(stashMessage, 'Auto-stash');
        }

        if (result?.install?.stdout || result?.install?.stderr) {
            refs.updateOutput.hidden = false;
            refs.updateOutput.textContent = [result.install.command, result.install.stdout, result.install.stderr]
                .filter(Boolean)
                .join('\n\n');
        }

        state.busy = false;
        state.restarting = true;
        updateServerAdminInteractivity();
        setServerAdminMessage(refs.updateNote, result?.message || 'Update applied. Restarting Neconyan.', 'warn');
        toastr.info(result?.message || 'Update applied. Restarting Neconyan.', 'Server update');

        const expectedRevision = String(result?.version?.gitRevision ?? result?.repository?.currentCommit ?? '').trim();
        const autoClearCacheEnabled = Boolean(document.getElementById('auto_clear_cache_on_update')?.checked);
        const restarted = await waitForServerReturn(expectedRevision, { clearCacheBeforeReload: autoClearCacheEnabled });

        if (!restarted) {
            state.restarting = false;
            setServerAdminMessage(refs.updateNote, 'Update completed, but restart is taking longer than expected. Reload this page once Neconyan is back online.', 'warn');
            toastr.warning('Update finished, but restart is taking longer than expected. Reload this page once Neconyan is back online.', 'Restart pending');
        }
    } catch (error) {
        console.error('Failed to update Neconyan.', error);
        state.busy = false;
        const stashMessage = describeAutoStashState(error?.data);
        if (stashMessage) {
            toastr.warning(stashMessage, 'Auto-stash warning', { timeOut: 10000 });
        }
        setServerAdminMessage(refs.updateNote, error.message || 'Could not update Neconyan.', 'danger');
        // The auto-stash warning goes on the next line as its own text, so each text can be matched against its key.
        if (stashMessage && refs.updateNote instanceof HTMLElement) refs.updateNote.append('\n', stashMessage);
        toastr.error(error.message || 'Could not update Neconyan.', 'Server update');
    } finally {
        setServerAdminButtonLabel(refs.updateButton, false, 'Updating…');

        if (!state.restarting) {
            state.busy = false;
            updateServerAdminInteractivity();
        }
    }
}

async function handleServerAdminZipUpdate() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs || state.busy || state.restarting) {
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminButtonLabel(refs.updateButton, true, 'Updating…');
    setServerAdminMessage(refs.updateNote, 'Downloading the latest GitHub release ZIP and preparing a safe restart…');
    refs.updateOutput.hidden = true;
    refs.updateOutput.textContent = '';

    try {
        const result = await requestServerAdmin('/api/server-admin/zip-update');
        const nextStatus = {
            ...(state.lastStatusData ?? {}),
            configPath: refs.configPath?.textContent || state.lastStatusData?.configPath || '',
            version: result?.version ?? state.lastStatusData?.version ?? {},
            repository: result?.repository ?? state.lastStatusData?.repository ?? {},
            release: result?.release ?? state.lastStatusData?.release ?? null,
        };

        if (!result?.updated) {
            renderServerAdminStatus(nextStatus);
            setServerAdminMessage(refs.updateNote, result?.message || 'Already up to date.', 'good');
            toastr.success(result?.message || 'Already up to date.', 'Server update');
            return;
        }

        renderServerAdminStatus(nextStatus);
        state.busy = false;
        state.restarting = true;
        updateServerAdminInteractivity();
        setServerAdminMessage(refs.updateNote, result?.message || 'ZIP update downloaded. Restarting Neconyan.', 'warn');
        toastr.info(result?.message || 'ZIP update downloaded. Restarting Neconyan.', 'Server update');

        const expectedVersion = String(result?.release?.latestVersion ?? '').trim();
        const autoClearCacheEnabled = Boolean(document.getElementById('auto_clear_cache_on_update')?.checked);
        const restarted = await waitForServerReturn('', { clearCacheBeforeReload: autoClearCacheEnabled, expectedVersion });

        if (!restarted) {
            state.restarting = false;
            setServerAdminMessage(refs.updateNote, 'ZIP update started, but restart is taking longer than expected. Reload this page once Neconyan is back online.', 'warn');
            toastr.warning('ZIP update started, but restart is taking longer than expected. Reload this page once Neconyan is back online.', 'Restart pending');
        }
    } catch (error) {
        console.error('Failed to update Neconyan from release ZIP.', error);
        state.busy = false;
        setServerAdminMessage(refs.updateNote, error.message || 'Could not update Neconyan from release ZIP.', 'danger');
        toastr.error(error.message || 'Could not update Neconyan from release ZIP.', 'Server update');
    } finally {
        setServerAdminButtonLabel(refs.updateButton, false, 'Updating…');

        if (!state.restarting) {
            state.busy = false;
            updateServerAdminInteractivity();
        }
    }
}

async function loadServerAdminBranches(selectElement, currentBranch) {
    try {
        const result = await requestServerAdmin('/api/server-admin/branches');
        const branches = result?.branches || [];

        selectElement.replaceChildren();

        for (const branch of branches) {
            const option = createElement('option', { attrs: { value: branch } });
            option.textContent = branch;
            if (branch === currentBranch) {
                option.selected = true;
            }
            selectElement.appendChild(option);
        }

        // Add change handler
        selectElement.addEventListener('change', () => handleServerAdminBranchSwitch(selectElement));
    } catch (error) {
        console.error('Failed to load branches.', error);
        // Keep the current branch option if loading fails
    }
}

async function handleServerAdminAutoStash() {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();
    if (!refs || state.busy || state.restarting) return;

    const previous = Boolean(state.lastStatusData?.repository?.autoStash);
    const autoStash = refs.autoStashCheckbox.checked;
    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminMessage(refs.updateNote, 'Checking update options…');
    try {
        const status = await requestServerAdmin('/api/server-admin/status', { autoStash });
        state.autoStashOverride = autoStash;
        renderServerAdminStatus(status);
        setServerAdminMessage(refs.updateNote, autoStash
            ? 'Auto-stash is on for this session. Choose Update & Restart to set your changes aside, update, then restore them.'
            : 'Auto-stash is off. Local changes will block updates.', 'good');
    } catch (error) {
        refs.autoStashCheckbox.checked = previous;
        setServerAdminMessage(refs.updateNote, error.message || 'Could not change auto-stash. Try again.', 'danger');
    } finally {
        state.busy = false;
        updateServerAdminInteractivity();
    }
}

async function handleServerAdminBranchSwitch(selectElement) {
    const state = getServerAdminState();
    const refs = getServerAdminRefs();

    if (!refs || state.busy || state.restarting) {
        return;
    }

    const targetBranch = selectElement.value;
    const currentBranch = state.lastStatusData?.repository?.displayBranch || state.lastStatusData?.repository?.branch || '';

    if (targetBranch === currentBranch) {
        return;
    }

    // Show confirmation dialog
    const hasLocalChanges = state.lastStatusData?.repository?.hasLocalChanges || false;
    const changedFiles = state.lastStatusData?.repository?.changedFiles || [];
    const changedFilesText = changedFiles.length > 0
        ? '\n\n' + t`Changed files: ${changedFiles.map(f => f.path).join(', ')}`
        : '';

    const confirmMessage = hasLocalChanges
        ? t`You have local changes.${changedFilesText}\n\nDo you want to auto-stash your changes and switch to "${targetBranch}"?\n\nThe server will restart after switching.`
        : t`Switch to branch "${targetBranch}"?\n\nThe server will restart after switching.`;

    const confirmed = confirm(confirmMessage);

    if (!confirmed) {
        // Reset select to current branch
        selectElement.value = currentBranch;
        return;
    }

    state.busy = true;
    updateServerAdminInteractivity();
    setServerAdminMessage(refs.updateNote, `Switching to branch "${targetBranch}"…`);

    const abortController = new AbortController();
    const abortTimeout = setTimeout(() => abortController.abort(), 45000);

    try {
        const result = await requestServerAdmin('/api/server-admin/switch-branch', {
            branch: targetBranch,
            autoStash: hasLocalChanges,
        }, { signal: abortController.signal });

        clearTimeout(abortTimeout);
        state.busy = false;
        state.restarting = true;
        updateServerAdminInteractivity();

        const message = result?.message || `Switched to branch "${targetBranch}". Restarting…`;
        setServerAdminMessage(refs.updateNote, message, 'warn');
        toastr.info(message, 'Branch Switch');

        if (result?.stashed && !result?.stashRestored) {
            toastr.warning('Your changes were set aside in a git stash (a saved backup inside the project) but could not be put back automatically. After the restart, run "git stash pop" to restore them.', 'Stash Warning', { timeOut: 10000 });
        }

        const restarted = await waitForServerReturn();
        if (!restarted) {
            state.restarting = false;
            setServerAdminMessage(refs.updateNote, 'Branch switched, but restart is taking longer than expected. Reload this page once Neconyan is back online.', 'warn');
            toastr.warning('Branch switched, but restart is taking longer than expected. Reload this page once Neconyan is back online.', 'Restart pending');
        }
    } catch (error) {
        clearTimeout(abortTimeout);
        console.error('Failed to switch branch.', error);
        state.busy = false;
        updateServerAdminInteractivity();

        // Reset select to current branch
        selectElement.value = currentBranch;

        if (error.name === 'AbortError') {
            const timeoutMessage = 'Branch switch is taking longer than expected. The server may still be working; refresh in a moment to see the result.';
            setServerAdminMessage(refs.updateNote, timeoutMessage, 'warn');
            toastr.warning(timeoutMessage, 'Branch Switch', { timeOut: 10000 });
            return;
        }

        const errorMessage = error.message || 'Failed to switch branch.';
        setServerAdminMessage(refs.updateNote, errorMessage, 'danger');
        toastr.error(errorMessage, 'Branch Switch');
    }
}

function buildServerAdminPanel() {
    const { panel, scroller } = createShellPanel({
        id: 'server',
    });

    const column = createElement('div', { className: 'sb-shell-column sb-server-column' });

    const statusCard = createElement('section', { className: 'sb-admin-card sb-server-card neconyan-cat-panel' });
    const statusHeader = createElement('div', { className: 'sb-admin-card-header' });
    const statusCopy = createElement('div', { className: 'sb-admin-card-copy' });
    const statusTitle = createElement('strong', { text: 'Server status' });
    const statusDescription = createElement('p', { text: 'Runtime, source, commit, and update state.' });
    const statusPill = createElement('span', { className: 'sb-server-pill', text: 'Checking…' });
    const statusGrid = createElement('div', { className: 'sb-server-grid sb-server-summary-grid' });
    const folderList = createElement('div', { className: 'sb-server-folder-list sb-advanced-only', attrs: { hidden: '' } });
    const statusNote = createElement('div', { className: 'sb-server-note' });
    const changedFiles = createElement('div', { className: 'sb-server-note', attrs: { hidden: '' } });
    const sourceDetails = createElement('details', { className: 'sb-server-source-details sb-advanced-only' });
    const sourceSummary = createElement('summary', { text: 'More source details' });
    const sourceDetailsGrid = createElement('div', { className: 'sb-server-grid' });
    sourceDetails.append(sourceSummary, sourceDetailsGrid);
    statusCopy.append(statusTitle, statusDescription);
    statusHeader.append(statusCopy, statusPill);
    statusCard.append(statusHeader, statusGrid, folderList, statusNote, changedFiles, sourceDetails);
    if (typeof readNativeHostGlobal('NeconyanExport')?.saveDataBackup === 'function') {
        const backup = createElement('button', { className: 'menu_button sb-server-action', text: 'Save a backup of my data', attrs: { type: 'button' } });
        backup.addEventListener('click', async () => {
            backup.disabled = true;
            try {
                await flushPendingChatSavesForNavigation();
                if (!requestAndroidDataBackup()) toastr.warning(t`The app is not ready to save a backup. Try again in a moment.`);
            } catch (error) { toastr.error(error.message); } finally { backup.disabled = false; }
        });
        statusCard.append(backup);
    }

    const updateCard = createElement('section', { className: 'sb-admin-card sb-server-card' });
    const updateHeader = createElement('div', { className: 'sb-admin-card-header' });
    const updateCopy = createElement('div', { className: 'sb-admin-card-copy' });
    const updateTitle = createElement('strong', { text: 'Updates & Restart' });
    const updateDescription = createElement('p', { text: 'Check upstream status, update the app, and relaunch automatically when it is safe to do so.' });
    const updateActions = createElement('div', { className: 'sb-server-actions' });
    const refreshButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Check for updates', attrs: { type: 'button' } });
    const updateButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action menu_button_primary', text: 'Update & Restart', attrs: { type: 'button' } });
    const restartButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action sb-advanced-only', text: 'Restart server', attrs: { type: 'button' } });
    const updateNote = createElement('div', { className: 'sb-server-note', text: 'Git fast-forward updates and release ZIP updates restart automatically after preparation finishes.' });
    const autoStashLabel = createElement('label', { className: 'checkbox_label sb-advanced-only' });
    const autoStashCheckbox = createElement('input', { attrs: { type: 'checkbox', id: 'auto_stash_before_pull' } });
    const autoStashText = createElement('small', { text: 'Auto-stash local changes before pulling' });
    autoStashLabel.append(autoStashCheckbox, autoStashText);
    const updateOutput = createElement('pre', { className: 'sb-server-output' });
    updateOutput.hidden = true;
    updateCopy.append(updateTitle, updateDescription);
    updateActions.append(refreshButton, updateButton, restartButton);
    updateHeader.append(updateCopy);
    updateCard.append(updateHeader, updateActions, autoStashLabel, updateNote, updateOutput);

    const memoryCard = createElement('section', { id: 'sb-server-memory-card', className: 'sb-admin-card sb-server-card' });
    setElementVisible(memoryCard, false);
    const memoryHeader = createElement('div', { className: 'sb-admin-card-header' });
    const memoryCopy = createElement('div', { className: 'sb-admin-card-copy' });
    const memoryTitle = createElement('strong', { text: 'Server Memory (Node.js)' });
    const memoryDescription = createElement('p', { text: 'Set the JavaScript heap cap for Node.js. Takes effect after a restart.' });
    const memoryBadge = createElement('span', { className: 'sb-server-inline-state', text: 'Experimental', attrs: { 'data-state': 'neutral' } });
    memoryCopy.append(memoryTitle, memoryDescription);
    memoryHeader.append(memoryCopy, memoryBadge);

    const memoryGrid = createElement('div', { className: 'sb-server-grid' });
    const memoryHeapStat = createElement('div', { className: 'sb-server-stat' });
    const memoryHeapLabel = createElement('small', { className: 'sb-server-stat-label', text: 'Current heap limit' });
    const memoryHeapLimit = createElement('strong', { id: 'sb-server-memory-heap-limit', className: 'sb-server-stat-value', text: 'Unknown' });
    memoryHeapStat.append(memoryHeapLabel, memoryHeapLimit);

    const memoryRamStat = createElement('div', { className: 'sb-server-stat' });
    const memoryRamLabel = createElement('small', { className: 'sb-server-stat-label', text: 'Device RAM' });
    const memoryDeviceRam = createElement('strong', { id: 'sb-server-memory-device-ram', className: 'sb-server-stat-value', text: 'Unknown' });
    memoryRamStat.append(memoryRamLabel, memoryDeviceRam);

    const memoryCapStat = createElement('div', { className: 'sb-server-stat' });
    const memoryCapLabel = createElement('label', { className: 'sb-server-stat-label', text: 'Heap cap', attrs: { for: 'sb-server-memory-select' } });
    const memoryCapValue = createElement('div', { className: 'sb-server-stat-value' });
    const memorySelect = createElement('select', {
        id: 'sb-server-memory-select',
        className: 'text_pole',
        attrs: { style: 'width: 100%;', 'aria-label': 'Node.js heap cap' },
    });
    memoryCapValue.append(memorySelect);
    memoryCapStat.append(memoryCapLabel, memoryCapValue);
    memoryGrid.append(memoryHeapStat, memoryRamStat, memoryCapStat);

    const memoryActions = createElement('div', { className: 'sb-server-actions' });
    const memorySaveButton = createElement('button', { id: 'sb-server-memory-save', className: 'menu_button menu_button_icon sb-server-action', text: 'Save memory cap', attrs: { type: 'button' } });
    const memorySaveRestartButton = createElement('button', { id: 'sb-server-memory-save-restart', className: 'menu_button menu_button_icon sb-server-action menu_button_primary', text: 'Save & Restart', attrs: { type: 'button' } });
    memoryActions.append(memorySaveButton, memorySaveRestartButton);
    const memoryNote = createElement('div', { id: 'sb-server-memory-note', className: 'sb-server-note' });
    memoryCard.append(memoryHeader, memoryGrid, memoryActions, memoryNote);

    const thumbnailCard = createElement('section', { className: 'sb-admin-card sb-server-card sb-thumbnail-card sb-advanced-only' });
    const thumbnailHeader = createElement('div', { className: 'sb-admin-card-header' });
    const thumbnailCopy = createElement('div', { className: 'sb-admin-card-copy' });
    const thumbnailTitle = createElement('strong', { text: 'Thumbnail Quality' });
    const thumbnailDescription = createElement('p', { text: 'Set thumbnail format, quality, and generated sizes without hand-editing config.yaml.' });
    thumbnailCopy.append(thumbnailTitle, thumbnailDescription);
    thumbnailHeader.append(thumbnailCopy);

    const thumbnailControls = createElement('div', { className: 'sb-thumbnail-controls' });
    const thumbnailEnabledLabel = createElement('label', { className: 'checkbox_label sb-thumbnail-enabled' });
    const thumbnailEnabled = createElement('input', { attrs: { type: 'checkbox' } });
    const thumbnailEnabledText = createElement('small', { text: 'Generate thumbnails' });
    thumbnailEnabledLabel.append(thumbnailEnabled, thumbnailEnabledText);

    const thumbnailFormatGroup = createElement('label', { className: 'sb-thumbnail-field' });
    const thumbnailFormatText = createElement('span', { text: 'Format' });
    const thumbnailFormat = createElement('select', { className: 'text_pole' });
    thumbnailFormat.append(
        createElement('option', { text: 'JPG', attrs: { value: 'jpg' } }),
        createElement('option', { text: 'PNG', attrs: { value: 'png' } }),
    );
    thumbnailFormatGroup.append(thumbnailFormatText, thumbnailFormat);

    const thumbnailQualityGroup = createElement('label', { className: 'sb-thumbnail-field' });
    const thumbnailQualityText = createElement('span', { text: 'Quality' });
    const thumbnailQuality = createElement('input', {
        className: 'text_pole sb-thumbnail-number',
        attrs: {
            type: 'number',
            inputmode: 'numeric',
            min: '1',
            max: '100',
            step: '1',
        },
    });
    thumbnailQualityGroup.append(thumbnailQualityText, thumbnailQuality);
    thumbnailControls.append(thumbnailEnabledLabel, thumbnailFormatGroup, thumbnailQualityGroup);

    const thumbnailSizes = createElement('div', { className: 'sb-thumbnail-sizes' });
    const bgSize = createThumbnailSizeRow('Background', 'bg');
    const avatarSize = createThumbnailSizeRow('Character', 'avatar');
    const personaSize = createThumbnailSizeRow('Persona', 'persona');
    thumbnailSizes.append(bgSize.row, avatarSize.row, personaSize.row);

    const thumbnailActions = createElement('div', { className: 'sb-server-actions' });
    const thumbnailUseRecommendedButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Use desktop recommended', attrs: { type: 'button' } });
    const thumbnailUseRecommendedMobileButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Use mobile recommended', attrs: { type: 'button' } });
    const thumbnailSaveButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Save thumbnail settings', attrs: { type: 'button' } });
    const thumbnailSaveClearButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action menu_button_primary', text: 'Save & Clear Cache', attrs: { type: 'button' } });
    const thumbnailClearButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Clear cache only', attrs: { type: 'button' } });
    const thumbnailNote = createElement('div', { className: 'sb-server-note', text: 'Desktop thumbnails default to PNG at full resolution. Enable the mobile preset to serve smaller JPG thumbnails to phone-sized screens.' });

    const thumbnailMobileHeading = createElement('div', { className: 'sb-thumbnail-mobile-heading', text: 'Mobile preset' });
    const thumbnailMobileControls = createElement('div', { className: 'sb-thumbnail-controls' });
    const thumbnailMobileEnabledLabel = createElement('label', { className: 'checkbox_label sb-thumbnail-enabled' });
    const thumbnailMobileEnabled = createElement('input', { attrs: { type: 'checkbox' } });
    const thumbnailMobileEnabledText = createElement('small', { text: 'Generate mobile thumbnails' });
    thumbnailMobileEnabledLabel.append(thumbnailMobileEnabled, thumbnailMobileEnabledText);

    const thumbnailMobileFormatGroup = createElement('label', { className: 'sb-thumbnail-field' });
    const thumbnailMobileFormatText = createElement('span', { text: 'Mobile format' });
    const thumbnailMobileFormat = createElement('select', { className: 'text_pole' });
    thumbnailMobileFormat.append(
        createElement('option', { text: 'JPG', attrs: { value: 'jpg' } }),
        createElement('option', { text: 'PNG', attrs: { value: 'png' } }),
    );
    thumbnailMobileFormatGroup.append(thumbnailMobileFormatText, thumbnailMobileFormat);

    const thumbnailMobileQualityGroup = createElement('label', { className: 'sb-thumbnail-field' });
    const thumbnailMobileQualityText = createElement('span', { text: 'Mobile quality' });
    const thumbnailMobileQuality = createElement('input', {
        className: 'text_pole sb-thumbnail-number',
        attrs: {
            type: 'number',
            inputmode: 'numeric',
            min: '1',
            max: '100',
            step: '1',
        },
    });
    thumbnailMobileQualityGroup.append(thumbnailMobileQualityText, thumbnailMobileQuality);
    thumbnailMobileControls.append(thumbnailMobileEnabledLabel, thumbnailMobileFormatGroup, thumbnailMobileQualityGroup);

    const thumbnailMobileSizes = createElement('div', { className: 'sb-thumbnail-sizes' });
    const mobileBgSize = createThumbnailSizeRow('Mobile background', 'mobile-bg');
    const mobileAvatarSize = createThumbnailSizeRow('Mobile character', 'mobile-avatar');
    const mobilePersonaSize = createThumbnailSizeRow('Mobile persona', 'mobile-persona');
    thumbnailMobileSizes.append(mobileBgSize.row, mobileAvatarSize.row, mobilePersonaSize.row);

    thumbnailActions.append(thumbnailUseRecommendedButton, thumbnailUseRecommendedMobileButton, thumbnailSaveButton, thumbnailSaveClearButton, thumbnailClearButton);
    thumbnailCard.append(thumbnailHeader, thumbnailControls, thumbnailSizes, thumbnailMobileHeading, thumbnailMobileControls, thumbnailMobileSizes, thumbnailActions, thumbnailNote);

    const configCard = createElement('section', { className: 'sb-admin-card sb-server-card sb-advanced-only' });
    const configHeader = createElement('div', { className: 'sb-admin-card-header' });
    const configCopy = createElement('div', { className: 'sb-admin-card-copy' });
    const configTitle = createElement('strong', { text: 'config.yaml Editor' });
    const configDescription = createElement('p', { text: 'Edit the live config file directly here. Saves validate YAML before writing anything to disk.' });
    const configState = createElement('span', { className: 'sb-server-inline-state', text: 'Loading…' });
    const configPath = createElement('code', { className: 'sb-server-config-path', text: 'config.yaml' });
    const configMeta = createElement('div', { className: 'sb-server-config-meta' });
    const configEditor = createElement('textarea', {
        className: 'text_pole sb-server-config-editor',
        attrs: {
            spellcheck: 'false',
            rows: '22',
            'aria-label': t`config.yaml editor`,
        },
    });
    const configActions = createElement('div', { className: 'sb-server-actions' });
    const reloadConfigButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Reload file', attrs: { type: 'button' } });
    const saveConfigButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Save config', attrs: { type: 'button' } });
    const saveConfigRestartButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action menu_button_primary', text: 'Save & Restart', attrs: { type: 'button' } });
    const configNote = createElement('div', { className: 'sb-server-note', text: 'Most config changes only take effect after a restart.' });
    configCopy.append(configTitle, configDescription);
    configHeader.append(configCopy, configState);
    configMeta.append(configPath);
    configActions.append(reloadConfigButton, saveConfigButton, saveConfigRestartButton);
    configCard.append(configHeader, configMeta, configEditor, configActions, configNote);

    column.append(statusCard, updateCard, memoryCard, thumbnailCard, configCard);
    scroller.appendChild(column);

    const state = getServerAdminState();
    state.refs = {
        statusPill,
        statusGrid,
        sourceDetailsGrid,
        folderList,
        statusNote,
        refreshButton,
        updateButton,
        updateDescription,
        restartButton,
        updateNote,
        updateOutput,
        autoStashCheckbox,
        autoStashLabel,
        changedFiles,
        memoryCard,
        memoryHeapLimit,
        memoryDeviceRam,
        memorySelect,
        memorySaveButton,
        memorySaveRestartButton,
        memoryNote,
        thumbnailEnabled,
        thumbnailFormat,
        thumbnailQuality,
        thumbnailBgWidth: bgSize.widthInput,
        thumbnailBgHeight: bgSize.heightInput,
        thumbnailAvatarWidth: avatarSize.widthInput,
        thumbnailAvatarHeight: avatarSize.heightInput,
        thumbnailPersonaWidth: personaSize.widthInput,
        thumbnailPersonaHeight: personaSize.heightInput,
        thumbnailUseRecommendedButton,
        thumbnailUseRecommendedMobileButton,
        thumbnailSaveButton,
        thumbnailSaveClearButton,
        thumbnailClearButton,
        thumbnailNote,
        thumbnailMobileEnabled,
        thumbnailMobileFormat,
        thumbnailMobileQuality,
        thumbnailMobileBgWidth: mobileBgSize.widthInput,
        thumbnailMobileBgHeight: mobileBgSize.heightInput,
        thumbnailMobileAvatarWidth: mobileAvatarSize.widthInput,
        thumbnailMobileAvatarHeight: mobileAvatarSize.heightInput,
        thumbnailMobilePersonaWidth: mobilePersonaSize.widthInput,
        thumbnailMobilePersonaHeight: mobilePersonaSize.heightInput,
        configPath,
        configState,
        configEditor,
        reloadConfigButton,
        saveConfigButton,
        saveConfigRestartButton,
        configNote,
    };
    setServerAdminPill(statusPill, 'Idle', 'neutral');
    setServerAdminMessage(statusNote, 'Open this tab to load server status and update controls.', 'neutral');
    configState.textContent = 'Not loaded';
    configState.dataset.state = 'neutral';

    refreshButton.addEventListener('click', () => refreshServerAdminPanel({ includeConfig: false, forceUpdateCheck: true }));
    updateButton.addEventListener('click', handleServerAdminUpdate);
    restartButton.addEventListener('click', handleServerAdminRestart);
    memorySelect.addEventListener('change', updateServerMemoryWarningNote);
    memorySaveButton.addEventListener('click', () => handleServerMemorySave({ restart: false }));
    memorySaveRestartButton.addEventListener('click', () => handleServerMemorySave({ restart: true }));
    thumbnailUseRecommendedButton.addEventListener('click', handleUseRecommendedThumbnailSettings);
    thumbnailUseRecommendedMobileButton.addEventListener('click', handleUseRecommendedMobileThumbnailSettings);
    thumbnailSaveButton.addEventListener('click', () => handleServerThumbnailSave({ clearCache: false }));
    thumbnailSaveClearButton.addEventListener('click', () => handleServerThumbnailSave({ clearCache: true }));
    thumbnailClearButton.addEventListener('click', handleServerThumbnailClearCache);
    reloadConfigButton.addEventListener('click', handleServerAdminReloadConfig);
    saveConfigButton.addEventListener('click', () => handleServerAdminSaveConfig({ restart: false }));
    saveConfigRestartButton.addEventListener('click', () => handleServerAdminSaveConfig({ restart: true }));
    configEditor.addEventListener('input', () => {
        updateServerConfigDirtyState();
        updateServerAdminInteractivity();
    });
    autoStashCheckbox.addEventListener('change', handleServerAdminAutoStash);
    updateServerAdminInteractivity();

    return {
        id: 'server',
        panel,
        button: null,
        searchRoot: column,
        onActivate: () => {
            if (!isShellOpen('right')) {
                return;
            }

            void refreshServerAdminPanel({ includeConfig: !getServerAdminState().configLoaded });
        },
    };
}

/**
 * Creates a collapsible inline-drawer for Advanced Formatting sections.
 * @param {string} id Drawer element ID
 * @param {string} title Drawer title
 * @param {string} description Short description
 * @param {string} sectionIcon Section icon class
 * @returns {HTMLElement} The drawer element
 */
function createAdvFormattingDrawer(id, title, description, sectionIcon) {
    const drawer = createElement('div', {
        id,
        className: 'inline-drawer wide100p flexFlowColumn sb-af-settings-drawer',
    });
    const header = createElement('button', {
        className: 'inline-drawer-toggle inline-drawer-header',
        attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': `${id}-content` },
    });
    header.appendChild(createElement('span', {
        className: `sb-af-section-icon fa-solid ${sectionIcon}`,
        attrs: { 'aria-hidden': 'true' },
    }));
    const label = createElement('span', { className: 'sb-af-section-copy' });
    const titleEl = createElement('b');
    titleEl.textContent = title;
    label.appendChild(titleEl);
    if (description) {
        const desc = createElement('small', { className: 'sb-group-meta' });
        desc.textContent = description;
        label.appendChild(desc);
    }
    header.appendChild(label);
    const icon = createElement('span', {
        className: 'fa-solid fa-circle-chevron-down inline-drawer-icon down',
        attrs: { 'aria-hidden': 'true', tabindex: '-1' },
    });
    header.appendChild(icon);
    drawer.appendChild(header);
    const content = createElement('div', { id: `${id}-content`, className: 'inline-drawer-content' });
    content.style.display = 'none';
    drawer.appendChild(content);
    drawer.addEventListener('inline-drawer-toggle', event => {
        if (event.target === drawer) header.setAttribute('aria-expanded', String(icon.classList.contains('up')));
    });
    return drawer;
}

/**
 * Groups the existing formatting controls by task, keeping their nodes and handlers intact.
 */
function groupAdvancedFormattingIntoDrawers() {
    const $af = $('#AdvancedFormatting');
    if ($af.length === 0 || $af.data('sb-grouped')) {
        return;
    }

    const $columnsContainer = $af.find('.flex-container.spaceEvenly').first();
    if ($columnsContainer.length === 0) {
        return;
    }

    // Reasoning and reply controls arrive inside SystemPromptColumn, not beside it.
    const $system = $af.find('#SystemPromptColumn');
    const $reasoning = $system.children().filter((_, element) => element.querySelector('#reasoning_auto_parse'));
    $reasoning.attr('id', 'FormattingReasoning');
    const $reply = $('<div>', { id: 'FormattingReplyControls', class: 'flex-container flexFlowColumn' });
    $system.children().filter((_, element) => element.querySelector('#custom_stopping_strings, #tokenizer, #start_reply_with')).appendTo($reply);
    // Structured Prefill is its own section, not a fold hidden inside Reply controls.
    const $prefill = $reply.find('#structured-prefill-settings').first();
    $prefill.attr('open', 'open');
    const sections = [
        {
            id: 'sb-af-context',
            title: t`Context & cleanup`,
            description: t`Story layout, spacing and unfinished sentences.`,
            icon: 'fa-align-left',
            selector: '#ContextSettings',
        },
        {
            id: 'sb-af-instruct',
            title: t`Instruct template`,
            description: t`The message markers your local model expects.`,
            icon: 'fa-code',
            selector: '#InstructSettingsColumn',
        },
        {
            id: 'sb-af-sysprompt',
            title: t`System prompt`,
            description: t`Instructions before and after the chat.`,
            icon: 'fa-feather-pointed',
            selector: '#SystemPromptColumn',
        },
        {
            id: 'sb-af-reasoning',
            title: t`Reasoning`,
            description: t`Show, recognise and reuse thinking blocks.`,
            icon: 'fa-brain',
            node: $reasoning,
        },
        {
            id: 'sb-af-replies',
            title: t`Reply controls`,
            description: t`Reply prefixes, stopping strings and token counting.`,
            icon: 'fa-comment-dots',
            node: $reply,
        },
        {
            id: 'sb-af-prefill',
            title: t`Structured Prefill`,
            description: t`Shape the first words of a reply.`,
            icon: 'fa-wand-magic-sparkles',
            node: $prefill,
        },
    ];

    const $drawersContainer = $('<div>', { class: 'sb-af-drawers flex-container flexFlowColumn gap10' });

    sections.forEach(section => {
        const $col = section.node ?? $af.find(section.selector).first();
        if ($col.length === 0) return;

        $col.detach();

        const drawer = createAdvFormattingDrawer(section.id, section.title, section.description, section.icon);
        if (section.id === 'sb-af-instruct' || section.id === 'sb-af-sysprompt') drawer.setAttribute('data-cc-null', '');
        const content = drawer.querySelector('.inline-drawer-content');

        // Remove the flex1 class so it fills the full width in stacked layout
        $col.removeClass('flex1');
        $col.addClass('wide100p sb-af-body');

        content.appendChild($col[0]);
        $drawersContainer.append(drawer);
    });

    // Replace the columns container with the stacked drawers
    $columnsContainer.replaceWith($drawersContainer);

    // The prefill controls refresh themselves when their panel opens, as they did in their old fold.
    $drawersContainer.children('#sb-af-prefill').on('inline-drawer-toggle', () => {
        $prefill[0]?.dispatchEvent(new Event('toggle'));
    });

    // Label the original preset actions rather than replacing their bound controls.
    const actions = {
        update: t`Save`, rename: t`Rename`, new: t`Save as`, restore: t`Restore`,
        import: t`Import`, export: t`Export`, delete: t`Delete`,
    };
    for (const [action, label] of Object.entries(actions)) {
        $af.find(`[data-preset-manager-${action}]`).each((_, element) => {
            element.classList.add('sb-af-preset-action');
            element.appendChild(createElement('span', { text: label }));
        });
    }
    $af.find('.sb-af-preset-action').parent('.marginLeft5').removeClass('marginLeft5');
    $af.find('#af_master_import span').text(t`Import all`);
    $af.find('#af_master_export span').text(t`Export all`);
    $af.find('#af_master_import span, #af_master_export span').removeAttr('data-i18n');

    $af.data('sb-grouped', true);
}

function buildConsoleLogsPanel() {
    const { panel, scroller } = createShellPanel({
        id: 'console-logs',
    });

    const column = createElement('div', { className: 'sb-shell-column sb-console-log-column' });
    const card = createElement('section', { className: 'sb-admin-card sb-server-card sb-console-log-card neconyan-cat-panel' });
    const header = createElement('div', { className: 'sb-admin-card-header' });
    const copy = createElement('div', { className: 'sb-admin-card-copy' });
    const title = createElement('strong', { text: 'Server logs' });
    const description = createElement('p', { text: 'Recent output from this Neconyan session. The text stays selectable while polling is paused.' });
    const statusPill = createElement('span', { className: 'sb-server-pill', text: 'Ready' });
    const actions = createElement('div', { className: 'sb-server-actions sb-console-log-actions' });
    const refreshButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Refresh', attrs: { type: 'button' } });
    const pauseButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Pause Live', attrs: { type: 'button', 'aria-pressed': 'false' } });
    const copyButton = createElement('button', { className: 'menu_button menu_button_icon sb-server-action', text: 'Copy logs', attrs: { type: 'button' } });
    const statusNote = createElement('div', { className: 'sb-server-note' });
    const copyStatus = createElement('span', { className: 'sb-console-log-copy-status', attrs: { role: 'status', 'aria-live': 'polite' } });
    const output = createElement('pre', {
        className: 'sb-server-output sb-console-log-output',
        attrs: { role: 'log', tabindex: '0', 'aria-label': 'Neconyan server console logs', 'data-i18n': '[aria-label]Neconyan server console logs', 'aria-busy': 'false' },
    });
    const verboseLoggingCard = createElement('section', { className: 'sb-admin-card sb-server-card sb-console-log-verbose-card' });
    const verboseLoggingHeader = createElement('div', { className: 'sb-admin-card-header' });
    const verboseLoggingCopy = createElement('div', { className: 'sb-admin-card-copy' });
    const verboseLoggingTitle = createElement('strong', { text: 'Verbose Debug Logging' });
    const verboseLoggingDescription = createElement('p', { text: 'Enable full debugging console output for advanced troubleshooting. Changes are saved to config.yaml and apply after a restart.' });
    const verboseLoggingStatus = createElement('span', { className: 'sb-server-inline-state', text: 'Loading…' });
    const verboseLoggingActionButton = createElement('button', {
        className: 'menu_button menu_button_icon sb-server-action interactable sb-console-log-verbose-action',
        text: 'Debug Logging: Disabled',
        attrs: { type: 'button' },
    });

    copy.append(title, description);
    header.append(copy, statusPill);
    actions.append(refreshButton, pauseButton, copyButton);
    card.append(header, actions, statusNote, copyStatus, output);
    verboseLoggingCopy.append(verboseLoggingTitle, verboseLoggingDescription);
    verboseLoggingHeader.append(verboseLoggingCopy, verboseLoggingStatus);
    verboseLoggingCard.append(verboseLoggingHeader, verboseLoggingActionButton);
    column.append(card, verboseLoggingCard);
    scroller.appendChild(column);

    const state = getConsoleLogsState();
    state.refs = {
        statusPill,
        refreshButton,
        pauseButton,
        copyButton,
        statusNote,
        copyStatus,
        output,
        verboseLoggingStatus,
        verboseLoggingActionButton,
    };

    refreshButton.addEventListener('click', () => {
        void refreshConsoleLogs({ forceFull: state.latestId === 0 });
    });
    pauseButton.addEventListener('click', toggleConsoleLogsPolling);
    copyButton.addEventListener('click', async () => {
        if (!state.entries.length) {
            return;
        }

        try {
            await copyText(output.textContent || '');
            copyStatus.textContent = 'Logs copied.';
        } catch (error) {
            copyStatus.textContent = error?.message || 'Unable to copy logs.';
        } finally {
            copyButton.focus({ preventScroll: true });
        }
    });
    verboseLoggingActionButton.addEventListener('click', () => {
        void toggleConsoleLogsVerboseLogging();
    });

    renderConsoleLogsOutput({ preserveScroll: false });
    updateConsoleLogsInteractivity();

    return {
        id: 'console-logs',
        panel,
        button: null,
        searchRoot: column,
        onActivate: () => {
            void refreshConsoleLogsConfig();
            void refreshConsoleLogs({ forceFull: getConsoleLogsState().latestId === 0 });
            scheduleConsoleLogsRefresh(0);
        },
        onDeactivate: () => {
            const state = getConsoleLogsState();
            window.clearTimeout(state.refreshTimer);
            state.refreshTimer = 0;
        },
    };
}

function updateSillyTavernImportInteractivity() {
    const state = getImporterState();
    const refs = getImporterRefs();

    if (!refs) {
        return;
    }

    setButtonDisabled(refs.folderButton, state.busy);
    setButtonDisabled(refs.syncButton, state.busy);
    setButtonDisabled(refs.zipButton, state.busy);

    if (refs.pathInput instanceof HTMLInputElement) {
        refs.pathInput.disabled = state.busy;
    }
    for (const input of refs.card.querySelectorAll('[data-import-part]')) input.disabled = state.busy;
}

function setSillyTavernImportBusy(isBusy) {
    getImporterState().busy = Boolean(isBusy);
    const refs = getImporterRefs();
    if (isBusy && refs?.progress) {
        refs.progress.hidden = false;
        refs.progress.removeAttribute('value');
        refs.progressLabel.textContent = 'Preparing import…';
    } else if (refs?.progress) {
        refs.progress.hidden = true;
        refs.progress.removeAttribute('value');
        refs.progressLabel.textContent = '';
    }
    updateSillyTavernImportInteractivity();
}

function showImportProgress({ percent, phase }) {
    const refs = getImporterRefs();
    if (!refs?.progress) return;
    refs.progress.hidden = false;
    if (percent === null) refs.progress.removeAttribute('value');
    else refs.progress.value = percent;
    refs.progressLabel.textContent = percent === null ? phase : formatLocaleSlots(translate('${0}: ${1}%', 'scoped.import.progress'), phase, percent);
}

function getExtensionSyncStatusTone(status) {
    if (status === 'shadowed') return 'neutral';

    if (status === 'failed') {
        return 'danger';
    }

    if (status === 'warning') {
        return 'warn';
    }

    return 'good';
}

function getExtensionSyncStatusLabel(status) {
    if (status === 'shadowed') return 'Retained, inactive';

    if (status === 'failed') {
        return 'Failed';
    }

    if (status === 'warning') {
        return 'Needs Attention';
    }

    return 'Ready';
}

function getExtensionSyncActivationMessage(result) {
    const shadowedCount = Number(result?.shadowedCount ?? 0) || 0;
    const syncedCount = (Number(result?.readyCount ?? 0) || 0) + (Number(result?.warningCount ?? 0) || 0);
    return [
        syncedCount > 0 ? t`Reload when you are ready to activate the synced custom extensions.` : '',
        shadowedCount > 0 ? formatInterfaceCount('import_retained', shadowedCount, { translate, getCurrentLocale }) : '',
    ].filter(Boolean).join(' ');
}

function getExtensionSyncCheckSummary(result) {
    if (result?.status === 'shadowed') return 'Neconyan uses its included version. Your imported copy is retained on disk.';
    const checks = [];
    const manifestFound = result?.checks?.manifestFound === true;
    const manifestValid = result?.checks?.manifestValid === true;
    const jsEntry = typeof result?.checks?.jsEntry === 'string' ? result.checks.jsEntry.trim() : '';
    const jsEntryExists = result?.checks?.jsEntryExists === true;
    const gitMetadataSkipped = result?.checks?.gitMetadataSkipped === true;

    checks.push(!manifestFound
        ? translate('manifest missing', 'scoped.import.manifest_missing')
        : manifestValid
            ? translate('manifest OK', 'scoped.import.manifest_ok')
            : translate('manifest invalid', 'scoped.import.manifest_invalid'));
    checks.push(jsEntry
        ? jsEntryExists
            ? formatLocaleSlots(translate('JS entry: ${0}', 'scoped.import.js_entry'), jsEntry)
            : formatLocaleSlots(translate('JS missing: ${0}', 'scoped.import.js_missing'), jsEntry)
        : translate('no JS entry', 'scoped.import.no_js'));

    if (gitMetadataSkipped) {
        checks.push(translate('git metadata skipped', 'scoped.import.git_skipped'));
    }

    return checks.join(' · ');
}

function renderSillyTavernExtensionSyncReport(reportData = null) {
    const refs = getImporterRefs();
    const report = refs?.report;
    const summary = refs?.reportSummary;
    const help = refs?.reportHelp;
    const list = refs?.reportList;
    const state = getImporterState();

    state.report = reportData;

    if (!(report instanceof HTMLElement) || !(summary instanceof HTMLElement) || !(help instanceof HTMLElement) || !(list instanceof HTMLElement)) {
        return;
    }

    if (!reportData || !Array.isArray(reportData.results) || reportData.results.length === 0) {
        report.hidden = true;
        summary.textContent = '';
        help.textContent = '';
        list.replaceChildren();
        return;
    }

    const results = reportData.results;
    const readyCount = Number(reportData.readyCount ?? 0) || 0;
    const warningCount = Number(reportData.warningCount ?? 0) || 0;
    const failedCount = Number(reportData.failedCount ?? 0) || 0;
    const syncedCount = readyCount + warningCount;
    const needsAttention = warningCount + failedCount > 0;
    const gitMetadataSkippedCount = Number(reportData.gitMetadataSkippedCount ?? 0)
        || results.filter(result => result?.checks?.gitMetadataSkipped === true).length;

    summary.textContent = reportData.message
        ? localizeMessage(reportData.message)
        : t`Synced ${syncedCount} of ${results.length} third-party extensions.`;
    help.textContent = [
        getExtensionSyncActivationMessage(reportData),
        needsAttention ? t`Review the warnings below before reloading.` : '',
        gitMetadataSkippedCount > 0 ? formatInterfaceCount('import_git_folders', gitMetadataSkippedCount, { translate, getCurrentLocale }) : '',
    ].filter(Boolean).join(' ');

    const items = results.map(result => {
        const card = createElement('article', { className: `sb-import-report-item is-${result?.status || 'warning'}` });
        const header = createElement('div', { className: 'sb-import-report-item-header' });
        const titleGroup = createElement('div', { className: 'sb-import-report-item-title' });
        const title = createElement('strong', { text: result?.displayName || result?.name || 'Unknown extension' });
        const metaParts = [];

        if (result?.version) {
            metaParts.push(`v${result.version}`);
        }

        if (result?.author) {
            metaParts.push(result.author);
        }

        const meta = createElement('small', {
            className: 'sb-import-report-item-meta',
            text: metaParts.join(' • '),
        });
        const pill = createElement('span', { className: 'sb-server-pill' });

        setServerAdminPill(pill, getExtensionSyncStatusLabel(result?.status), getExtensionSyncStatusTone(result?.status));
        titleGroup.append(title);

        if (metaParts.length > 0) {
            titleGroup.append(meta);
        }

        header.append(titleGroup, pill);

        const body = createElement('div', { className: 'sb-import-report-item-body' });
        const copiedFiles = Number(result?.copiedFiles ?? 0) || 0;
        const extensionName = result?.name || 'extension';
        const statusLine = createElement('p', {
            className: 'sb-import-report-item-copy',
            text: result?.status === 'failed'
                ? (result?.error || 'This extension could not be synced.')
                : formatInterfaceCount('import_copied', copiedFiles, { translate, getCurrentLocale }, extensionName),
        });
        const checksLine = createElement('p', {
            className: 'sb-import-report-item-checks',
            text: getExtensionSyncCheckSummary(result),
        });

        body.append(statusLine, checksLine);

        if (Array.isArray(result?.warnings) && result.warnings.length > 0) {
            const warningList = createElement('ul', { className: 'sb-import-report-warnings' });

            for (const warning of result.warnings) {
                warningList.appendChild(createElement('li', { text: warning }));
            }

            body.appendChild(warningList);
        }

        card.append(header, body);
        return card;
    });

    list.replaceChildren(...items);
    report.hidden = false;
}

function logSillyTavernExtensionSyncReport(reportData) {
    if (!reportData || !Array.isArray(reportData.results)) {
        return;
    }

    console.groupCollapsed(`[Neconyan] Third-party extension sync report (${reportData.results.length})`);
    console.table(reportData.results.map(result => ({
        name: result?.name || '',
        displayName: result?.displayName || '',
        status: result?.status || '',
        copiedFiles: Number(result?.copiedFiles ?? 0) || 0,
        manifestFound: result?.checks?.manifestFound === true,
        manifestValid: result?.checks?.manifestValid === true,
        jsEntry: result?.checks?.jsEntry || '',
        jsEntryExists: result?.checks?.jsEntryExists === true,
        gitMetadataSkipped: result?.checks?.gitMetadataSkipped === true,
        warningCount: Array.isArray(result?.warnings) ? result.warnings.length : 0,
        error: result?.error || '',
    })));
    console.groupEnd();
}

function selectedAccountImportParts(refs) {
    const parts = Array.from(refs.card.querySelectorAll('[data-import-part]:checked'), input => input.value);
    if (!parts.length) {
        setServerAdminMessage(refs.note, 'Choose at least one library to import: chats, personas, character cards, lorebooks or blank stories.', 'warn');
        toastr.warning('Choose at least one library to import.', 'Import SillyTavern');
        return null;
    }
    return parts;
}

function accountImportPartNames(parts) {
    const labels = { chats: translate('chats'), personas: translate('personas'), characters: translate('character cards'), lorebooks: translate('lorebooks'), stories: translate('blank stories') };
    return parts.map(part => labels[part]).join(', ');
}

function confirmAccountImport(parts, question) {
    return window.confirm(parts.includes('stories') ? `${question}\n\n${t`Blank stories already in this account are kept, not replaced.`}` : question);
}

async function handleSillyTavernFolderImport() {
    const refs = getImporterRefs();

    if (!refs?.pathInput || getImporterState().busy) {
        return;
    }

    const sourcePath = refs.pathInput.value.trim();

    if (!sourcePath) {
        setServerAdminMessage(refs.note, 'Paste the path to your SillyTavern folder or user data folder first.', 'warn');
        toastr.warning('Paste a SillyTavern folder path first.', 'Import SillyTavern');
        refs.pathInput.focus({ preventScroll: true });
        return;
    }

    const parts = selectedAccountImportParts(refs);
    if (!parts) return;
    const confirmed = confirmAccountImport(parts, t`Import ${accountImportPartNames(parts)} from this folder?\n\n${sourcePath}\n\nMatching files in the selected libraries will be replaced. Unselected libraries, other account settings, themes, presets and bookkeeping files are left out. A report will list files left out before you reload.`);
    if (!confirmed) {
        return;
    }

    setSillyTavernImportBusy(true);
    renderSillyTavernExtensionSyncReport(null);
    setServerAdminMessage(refs.note, 'Importing folder data… This may take a moment for larger libraries.');

    try {
        const { importAccountData, describeAccountImportSkips, mountAccountImportReportDownload } = await import('./account-import.js');
        const { result } = await importAccountData({ mode: 'folder', content: 'core', parts, path: sourcePath }, { onProgress: showNativeImportProgress });

        if (showSkippedImportFiles(refs, t`Folder import finished.`, describeAccountImportSkips(result), result, mountAccountImportReportDownload)) {
            return;
        }

        setServerAdminMessage(refs.note, result?.message || 'Folder import finished. Reloading…', 'good');
        toastr.success(result?.message || 'Folder import finished. Reloading…', 'Import SillyTavern');
        await wait(700);
        globalThis.NeconyanCrashDiagnostics?.noteReload?.({ reason: 'import-finished' });
        location.reload();
    } catch (error) {
        console.error('Failed to import SillyTavern folder.', error);
        setServerAdminMessage(refs.note, error.message || 'Could not import from that folder path.', 'danger');
        toastr.error(error.message || 'Could not import from that folder path.', 'Import SillyTavern');
    } finally {
        setSillyTavernImportBusy(false);
    }
}

async function handleSillyTavernExtensionSync() {
    const refs = getImporterRefs();

    if (!refs?.pathInput || getImporterState().busy) {
        return;
    }

    const sourcePath = refs.pathInput.value.trim();

    if (!sourcePath) {
        setServerAdminMessage(refs.note, 'Paste the path to your existing SillyTavern folder before syncing extensions.', 'warn');
        toastr.warning('Paste a SillyTavern folder path first.', 'Sync Extensions');
        refs.pathInput.focus({ preventScroll: true });
        return;
    }

    const confirmed = window.confirm(t`Sync third-party extensions from this SillyTavern folder into the current Neconyan account?\n\n${sourcePath}\n\nMatching extension folders will be replaced. Neconyan will show a detailed report instead of reloading immediately.`);
    if (!confirmed) {
        return;
    }

    setSillyTavernImportBusy(true);
    renderSillyTavernExtensionSyncReport(null);
    setServerAdminMessage(refs.note, 'Syncing third-party extensions… Neconyan will validate each one and show a report when it finishes.');

    try {
        const { importAccountData } = await import('./account-import.js');
        const { result } = await importAccountData({ mode: 'extensions', path: sourcePath }, { onProgress: showNativeImportProgress });
        const warningCount = Number(result?.warningCount ?? 0) || 0;
        const failedCount = Number(result?.failedCount ?? 0) || 0;
        const needsAttention = warningCount + failedCount > 0;
        const gitMetadataSkippedCount = Number(result?.gitMetadataSkippedCount ?? 0) || 0;
        const gitMetadataNote = gitMetadataSkippedCount > 0
            ? formatInterfaceCount('import_git_extensions', gitMetadataSkippedCount, { translate, getCurrentLocale })
            : '';
        const finished = result?.message
            ? localizeMessage(result.message)
            : needsAttention ? t`Extension sync finished with warnings.` : t`Extension sync finished.`;
        const message = [
            finished,
            getExtensionSyncActivationMessage(result),
            needsAttention ? t`Review the report below before reloading.` : gitMetadataNote,
        ].filter(Boolean).join(' ');
        const tone = failedCount > 0 ? 'danger' : warningCount > 0 ? 'warn' : 'good';

        renderSillyTavernExtensionSyncReport(result);
        logSillyTavernExtensionSyncReport(result);
        setServerAdminMessage(refs.note, message, tone);

        if (failedCount > 0) {
            toastr.error(result?.message || 'Some extensions could not be synced.', 'Sync Extensions');
        } else if (warningCount > 0) {
            toastr.warning(result?.message || 'Extension sync finished with warnings.', 'Sync Extensions');
        } else {
            toastr.success(result?.message || 'Extension sync finished.', 'Sync Extensions');
        }
    } catch (error) {
        console.error('Failed to sync SillyTavern third-party extensions.', error);
        setServerAdminMessage(refs.note, error.message || 'Could not sync third-party extensions from that folder.', 'danger');
        toastr.error(error.message || 'Could not sync third-party extensions from that folder.', 'Sync Extensions');
    } finally {
        setSillyTavernImportBusy(false);
    }
}

async function handleSillyTavernZipImport(file) {
    const refs = getImporterRefs();

    if (!(file instanceof File || typeof file?.nativeToken === 'string') || getImporterState().busy || !refs) {
        return;
    }

    const parts = selectedAccountImportParts(refs);
    if (!parts) { refs.zipFileInput.value = ''; return; }
    const confirmed = confirmAccountImport(parts, t`Import ${accountImportPartNames(parts)} from this backup ZIP?\n\n${file.name}\n\nMatching files in the selected libraries will be replaced. Unselected libraries, other account settings, themes, presets and bookkeeping files are left out. A report will list files left out before you reload.`);
    if (!confirmed) {
        if (refs.zipFileInput instanceof HTMLInputElement) {
            refs.zipFileInput.value = '';
        }

        return;
    }

    setSillyTavernImportBusy(true);
    renderSillyTavernExtensionSyncReport(null);
    setServerAdminMessage(refs.note, 'Importing backup ZIP… This may take a moment for larger libraries.');

    try {
        const { importAccountData, describeAccountImportSkips, mountAccountImportReportDownload } = await import('./account-import.js');
        const { result } = await importAccountData({ mode: 'zip', content: 'core', parts }, { file, onProgress: showNativeImportProgress });

        if (showSkippedImportFiles(refs, t`Backup ZIP imported.`, describeAccountImportSkips(result), result, mountAccountImportReportDownload)) {
            return;
        }

        setServerAdminMessage(refs.note, result?.message || 'Backup ZIP imported. Reloading…', 'good');
        toastr.success(result?.message || 'Backup ZIP imported. Reloading…', 'Import SillyTavern');
        await wait(700);
        globalThis.NeconyanCrashDiagnostics?.noteReload?.({ reason: 'import-finished' });
        location.reload();
    } catch (error) {
        console.error('Failed to import SillyTavern backup ZIP.', error);
        setServerAdminMessage(refs.note, error.message || 'Could not import that backup ZIP.', 'danger');
        toastr.error(error.message || 'Could not import that backup ZIP.', 'Import SillyTavern');
    } finally {
        if (refs.zipFileInput instanceof HTMLInputElement) {
            refs.zipFileInput.value = '';
        }

        setSillyTavernImportBusy(false);
    }
}

/**
 * Keeps deliberate exclusions and damaged files on screen instead of reloading straight away.
 * @returns {boolean} True when files were skipped and the list is showing.
 */
function showSkippedImportFiles(refs, heading, skips, result, mountReportDownload) {
    if (!skips) {
        return false;
    }

    const count = Number(result?.skippedCount) || 0;
    console.info('Account import files left out.', { excluded: result?.excluded, skipped: result?.skipped });
    setServerAdminMessage(refs.note, `${heading}\n\n${skips}`, count ? 'warn' : 'good');
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'menu_button';
    reload.textContent = 'Reload to use the imported data';
    reload.style.whiteSpace = 'normal'; // Longer languages need a second line on a phone.
    reload.addEventListener('click', () => {
        globalThis.NeconyanCrashDiagnostics?.noteReload?.({ reason: 'import-finished' });
        location.reload();
    });
    refs.note.append('\n', reload);
    mountReportDownload(refs.note, result);
    if (count) toastr.warning(formatInterfaceCount('import_failed_toast', count, { translate, getCurrentLocale }), 'Import SillyTavern');
    else toastr.success('Selected libraries imported. Review the files left out before reloading.', 'Import SillyTavern');
    return true;
}

function showNativeImportProgress(progress) {
    const total = Number(progress?.total) || 0;
    const completed = Math.min(total, Math.max(0, Number(progress?.completed) || 0));
    const stage = progress?.stage ? localizeMessage(progress.stage) : t`Preparing account import`;
    showImportProgress({ percent: null, phase: total ? formatLocaleSlots(translate('${0} (${1} of ${2})', 'scoped.import.stage_count'), stage, completed, total) : stage });
}

function injectSillyTavernImportCard() {
    const importOutlet = document.getElementById('sb-import-tools-outlet');
    const themeBlock = document.getElementById('UI-presets-block');
    const cardHost = importOutlet instanceof HTMLElement
        ? importOutlet
        : themeBlock;
    if (!(cardHost instanceof HTMLElement)) {
        return;
    }

    const existingCard = document.getElementById('sb-import-card');
    if (existingCard instanceof HTMLElement) {
        if (cardHost.firstElementChild !== existingCard) {
            cardHost.prepend(existingCard);
        }

        return;
    }

    const card = createElement('section', { id: 'sb-import-card', className: 'sb-admin-card sb-import-card' });
    const header = createElement('div', { className: 'sb-admin-card-header' });
    const copy = createElement('div', { className: 'sb-admin-card-copy' });
    const title = createElement('strong', { text: 'Import Your SillyTavern Setup' });
    const description = createElement('p', { text: 'Choose which chats, personas, character cards and lorebooks to bring over from a SillyTavern or SillyBunny folder or backup ZIP. Other account settings stay as they are. Files left out are listed after the import.' });
    const badge = createElement('span', { className: 'sb-server-pill', text: 'Easy Import' });
    copy.append(title, description);
    header.append(copy, badge);

    const choicesTitle = createElement('strong', { text: 'Choose what to import' });
    const hintRow = createElement('div', { className: 'sb-import-hints', attrs: { role: 'group', 'aria-label': 'Choose what to import' } });
    for (const [value, text] of [['chats', 'Chats'], ['personas', 'Personas'], ['characters', 'Character cards'], ['lorebooks', 'Lorebooks'], ['stories', 'Blank stories']]) {
        const label = createElement('label', { className: 'sb-import-chip' });
        const input = createElement('input', { attrs: { type: 'checkbox', value, 'data-import-part': value } });
        input.checked = value !== 'stories';
        label.append(input, createElement('span', { text }));
        hintRow.appendChild(label);
    }
    // The class only lends its look: it marks file names, which are never translated, so the sentence names its own key.
    const storiesCaption = 'Blank stories come from a Neconyan backup, with their cast, ideas and own lorebook. Ones already here are kept.';
    const storiesNote = createElement('small', { className: 'sb-import-file-name', text: storiesCaption, attrs: { 'data-i18n': storiesCaption } });

    const grid = createElement('div', { className: 'sb-import-grid' });
    const folderPane = createElement('div', { className: 'sb-import-pane' });
    const folderTitle = createElement('strong', { text: 'Import From Folder Path' });
    const folderBody = createElement('p', { text: 'Paste the path to your SillyTavern install, its data folder, or the user folder you want to import. Import the selected libraries, or use Sync Extensions separately.' });
    const pathRow = createElement('div', { className: 'sb-import-path-row' });
    const actionRow = createElement('div', { className: 'sb-import-action-row' });
    const pathInput = createElement('input', {
        id: 'sb-import-path-input',
        className: 'text_pole sb-import-path-input',
        attrs: {
            type: 'text',
            placeholder: '/path/to/SillyTavern',
            'aria-label': 'SillyTavern folder path',
            autocomplete: 'off',
            spellcheck: 'false',
            title: 'You can paste a full SillyTavern install path, its data folder, or a specific user folder.',
        },
    });
    const folderButton = createElement('button', {
        className: 'menu_button menu_button_icon sb-server-action menu_button_primary',
        attrs: { type: 'button' },
        html: '<i class="fa-solid fa-folder-open" aria-hidden="true"></i><span>Import Folder</span>',
    });
    const syncButton = createElement('button', {
        className: 'menu_button menu_button_icon sb-server-action',
        attrs: { type: 'button' },
        html: '<i class="fa-solid fa-puzzle-piece" aria-hidden="true"></i><span>Sync Extensions</span>',
    });
    pathRow.append(pathInput);
    actionRow.append(folderButton, syncButton);
    folderPane.append(folderTitle, folderBody, pathRow, actionRow);

    const zipPane = createElement('div', { className: 'sb-import-pane' });
    const zipTitle = createElement('strong', { text: 'Import From Backup ZIP' });
    const zipBody = createElement('p', { text: 'Choose a SillyTavern or SillyBunny backup ZIP. Only the libraries ticked above are imported. Chats include group chats and attachments.' });
    const zipButton = createElement('button', {
        className: 'menu_button menu_button_icon sb-server-action menu_button_primary',
        attrs: { type: 'button' },
        html: '<i class="fa-solid fa-file-zipper" aria-hidden="true"></i><span>Import Backup ZIP</span>',
    });
    const zipFileInput = createElement('input', {
        id: 'sb-import-zip-input',
        className: 'sb-import-file-input',
        attrs: {
            type: 'file',
            accept: '.zip,application/zip,application/x-zip-compressed',
            'aria-label': 'Choose a SillyTavern backup ZIP',
        },
    });
    const zipFileName = createElement('small', { className: 'sb-import-file-name' });
    const showZipFileName = name => {
        // Built before the translations load, so the caption needs its key; a file name must never stand under that key.
        if (name) zipFileName.removeAttribute('data-i18n');
        else zipFileName.setAttribute('data-i18n', 'No ZIP selected yet.');
        zipFileName.textContent = name || t`No ZIP selected yet.`;
    };
    showZipFileName('');
    zipPane.append(zipTitle, zipBody, zipButton, zipFileInput, zipFileName);

    const note = createElement('div', {
        className: 'sb-server-note sb-import-note',
        text: 'Matching files in selected libraries are replaced. If Personas is ticked, persona names and descriptions are merged into your current settings. Other preferences, API keys, presets, themes and bookkeeping files are not imported. Review the files left out before reloading.',
    });
    const report = createElement('section', {
        className: 'sb-import-report',
        attrs: { 'aria-live': 'polite' },
    });
    const reportHeader = createElement('div', { className: 'sb-import-report-header' });
    const reportTitle = createElement('strong', { text: 'Third-Party Extension Sync Report' });
    const reportSummary = createElement('p', { className: 'sb-import-report-summary' });
    const reportHelp = createElement('p', { className: 'sb-import-report-help' });
    const reportList = createElement('div', { className: 'sb-import-report-list' });

    reportHeader.append(reportTitle);
    report.append(reportHeader, reportSummary, reportHelp, reportList);
    report.hidden = true;

    grid.append(folderPane, zipPane);
    const progressLabel = createElement('div', { id: 'sb-import-progress-label', attrs: { role: 'status', 'aria-live': 'polite' } });
    const progress = createElement('progress', { attrs: { max: '100', 'aria-labelledby': 'sb-import-progress-label' } });
    progress.hidden = true;
    progress.style.width = '100%';
    card.append(header, choicesTitle, hintRow, storiesNote, grid, progressLabel, progress, note, report);
    cardHost.prepend(card);

    // This card is built before the language has arrived, and later repairs miss captions with a value in them.
    void Promise.all([import('./roleplay-recovery-ui.js'), localeReady]).then(([module]) => module.mountRoleplayRecovery(cardHost))
        .catch(error => console.error('Could not load transferred-data repair:', error));

    getImporterState().refs = {
        progress,
        progressLabel,
        card,
        pathInput,
        folderButton,
        syncButton,
        zipButton,
        zipFileInput,
        zipFileName,
        note,
        report,
        reportSummary,
        reportHelp,
        reportList,
    };

    void import('./account-import.js').then(module => module.mountSavedAccountImports(card, {
        onBusy: setSillyTavernImportBusy,
        onResult: result => {
            renderSillyTavernExtensionSyncReport(result.mode === 'extensions' ? result : null);
            if (result.mode === 'extensions') logSillyTavernExtensionSyncReport(result);
        },
    })).catch(error => setServerAdminMessage(note, error.message, 'danger'));

    folderButton.addEventListener('click', handleSillyTavernFolderImport);
    syncButton.addEventListener('click', handleSillyTavernExtensionSync);
    pathInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            void handleSillyTavernFolderImport();
        }
    });

    zipButton.addEventListener('click', async () => {
        if (!readNativeHostGlobal('webkit')?.messageHandlers?.neconyanImport) {
            zipFileInput.click();
            return;
        }

        // The iPhone app picks the ZIP itself so the import can carry on after leaving the app.
        try {
            const { pickNativeArchive } = await import('./account-import.js');
            const archive = await pickNativeArchive();
            showZipFileName(archive?.name);
            if (archive) {
                void handleSillyTavernZipImport(archive);
            }
        } catch (error) {
            setServerAdminMessage(note, error.message || 'Could not open the ZIP picker.', 'danger');
        }
    });
    zipFileInput.addEventListener('change', () => {
        const [file] = Array.from(zipFileInput.files ?? []);
        showZipFileName(file?.name);

        if (file) {
            void handleSillyTavernZipImport(file);
        }
    });

    updateSillyTavernImportInteractivity();
}

function createThemeSettingsDrawer({ id, title, content, className = '', settingsTab = 'appearance', searchAliases = '' }) {
    const drawer = createElement('section', {
        id,
        className: `inline-drawer sb-theme-settings-drawer ${className}`.trim(),
        attrs: {
            'data-settings-tab': settingsTab,
        },
    });
    if (searchAliases) {
        drawer.dataset.sbSearchAliases = searchAliases;
    }
    const header = createElement('div', { className: 'inline-drawer-toggle inline-drawer-header' });
    const heading = createElement('strong', { text: title });
    const icon = createElement('div', { className: 'fa-solid fa-circle-chevron-down inline-drawer-icon down' });
    const body = createElement('div', { className: 'inline-drawer-content sb-theme-settings-drawer-body' });
    body.style.display = 'none';

    header.append(heading);
    header.append(icon);
    body.append(...content);
    drawer.append(header, body);
    return drawer;
}

function createThemeSliderGroup({ title, valueId, inputId, value, min, max, step, ariaLabel, caption, onInput, className = '' }) {
    const sliderGroup = createElement('div', { className: `sb-theme-slider-group ${className}`.trim() });
    const sliderHeader = createElement('div', { className: 'sb-theme-slider-header' });
    const sliderTitle = createElement('strong', { text: title });
    const sliderValue = createElement('span', { id: valueId, className: 'sb-theme-slider-value' });
    const sliderInput = createElement('input', {
        id: inputId,
        className: 'sb-theme-slider-input',
        attrs: {
            type: 'range',
            min: String(min),
            max: String(max),
            step: String(step),
            value: String(value),
            'aria-label': ariaLabel,
        },
    });
    const sliderCaption = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: caption,
    });

    sliderHeader.append(sliderTitle, sliderValue);
    sliderGroup.append(sliderHeader, sliderInput, sliderCaption);
    sliderInput.addEventListener('input', event => onInput(event.currentTarget?.value));

    return sliderGroup;
}

const NN_PANEL_LOOK_SURFACE_COPY = Object.freeze({
    message: Object.freeze({ title: 'Messages', opacity: 'Message opacity', blur: 'Message blur' }),
    home: Object.freeze({ title: 'Home cards', opacity: 'Home card opacity', blur: 'Home card blur' }),
    side: Object.freeze({ title: 'Side panels', opacity: 'Side panel opacity', blur: 'Side panel blur' }),
});
let panelLookUiStyle = null;

function createPanelLookSlider({ id, title, min, max, step, ariaLabel, onInput, resetLabel = '', onReset = null }) {
    const group = createElement('div', { id: `${id}-group`, className: 'sb-theme-slider-group sb-panel-look-slider' });
    const header = createElement('div', { className: 'sb-theme-slider-header' });
    const label = createElement('label', { text: title, attrs: { for: `${id}-input` } });
    const value = createElement('span', { id: `${id}-value`, className: 'sb-theme-slider-value', attrs: { 'aria-hidden': 'true' } });
    header.append(label, value);
    if (onReset) {
        const reset = createElement('button', {
            id: `${id}-reset`,
            className: 'menu_button sb-panel-look-reset',
            text: 'Reset',
            attrs: { type: 'button', 'aria-label': resetLabel, title: resetLabel },
        });
        reset.addEventListener('click', onReset);
        header.append(reset);
    }
    const input = createElement('input', {
        id: `${id}-input`,
        className: 'sb-theme-slider-input',
        attrs: { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': ariaLabel },
    });
    input.addEventListener('input', event => onInput(Number(event.currentTarget?.value)));
    group.append(header, input);
    return group;
}

function createPanelLookControls() {
    const opacity = createPanelLookSlider({
        id: 'sb-panel-opacity',
        title: 'Panel opacity',
        min: 0,
        max: NN_PANEL_LOOK.knobSteps,
        step: 1,
        ariaLabel: 'Panel opacity',
        onInput: value => setPanelLook(null, { position: panelLookIndexToPosition(value, getPanelLook().knob.mark) }),
        resetLabel: 'Reset Panel opacity to this style\'s default',
        onReset: () => resetPanelLook(null, 'opacity'),
    });
    const scale = createElement('div', { className: 'sb-panel-look-scale', attrs: { 'aria-hidden': 'true' } });
    scale.append(
        createElement('span', { className: 'sb-panel-look-tick', attrs: { 'aria-hidden': 'true' } }),
        createElement('span', { text: translate('Clear', 'scoped.panel_opacity.clear'), attrs: { 'data-i18n': 'scoped.panel_opacity.clear' } }),
        createElement('span', { text: 'Solid' }),
    );
    const opacityCaption = createElement('p', { id: 'sb-panel-opacity-caption', className: 'sb-theme-slider-caption' });
    opacity.append(scale, opacityCaption);

    const blur = createPanelLookSlider({
        id: 'sb-panel-blur',
        title: 'Panel blur',
        ...NN_PANEL_LOOK.blur,
        ariaLabel: 'Panel blur',
        onInput: value => setPanelLook(null, { blur: value }),
        resetLabel: 'Reset Panel blur to this style\'s default',
        onReset: () => resetPanelLook(null, 'blur'),
    });
    blur.append(createElement('p', { id: 'sb-panel-blur-caption', className: 'sb-theme-slider-caption' }));

    const disclosure = createElement('button', {
        id: 'sb-panel-surfaces-toggle',
        className: 'menu_button sb-panel-look-disclosure',
        attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'sb-panel-surfaces' },
    });
    disclosure.append(
        createElement('i', { className: 'fa-solid fa-chevron-down', attrs: { 'aria-hidden': 'true' } }),
        createElement('span', { text: 'Separate surfaces' }),
    );
    const surfaces = createElement('div', { id: 'sb-panel-surfaces', className: 'sb-panel-look-surfaces' });
    surfaces.hidden = true;
    disclosure.addEventListener('click', () => {
        const open = disclosure.getAttribute('aria-expanded') !== 'true';
        disclosure.setAttribute('aria-expanded', String(open));
        surfaces.hidden = !open;
    });
    for (const surface of NN_PANEL_SURFACES) {
        const copy = NN_PANEL_LOOK_SURFACE_COPY[surface];
        const group = createElement('section', { id: `sb-panel-${surface}`, className: 'sb-panel-look-surface', attrs: { 'aria-labelledby': `sb-panel-${surface}-title` } });
        const head = createElement('div', { className: 'sb-panel-look-surface-head' });
        head.append(
            createElement('strong', { id: `sb-panel-${surface}-title`, text: copy.title }),
            createElement('span', { id: `sb-panel-${surface}-separate`, className: 'sb-panel-look-badge', text: 'Set separately' }),
        );
        const useMain = createElement('button', {
            id: `sb-panel-${surface}-use-main`,
            className: 'menu_button sb-panel-look-use-main',
            text: 'Use main settings',
            attrs: { type: 'button' },
        });
        useMain.addEventListener('click', () => resetPanelLook(surface, null));
        head.append(useMain);
        group.append(
            head,
            createPanelLookSlider({
                id: `sb-panel-${surface}-opacity`,
                title: 'Opacity',
                ...NN_PANEL_LOOK.opacity,
                ariaLabel: copy.opacity,
                onInput: value => setPanelLook(surface, { opacity: value }),
            }),
            createPanelLookSlider({
                id: `sb-panel-${surface}-blur`,
                title: 'Blur',
                ...NN_PANEL_LOOK.blur,
                ariaLabel: copy.blur,
                onInput: value => setPanelLook(surface, { blur: value }),
            }),
        );
        if (surface === 'side') {
            group.append(createElement('p', {
                id: 'sb-panel-side-phone-note',
                className: 'sb-theme-slider-caption sb-mobile-only-setting',
                text: 'On phones, side panels start solid and change only here.',
            }));
        }
        surfaces.append(group);
    }

    const outline = createElement('section', { id: 'sb-panel-outline', className: 'sb-panel-look-outline', attrs: { 'aria-labelledby': 'sb-panel-outline-title' } });
    const outlineChoice = createMobileNavChoice({
        id: 'sb-panel-outline-input',
        type: 'checkbox',
        value: 'letter-outline',
        label: 'Letter outline',
        icon: 'fa-font',
        onChange: input => setTextOutline({ on: input.checked }),
    });
    const width = createPanelLookSlider({
        id: 'sb-panel-outline-width',
        title: 'Thickness',
        min: NN_TEXT_OUTLINE.min,
        max: NN_TEXT_OUTLINE.max,
        step: NN_TEXT_OUTLINE.step,
        ariaLabel: 'Thickness',
        onInput: value => setTextOutline({ width: value }),
    });
    const colours = createElement('fieldset', { id: 'sb-panel-outline-colour', className: 'sb-panel-look-colours' });
    colours.append(createElement('legend', { text: 'Outline colour' }));
    for (const [colour, text, key] of [['auto', 'Auto (panel colour)'], ['light', translate('Light', 'scoped.outline_colour.light'), 'scoped.outline_colour.light'], ['dark', translate('Dark', 'scoped.outline_colour.dark'), 'scoped.outline_colour.dark']]) {
        const option = createElement('label', { className: 'sb-panel-look-colour' });
        const radio = createElement('input', { attrs: { type: 'radio', name: 'sb-panel-outline-colour', value: colour } });
        radio.addEventListener('change', () => {
            if (radio.checked) setTextOutline({ colour });
        });
        option.append(radio, createElement('span', { text, attrs: key ? { 'data-i18n': key } : {} }));
        colours.append(option);
    }
    outline.append(
        createElement('strong', { id: 'sb-panel-outline-title', text: 'Letter outline' }),
        outlineChoice,
        createElement('p', { className: 'sb-theme-slider-caption', text: 'Adds a thin edge around text on messages and Home cards so it stands out from busy wallpaper.' }),
        width,
        colours,
    );
    return [opacity, blur, disclosure, surfaces, outline];
}

// Steps are counted on each side of the mark: the left side has `mark` steps, the right side `steps - mark`.
function formatPanelLookKnob(index, mark) {
    const steps = NN_PANEL_LOOK.knobSteps;
    if (index === mark) return t`Style default`;
    if (index <= 0) return t`Fully clear`;
    if (index >= steps) return t`Fully solid`;
    if (index < mark) {
        const step = mark - index;
        const of = mark;
        return t`Clearer, step ${step} of ${of}`;
    }
    const step = index - mark;
    const of = steps - mark;
    return t`More solid, step ${step} of ${of}`;
}

function updatePanelLookUi() {
    const opacityInput = document.getElementById('sb-panel-opacity-input');
    if (!(opacityInput instanceof HTMLInputElement) || !nnState.panelLook) {
        return;
    }
    const look = getPanelLook();
    const entry = look.stored;
    const noBlur = document.body.classList.contains('no-blur');
    const setText = (id, text) => {
        const element = document.getElementById(id);
        if (element && element.textContent !== text) element.textContent = text;
    };
    const setDisabled = (id, disabled) => {
        const element = document.getElementById(id);
        if (element) element.disabled = disabled;
    };
    const setValue = (input, value) => {
        if (input instanceof HTMLInputElement && document.activeElement !== input) input.value = String(value);
    };

    const mainSurfaces = look.mainSurfaces;
    const { mark, index, steps } = look.knob;
    const readout = formatPanelLookKnob(index, mark);
    setValue(opacityInput, index);
    opacityInput.setAttribute('aria-valuetext', readout);
    opacityInput.disabled = mainSurfaces.length === 0;
    setText('sb-panel-opacity-value', readout);
    document.getElementById('sb-panel-opacity-group')?.style.setProperty('--sb-panel-mark', formatPanelLookNumber(mark / steps));
    const separate = NN_PANEL_SURFACES.filter(surface => panelLookHasOwnOpacity(entry[surface]) || Number.isFinite(entry[surface]?.blur));
    setText('sb-panel-opacity-caption', mainSurfaces.length === 0 ? t`Every surface is set separately.`
        : separate.length ? t`Surfaces set separately keep their own values.` : '');
    setDisabled('sb-panel-opacity-reset', !Number.isFinite(entry.position) && !NN_PANEL_SURFACES.some(surface => panelLookHasOwnOpacity(entry[surface])));

    const blurInput = document.getElementById('sb-panel-blur-input');
    const blurValue = Number.isFinite(entry.blur) ? entry.blur : look.defaults.home.blur;
    setValue(blurInput, blurValue);
    blurInput?.setAttribute('aria-valuetext', t`${blurValue} px`);
    setText('sb-panel-blur-value', t`${blurValue} px`);
    setDisabled('sb-panel-blur-input', noBlur);
    setText('sb-panel-blur-caption', noBlur ? t`Blur is off while No Blur Effect is on.` : t`Softens the wallpaper behind see-through panels. Solid panels are not blurred.`);
    setDisabled('sb-panel-blur-reset', !Number.isFinite(entry.blur) && !NN_PANEL_SURFACES.some(surface => Number.isFinite(entry[surface]?.blur)));

    for (const surface of NN_PANEL_SURFACES) {
        const own = entry[surface] || {};
        const isSeparate = separate.includes(surface);
        const opacityPercent = Math.round(look.resolved[surface].opacity * 100);
        const surfaceBlur = Math.round(look.resolved[surface].blur);
        const surfaceOpacityInput = document.getElementById(`sb-panel-${surface}-opacity-input`);
        setValue(surfaceOpacityInput, Number.isFinite(own.opacity) ? own.opacity : opacityPercent);
        surfaceOpacityInput?.setAttribute('aria-valuetext', `${opacityPercent}%`);
        setText(`sb-panel-${surface}-opacity-value`, `${opacityPercent}%`);
        const surfaceBlurInput = document.getElementById(`sb-panel-${surface}-blur-input`);
        setValue(surfaceBlurInput, Number.isFinite(own.blur) ? own.blur : surfaceBlur);
        surfaceBlurInput?.setAttribute('aria-valuetext', t`${surfaceBlur} px`);
        setText(`sb-panel-${surface}-blur-value`, t`${surfaceBlur} px`);
        setDisabled(`sb-panel-${surface}-blur-input`, noBlur);
        const badge = document.getElementById(`sb-panel-${surface}-separate`);
        if (badge) badge.hidden = !isSeparate;
        setDisabled(`sb-panel-${surface}-use-main`, !isSeparate);
    }

    const toggle = document.getElementById('sb-panel-surfaces-toggle');
    const surfaces = document.getElementById('sb-panel-surfaces');
    if (toggle && surfaces && panelLookUiStyle !== look.style) {
        panelLookUiStyle = look.style;
        if (separate.length) {
            toggle.setAttribute('aria-expanded', 'true');
            surfaces.hidden = false;
        }
    }

    const outline = look.outline.effective;
    const outlineInput = document.getElementById('sb-panel-outline-input');
    if (outlineInput instanceof HTMLInputElement) outlineInput.checked = outline.on;
    const widthInput = document.getElementById('sb-panel-outline-width-input');
    setValue(widthInput, outline.width);
    widthInput?.setAttribute('aria-valuetext', t`${outline.width} px`);
    setText('sb-panel-outline-width-value', t`${outline.width} px`);
    setDisabled('sb-panel-outline-width-input', !outline.on);
    for (const radio of document.querySelectorAll('input[name="sb-panel-outline-colour"]')) {
        radio.checked = radio.value === outline.colour;
        radio.disabled = !outline.on;
    }
    document.getElementById('sb-panel-outline-colour')?.toggleAttribute('disabled', !outline.on);
}

function createTopbarLabelOption(mode, part) {
    const inputId = `sb-topbar-label-${mode}-${part.id}`;
    const option = createElement('label', {
        className: 'sb-topbar-label-option',
        attrs: {
            for: inputId,
        },
    });
    const checkbox = createElement('input', {
        id: inputId,
        className: 'sb-topbar-label-checkbox',
        attrs: {
            type: 'checkbox',
            'data-sb-topbar-label-mode': mode,
            'data-sb-topbar-label-part': part.id,
        },
    });
    const copy = createElement('span', { className: 'sb-topbar-label-option-copy' });
    const title = createElement('strong', { text: part.label });
    const description = createElement('small', { text: part.description });

    checkbox.addEventListener('change', event => {
        const input = event.currentTarget;
        const isChecked = input instanceof HTMLInputElement ? input.checked : false;

        if (mode === 'mobile') {
            setMobileTopbarLabelPart(part.id, isChecked);
        } else {
            setDesktopTopbarLabelPart(part.id, isChecked);
        }
    });

    copy.append(title, description);
    option.append(checkbox, copy);
    return option;
}

function createSleeperCoatSettingsGroup() {
    const group = createElement('div', { className: 'sb-sleeper-coat-setting sb-interface-settings-group' });
    const caption = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: 'Choose the sleeping cat on your messages and the one on character messages, or start from a ready-made pair. Any coat works on either side.',
    });
    const rows = createElement('div', { className: 'sb-shortcut-rows' });
    const syncs = [];
    const syncAll = () => syncs.forEach(sync => sync());

    const pairRow = createElement('div', { className: 'sb-shortcut-row sb-sleeper-coat-row' });
    const pairSelect = createElement('select', { id: 'sb-sleeper-coat-pair-select', className: 'sb-shortcut-select' });
    pairSelect.appendChild(createElement('option', { text: 'Your own mix', attrs: { value: '' } }));
    for (const pair of SLEEPER_COAT_PAIRS) {
        pairSelect.appendChild(createElement('option', { text: pair.label, attrs: { value: pair.id } }));
    }
    pairSelect.addEventListener('change', () => {
        if (pairSelect.value) setSleeperCoatPair(pairSelect.value);
        syncAll();
    });
    syncs.push(() => {
        pairSelect.value = getSleeperCoatPair() ?? '';
    });
    pairRow.append(
        createElement('label', { className: 'sb-shortcut-label', text: 'Pair', attrs: { for: pairSelect.id } }),
        pairSelect,
    );
    rows.appendChild(pairRow);

    for (const role of ['user', 'character']) {
        const selectId = `sb-sleeper-coat-${role}-select`;
        const row = createElement('div', { className: 'sb-shortcut-row sb-sleeper-coat-row' });
        const label = createElement('label', {
            className: 'sb-shortcut-label',
            text: role === 'user' ? 'Your cat' : 'Character cat',
            attrs: { for: selectId },
        });
        const select = createElement('select', { id: selectId, className: 'sb-shortcut-select' });
        for (const coatGroup of SLEEPER_COAT_GROUPS) {
            const optgroup = createElement('optgroup', { attrs: { label: coatGroup.label, 'data-i18n': `[label]${coatGroup.label}` } });
            for (const coat of SLEEPER_COATS.filter(item => item.group === coatGroup.id)) {
                optgroup.appendChild(createElement('option', { text: coat.label, attrs: { value: coat.id } }));
            }
            select.appendChild(optgroup);
        }
        const preview = createElement('img', {
            className: 'sb-sleeper-coat-preview',
            attrs: { alt: '', width: '384', height: '308', draggable: 'false', 'aria-hidden': 'true' },
        });
        const sync = () => {
            const art = sleeperCoatArt(getSleeperCoat(role), role === 'user');
            select.value = art.coat;
            preview.src = art.src;
            preview.classList.toggle('is-mirrored', art.mirrored);
        };
        select.addEventListener('change', () => {
            setSleeperCoat(role, select.value);
            syncAll();
        });
        syncs.push(sync);
        row.append(label, select, preview);
        rows.appendChild(row);
    }
    syncAll();
    document.addEventListener(SLEEPER_COAT_CHANGE_EVENT, syncAll);
    group.append(caption, rows);
    return group;
}

function createShortcutSettingsGroup() {
    const description = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: 'Choose a page, Gallery or Search for each shortcut button in the top bar.',
    });
    const rows = createElement('div', {
        className: 'sb-shortcut-rows',
    });

    for (const side of NN_SHORTCUT_SLOTS) {
        const selectId = `sb-shortcut-${side}-select`;
        const row = createElement('div', { className: 'sb-shortcut-row' });

        const label = createElement('label', {
            className: 'sb-shortcut-label',
            attrs: {
                for: selectId,
            },
        });
        label.textContent = NN_SHORTCUT_LABELS[side] || side;

        const select = createElement('select', {
            id: selectId,
            className: 'sb-shortcut-select',
        });

        const currentTarget = getShortcutTarget(side);
        for (const target of NN_SHORTCUT_TARGETS) {
            const option = createElement('option', {
                attrs: { value: target.value },
            });
            option.textContent = target.label;
            option.selected = target.value === currentTarget;
            select.appendChild(option);
        }

        select.addEventListener('change', () => {
            const key = NN_SHORTCUT_STORAGE_KEYS[side];
            if (key) {
                safeSetItem(key, select.value);
            }
            updateShortcutButton(side);
        });

        row.append(label, select);
        rows.appendChild(row);
    }

    return createThemeSettingsDrawer({
        id: 'sb-quick-access-shortcuts-drawer',
        title: 'Quick Access Shortcuts',
        content: [description, rows],
        settingsTab: 'layout',
    });
}

function getMobileQuickActionContextLabel(action) {
    const normalizedAction = normalizeMobileQuickAction(action);
    if (!normalizedAction) {
        return '';
    }

    const page = getQuickActionPageEntry(normalizedAction);
    if (page) {
        return [page.groupLabel, page.displayText].map(label => translate(label)).join(' · ');
    }

    const shellLabel = normalizedAction.shellKey === 'characters'
        ? 'Characters'
        : getShellConfig(normalizedAction.shellKey)?.title || normalizedAction.shellKey;
    const tabLabel = normalizedAction.shellKey === 'characters'
        ? getCharacterPanelTabConfig(normalizedAction.tabId)?.label || normalizedAction.tabId
        : getShellState(normalizedAction.shellKey)?.tabs?.get(normalizedAction.tabId)?.label
        || getMobileQuickActionTabConfig(normalizedAction.shellKey, normalizedAction.tabId)?.label
        || normalizedAction.tabId;
    const labels = [shellLabel, tabLabel];

    if (normalizedAction.type === 'custom'
        && normalizedAction.sectionLabel
        && normalizeText(normalizedAction.sectionLabel) !== normalizeText(tabLabel)) {
        labels.push(normalizedAction.sectionLabel);
    }

    return labels.map(label => translate(label)).join(' · ');
}

function createMobileQuickActionIconElement(iconClass) {
    return createElement('i', {
        className: `fa-solid ${normalizeFontAwesomeIcon(iconClass)}`,
        attrs: {
            'aria-hidden': 'true',
        },
    });
}

function createMobileQuickActionIconControl(action, actionKey, mode = 'mobile') {
    const normalizedAction = normalizeMobileQuickAction(action);
    const iconClass = normalizedAction?.icon || NN_MOBILE_QUICK_ACTION_ICON_FALLBACK;

    if (normalizedAction?.type === 'custom') {
        const button = createElement('button', {
            className: 'menu_button menu_button_icon sb-mobile-quick-action-icon-picker',
            attrs: {
                type: 'button',
                title: t`Choose icon for ${translate(normalizedAction.label)}`,
                'aria-label': t`Choose icon for ${translate(normalizedAction.label)}`,
            },
        });
        button.appendChild(createMobileQuickActionIconElement(iconClass));
        button.addEventListener('click', () => {
            void chooseQuickActionIcon(mode, actionKey);
        });
        return button;
    }

    const preview = createElement('span', {
        className: 'sb-mobile-quick-action-icon-preview',
        attrs: {
            title: normalizedAction ? formatLocaleSlots(translate('${0} icon', 'scoped.quick_actions.icon'), translate(normalizedAction.label)) : 'Quick Action icon',
            'aria-hidden': 'true',
        },
    });
    preview.appendChild(createMobileQuickActionIconElement(iconClass));
    return preview;
}

function updateMobileQuickActionSettingsStatus(mode = 'mobile') {
    const currentActions = getQuickActionState(mode);
    const status = document.getElementById(`sb-${mode}-quick-action-status`);
    if (status instanceof HTMLElement) {
        status.textContent = mode === 'desktop'
            ? t`${currentActions.length}/${NN_MOBILE_QUICK_ACTION_LIMIT} selected. This list controls the desktop side rail shortcuts.`
            : t`${currentActions.length}/${NN_MOBILE_QUICK_ACTION_LIMIT} selected. This list replaces the mobile quick shortcuts.`;
    }

    const resetButton = document.getElementById(`sb-${mode}-quick-action-reset`);
    if (resetButton instanceof HTMLButtonElement) {
        const currentKeys = currentActions.map(getMobileQuickActionKey);
        const defaultKeys = (mode === 'desktop' ? getDefaultDesktopQuickActions() : getDefaultMobileQuickActions()).map(getMobileQuickActionKey);
        resetButton.disabled = currentKeys.length === defaultKeys.length
            && currentKeys.every((key, index) => key === defaultKeys[index]);
    }
}

function refreshMobileQuickActionSearchResults(mode = 'mobile') {
    const searchInput = document.getElementById(`sb-${mode}-quick-action-search`);
    const results = document.getElementById(`sb-${mode}-quick-action-results`);

    if (searchInput instanceof HTMLInputElement && results instanceof HTMLElement) {
        renderMobileQuickActionResults(searchInput.value, results, mode);
    }
}

function renderMobileQuickActionResults(query, resultsElement, mode = 'mobile', { sources = null } = {}) {
    if (!(resultsElement instanceof HTMLElement)) {
        return;
    }

    const isDesktop = mode === 'desktop';

    resultsElement.replaceChildren();

    const trimmedQuery = String(query ?? '').trim();
    if (trimmedQuery.length < 2) {
        resultsElement.appendChild(createElement('div', {
            className: 'sb-mobile-quick-action-empty',
            text: 'Type at least 2 characters to find pages, settings and tools.',
        }));
        return;
    }

    const matches = getMobileQuickActionSearchMatches(trimmedQuery, { sources });
    if (!matches.length) {
        resultsElement.appendChild(createElement('div', {
            className: 'sb-mobile-quick-action-empty',
            text: `No matches for "${trimmedQuery}" yet.`,
        }));
        return;
    }

    const currentActions = getQuickActionState(mode);
    const currentKeys = new Set(currentActions.map(getMobileQuickActionKey));
    for (const match of matches) {
        const action = createMobileQuickActionFromMatch(match);
        if (!action) {
            continue;
        }

        const actionKey = getMobileQuickActionKey(action);
        const isAdded = currentKeys.has(actionKey);
        const isFull = currentActions.length >= NN_MOBILE_QUICK_ACTION_LIMIT;
        const label = translate(action.label);
        const buttonText = isAdded ? 'Added' : isFull ? 'Full' : 'Add';
        const row = createElement('div', { className: 'sb-mobile-quick-action-result' });
        const copy = createElement('span', { className: 'sb-mobile-quick-action-copy' });
        const title = createElement('strong', { text: action.label });
        const detail = createElement('small', {
            text: (match.kind === 'page'
                ? [match.groupLabel, match.detail]
                : [match.shellLabel, match.tabLabel, ...(action.sectionLabel ? [action.sectionLabel] : [])]
            ).map(label => translate(label)).join(' · '),
        });
        const button = createElement('button', {
            className: 'menu_button sb-mobile-quick-action-add',
            text: buttonText,
            attrs: {
                type: 'button',
                'aria-label': isAdded
                    ? isDesktop ? t`${label} is already in desktop Quick Actions` : t`${label} is already in mobile Quick Actions`
                    : isDesktop ? t`Add ${label} to desktop Quick Actions` : t`Add ${label} to mobile Quick Actions`,
            },
        });

        button.disabled = isAdded || isFull;
        button.addEventListener('click', () => addQuickActionFromMatch(mode, match));

        copy.append(title, detail);
        row.append(copy, button);
        resultsElement.appendChild(row);
    }
}

function renderMobileQuickActionSettingsList(mode = 'mobile') {
    updateMobileQuickActionSettingsStatus(mode);

    const list = document.getElementById(`sb-${mode}-quick-action-list`);
    if (!(list instanceof HTMLElement)) {
        return;
    }

    const currentActions = getQuickActionState(mode);

    list.replaceChildren();

    if (!currentActions.length) {
        list.appendChild(createElement('div', {
            className: 'sb-mobile-quick-action-empty',
            text: mode === 'desktop'
                ? t`No desktop Quick Actions selected. Add one from search or reset to defaults.`
                : t`No mobile Quick Actions selected. Add one from search or reset to defaults.`,
        }));
        return;
    }

    for (const action of currentActions) {
        const actionKey = getMobileQuickActionKey(action);
        const row = createElement('div', { className: 'sb-mobile-quick-action-current' });
        const copy = createElement('span', { className: 'sb-mobile-quick-action-copy' });
        const title = createElement('strong', { text: action.label });
        const detail = createElement('small', { text: getMobileQuickActionContextLabel(action) });
        const controls = createElement('span', { className: 'sb-mobile-quick-action-controls' });
        const iconControl = createMobileQuickActionIconControl(action, actionKey, mode);
        const removeButton = createElement('button', {
            className: 'menu_button sb-mobile-quick-action-remove',
            text: 'Remove',
            attrs: {
                type: 'button',
                'aria-label': mode === 'desktop'
                    ? t`Remove ${translate(action.label)} from desktop Quick Actions`
                    : t`Remove ${translate(action.label)} from mobile Quick Actions`,
            },
        });

        removeButton.addEventListener('click', () => removeQuickAction(mode, actionKey));

        copy.append(title, detail);
        controls.append(iconControl, removeButton);
        row.append(copy, controls);
        list.appendChild(row);
    }
}

function createMobileQuickActionSettingsGroup(mode = 'mobile') {
    const isDesktop = mode === 'desktop';
    const group = createElement('section', {
        className: `sb-theme-slider-group sb-mobile-quick-actions-group sb-${mode}-quick-actions-group`,
    });
    const header = createElement('div', { className: 'sb-mobile-quick-action-header' });
    const heading = createElement('div', { className: 'sb-mobile-quick-action-heading' });
    const title = createElement('strong', { text: isDesktop ? t`Desktop Quick Actions` : t`Mobile Quick Actions` });
    const description = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: isDesktop
            ? 'Choose pages, settings and tools for Quick Actions in the desktop sidebar. Available in Simple Mode too.'
            : 'Choose pages, settings and tools for Quick Actions in the phone sidebar. Available in Simple Mode too.',
    });
    const resetButton = createElement('button', {
        id: `sb-${mode}-quick-action-reset`,
        className: 'menu_button sb-mobile-quick-action-reset',
        text: 'Reset to defaults',
        attrs: {
            type: 'button',
        },
    });

    const searchInput = createElement('input', {
        id: `sb-${mode}-quick-action-search`,
        className: 'text_pole sb-mobile-quick-action-search',
        attrs: {
            type: 'search',
            placeholder: 'Search pages, settings or tools...',
            autocomplete: 'off',
            'aria-label': isDesktop
                ? t`Search pages, settings and tools to add as desktop Quick Actions`
                : t`Search pages, settings and tools to add as mobile Quick Actions`,
        },
    });
    const results = createElement('div', {
        id: `sb-${mode}-quick-action-results`,
        className: 'sb-mobile-quick-action-results',
    });
    const list = createElement('div', {
        id: `sb-${mode}-quick-action-list`,
        className: 'sb-mobile-quick-action-list',
    });
    const status = createElement('p', {
        id: `sb-${mode}-quick-action-status`,
        className: 'sb-theme-slider-caption',
    });

    heading.append(title, description);
    header.append(heading, resetButton);

    resetButton.addEventListener('click', isDesktop ? resetDesktopQuickActions : resetMobileQuickActions);

    // Reading every settings page into a search list took 300-500 ms, and it ran on every
    // key. Read it once per visit to the box and redraw the results when typing pauses.
    let searchSources = null;
    let searchTimer = 0;
    searchInput.addEventListener('input', () => {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => {
            const query = searchInput.value.trim();
            if (query.length >= 2) {
                searchSources ??= getMobileQuickActionSearchSources();
            }
            renderMobileQuickActionResults(query, results, mode, { sources: searchSources });
        }, NN_QUICK_ACTION_SEARCH_DELAY_MS);
    });
    searchInput.addEventListener('blur', () => {
        searchSources = null;
    });

    group.append(header, searchInput, results, list, status);
    renderMobileQuickActionResults('', results, mode);

    window.requestAnimationFrame(() => renderMobileQuickActionSettingsList(mode));
    return group;
}

function createCompactModeSettingsGroup(mode = 'mobile') {
    const inputId = mode === 'desktop' ? 'sb-desktop-compact-mode-input' : 'sb-mobile-compact-mode-input';
    const group = createElement('section', {
        className: 'sb-theme-slider-group sb-compact-mode-group',
    });
    const label = createElement('label', {
        className: 'sb-compact-mode-option',
        attrs: {
            for: inputId,
        },
    });
    const checkbox = createElement('input', {
        id: inputId,
        className: 'sb-compact-mode-checkbox',
        attrs: {
            type: 'checkbox',
            'data-sb-compact-mode-input': mode,
        },
    });
    const copy = createElement('span', { className: 'sb-compact-mode-copy' });
    const title = createElement('strong', { text: 'Compact Mode' });
    const description = createElement('small', {
        text: 'Reduce spacing, controls, and mobile composer height for denser screens.',
    });

    checkbox.addEventListener('change', event => {
        const input = event.currentTarget;
        if (input instanceof HTMLInputElement) keepInPlace(input, () => setCompactMode(input.checked));
    });

    copy.append(title, description);
    label.append(checkbox, copy);
    group.appendChild(label);
    return group;
}

function createBottomChatBarSettingsGroup(mode = 'mobile') {
    const inputId = mode === 'desktop' ? 'sb-desktop-bottom-bar-visible-input' : 'sb-mobile-bottom-bar-visible-input';
    const group = createElement('section', {
        className: 'sb-theme-slider-group sb-compact-mode-group',
    });
    const label = createElement('label', {
        className: 'sb-compact-mode-option',
        attrs: {
            for: inputId,
        },
    });
    const checkbox = createElement('input', {
        id: inputId,
        className: 'sb-compact-mode-checkbox sb-bottom-bar-visible-checkbox',
        attrs: {
            type: 'checkbox',
            'data-sb-bottom-bar-visible-input': mode,
        },
    });
    const copy = createElement('span', { className: 'sb-compact-mode-copy' });
    const title = createElement('strong', { text: 'Show Bottom Chat Bar' });
    const description = createElement('small', {
        text: 'Display the bottom bar with the chat switcher, persona picker, and chat actions.',
    });

    checkbox.addEventListener('change', event => {
        const input = event.currentTarget;
        setBottomChatBarVisible(input instanceof HTMLInputElement && input.checked);
    });

    copy.append(title, description);
    label.append(checkbox, copy);
    group.appendChild(label);
    return group;
}

const bottomChatBarButtonSettingsRefreshers = new Set();

function refreshBottomChatBarButtonSettingsLists() {
    for (const refresh of [...bottomChatBarButtonSettingsRefreshers]) {
        if (typeof refresh !== 'function') {
            bottomChatBarButtonSettingsRefreshers.delete(refresh);
            continue;
        }

        refresh();
    }
}

function updateBottomChatBarButtonLayout(mutate) {
    const layout = readBottomChatBarLayout(globalThis.localStorage);
    mutate(layout);
    writeBottomChatBarLayout(globalThis.localStorage, layout);
    applyBottomChatBarButtonLayout();
    refreshBottomChatBarButtonSettingsLists();
}

function resetBottomChatBarButtonLayout() {
    try {
        globalThis.localStorage.removeItem(NN_STORAGE_KEYS.bottomChatBarButtons);
    } catch {
        // A blocked or full store cannot stop the reset below from applying.
    }

    applyBottomChatBarButtonLayout();
    refreshBottomChatBarButtonSettingsLists();
}

function renderBottomChatBarButtonSettingsList(list, mode) {
    list.replaceChildren();
    const layout = readBottomChatBarLayout(globalThis.localStorage);

    for (const [zone, zoneTitle] of [['main', 'Main bar'], ['actions', 'Chat actions']]) {
        list.append(createElement('strong', { text: zoneTitle }));

        const order = layout.order[zone].filter(id => mode === 'desktop' || !BOTTOM_CHAT_BAR_DESKTOP_ONLY.includes(id));
        order.forEach((id, index) => {
            const labelText = BOTTOM_CHAT_BAR_BUTTON_LABELS[id] || id;
            const row = createElement('div', {
                className: 'sb-mobile-quick-action-result',
                attrs: { 'data-sb-bottom-bar-button-row': id },
            });
            const visibleLabel = createElement('label', {
                className: 'sb-compact-mode-option sb-bottom-bar-buttons-visible',
            });
            const visibleCheckbox = createElement('input', {
                className: 'sb-compact-mode-checkbox',
                attrs: { type: 'checkbox', 'data-sb-bottom-bar-button-toggle': id },
            });
            visibleCheckbox.checked = !layout.hidden.includes(id);
            visibleCheckbox.addEventListener('change', () => {
                updateBottomChatBarButtonLayout(current => {
                    current.hidden = current.hidden.includes(id)
                        ? current.hidden.filter(entry => entry !== id)
                        : [...current.hidden, id];
                });
            });
            visibleLabel.append(visibleCheckbox, createElement('span', { className: 'sb-compact-mode-copy', text: labelText }));

            const controls = createElement('span', { className: 'sb-mobile-quick-action-controls' });
            const moveUp = createElement('button', {
                className: 'menu_button sb-bottom-bar-buttons-move',
                attrs: { type: 'button', 'aria-label': `Move ${labelText} up`, 'data-sb-bottom-bar-button-move': 'up' },
            });
            moveUp.innerHTML = '<i class="fa-solid fa-arrow-up"></i>';
            moveUp.disabled = index === 0;
            moveUp.addEventListener('click', () => {
                updateBottomChatBarButtonLayout(current => {
                    const entries = current.order[zone];
                    entries.splice(entries.indexOf(id), 1);
                    entries.splice(entries.indexOf(order[index - 1]), 0, id);
                });
            });

            const moveDown = createElement('button', {
                className: 'menu_button sb-bottom-bar-buttons-move',
                attrs: { type: 'button', 'aria-label': `Move ${labelText} down`, 'data-sb-bottom-bar-button-move': 'down' },
            });
            moveDown.innerHTML = '<i class="fa-solid fa-arrow-down"></i>';
            moveDown.disabled = index === order.length - 1;
            moveDown.addEventListener('click', () => {
                updateBottomChatBarButtonLayout(current => {
                    const entries = current.order[zone];
                    entries.splice(entries.indexOf(id), 1);
                    entries.splice(entries.indexOf(order[index + 1]) + 1, 0, id);
                });
            });

            controls.append(moveUp, moveDown);
            row.append(visibleLabel, controls);
            list.append(row);
        });
    }
}

function createBottomChatBarButtonSettingsGroup(mode = 'mobile') {
    const group = createElement('section', {
        className: 'sb-theme-slider-group sb-mobile-quick-actions-group sb-bottom-bar-buttons-group',
    });
    const header = createElement('div', { className: 'sb-mobile-quick-action-header' });
    const heading = createElement('div', { className: 'sb-mobile-quick-action-heading' });
    heading.append(
        createElement('strong', { text: 'Bottom Bar Buttons' }),
        createElement('p', {
            className: 'sb-theme-slider-caption',
            text: 'Choose which controls the bottom chat bar shows and in what order. Untick a button to hide it, use the arrows to move it within its row, and Reset to defaults to start over.',
        }),
    );
    const resetButton = createElement('button', {
        id: `sb-${mode}-bottom-bar-buttons-reset`,
        className: 'menu_button sb-mobile-quick-action-reset',
        text: 'Reset to defaults',
        attrs: { type: 'button' },
    });
    resetButton.addEventListener('click', resetBottomChatBarButtonLayout);
    header.append(heading, resetButton);

    const list = createElement('div', {
        id: `sb-${mode}-bottom-bar-buttons-list`,
        className: 'sb-mobile-quick-action-list',
    });
    const refresh = () => {
        if (list.isConnected) {
            renderBottomChatBarButtonSettingsList(list, mode);
        } else {
            bottomChatBarButtonSettingsRefreshers.delete(refresh);
        }
    };
    bottomChatBarButtonSettingsRefreshers.add(refresh);
    renderBottomChatBarButtonSettingsList(list, mode);

    group.append(header, list);
    return group;
}

function createRailOrderSettingsGroup(mode) {
    const inputId = `sb-${mode}-rail-reorder-input`;
    const group = createElement('section', { className: 'sb-theme-slider-group sb-compact-mode-group' });
    const label = createElement('label', { className: 'sb-compact-mode-option', attrs: { for: inputId } });
    const checkbox = createElement('input', {
        id: inputId, className: 'sb-compact-mode-checkbox',
        attrs: { type: 'checkbox', 'data-sb-rail-reorder-input': mode, 'aria-describedby': `${inputId}-hint` },
    });
    const enabled = globalThis.NeconyanWelcome?.isRailReordering?.();
    checkbox.checked = enabled === true;
    checkbox.disabled = enabled === undefined;
    checkbox.addEventListener('change', () => globalThis.NeconyanWelcome?.setRailReordering?.(checkbox.checked));
    const copy = createElement('span', { className: 'sb-compact-mode-copy' });
    copy.append(
        createElement('strong', { text: 'Edit sidebar' }),
        createElement('small', { id: `${inputId}-hint`, text: 'Drag the grips to move buttons within a section or into another one, such as Persona into Workspace. Modes keep their own list. On phones, hold a grip first. Press X to remove a button you never use, and + to bring it back. With a button focused, Alt + Up/Down moves it and Delete removes it. The pen beside each section in the sidebar turns this on too. Turning this off keeps your changes.' }),
    );
    const reset = createElement('button', {
        className: 'menu_button widthNatural', text: 'Restore sidebar defaults',
        attrs: { type: 'button', 'data-sb-rail-order-reset': mode },
    });
    reset.disabled = enabled === undefined;
    reset.addEventListener('click', () => globalThis.NeconyanWelcome?.resetRailOrder?.());
    label.append(checkbox, copy);
    group.append(label, reset);
    return group;
}

function createMobileNavChoice({ id, type = 'radio', name = '', value = '', label, icon, onChange }) {
    const choice = createElement('label', {
        className: 'sb-mobile-nav-choice',
        attrs: {
            for: id,
        },
    });
    const inputAttrs = {
        type,
        value,
    };

    if (name) {
        inputAttrs.name = name;
    }

    const input = createElement('input', {
        id,
        className: 'sb-mobile-nav-choice-input',
        attrs: inputAttrs,
    });
    const iconElement = createElement('i', {
        className: `fa-solid ${icon} sb-mobile-nav-choice-icon`,
        attrs: {
            'aria-hidden': 'true',
        },
    });
    const copy = createElement('span', { className: 'sb-mobile-nav-choice-copy' });
    const title = createElement('strong', { text: label });

    input.addEventListener('change', event => {
        const target = event.currentTarget;
        if (!(target instanceof HTMLInputElement)) {
            return;
        }

        if (target.type === 'radio' && !target.checked) {
            return;
        }

        onChange?.(target);
    });

    copy.appendChild(title);
    choice.append(input, iconElement, copy);
    return choice;
}

function createMobileNavDivider(label = '') {
    const divider = createElement('div', {
        className: 'sb-mobile-nav-settings-divider',
        attrs: label ? { role: 'separator', 'aria-label': label } : { role: 'separator' },
    });
    if (label) {
        divider.appendChild(createElement('span', { text: label }));
    }
    return divider;
}

function createNavigationSettingsGroup(mode = 'mobile') {
    const isDesktop = mode === 'desktop';
    const modePrefix = isDesktop ? 'desktop' : 'mobile';
    const group = createElement('section', {
        className: `sb-theme-slider-group sb-mobile-nav-layout-group sb-${modePrefix}-nav-layout-group`,
    });
    const header = createElement('div', { className: 'sb-mobile-nav-settings-header' });
    const title = createElement('strong', { text: isDesktop ? t`Desktop Navigation` : t`Mobile Navigation` });

    const iconOnlyChoice = createMobileNavChoice({
        id: `sb-${modePrefix}-nav-icon-only-input`,
        type: 'checkbox',
        value: 'icon-only',
        label: 'Icons only in shell tabs',
        icon: 'fa-icons',
        onChange: input => isDesktop ? setDesktopNavIconOnly(input.checked) : setMobileNavIconOnly(input.checked),
    });
    // Neconyan: stored per device -- this group's copy governs its own viewport only, exactly
    // like the shell-tab toggle above it -- and it belongs with navigation rather than nested
    // inside the Quick Access Shortcuts drawer. Sitting next to the shell-tab toggle also keeps
    // the two similarly named options readable side by side.
    const showCustomizeChoice = createMobileNavChoice({
        id: `sb-${modePrefix}-nav-show-customize-input`,
        type: 'checkbox',
        value: 'show-customize',
        label: getMobileNavCustomizeLocationLabel(mode),
        icon: 'fa-screwdriver-wrench',
        onChange: input => isDesktop ? setDesktopNavShowCustomize(input.checked) : setMobileNavShowCustomize(input.checked),
    });
    const showQuickActionsChoice = createMobileNavChoice({
        id: `sb-${modePrefix}-nav-show-quick-actions-input`,
        type: 'checkbox',
        value: 'show-quick-actions',
        label: 'Show Custom Quick Actions at the top bar',
        icon: 'fa-bolt',
        onChange: input => isDesktop ? setDesktopNavShowQuickActions(input.checked) : setMobileNavShowQuickActions(input.checked),
    });

    header.appendChild(title);
    group.append(
        header,
        iconOnlyChoice,
        createMobileNavDivider(),
        showCustomizeChoice,
        showQuickActionsChoice,
    );
    return group;
}

function createMobileNavLayoutSettingsGroup() {
    return createNavigationSettingsGroup('mobile');
}

function createDesktopNavLayoutSettingsGroup() {
    return createNavigationSettingsGroup('desktop');
}

function createDesktopShellSizingSettingsGroup() {
    const group = createElement('section', {
        className: 'sb-theme-slider-group sb-desktop-shell-sizing-group sb-desktop-setting',
    });
    const header = createElement('div', { className: 'sb-mobile-nav-settings-header' });
    const title = createElement('strong', { text: 'Panel Sizing' });
    const description = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: 'Keep Model, Settings, and Characters aligned with the active chat width.',
    });
    const snapChoice = createMobileNavChoice({
        id: 'sb-desktop-shell-snap-to-chat-input',
        type: 'checkbox',
        value: 'snap-to-chat-width',
        label: 'Snap to chat width',
        icon: 'fa-arrows-left-right-to-line',
        onChange: input => setDesktopShellSnapToChatWidth(input.checked),
    });

    header.append(title, description);
    group.append(header, snapChoice);
    return group;
}

function createPaperTextureSettingsGroup() {
    const group = createElement('section', {
        className: 'sb-theme-slider-group sb-paper-texture-group',
    });
    const header = createElement('div', { className: 'sb-mobile-nav-settings-header' });
    const title = createElement('strong', { text: 'Paper Texture' });
    const description = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: 'Add a subtle paper grain and wash overlay to the chat background.',
    });
    const toggleChoice = createMobileNavChoice({
        id: 'sb-paper-texture-enabled-input',
        type: 'checkbox',
        value: 'paper-texture-enabled',
        label: 'Enable paper texture',
        icon: 'fa-scroll',
        onChange: input => setPaperTextureEnabled(input.checked),
    });
    const opacitySliderGroup = createThemeSliderGroup({
        title: 'Texture opacity',
        valueId: 'sb-paper-texture-opacity-value',
        inputId: 'sb-paper-texture-opacity-input',
        value: nnState.paperTextureOpacity,
        min: NN_PAPER_TEXTURE_OPACITY.min,
        max: NN_PAPER_TEXTURE_OPACITY.max,
        step: NN_PAPER_TEXTURE_OPACITY.step,
        ariaLabel: 'Paper texture opacity',
        caption: 'Higher values make the paper grain and wash more visible.',
        onInput: nextValue => setPaperTextureOpacity(nextValue),
    });

    header.append(title, description);
    group.append(header, toggleChoice, opacitySliderGroup);
    return group;
}

function createFrontendIconSettingsGroup() {
    const group = createElement('section', {
        className: 'sb-interface-settings-group sb-frontend-icon-group',
    });
    const header = createElement('div', { className: 'sb-frontend-icon-header' });
    const title = createElement('strong', { text: 'Tab icon' });
    const description = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: 'Choose the icon for your browser tab and system messages.',
    });
    const options = createElement('div', { className: 'sb-frontend-icon-options' });

    header.append(title, description);

    for (const icon of NN_FRONTEND_ICONS) {
        const button = createElement('button', {
            className: 'sb-theme-option sb-frontend-icon-option',
            attrs: {
                type: 'button',
                'data-sb-frontend-icon-option': icon.id,
            },
        });
        const preview = createElement('img', {
            className: 'sb-frontend-icon-preview',
            attrs: {
                src: getFrontendIconSrc(icon.id),
                'data-assistant-icon': icon.id,
                alt: '',
                loading: 'lazy',
            },
        });
        const copy = createElement('span', { className: 'sb-frontend-icon-copy' });
        const label = createElement('span', { className: 'sb-theme-option-label', text: icon.label });
        const meta = createElement('span', { className: 'sb-theme-option-meta', text: icon.description });

        copy.append(label, meta);
        button.append(preview, copy);
        button.addEventListener('click', () => setFrontendIconPreference(icon.id));
        options.appendChild(button);
    }

    group.append(header, options);
    return group;
}

function updateShortcutButton(side) {
    const buttonId = getShortcutButtonId(side);
    const button = document.getElementById(buttonId);
    if (!(button instanceof HTMLElement)) return;

    const target = getShortcutTarget(side);
    const config = getShortcutConfig(target);
    const icon = button.querySelector('i');
    const span = button.querySelector('span');
    const isDisabled = target === 'none';

    if (isDisabled) {
        button.style.setProperty('display', 'none', 'important');
    } else {
        button.style.removeProperty('display');
    }

    if (icon) {
        icon.className = `fa-solid ${config.icon}`;
    }
    if (span) {
        span.textContent = config.label;
    }
    button.title = t`Quick access: ${translate(config.label)}`;
    button.setAttribute('aria-label', t`Quick access: ${translate(config.label)}`);
    button.dataset.sbUniversalSearchTrigger = String(isSearchShortcutTarget(target));
    button.dataset.sbShortcutTarget = target;
    syncTopbarIconsOnlyDedupe();
    syncShortcutButtonActiveStates();
    queueTopbarBrandFit();
}

function syncShortcutButtonActiveStates() {
    const searchExpanded = getUniversalSearchState().expanded;

    for (const side of NN_SHORTCUT_SLOTS) {
        const buttonId = getShortcutButtonId(side);
        const button = document.getElementById(buttonId);

        if (!(button instanceof HTMLButtonElement)) {
            continue;
        }

        const target = getShortcutTarget(side);
        setButtonPressed(button, isSearchShortcutTarget(target) && searchExpanded);
    }

    queueTopbarPageStateSync();
}

function createTopbarLabelSettingsGroup() {
    const description = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: 'Choose what the center label shows. Desktop can mix multiple parts with a middle dot, while mobile keeps one selection at a time.',
    });
    const desktopSection = createElement('div', { className: 'sb-topbar-label-section sb-desktop-setting' });
    const desktopHeading = createElement('div', { className: 'sb-topbar-label-section-heading' });
    const desktopTitle = createElement('strong', { text: 'Desktop' });
    const desktopDescription = createElement('small', { text: 'Pick any combination you want.' });
    const desktopGrid = createElement('div', { className: 'sb-topbar-label-option-grid' });
    const mobileSection = createElement('div', { className: 'sb-topbar-label-section sb-mobile-setting' });
    const mobileHeading = createElement('div', { className: 'sb-topbar-label-section-heading' });
    const mobileTitle = createElement('strong', { text: 'Mobile' });
    const mobileDescription = createElement('small', { text: 'Pick one option at a time.' });
    const mobileGrid = createElement('div', { className: 'sb-topbar-label-option-grid' });
    const customTextField = createElement('label', {
        className: 'sb-topbar-custom-text-field',
        attrs: {
            for: 'sb-topbar-custom-text-input',
        },
    });
    const customTextHeading = createElement('div', { className: 'sb-topbar-label-section-heading' });
    const customTextTitle = createElement('strong', { text: 'Custom Text Value' });
    const customTextDescription = createElement('small', { text: 'This only appears in the top bar when the Custom Text checkbox is enabled above.' });
    const customTextInput = createElement('input', {
        id: 'sb-topbar-custom-text-input',
        className: 'text_pole sb-topbar-custom-text-input',
        attrs: {
            type: 'text',
            maxlength: String(NN_TOPBAR_LABEL_CUSTOM_TEXT_MAX_LENGTH),
            placeholder: 'Neconyan',
            'aria-label': 'Top bar custom text',
        },
    });

    customTextInput.addEventListener('input', event => {
        const input = event.currentTarget;
        setTopbarCustomText(input instanceof HTMLInputElement ? input.value : '');
    });

    const clickCycleId = 'sb-topbar-label-click-cycle-input';
    const clickCycleOption = createElement('label', {
        className: 'sb-topbar-label-option sb-topbar-label-click-cycle-option',
        attrs: {
            for: clickCycleId,
        },
    });
    const clickCycleCheckbox = createElement('input', {
        id: clickCycleId,
        className: 'sb-topbar-label-checkbox',
        attrs: {
            type: 'checkbox',
            'data-sb-topbar-label-click-cycle-input': 'true',
        },
    });
    const clickCycleCopy = createElement('span', { className: 'sb-topbar-label-option-copy' });
    const clickCycleTitle = createElement('strong', { text: 'Tap The Title To Switch Label' });
    const clickCycleDescription = createElement('small', { text: 'When enabled, tapping the label switches between character name, context size and custom text and saves the choice for this device. When disabled, tapping the label returns to the chat.' });

    clickCycleCheckbox.addEventListener('change', event => {
        const input = event.currentTarget;
        setTopbarLabelClickCycle(input instanceof HTMLInputElement ? input.checked : true);
    });

    clickCycleCopy.append(clickCycleTitle, clickCycleDescription);
    clickCycleOption.append(clickCycleCheckbox, clickCycleCopy);

    const marqueeId = 'sb-topbar-label-marquee-input';
    const marqueeOption = createElement('label', {
        className: 'sb-topbar-label-option',
        attrs: { for: marqueeId },
    });
    const marqueeCheckbox = createElement('input', {
        id: marqueeId,
        className: 'sb-topbar-label-checkbox',
        attrs: { type: 'checkbox', 'aria-labelledby': 'sb-topbar-label-marquee-label', 'aria-describedby': 'sb-topbar-label-marquee-description' },
    });
    const marqueeCopy = createElement('span', { className: 'sb-topbar-label-option-copy' });
    marqueeCopy.append(
        createElement('strong', { id: 'sb-topbar-label-marquee-label', text: 'Scroll long labels' }),
        createElement('small', { id: 'sb-topbar-label-marquee-description', text: 'Slide the top bar label when it doesn’t fit. Reduced motion keeps it still.' }),
    );
    marqueeCheckbox.addEventListener('change', () => setTopbarLabelMarquee(marqueeCheckbox.checked));
    marqueeOption.append(marqueeCheckbox, marqueeCopy);

    desktopHeading.append(desktopTitle, desktopDescription);
    mobileHeading.append(mobileTitle, mobileDescription);
    customTextHeading.append(customTextTitle, customTextDescription);

    for (const part of NN_TOPBAR_LABEL_PARTS) {
        desktopGrid.appendChild(createTopbarLabelOption('desktop', part));
        mobileGrid.appendChild(createTopbarLabelOption('mobile', part));
    }

    desktopSection.append(desktopHeading, desktopGrid);
    mobileSection.append(mobileHeading, mobileGrid);
    customTextField.append(customTextHeading, customTextInput);

    return createThemeSettingsDrawer({
        id: 'sb-topbar-label-drawer',
        title: 'Top Bar Label',
        content: [description, desktopSection, mobileSection, customTextField, clickCycleOption, marqueeOption],
        settingsTab: 'layout',
    });
}

function injectThemePicker() {
    if (document.getElementById('UI-presets-block')?.dataset.themePickerInitialized === 'true') {
        updateThemePickerUi();
        return;
    }

    const themeBlock = document.getElementById('UI-presets-block');
    if (!(themeBlock instanceof HTMLElement)) {
        return;
    }

    const card = createElement('div', { id: 'sb-theme-card', className: 'sb-theme-card' });
    const description = createElement('p', { text: 'Choose one of the built-in styles for the app\'s frame and navigation.' });
    const optionRow = createElement('div', { className: 'sb-theme-option-row' });
    const bottomBarSliderGroup = createThemeSliderGroup({
        title: 'Bottom Bar Size',
        valueId: 'sb-bottom-bar-scale-value',
        inputId: 'sb-bottom-bar-scale-input',
        value: nnState.bottomBarScale,
        min: NN_TOPBAR_SCALE.min,
        max: NN_TOPBAR_SCALE.max,
        step: NN_TOPBAR_SCALE.step,
        ariaLabel: 'Bottom bar size',
        caption: 'Resize the bottom chat bar, send form, and action buttons without editing CSS.',
        onInput: nextValue => setBottomBarScale(nextValue),
    });
    const desktopButtonSliderGroup = createThemeSliderGroup({
        title: 'Desktop Button Size',
        valueId: 'sb-desktop-button-scale-value',
        inputId: 'sb-desktop-button-scale-input',
        value: nnState.desktopButtonScale,
        min: NN_TOPBAR_SCALE.min,
        max: NN_TOPBAR_SCALE.max,
        step: NN_TOPBAR_SCALE.step,
        ariaLabel: 'Desktop button size',
        caption: 'Increase or decrease the desktop top bar and shell navigation buttons without changing mobile controls.',
        onInput: nextValue => setDesktopButtonScale(nextValue),
        className: 'sb-desktop-setting',
    });
    const mobileButtonSliderGroup = createThemeSliderGroup({
        title: 'Mobile Button Size',
        valueId: 'sb-mobile-button-scale-value',
        inputId: 'sb-mobile-button-scale-input',
        value: nnState.mobileButtonScale,
        min: NN_TOPBAR_SCALE.min,
        max: NN_TOPBAR_SCALE.max,
        step: NN_TOPBAR_SCALE.step,
        ariaLabel: 'Mobile button size',
        caption: 'Increase or decrease the mobile nav and mobile chat tool buttons without changing desktop controls.',
        onInput: nextValue => setMobileButtonScale(nextValue),
        className: 'sb-mobile-only-setting',
    });
    const topbarLabelSettingsGroup = createTopbarLabelSettingsGroup();
    const desktopNavLayoutSettingsGroup = createDesktopNavLayoutSettingsGroup();
    const desktopShellSizingSettingsGroup = createDesktopShellSizingSettingsGroup();
    const mobileNavLayoutSettingsGroup = createMobileNavLayoutSettingsGroup();
    const desktopSettingsDivider = createMobileNavDivider();
    const mobileSettingsDivider = createMobileNavDivider();
    const desktopCompactModeSettingsGroup = createCompactModeSettingsGroup('desktop');
    const mobileCompactModeSettingsGroup = createCompactModeSettingsGroup('mobile');
    const desktopBottomChatBarSettingsGroup = createBottomChatBarSettingsGroup('desktop');
    const mobileBottomChatBarSettingsGroup = createBottomChatBarSettingsGroup('mobile');
    const desktopRailOrderSettingsGroup = createRailOrderSettingsGroup('desktop');
    const mobileRailOrderSettingsGroup = createRailOrderSettingsGroup('mobile');
    const desktopBottomChatBarButtonSettingsGroup = createBottomChatBarButtonSettingsGroup('desktop');
    const mobileBottomChatBarButtonSettingsGroup = createBottomChatBarButtonSettingsGroup('mobile');
    const paperTextureSettingsGroup = createPaperTextureSettingsGroup();
    const frontendIconSettingsGroup = createFrontendIconSettingsGroup();
    const shortcutSettingsGroup = createShortcutSettingsGroup();
    const desktopQuickActionSettingsGroup = createMobileQuickActionSettingsGroup('desktop');
    const mobileQuickActionSettingsGroup = createMobileQuickActionSettingsGroup();
    const desktopSettingsOutlet = document.getElementById('sb-desktop-settings-outlet');
    const mobileSettingsOutlet = document.getElementById('sb-mobile-settings-outlet');
    for (const theme of NN_THEMES) {
        const button = createElement('button', {
            className: 'sb-theme-option',
            attrs: {
                type: 'button',
                'data-sb-theme-option': theme.id,
            },
        });

        const preview = createShellStylePreview(theme.id);
        const label = document.createElement('span');
        label.className = 'sb-theme-option-label';
        label.textContent = theme.label;
        button.append(preview, label);

        button.addEventListener('click', () => setShellTheme(theme.id));
        optionRow.appendChild(button);
    }

    const kittylessChoice = createMobileNavChoice({
        id: 'sb-kittyless-enabled-input',
        type: 'checkbox',
        value: 'kittyless-enabled',
        label: 'Hide cats (Kittyless)',
        icon: 'fa-eye-slash',
        onChange: input => setKittylessEnabled(input.checked),
    });
    const kittylessCaption = createElement('p', {
        id: 'sb-kittyless-caption',
        className: 'sb-theme-slider-caption',
        text: 'Hide the cats, ears, paws and sleeping animals while keeping the style you picked.',
    });
    const kittylessGroup = createElement('div', { className: 'sb-kittyless-setting' });
    kittylessGroup.append(kittylessChoice, kittylessCaption);

    const shellStyleSettingsGroup = createThemeSettingsDrawer({
        id: 'sb-shell-style-drawer',
        title: 'Shell Style',
        content: [description, optionRow, kittylessGroup],
    });
    const interfaceSettingsGroup = createThemeSettingsDrawer({
        id: 'sb-interface-drawer',
        title: 'Cats & icons',
        content: [frontendIconSettingsGroup, createSleeperCoatSettingsGroup()],
        searchAliases: 'Interface, Frontend Icon, Sleeping cat coats',
    });
    const paperTextureDrawer = createThemeSettingsDrawer({
        id: 'sb-paper-texture-drawer',
        title: 'Paper Texture',
        content: [paperTextureSettingsGroup],
        className: 'sb-mobile-setting',
    });
    const panelLookSettingsGroup = createThemeSettingsDrawer({
        id: 'sb-panel-look-drawer',
        title: 'Panels',
        content: createPanelLookControls(),
    });
    const restoreTourInvites = createElement('button', {
        id: 'sb-restore-tour-invitations',
        className: 'menu_button',
        text: 'Restore tour invitations',
        attrs: { type: 'button' },
    });
    const tourInviteStatus = createElement('p', {
        className: 'sb-theme-slider-caption',
        attrs: { role: 'status' },
    });
    restoreTourInvites.addEventListener('click', async () => {
        try {
            const { restoreTourInvitations } = await import('./neconyan-tour-invitations.js');
            restoreTourInvitations();
            tourInviteStatus.textContent = 'Tour invitations restored. Open a page to see its invitation again.';
        } catch (error) {
            console.warn('[Neconyan] Could not restore tour invitations:', error);
            tourInviteStatus.textContent = 'Could not restore tour invitations. Please try again.';
        }
    });
    const hideTourButtonsChoice = createMobileNavChoice({
        id: 'sb-hide-tour-buttons-input',
        type: 'checkbox',
        value: 'hide-tour-buttons',
        label: 'Hide all tour buttons',
        icon: 'fa-eye-slash',
        onChange: input => setTourButtonsHidden(input.checked),
    });
    const hideTourButtonsCaption = createElement('p', {
        className: 'sb-theme-slider-caption',
        text: 'Hides the Tour button on every page, the tour invitations and Replay First paws tour on Home. Turn it off to bring them all back.',
    });
    const tourSettingsGroup = createThemeSettingsDrawer({
        id: 'sb-page-tours-drawer',
        title: 'Page tours',
        content: [hideTourButtonsChoice, hideTourButtonsCaption, createElement('p', {
            className: 'sb-theme-slider-caption',
            text: 'Restore page-tour invitations you hid or already tried.',
        }), restoreTourInvites, tourInviteStatus],
        settingsTab: 'layout',
    });
    const simpleModeChoice = createMobileNavChoice({
        id: 'sb-simple-mode-input',
        type: 'checkbox',
        value: 'simple-mode',
        label: 'Simple Mode',
        icon: 'fa-seedling',
        onChange: input => setSimpleModeEnabled(input.checked),
    });
    const simpleModeSettingsGroup = createThemeSettingsDrawer({
        id: 'sb-simple-mode-drawer',
        title: 'Simple Mode',
        content: [simpleModeChoice, createElement('p', {
            className: 'sb-theme-slider-caption',
            text: 'Shows what you need to chat and shape it: characters, Persona, Find characters, a short Connections page, Memory, presets, lorebooks, Agents, Notebooks, the Scratchpad and settings. Power tools such as Mewmory, Extensions and the rest of Fine-tuning stay tucked away until you turn this off.',
        }), createElement('p', {
            className: 'sb-theme-slider-caption',
            text: 'The Advanced tab in Settings is tucked away too.',
        })],
        settingsTab: 'layout',
    });

    getMessageStyleSelect()?.addEventListener('change', updateThemePickerUi);
    document.addEventListener('sb:chat-style-updated', updateThemePickerUi);
    window.addEventListener(SIMPLE_MODE_EVENT, updateThemePickerUi);

    if (desktopSettingsOutlet instanceof HTMLElement) {
        desktopSettingsOutlet.replaceChildren(
            desktopNavLayoutSettingsGroup,
            desktopSettingsDivider,
            desktopShellSizingSettingsGroup,
            desktopButtonSliderGroup,
            desktopCompactModeSettingsGroup,
            desktopBottomChatBarSettingsGroup,
            desktopRailOrderSettingsGroup,
            desktopBottomChatBarButtonSettingsGroup,
            desktopQuickActionSettingsGroup,
        );
    }

    if (mobileSettingsOutlet instanceof HTMLElement) {
        mobileSettingsOutlet.replaceChildren(
            mobileNavLayoutSettingsGroup,
            mobileSettingsDivider,
            mobileButtonSliderGroup,
            mobileCompactModeSettingsGroup,
            mobileBottomChatBarSettingsGroup,
            mobileRailOrderSettingsGroup,
            mobileBottomChatBarButtonSettingsGroup,
            mobileQuickActionSettingsGroup,
        );
    }

    placeBottomBarSizeSlider(bottomBarSliderGroup, desktopButtonSliderGroup, mobileButtonSliderGroup);

    const themeSettingsDrawers = [simpleModeSettingsGroup, shellStyleSettingsGroup, panelLookSettingsGroup, interfaceSettingsGroup, paperTextureDrawer, topbarLabelSettingsGroup, shortcutSettingsGroup, tourSettingsGroup];
    if (!(desktopSettingsOutlet instanceof HTMLElement)) {
        card.append(
            desktopNavLayoutSettingsGroup,
            desktopSettingsDivider,
            desktopShellSizingSettingsGroup,
            desktopButtonSliderGroup,
            desktopCompactModeSettingsGroup,
            desktopBottomChatBarSettingsGroup,
            desktopRailOrderSettingsGroup,
            desktopBottomChatBarButtonSettingsGroup,
            desktopQuickActionSettingsGroup,
        );
    }

    if (!(mobileSettingsOutlet instanceof HTMLElement)) {
        card.append(
            mobileNavLayoutSettingsGroup,
            mobileSettingsDivider,
            mobileButtonSliderGroup,
            mobileCompactModeSettingsGroup,
            mobileBottomChatBarSettingsGroup,
            mobileRailOrderSettingsGroup,
            mobileBottomChatBarButtonSettingsGroup,
            mobileQuickActionSettingsGroup,
        );
    }
    if (!bottomBarSliderGroup.isConnected) {
        card.append(bottomBarSliderGroup);
    }
    themeBlock.append(card);
    placeThemeSettingsDrawers(themeBlock, card, themeSettingsDrawers);
    if (!card.hasChildNodes()) {
        card.remove();
    }
    themeBlock.dataset.themePickerInitialized = 'true';
    updateThemePickerUi();
    updatePanelLookUi();
}

function placeBottomBarSizeSlider(bottomBarSliderGroup, desktopButtonSliderGroup, mobileButtonSliderGroup) {
    const mediaQuery = window.matchMedia?.(NN_MOBILE_MEDIA_QUERY);
    const place = () => {
        const anchor = mediaQuery?.matches ? mobileButtonSliderGroup : desktopButtonSliderGroup;
        if (anchor.isConnected && anchor.nextElementSibling !== bottomBarSliderGroup) {
            anchor.after(bottomBarSliderGroup);
        }
    };
    place();
    mediaQuery?.addEventListener?.('change', place);
}

function placeThemeSettingsDrawers(themeBlock, card, drawers) {
    const themeDrawer = themeBlock.closest('.inline-drawer');
    const anchor = document.getElementById('sb-theme-presets-drawer') || themeDrawer;
    if (!(anchor instanceof HTMLElement) || !(anchor.parentElement instanceof HTMLElement)) {
        card.append(...drawers);
        return;
    }
    const icons = {
        'sb-simple-mode-drawer': 'fa-seedling',
        'sb-shell-style-drawer': 'fa-paw',
        'sb-panel-look-drawer': 'fa-layer-group',
        'sb-interface-drawer': 'fa-cat',
        'sb-paper-texture-drawer': 'fa-scroll',
        'sb-topbar-label-drawer': 'fa-heading',
        'sb-quick-access-shortcuts-drawer': 'fa-bolt',
        'sb-page-tours-drawer': 'fa-route',
    };
    for (const drawer of drawers) {
        drawer.classList.remove('sb-theme-settings-drawer');
        drawer.classList.add('wide100p', 'flexFlowColumn', 'sb-settings-subdrawer', 'sb-theme-lifted-drawer');
        const header = drawer.querySelector(':scope > .inline-drawer-header');
        header?.classList.add('userSettingsInnerExpandable');
        const heading = header?.querySelector(':scope > strong');
        if (heading) {
            const label = createElement('b');
            const glyph = createElement('i', { className: `fa-solid ${icons[drawer.id] || 'fa-gear'}`, attrs: { 'aria-hidden': 'true' } });
            const title = heading.textContent || '';
            label.append(glyph, ' ', createElement('span', { text: title, attrs: { 'data-i18n': title } }));
            heading.replaceWith(label);
        }
        drawer.querySelector(':scope > .sb-theme-settings-drawer-body')?.classList.add('sb-settings-subdrawer-body');
    }
    anchor.after(...drawers);
}

function updateThemePickerUi() {
    const desktopTopbarScaleInput = document.getElementById('sb-topbar-scale-desktop-input');
    const desktopTopbarScaleValue = document.getElementById('sb-topbar-scale-desktop-value');
    const bottomBarScaleInput = document.getElementById('sb-bottom-bar-scale-input');
    const bottomBarScaleValue = document.getElementById('sb-bottom-bar-scale-value');
    const desktopButtonScaleInput = document.getElementById('sb-desktop-button-scale-input');
    const desktopButtonScaleValue = document.getElementById('sb-desktop-button-scale-value');
    const mobileButtonScaleInput = document.getElementById('sb-mobile-button-scale-input');
    const mobileButtonScaleValue = document.getElementById('sb-mobile-button-scale-value');
    const customTextInput = document.getElementById('sb-topbar-custom-text-input');
    const desktopNavIconOnlyInput = document.getElementById('sb-desktop-nav-icon-only-input');
    const desktopNavShowCustomizeInput = document.getElementById('sb-desktop-nav-show-customize-input');
    const desktopNavShowQuickActionsInput = document.getElementById('sb-desktop-nav-show-quick-actions-input');
    const desktopNavReplaceQuickActionsInput = document.getElementById('sb-desktop-nav-replace-quick-actions-input');
    const desktopNavReplacementSelect = document.getElementById('sb-desktop-nav-replacement-select');
    const desktopShellSnapToChatInput = document.getElementById('sb-desktop-shell-snap-to-chat-input');
    const mobileNavIconOnlyInput = document.getElementById('sb-mobile-nav-icon-only-input');
    const mobileNavShowCustomizeInput = document.getElementById('sb-mobile-nav-show-customize-input');
    const mobileNavShowQuickActionsInput = document.getElementById('sb-mobile-nav-show-quick-actions-input');
    const mobileNavReplaceQuickActionsInput = document.getElementById('sb-mobile-nav-replace-quick-actions-input');
    const mobileNavReplacementSelect = document.getElementById('sb-mobile-nav-replacement-select');
    const paperTextureEnabledInput = document.getElementById('sb-paper-texture-enabled-input');
    const paperTextureOpacityInput = document.getElementById('sb-paper-texture-opacity-input');
    const paperTextureOpacityValue = document.getElementById('sb-paper-texture-opacity-value');

    for (const button of document.querySelectorAll('[data-sb-theme-option]')) {
        const themeId = button.getAttribute('data-sb-theme-option');
        const isActive = themeId === nnState.theme;
        button.classList.toggle('is-selected', isActive);
        button.setAttribute('aria-pressed', String(isActive));
    }

    for (const button of document.querySelectorAll('[data-sb-frontend-icon-option]')) {
        const iconId = button.getAttribute('data-sb-frontend-icon-option');
        const isActive = iconId === nnState.frontendIcon;
        button.classList.toggle('is-selected', isActive);
        button.setAttribute('aria-pressed', String(isActive));
    }

    if (desktopTopbarScaleInput instanceof HTMLInputElement) {
        desktopTopbarScaleInput.value = String(nnState.topbarScale.desktop);
    }

    if (desktopTopbarScaleValue instanceof HTMLElement) {
        desktopTopbarScaleValue.textContent = formatTopbarScale(nnState.topbarScale.desktop);
    }

    if (bottomBarScaleInput instanceof HTMLInputElement) {
        bottomBarScaleInput.value = String(nnState.bottomBarScale);
    }

    if (bottomBarScaleValue instanceof HTMLElement) {
        bottomBarScaleValue.textContent = formatTopbarScale(nnState.bottomBarScale);
    }

    if (desktopButtonScaleInput instanceof HTMLInputElement) {
        desktopButtonScaleInput.value = String(nnState.desktopButtonScale);
    }

    if (desktopButtonScaleValue instanceof HTMLElement) {
        desktopButtonScaleValue.textContent = formatTopbarScale(nnState.desktopButtonScale);
    }

    if (mobileButtonScaleInput instanceof HTMLInputElement) {
        mobileButtonScaleInput.value = String(nnState.mobileButtonScale);
    }

    if (mobileButtonScaleValue instanceof HTMLElement) {
        mobileButtonScaleValue.textContent = formatTopbarScale(nnState.mobileButtonScale);
    }

    for (const input of document.querySelectorAll('[data-sb-topbar-label-mode][data-sb-topbar-label-part]')) {
        if (!(input instanceof HTMLInputElement)) {
            continue;
        }

        const mode = input.getAttribute('data-sb-topbar-label-mode');
        const partId = normalizeTopbarLabelPart(input.getAttribute('data-sb-topbar-label-part'));
        const isChecked = mode === 'mobile'
            ? nnState.topbarLabel.mobileParts.includes(partId)
            : nnState.topbarLabel.desktopParts.includes(partId);

        input.checked = isChecked;
        input.closest('.sb-topbar-label-option')?.classList.toggle('is-selected', isChecked);
    }

    if (customTextInput instanceof HTMLInputElement && customTextInput.value !== nnState.topbarLabel.customText) {
        customTextInput.value = nnState.topbarLabel.customText;
    }

    for (const input of document.querySelectorAll('[data-sb-topbar-label-click-cycle-input]')) {
        if (!(input instanceof HTMLInputElement)) {
            continue;
        }

        input.checked = isTopbarLabelClickCycleEnabled();
        input.closest('.sb-topbar-label-option')?.classList.toggle('is-selected', input.checked);
    }

    const marqueeCheckbox = document.getElementById('sb-topbar-label-marquee-input');
    if (marqueeCheckbox instanceof HTMLInputElement) {
        marqueeCheckbox.checked = nnState.topbarLabel.marquee;
        marqueeCheckbox.closest('.sb-topbar-label-option')?.classList.toggle('is-selected', marqueeCheckbox.checked);
    }

    for (const input of document.querySelectorAll('[data-sb-compact-mode-input]')) {
        if (!(input instanceof HTMLInputElement)) {
            continue;
        }

        input.checked = nnState.compactMode;
        input.closest('.sb-compact-mode-option')?.classList.toggle('is-selected', nnState.compactMode);
    }

    for (const input of document.querySelectorAll('[data-sb-bottom-bar-visible-input]')) {
        if (!(input instanceof HTMLInputElement)) {
            continue;
        }

        input.checked = nnState.bottomChatBar.visible;
        input.closest('.sb-compact-mode-option')?.classList.toggle('is-selected', nnState.bottomChatBar.visible);
    }

    for (const input of document.querySelectorAll('input[name="sb-desktop-nav-layout"]')) {
        if (!(input instanceof HTMLInputElement)) {
            continue;
        }

        const isChecked = input.value === nnState.desktopNav.layout;
        input.checked = isChecked;
        input.closest('.sb-mobile-nav-choice')?.classList.toggle('is-selected', isChecked);
    }

    for (const input of document.querySelectorAll('input[name="sb-mobile-nav-layout"]')) {
        if (!(input instanceof HTMLInputElement)) {
            continue;
        }

        const isChecked = input.value === nnState.mobileNav.layout;
        input.checked = isChecked;
        input.closest('.sb-mobile-nav-choice')?.classList.toggle('is-selected', isChecked);
    }

    // Each Navigation group's checkbox reflects its own device's stored value, not the state in
    // force on this viewport. Quick Access stays fully live in icons-only mode -- the slots are
    // part of the right-hand cluster now, not superseded by it.

    if (desktopNavIconOnlyInput instanceof HTMLInputElement) {
        desktopNavIconOnlyInput.checked = nnState.desktopNav.iconOnly;
        const choice = desktopNavIconOnlyInput.closest('.sb-mobile-nav-choice');
        choice?.classList.toggle('is-selected', nnState.desktopNav.iconOnly);
        choice?.classList.toggle('is-disabled', false);
    }

    if (desktopNavShowCustomizeInput instanceof HTMLInputElement) {
        desktopNavShowCustomizeInput.checked = nnState.desktopNav.showCustomize;
        desktopNavShowCustomizeInput.disabled = false;
        const choice = desktopNavShowCustomizeInput.closest('.sb-mobile-nav-choice');
        const label = choice?.querySelector('.sb-mobile-nav-choice-copy > strong');
        if (label instanceof HTMLElement) {
            label.textContent = getMobileNavCustomizeLocationLabel('desktop');
        }
        choice?.classList.toggle('is-selected', nnState.desktopNav.showCustomize);
        choice?.classList.toggle('is-disabled', false);
        if (choice instanceof HTMLElement) {
            choice.style.display = nnState.desktopNav.layout === 'vertical' ? 'none' : '';
        }
    }

    if (desktopNavShowQuickActionsInput instanceof HTMLInputElement) {
        desktopNavShowQuickActionsInput.checked = nnState.desktopNav.showQuickActions;
        desktopNavShowQuickActionsInput.disabled = false;
        const choice = desktopNavShowQuickActionsInput.closest('.sb-mobile-nav-choice');
        choice?.classList.toggle('is-selected', nnState.desktopNav.showQuickActions);
        choice?.classList.toggle('is-disabled', false);
    }

    if (desktopNavReplaceQuickActionsInput instanceof HTMLInputElement) {
        desktopNavReplaceQuickActionsInput.checked = nnState.desktopNav.replaceQuickActions;
        const choice = desktopNavReplaceQuickActionsInput.closest('.sb-mobile-nav-choice');
        choice?.classList.toggle('is-selected', nnState.desktopNav.replaceQuickActions);
    }

    if (desktopNavReplacementSelect instanceof HTMLSelectElement) {
        desktopNavReplacementSelect.value = normalizeMobileNavReplacementTarget(nnState.desktopNav.replacementTarget);
        desktopNavReplacementSelect.disabled = !nnState.desktopNav.replaceQuickActions;
        desktopNavReplacementSelect.closest('.sb-mobile-nav-replacement-field')?.classList.toggle('is-disabled', !nnState.desktopNav.replaceQuickActions);
    }

    if (desktopShellSnapToChatInput instanceof HTMLInputElement) {
        desktopShellSnapToChatInput.checked = nnState.shellSizing.snapToChatWidth;
        const choice = desktopShellSnapToChatInput.closest('.sb-mobile-nav-choice');
        choice?.classList.toggle('is-selected', nnState.shellSizing.snapToChatWidth);
    }

    if (mobileNavIconOnlyInput instanceof HTMLInputElement) {
        mobileNavIconOnlyInput.checked = nnState.mobileNav.iconOnly;
        const choice = mobileNavIconOnlyInput.closest('.sb-mobile-nav-choice');
        choice?.classList.toggle('is-selected', nnState.mobileNav.iconOnly);
        choice?.classList.toggle('is-disabled', false);
    }

    if (mobileNavShowCustomizeInput instanceof HTMLInputElement) {
        mobileNavShowCustomizeInput.checked = nnState.mobileNav.showCustomize;
        mobileNavShowCustomizeInput.disabled = false;
        const choice = mobileNavShowCustomizeInput.closest('.sb-mobile-nav-choice');
        const label = choice?.querySelector('.sb-mobile-nav-choice-copy > strong');
        if (label instanceof HTMLElement) {
            label.textContent = getMobileNavCustomizeLocationLabel();
        }
        choice?.classList.toggle('is-selected', nnState.mobileNav.showCustomize);
        choice?.classList.toggle('is-disabled', false);
        if (choice instanceof HTMLElement) {
            choice.style.display = nnState.mobileNav.layout === 'vertical' ? 'none' : '';
        }
    }

    if (mobileNavShowQuickActionsInput instanceof HTMLInputElement) {
        mobileNavShowQuickActionsInput.checked = nnState.mobileNav.showQuickActions;
        mobileNavShowQuickActionsInput.disabled = false;
        const choice = mobileNavShowQuickActionsInput.closest('.sb-mobile-nav-choice');
        choice?.classList.toggle('is-selected', nnState.mobileNav.showQuickActions);
        choice?.classList.toggle('is-disabled', false);
    }

    if (mobileNavReplaceQuickActionsInput instanceof HTMLInputElement) {
        mobileNavReplaceQuickActionsInput.checked = nnState.mobileNav.replaceQuickActions;
        const choice = mobileNavReplaceQuickActionsInput.closest('.sb-mobile-nav-choice');
        choice?.classList.toggle('is-selected', nnState.mobileNav.replaceQuickActions);
    }

    if (mobileNavReplacementSelect instanceof HTMLSelectElement) {
        mobileNavReplacementSelect.value = normalizeMobileNavReplacementTarget(nnState.mobileNav.replacementTarget);
        mobileNavReplacementSelect.disabled = !nnState.mobileNav.replaceQuickActions;
        mobileNavReplacementSelect.closest('.sb-mobile-nav-replacement-field')?.classList.toggle('is-disabled', !nnState.mobileNav.replaceQuickActions);
    }

    const hideTourButtonsInput = document.getElementById('sb-hide-tour-buttons-input');
    if (hideTourButtonsInput instanceof HTMLInputElement) {
        hideTourButtonsInput.checked = nnState.tourButtonsHidden;
        hideTourButtonsInput.closest('.sb-mobile-nav-choice')?.classList.toggle('is-selected', nnState.tourButtonsHidden);
    }

    const simpleModeInput = document.getElementById('sb-simple-mode-input');
    if (simpleModeInput instanceof HTMLInputElement) {
        const simpleModeOn = isSimpleModeEnabled();
        simpleModeInput.checked = simpleModeOn;
        simpleModeInput.closest('.sb-mobile-nav-choice')?.classList.toggle('is-selected', simpleModeOn);
    }

    const kittylessInput = document.getElementById('sb-kittyless-enabled-input');
    if (kittylessInput instanceof HTMLInputElement) {
        const styleHidesCats = nnState.theme === 'kittyless';
        const termeownalOwnsCats = typeof nnState.kittylessOverride === 'boolean';
        kittylessInput.checked = isKittylessChosen();
        kittylessInput.disabled = styleHidesCats;
        kittylessInput.closest('.sb-mobile-nav-choice')?.classList.toggle('is-selected', kittylessInput.checked);
        kittylessInput.closest('.sb-kittyless-setting')?.classList.toggle('is-disabled', styleHidesCats);
        const caption = document.getElementById('sb-kittyless-caption');
        if (caption) {
            caption.textContent = termeownalOwnsCats
                ? 'Termeownal UI is using its own Hide cats choice. This switch applies when Termeownal UI is off.'
                : styleHidesCats
                    ? 'The Kittyless style always hides the cats. Pick another style to choose for yourself.'
                    : 'Hide the cats, ears, paws and sleeping animals while keeping the style you picked.';
        }
    }

    if (paperTextureEnabledInput instanceof HTMLInputElement) {
        paperTextureEnabledInput.checked = nnState.paperTextureEnabled;
        const choice = paperTextureEnabledInput.closest('.sb-mobile-nav-choice');
        choice?.classList.toggle('is-selected', nnState.paperTextureEnabled);
    }

    if (paperTextureOpacityInput instanceof HTMLInputElement) {
        paperTextureOpacityInput.min = String(NN_PAPER_TEXTURE_OPACITY.min);
        paperTextureOpacityInput.max = String(NN_PAPER_TEXTURE_OPACITY.max);
        paperTextureOpacityInput.step = String(NN_PAPER_TEXTURE_OPACITY.step);
        paperTextureOpacityInput.value = String(nnState.paperTextureOpacity);
        paperTextureOpacityInput.disabled = !nnState.paperTextureEnabled;
        paperTextureOpacityInput.closest('.sb-theme-slider-group')?.classList.toggle('is-disabled', !nnState.paperTextureEnabled);
    }

    if (paperTextureOpacityValue instanceof HTMLElement) {
        paperTextureOpacityValue.textContent = formatPaperTextureOpacity(nnState.paperTextureOpacity);
    }

    for (const button of document.querySelectorAll('[data-sb-message-style]')) {
        const isActive = button.getAttribute('data-sb-message-style') === getCurrentMessageStyle();
        button.classList.toggle('is-selected', isActive);
        button.setAttribute('aria-pressed', String(isActive));
    }
}

// `readable` is the global search's index: it includes the Shell Style card and reads labels
// with clean spacing. Phone quick actions keep the older labels because their saved keys use them.
function createSearchIndex(tabState, { includeThemeCard = false, readable = false } = {}) {
    const searchRoot = tabState.searchRoot;
    if (!(searchRoot instanceof HTMLElement)) {
        return [];
    }

    const entries = [];
    const seen = new Set();
    const excludedSelector = includeThemeCard || readable
        ? '.sb-search-result, [data-sb-search-index-ignore], .sb-legacy-search-hidden, .sb-mobile-quick-actions-group, .sb-desktop-quick-actions-group'
        : '.sb-search-result, [data-sb-search-index-ignore], .sb-theme-card, .sb-legacy-search-hidden';
    const simpleModeOn = isSimpleModeEnabled();

    for (const element of searchRoot.querySelectorAll(readable ? NN_SEARCH_READABLE_TARGET_SELECTOR : NN_SEARCH_TARGET_SELECTOR)) {
        if (!(element instanceof HTMLElement)) {
            continue;
        }

        if (element.closest(excludedSelector) || (readable && element.matches(NN_SEARCH_JUMBLED_ROW_SELECTOR))) {
            continue;
        }

        // Simple Mode tucks the Advanced settings tab away, so its settings leave search too.
        if (simpleModeOn && element.closest('.inline-drawer[data-settings-tab="advanced"]')) {
            continue;
        }

        const sectionLabel = getSearchSectionLabel(element, tabState.label, { readable });
        const searchText = getSearchText(element, sectionLabel, { readable });
        const displayText = getSearchDisplayText(element, sectionLabel, { readable });
        const dedupeKey = getSearchEntryDedupeKey(tabState, sectionLabel, displayText, { element });

        if (searchText.length < 3 || seen.has(dedupeKey)) {
            continue;
        }

        seen.add(dedupeKey);
        entries.push({
            element,
            searchText,
            displayText,
            sectionLabel,
            tabId: tabState.id,
            tabLabel: tabState.label,
            dedupeKey,
        });
    }

    return entries;
}

/**
 * Returns synthetic search entries for all personas from power_user.personas.
 * These are not in the DOM in a searchable form (paginated list), so we read
 * the data directly and provide an action that navigates to the persona.
 */
function getPersonaSearchEntries(tabState) {
    const context = getSillyTavernContext();
    const personas = context?.powerUserSettings?.personas ?? {};
    const personaDescriptions = context?.powerUserSettings?.persona_descriptions ?? {};
    const defaultPersona = context?.powerUserSettings?.default_persona ?? '';
    const entries = [];

    for (const [avatarId, name] of Object.entries(personas)) {
        if (!name || name === '[Unnamed Persona]') continue;
        const personaDescription = personaDescriptions[avatarId]?.description ?? '';
        const personaTitle = personaDescriptions[avatarId]?.title ?? '';
        const searchText = normalizeText([
            name,
            avatarId,
            personaTitle,
            personaDescription,
            avatarId === defaultPersona ? 'default persona' : '',
        ].join(' '));

        if (searchText.length < 2) continue;

        entries.push({
            element: null,
            searchText,
            displayText: name,
            isTypedText: true,
            sectionLabel: 'Persona',
            tabId: tabState.id,
            tabLabel: tabState.label,
            dedupeKey: getSearchEntryDedupeKey(tabState, 'Persona', name, { avatarId }),
            action: () => {
                // Activate the persona tab and trigger ST's own persona search
                openCharacterPanelTab('persona');
                window.setTimeout(() => {
                    const searchInput = document.getElementById('persona_search_bar');
                    if (searchInput instanceof HTMLInputElement) {
                        searchInput.value = name;
                        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                }, 80);
            },
        });
    }

    return entries;
}

function getSearchSectionLabel(element, fallback, { readable = false } = {}) {
    const readText = node => String((readable ? getSearchElementText(node) : node?.textContent) ?? '').replace(/\s+/g, ' ').trim();

    // For extension containers: use the extension's own name/header, not the parent tab label
    const extContainer = element.closest('.extension_container, [id$="-container"]');
    if (extContainer instanceof HTMLElement) {
        const extName = extContainer.querySelector('.extension_name')
            ?? extContainer.querySelector(':scope > .inline-drawer > .inline-drawer-toggle b, :scope > .inline-drawer > .inline-drawer-header b')
            ?? extContainer.querySelector(':scope > .inline-drawer > .inline-drawer-toggle, :scope > .inline-drawer > .inline-drawer-header')
            ?? extContainer.querySelector('h3, h4, strong');
        if (extName) {
            const text = readText(extName);
            if (text) return text;
        }
    }

    // Walk up to the nearest inline-drawer and use its toggle header as the section
    const inlineDrawer = element.closest('.inline-drawer');
    if (inlineDrawer instanceof HTMLElement) {
        const toggle = inlineDrawer.querySelector(':scope > .inline-drawer-toggle');
        if (toggle) {
            const text = readable ? getSearchHeadingText(toggle, { readable }) : readText(toggle);
            if (text && text !== fallback) return text;
        }
    }

    const preferred = element.closest('.persona_management_global_settings')
        ?? (readable ? null : element.closest('.bg-header-row-1') ?? element.closest('.bg-header-row-2'))
        ?? element.closest('label, h3, h4, h5, strong');

    const text = preferred ? readText(preferred) : String(fallback ?? '').trim();
    return text || fallback;
}

// The element a folded section result scrolls to, matching the order getSearchSectionLabel uses.
function getSearchSectionElement(element) {
    if (!(element instanceof HTMLElement)) {
        return null;
    }
    return element.closest('.extension_container, [id$="-container"]')
        ?? element.closest('.inline-drawer')
        ?? element;
}

function getSearchPageEntries() {
    const pages = NN_SEARCH_PAGES.map(page => ({
        element: null,
        searchText: normalizeText([page.label, page.route.replace(/-/g, ' '), ...page.keywords].join(' ')),
        displayText: page.label,
        sectionLabel: '',
        detail: page.description,
        keywords: [page.route.replace(/-/g, ' '), ...page.keywords].map(normalizeText),
        tabId: page.route,
        tabLabel: 'Pages',
        groupLabel: 'Pages',
        kind: 'page',
        covers: page.covers ?? [],
        dedupeKey: `page::${page.route}`,
        action: () => {
            const railButton = document.querySelector(`#neconyan-workspace-rail [data-neconyan-route="${CSS.escape(page.route)}"]`);
            if (railButton instanceof HTMLElement) {
                railButton.click();
                return;
            }
            globalThis.NeconyanWelcome?.activateRoute?.(page.route);
        },
    }));
    const tools = getNeconyanNativeTools().filter(tool => !pages.some(page => page.displayText === tool.label))
        .map(tool => ({ displayText: tool.label, searchText: `${tool.label} ${tool.id} ${tool.description || ''}`,
            detail: tool.description || 'Open this included tool.', kind: 'page', groupLabel: 'Tools',
            dedupeKey: `tool::${tool.id}`, action: () => activateNeconyanRailTool(tool.id) }));
    const modes = NECONYAN_MODE_DEFINITIONS.map(mode => ({ displayText: mode.label,
        searchText: `${mode.label} mode`, detail: 'Switch the current chat mode.', kind: 'page', groupLabel: 'Modes',
        dedupeKey: `mode::${mode.id}`, action: () => activateNeconyanMode(mode.id) }));
    return [...pages, ...tools, ...modes, { displayText: 'Handbook', searchText: 'handbook documentation help guide manual',
        detail: 'Open the official Neconyan handbook.', kind: 'page', groupLabel: 'Help', dedupeKey: 'handbook',
        action: () => window.open('https://platberlitz.github.io/neconyan-docs/', '_blank', 'noopener,noreferrer') }];
}

function collectGlobalSearchMatches(query) {
    const normalizedQuery = foldSearchText(query).replace(/\s+/g, ' ').trim();

    if (!normalizedQuery) {
        return [];
    }

    const searchTerms = normalizedQuery.split(' ').filter(Boolean);
    const wordPatterns = searchTerms.map(getSearchWordStartPattern);
    const matcher = createSearchMatcher(query);

    const searchSources = [{ shellKey: 'pages', shellLabel: 'Pages', entries: getSearchPageEntries() }];

    for (const [shellKey, shellState] of Object.entries(nnState.shells)) {
        const shellLabel = getShellConfig(shellKey)?.title || shellKey;
        const entries = [];

        for (const tabState of shellState.tabs.values()) {
            // Keep quick-action labels stable; their index also supplies persisted action keys.
            entries.push(...createSearchIndex(tabState, { readable: true }));
        }

        searchSources.push({ shellKey, shellLabel, entries });
    }

    // Characters is a separate drawer rather than an nnState shell, so merge its navigation
    // entries explicitly. This keeps its tabs discoverable even when the drawer is closed.
    searchSources.push({
        shellKey: 'characters',
        shellLabel: 'Characters',
        entries: getCharacterPanelSearchEntries(),
    });

    const collectMatches = (isMatch) => {
        const matches = new Map();

        for (const { shellKey, shellLabel, entries } of searchSources) {
            for (const entry of entries) {
                if (!isMatch(entry.searchText) || isSearchElementSwitchedOff(entry.element)) {
                    continue;
                }

                const { score, sectionOnly } = scoreSearchEntry(entry, normalizedQuery, wordPatterns);
                const sectionText = foldSearchText(entry.sectionLabel).replace(/\s+/g, ' ').trim();
                // Controls that only matched through their section name fold into one result
                // for that section, so a section search does not list every button inside it.
                const isSection = typeof entry.action !== 'function'
                    && !entry.kind
                    && Boolean(sectionText)
                    && (sectionOnly || (foldSearchText(entry.displayText).replace(/\s+/g, ' ').trim() === sectionText
                        && entry.element instanceof HTMLElement
                        && entry.element.matches(NN_SEARCH_SECTION_HEADING_SELECTOR)));
                const isWholeTab = isSection && sectionText === foldSearchText(entry.tabLabel).replace(/\s+/g, ' ').trim();
                const match = {
                    ...entry,
                    ...(isSection ? {
                        kind: 'section',
                        displayText: entry.sectionLabel,
                        element: isWholeTab ? null : sectionOnly ? getSearchSectionElement(entry.element) : entry.element,
                        dedupeKey: `${entry.tabId}::section::${sectionText}`,
                    } : {}),
                    shellKey,
                    shellLabel,
                    advanced: entry.advanced === true || NN_ADVANCED_SEARCH_ROUTES.has(`${shellKey}:${entry.tabId}`),
                    score,
                };
                const matchKey = [
                    shellKey,
                    match.dedupeKey || [
                        entry.tabId,
                        foldSearchText(entry.sectionLabel).replace(/\s+/g, ' ').trim(),
                        foldSearchText(entry.displayText).replace(/\s+/g, ' ').trim(),
                    ].filter(Boolean).join('::'),
                ].filter(Boolean).join('::');
                const existingMatch = matches.get(matchKey);
                const shouldReplaceMatch = !existingMatch
                    || match.score > existingMatch.score
                    || (match.score === existingMatch.score
                        && typeof match.action === 'function'
                        && typeof existingMatch.action !== 'function');

                if (shouldReplaceMatch) {
                    matches.set(matchKey, match);
                }
            }
        }

        return matches;
    };

    // A good literal match must not hide another result with a misspelt name.
    const matches = collectMatches(matcher);

    for (const match of matches.values()) {
        for (const coveredKey of match.covers ?? []) {
            matches.delete(coveredKey);
        }
    }

    const ranked = Array.from(matches.values()).sort((left, right) => right.score - left.score);
    // Matching pages always make the list, even when many settings outrank them.
    const pages = ranked.filter(match => match.kind === 'page').slice(0, NN_UNIVERSAL_SEARCH_PAGE_LIMIT);
    const settings = ranked
        .filter(match => match.kind !== 'page')
        .slice(0, NN_UNIVERSAL_SEARCH_RESULT_LIMIT - pages.length);
    const ordered = [...pages, ...settings].sort((left, right) => right.score - left.score);
    // A page found by its own name goes first: results are grouped, and settings groups
    // would otherwise push it down the list.
    const namedPages = ordered.filter(match => match.kind === 'page' && match.score >= 80);
    return [...namedPages, ...ordered.filter(match => !namedPages.includes(match))];
}

function getTabSearchEntries(tabState, { includeThemeCard = false } = {}) {
    const searchIndex = includeThemeCard ? createSearchIndex(tabState, { includeThemeCard }) : tabState.searchIndex;

    if (!searchIndex) {
        tabState.searchIndex = createSearchIndex(tabState);
    }

    return [
        ...(searchIndex || tabState.searchIndex),
        ...(tabState.id === 'persona'
            ? getPersonaSearchEntries(tabState)
            : tabState.id === 'characters'
                ? getCharacterPanelSearchEntries()
                : []),
    ];
}

function getMobileQuickActionSearchSources() {
    const searchSources = [{ shellKey: 'pages', shellLabel: 'Pages', entries: getSearchPageEntries() }];

    for (const [shellKey, shellState] of Object.entries(nnState.shells)) {
        const shellLabel = getShellConfig(shellKey)?.title || shellKey;
        const entries = [];
        for (const tabState of shellState.tabs.values()) {
            entries.push(...getTabSearchEntries(tabState, { includeThemeCard: true }));
        }
        searchSources.push({ shellKey, shellLabel, entries });
    }
    searchSources.push({ shellKey: 'characters', shellLabel: 'Characters', entries: getCharacterPanelSearchEntries() });
    return searchSources;
}

function getMobileQuickActionSearchMatches(query, { sources = null } = {}) {
    const normalizedQuery = foldSearchText(query).replace(/\s+/g, ' ').trim();

    if (normalizedQuery.length < 2) {
        return [];
    }

    const matcher = createSearchMatcher(query);
    const matches = new Map();
    const searchSources = sources || getMobileQuickActionSearchSources();

    for (const { shellKey, shellLabel, entries } of searchSources) {
        for (const entry of entries) {
            if (!matcher(entry.searchText)) {
                continue;
            }

            const match = {
                ...entry,
                shellKey,
                shellLabel,
                advanced: entry.advanced === true || NN_ADVANCED_SEARCH_ROUTES.has(`${shellKey}:${entry.tabId}`),
                score: matcher(entry.displayText) || matcher(entry.searchText) / 2,
            };
            const matchKey = [shellKey, entry.dedupeKey].filter(Boolean).join('::');
            const existingMatch = matches.get(matchKey);

            if (!existingMatch || match.score > existingMatch.score) {
                matches.set(matchKey, match);
            }
        }
    }

    const ranked = Array.from(matches.values()).sort((left, right) => right.score - left.score);
    const pages = ranked.filter(match => match.kind === 'page').slice(0, NN_UNIVERSAL_SEARCH_PAGE_LIMIT);
    const settings = ranked.filter(match => match.kind !== 'page').slice(0, NN_UNIVERSAL_SEARCH_RESULT_LIMIT - pages.length);
    return [...pages, ...settings];
}

function findMobileQuickActionMatch(action) {
    const normalizedAction = normalizeMobileQuickAction(action);
    if (!normalizedAction) {
        return null;
    }

    if (normalizedAction.shellKey === 'pages') {
        return getQuickActionPageEntry(normalizedAction);
    }

    const shellState = getShellState(normalizedAction.shellKey);
    const tabState = shellState?.tabs.get(normalizedAction.tabId);
    if (!tabState) {
        return null;
    }

    const entries = getTabSearchEntries(tabState, { includeThemeCard: true });
    const exactMatch = entries.find(entry => entry.dedupeKey === normalizedAction.dedupeKey);
    const fallbackMatch = exactMatch || entries.find(entry => (
        foldSearchText(entry.sectionLabel).replace(/\s+/g, ' ').trim() === foldSearchText(normalizedAction.sectionLabel).replace(/\s+/g, ' ').trim()
        && foldSearchText(entry.displayText).replace(/\s+/g, ' ').trim() === foldSearchText(normalizedAction.displayText).replace(/\s+/g, ' ').trim()
    ));

    if (!fallbackMatch) {
        return null;
    }

    return {
        ...fallbackMatch,
        shellKey: normalizedAction.shellKey,
        shellLabel: normalizedAction.shellKey === 'characters'
            ? 'Characters'
            : getShellConfig(normalizedAction.shellKey)?.title || normalizedAction.shellKey,
    };
}

function activateMobileQuickAction(action) {
    const match = findMobileQuickActionMatch(action);
    if (action.shellKey === 'pages' && match) {
        revealSearchMatch(action.shellKey, match);
        return;
    }
    if (!match) {
        if (action.shellKey === 'characters') {
            openCharacterPanelTab(action.tabId);
            return;
        }

        openShell(action.shellKey, action.tabId);
        return;
    }

    if (action.shellKey === 'characters') {
        revealSearchMatch(action.shellKey, match);
        return;
    }

    revealSearchMatch(action.shellKey, match);
}

function activateMobileNavAction(action) {
    const normalizedAction = normalizeMobileQuickAction(action);
    if (!normalizedAction) {
        return;
    }

    if (isMobileViewport()) {
        closeMobileNav();
    }

    if (normalizedAction.type === 'custom') {
        activateMobileQuickAction(normalizedAction);
        return;
    }

    if (normalizedAction.type === 'shell') {
        closeAllDropdowns({ except: normalizedAction.shellKey });
        openShell(normalizedAction.shellKey);
        return;
    }

    if (normalizedAction.shellKey === 'characters') {
        openCharacterPanelTab(normalizedAction.tabId);
        return;
    }

    closeAllDropdowns({ except: normalizedAction.shellKey });
    openShell(normalizedAction.shellKey, normalizedAction.tabId);
}

function cancelSavedSearch() {
    const state = getUniversalSearchState();
    clearTimeout(state.savedTimer);
    state.savedController?.abort();
    state.savedController = null;
    state.savedTicket = (state.savedTicket || 0) + 1;
}

function renderUniversalSearchResults(query) {
    cancelSavedSearch();
    const state = getUniversalSearchState();
    const trimmedQuery = String(query ?? '').trim().slice(0, 200);
    const matches = trimmedQuery ? collectGlobalSearchMatches(trimmedQuery) : [];
    renderSearchMatches(trimmedQuery, matches, { loading: Boolean(trimmedQuery) });
    if (!trimmedQuery || !state.expanded) return;
    const ticket = state.savedTicket;
    const owner = getCurrentUserHandle();
    const controller = new AbortController();
    state.savedController = controller;
    const saved = new Map();
    const isCurrent = () => state.expanded && state.savedTicket === ticket && owner === getCurrentUserHandle();
    const load = async (offset = 0) => {
        if (!isCurrent()) return;
        renderSearchMatches(trimmedQuery, [...matches, ...saved.values()], { loading: true });
        try {
            const data = await searchSavedContent(trimmedQuery, { signal: controller.signal, offset });
            if (!isCurrent()) return;
            for (const result of data.results) {
                saved.set(result.id, { ...result, isTypedText: true, action: () => openSavedSearchResult(result, {
                    openCharacters: async avatar => {
                        const index = characters.findIndex(character => character.avatar === avatar);
                        if (index < 0) throw new Error(uiText('This character is no longer available. Search again.'));
                        await selectCharacterById(index);
                        openCharacterPanelTab('editor');
                    },
                    openPersona: ({ name }) => {
                        openCharacterPanelTab('persona');
                        const input = document.getElementById('persona_search_bar');
                        if (input) { input.value = name; input.dispatchEvent(new Event('input', { bubbles: true })); }
                    },
                    openLorebooks: () => openCharacterPanelTab('world-info'),
                    openArchive: async archiveHash => {
                        // Asked for by name first: WebKit never retries a file that failed as another module's import.
                        await Promise.all([
                            import('./extensions/neconyan-chats-archive/src/core.js'),
                            import('./extensions/neconyan-chats-archive/src/api.js'),
                            import('./extensions/neconyan-chats-archive/src/saved-work.js'),
                        ]);
                        const { openArchive } = await import('./extensions/neconyan-chats-archive/src/ui.js');
                        await openArchive(getSillyTavernContext(), null, { archiveHash });
                    },
                }) });
            }
            renderSearchMatches(trimmedQuery, [...matches, ...saved.values()], {
                message: data.unavailable.length ? t`Some content could not be searched: ${data.unavailable.map(area => translate(area)).join(', ')}.` : '',
                loadMore: data.nextOffset === null ? null : () => load(data.nextOffset),
            });
        } catch (error) {
            if (!isCurrent() || controller.signal.aborted) return;
            renderSearchMatches(trimmedQuery, [...matches, ...saved.values()], {
                message: error.message, loadMore: () => load(offset), moreLabel: 'Retry saved-content search',
            });
        }
    };
    state.savedTimer = setTimeout(() => void load(), 200);
}

function createSearchGroupLabel(match) {
    const label = createElement('div', { className: 'sb-search-result-group-label' });
    if (match.groupLabel) {
        const span = createElement('span', { text: match.groupLabel });
        if (translate(match.groupLabel) === match.groupLabel) {
            span.lang = 'en';
        }
        label.appendChild(span);
        return label;
    }

    label.appendChild(createElement('span', { text: match.shellLabel }));
    label.appendChild(createElement('span', { text: ' · ', attrs: { 'data-i18n-ignore': 'true' } }));
    const tabSpan = createElement('span', { text: match.tabLabel });
    if (match.tabLabel && translate(match.tabLabel) === match.tabLabel) {
        tabSpan.lang = 'en';
    }
    label.appendChild(tabSpan);
    return label;
}

function renderSearchMatches(query, matches, { loading = false, message = '', loadMore = null, moreLabel = 'More saved results' } = {}) {
    const searchState = getUniversalSearchState();
    const results = searchState.results;

    if (!(results instanceof HTMLElement)) {
        return;
    }

    const selectedKey = results.querySelector('.sb-search-result.is-active')?.dataset.searchKey;
    const previousScroll = results.scrollTop;
    results.replaceChildren();
    searchState.activeIndex = -1;
    searchState.input?.removeAttribute('aria-activedescendant');

    if (!searchState.expanded) {
        results.classList.remove('is-visible');
        return;
    }

    const trimmedQuery = String(query ?? '').trim();

    if (!trimmedQuery) {
        renderSearchEmptyState(results, NN_UNIVERSAL_SEARCH_IDLE_TITLE, NN_UNIVERSAL_SEARCH_IDLE_HINT);
        results.classList.add('is-visible');
        return;
    }

    const groupedMatches = new Map();
    for (const match of [...matches].sort((a, b) => b.score - a.score)) {
        const groupLabel = match.groupLabel || `${match.shellLabel} · ${match.tabLabel}`;
        if (!groupedMatches.has(groupLabel)) {
            groupedMatches.set(groupLabel, []);
        }
        groupedMatches.get(groupLabel).push(match);
    }

    let resultIndex = 0;
    for (const groupMatches of groupedMatches.values()) {
        const group = createElement('div', {
            className: 'sb-search-result-group',
            attrs: {
                role: 'group',
                'aria-label': groupMatches[0].groupLabel
                    ? translate(groupMatches[0].groupLabel)
                    : [groupMatches[0].shellLabel, groupMatches[0].tabLabel].map(label => translate(label)).join(' · '),
            },
        });
        group.appendChild(createSearchGroupLabel(groupMatches[0]));

        for (const match of groupMatches) {
            const button = createElement('button', {
                className: 'sb-search-result',
                attrs: {
                    type: 'button',
                    role: 'option',
                    id: `sb-search-result-${resultIndex++}`,
                    'aria-selected': 'false',
                },
            });
            const label = match.displayText || match.sectionLabel || match.tabLabel;
            const labelText = foldSearchText(label).replace(/\s+/g, ' ').trim();
            const sectionText = foldSearchText(match.sectionLabel).replace(/\s+/g, ' ').trim();
            // Say where a setting lives when its section adds something the group label does not.
            const detailText = match.detail || (
                match.kind !== 'section'
                && sectionText
                && sectionText !== labelText
                && sectionText !== foldSearchText(match.tabLabel).replace(/\s+/g, ' ').trim()
                    ? t`in ${translate(match.sectionLabel)}`
                    : ''
            );
            button.dataset.searchKey = `${match.shellKey}:${match.dedupeKey}`;
            const kindText = match.kindLabel || (match.kind === 'page'
                ? 'Open page'
                : match.kind === 'section'
                    ? 'Open section'
                    : match.kind === 'tab'
                        ? 'Open tab'
                        : typeof match.action === 'function' ? 'Quick action' : 'Jump to setting');

            // Names and words people typed stay as typed, also when they equal a caption.
            const attrs = match.isTypedText ? { 'data-i18n-ignore': '' } : {};
            button.appendChild(createElement('strong', { text: label, attrs }));

            if (detailText) {
                button.appendChild(createElement('span', { text: detailText, attrs }));
            }

            button.appendChild(createElement('small', { text: kindText }));

            button.addEventListener('click', () => {
                clearUniversalSearch({ blur: true });
                revealSearchMatch(match.shellKey, match);
            });

            group.appendChild(button);
        }

        results.appendChild(group);
    }

    if (!results.childElementCount && !loading && !message) {
        renderSearchEmptyState(
            results,
            `No matches for "${trimmedQuery}" yet.`,
            NN_UNIVERSAL_SEARCH_EMPTY_HINT,
        );
    }

    if (loading || message) {
        results.appendChild(createElement('div', { className: 'sb-search-empty',
            text: loading ? 'Searching saved content…' : message, attrs: { role: 'status' } }));
    }
    if (loadMore) {
        const more = createElement('button', { className: 'sb-search-result', text: moreLabel,
            attrs: { type: 'button', role: 'option', id: `sb-search-result-${resultIndex++}`, 'aria-selected': 'false' } });
        more.addEventListener('click', event => {
            // Rendering removes this button before the document's outside-click handler runs.
            event.stopPropagation();
            void loadMore();
        });
        results.appendChild(more);
    }

    results.classList.add('is-visible');
    const buttons = [...results.querySelectorAll('.sb-search-result')];
    const selected = selectedKey ? buttons.findIndex(button => button.dataset.searchKey === selectedKey) : -1;
    setUniversalSearchActiveIndex(selected >= 0 ? selected : buttons.length ? 0 : -1);
    if (selected >= 0) results.scrollTop = previousScroll;
}

function setUniversalSearchActiveIndex(index) {
    const searchState = getUniversalSearchState();
    const results = searchState.results;
    const input = searchState.input;

    if (!(results instanceof HTMLElement)) {
        return;
    }

    const buttons = Array.from(results.querySelectorAll('.sb-search-result'));
    searchState.activeIndex = buttons.length ? Math.min(Math.max(index, 0), buttons.length - 1) : -1;

    for (let i = 0; i < buttons.length; i++) {
        const button = buttons[i];
        const active = i === searchState.activeIndex;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', String(active));
        if (active) {
            input?.setAttribute('aria-activedescendant', button.id);
            scrollElementIntoManagedView(button, { block: 'nearest' });
        }
    }

    if (searchState.activeIndex === -1) {
        input?.removeAttribute('aria-activedescendant');
    }
}

function expandHiddenAccordions(target) {
    const hiddenContents = [];
    let current = target.parentElement;

    while (current) {
        if (current instanceof HTMLDetailsElement) {
            current.open = true;
        }
        if (current.classList.contains('inline-drawer-content') && getComputedStyle(current).display === 'none') {
            hiddenContents.push(current);
        }
        if (current.hidden && current.getAttribute('role') === 'tabpanel') {
            document.querySelector(`[role="tab"][aria-controls="${CSS.escape(current.id)}"]`)?.click();
        }

        current = current.parentElement;
    }

    for (const content of hiddenContents.reverse()) {
        const toggle = content.previousElementSibling?.classList.contains('inline-drawer-toggle')
            ? content.previousElementSibling
            : content.parentElement?.querySelector(':scope > .inline-drawer-toggle');

        if (toggle instanceof HTMLElement) {
            toggle.click();
        }
    }
}

const NN_REVEAL_SETTLE_MAX_MS = 1200;

function isRevealAncestorAnimating(target) {
    const jQuery = window.jQuery;
    if (typeof jQuery !== 'function') {
        return false;
    }

    for (let current = target.parentElement; current; current = current.parentElement) {
        if (current.classList.contains('inline-drawer-content') && jQuery(current).is(':animated')) {
            return true;
        }
    }

    return false;
}

function getRevealLayoutSignature(target) {
    const scroller = getManagedScrollContainer(target);
    const targetRect = target.getBoundingClientRect();
    if (!scroller) {
        return `${Math.round(targetRect.top)}:${Math.round(targetRect.height)}`;
    }

    const offset = targetRect.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    return `${scroller.scrollHeight}:${Math.round(offset)}:${Math.round(targetRect.height)}`;
}

// Opening a drawer slides it open over a few frames, and a scroll measured before it finishes stops short of the target.
function scrollRevealedElementWhenSettled(target, options) {
    const startedAt = performance.now();
    let previousSignature = null;

    const step = () => {
        if (!target.isConnected) {
            return;
        }

        const signature = getRevealLayoutSignature(target);
        const settled = signature === previousSignature && !isRevealAncestorAnimating(target);
        previousSignature = signature;

        if (settled || performance.now() - startedAt >= NN_REVEAL_SETTLE_MAX_MS) {
            scrollElementIntoManagedView(target, options);
            return;
        }

        window.requestAnimationFrame(step);
    };

    window.requestAnimationFrame(step);
}

function getRevealScrollOptions() {
    return {
        block: 'center',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    };
}

const NN_SEARCH_HIGHLIGHT_CLASS = 'highlighted-drawer';
const NN_SEARCH_HIGHLIGHT_DURATION_MS = 1800;

function pulseSearchTarget(target, { exact = false } = {}) {
    if (!(target instanceof HTMLElement)) {
        return;
    }

    const drawer = exact ? null : target.closest('.inline-drawer');
    const highlightTarget = drawer instanceof HTMLElement ? drawer : target;

    document.querySelectorAll('.' + NN_SEARCH_HIGHLIGHT_CLASS)
        .forEach(el => el.classList.remove(NN_SEARCH_HIGHLIGHT_CLASS));

    highlightTarget.classList.add(NN_SEARCH_HIGHLIGHT_CLASS);
    window.setTimeout(() => {
        highlightTarget.classList.remove(NN_SEARCH_HIGHLIGHT_CLASS);
    }, NN_SEARCH_HIGHLIGHT_DURATION_MS);
}

function revealSettingsCategoryFor(target) {
    if (!(target instanceof HTMLElement)) {
        return;
    }

    target.dispatchEvent(new CustomEvent('sb:reveal-search-target', { bubbles: true, detail: { target } }));

    const settingsContent = document.getElementById('user-settings-block-content');
    if (!settingsContent || !settingsContent.contains(target)) {
        return;
    }

    // The Settings tabs controller owns the active tab; it has already handled the event above when it is listening.
    const taggedDrawer = target.closest('.inline-drawer[data-settings-tab]');
    const settingsTabs = globalThis.NeconyanSettingsTabs;
    const category = taggedDrawer instanceof HTMLElement ? settingsTabs?.resolveCategory?.(taggedDrawer.getAttribute('data-settings-tab')) : null;
    if (category) {
        if (settingsTabs.getCategory?.() !== category) {
            settingsTabs.setCategory?.(category);
        }
        return;
    }

    settingsContent.setAttribute('data-search-active', 'true');
    const tabNav = document.getElementById('sb-settings-tabs');
    if (tabNav) {
        const clearSearchActive = () => {
            settingsContent.removeAttribute('data-search-active');
            tabNav.removeEventListener('click', clearSearchActive);
        };
        tabNav.addEventListener('click', clearSearchActive);
    }
}

async function openExtensionSettings(id) {
    const selector = { regex: '#open_regex_editor', expressions: '#expression_tab_sprites' }[id];
    if (!selector) return false;
    closeMobileNav();
    const extension = findExtension(id);
    const element = extension?.enabled && await waitForNeconyanNativeReady(selector, 4000);
    if (!(element instanceof HTMLElement)) {
        globalThis.toastr?.info?.(extension?.enabled
            ? 'These settings have not loaded. Check Manage extensions.'
            : 'Enable this tool in Manage extensions, then reload.', 'Extensions');
        return openNeconyanNativeManage();
    }
    revealSearchMatch('right', { tabId: 'extensions', element });
    return true;
}

function revealSearchMatch(shellKey, match) {
    closeAllDropdowns({ except: shellKey });

    // Entries with a custom action (e.g. persona results) bypass DOM scrolling
    if (typeof match.action === 'function') {
        Promise.resolve().then(() => match.action()).catch(error => {
            globalThis.toastr?.error?.(error.message || 'This result could not be opened. Search again.');
        });
        return;
    }

    if (shellKey === 'characters') {
        openCharacterPanelTab(match.tabId);

        if (match.element instanceof HTMLElement) {
            window.setTimeout(() => {
                expandHiddenAccordions(match.element);
                scrollRevealedElementWhenSettled(match.element, getRevealScrollOptions());
                pulseSearchTarget(match.element);
            }, 40);
        }

        return;
    }

    openShell(shellKey, match.tabId);

    // A result for a whole tab has no single element to scroll to.
    if (!(match.element instanceof HTMLElement)) {
        return;
    }

    window.setTimeout(() => {
        revealSettingsCategoryFor(match.element);
        expandHiddenAccordions(match.element);
        scrollRevealedElementWhenSettled(match.element, { ...getRevealScrollOptions(), ...match.scroll });
        pulseSearchTarget(match.element, { exact: match.highlightExact });
    }, 40);
}

// The list is taller than a phone screen, so it lands with its heading at the top rather than centred.
function openBottomChatBarButtonSettings() {
    closePersonaPicker();
    const mode = isMobileViewport() ? 'mobile' : 'desktop';
    revealSearchMatch('right', {
        tabId: 'settings',
        element: document.getElementById(`sb-${mode}-bottom-bar-buttons-list`)?.closest('.sb-bottom-bar-buttons-group'),
        scroll: { block: 'start', offset: 24 },
        highlightExact: true,
    });
}

function setActiveTab(shellKey, tabId, { focusButton = false } = {}) {
    const shellState = getShellState(shellKey);
    const shellConfig = getShellConfig(shellKey);

    if (shellKey === 'left' && tabId === 'world-info') {
        // Neconyan: final guard for old code paths that still ask for the
        // removed left-shell World Info route.
        openCharacterPanelTab('world-info');
        return;
    }

    if (!shellState || !shellState.tabs.has(tabId)) {
        return;
    }

    if (shellKey === 'right' && tabId === 'extensions') {
        neconyanIncludedToolRestore?.();
        neconyanIncludedToolRestore = null;
        globalThis.NeconyanExtensions?.resetThirdParty?.();
    }

    preloadPanelStylesheets(shellKey, tabId);

    const previousTab = shellState.tabs.get(shellState.activeTabId);
    shellState.activeTabId = tabId;
    safeSetItem(shellConfig.storageKey, tabId);

    for (const [currentTabId, tabState] of shellState.tabs.entries()) {
        const isActive = currentTabId === tabId;
        const isHiddenRailDuplicate = tabState.button?.classList.contains('sb-shell-tab-mobile-rail-hidden') ?? false;
        tabState.button?.classList.toggle('is-active', isActive);
        tabState.button?.setAttribute('aria-selected', String(isActive));
        tabState.button?.setAttribute('tabindex', isActive && !isHiddenRailDuplicate ? '0' : '-1');
        tabState.panel.classList.toggle('sb-shell-panel-active', isActive);
        tabState.panel.setAttribute('aria-hidden', String(!isActive));
        // Invalidate search index when switching to a tab so stale DOM isn't searched
        if (isActive) tabState.searchIndex = null;
    }

    syncMobileShellRailActionState(shellKey, tabId);
    queueTopbarPageStateSync();

    const activeTab = shellState.tabs.get(tabId);
    shellState.headerTitle.textContent = activeTab.label;
    renderShellSubtitle(shellState.headerSubtitle, activeTab.description ?? '', { isHtml: activeTab.descriptionIsHtml === true });
    scrollShellTabButtonIntoView(shellState.nav, activeTab.button, { smooth: focusButton });
    shellState.updateNavScrollIndicators?.();

    if (focusButton && isActuallyVisible(activeTab.button)) {
        activeTab.button?.focus({ preventScroll: true });
    } else if (isShellOpen(shellKey)) {
        window.requestAnimationFrame(() => focusShellPanel(shellKey, { force: true }));
    }

    if (previousTab && previousTab.id !== activeTab.id) {
        previousTab.onDeactivate?.();
        if (isShellOpen(shellKey)) revealUi(activeTab.panel, { distance: 4 });
    }

    activeTab.onActivate?.();
    syncNeconyanNativeShellPage(shellKey, tabId);
    const shellRoot = document.getElementById(shellConfig.rootPanelId);
    if (shellRoot instanceof HTMLElement) {
        shellRoot.dataset.sbActiveTab = tabId;
        const closeButton = shellRoot.querySelector('.sb-shell-close');
        const closeLabel = t`Close ${translate(tabId === 'agents' ? 'Agents' : shellConfig.title)}`;
        closeButton?.setAttribute('aria-label', closeLabel);
        closeButton?.setAttribute('title', closeLabel);
    }
    if (shellRoot instanceof HTMLElement && shellRoot.classList.contains('openDrawer')) {
        dispatchShellTabActivated(shellKey, activeTab);
        queueMobileShellActivationRefresh();
    }
}

function openShell(shellKey, tabId = null) {
    if (shellKey === 'left' && tabId === 'world-info') {
        // Neconyan: final guard for old code paths that still ask for the
        // removed left-shell World Info route.
        openCharacterPanelTab('world-info');
        return;
    }

    const shellConfig = getShellConfig(shellKey);
    const shellState = getShellState(shellKey);
    const shellRoot = document.getElementById(shellConfig.rootPanelId);

    if (!shellState || !(shellRoot instanceof HTMLElement)) {
        return;
    }

    const shellSurface = getMobileShellSurfaceForShell(shellKey);
    if (shellSurface) {
        applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
            surface: shellSurface,
            isMobileViewport: isMobileViewport(),
        }));
    } else {
        closeMobileNav();
    }
    rememberShellFocusOrigin(shellKey);

    if (tabId) {
        setActiveTab(shellKey, tabId);
    } else if (shellKey === 'left' && isSimpleModeEnabled() && SIMPLE_MODE_HIDDEN_PAGE_TABS.includes(shellState.activeTabId)) {
        // Simple Mode: a remembered page whose tab is tucked away would open with no tab to leave it by.
        setActiveTab(shellKey, 'api');
    }

    shellState.lastOpenedAt = performance.now();

    if (isDrawerActuallyOpen(shellRoot)) {
        syncMobileShellDrawerBounds();
        queueMobileShellDrawerBoundsSync();
        syncDesktopShellSizing();
        window.requestAnimationFrame(() => focusShellPanel(shellKey));
        return;
    }

    if (shellRoot.classList.contains('openDrawer')) {
        forceDrawerState(shellRoot, true, shellConfig.hostIconSelector);
        syncMobileShellDrawerBounds();
        queueMobileShellDrawerBoundsSync();
        syncDesktopShellSizing();
        window.requestAnimationFrame(() => focusShellPanel(shellKey));
        return;
    }

    if (!shellRoot.classList.contains('openDrawer')) {
        forceDrawerState(shellRoot, true, shellConfig.hostIconSelector);
        // Apply phone bounds once before the next paint, rather than measuring
        // the newly opened panel repeatedly between style writes.
        if (!isMobileViewport()) syncMobileShellDrawerBounds();
        queueMobileShellDrawerBoundsSync();
        window.requestAnimationFrame(() => {
            if (!shellRoot.classList.contains('openDrawer')) return;
            syncDesktopShellSizing();
            focusShellPanel(shellKey);
        });
    }
}

function closeShell(shellKey) {
    const shellConfig = getShellConfig(shellKey);
    const shellState = getShellState(shellKey);
    const shellRoot = document.getElementById(shellConfig.rootPanelId);

    if (!(shellRoot instanceof HTMLElement) || !shellRoot.classList.contains('openDrawer') || isUiClosing(shellRoot)) {
        return;
    }

    queuePinnedCharacterPanelRestore();
    shellState?.tabs.get(shellState.activeTabId)?.onDeactivate?.();

    if (!isDrawerActuallyOpen(shellRoot)) {
        forceDrawerState(shellRoot, false, shellConfig.hostIconSelector);
        syncMobileShellDrawerBounds();
        queueMobileShellDrawerBoundsSync();
        requestMobileViewportReset();
        return;
    }

    const shouldRestoreFocus = document.activeElement instanceof HTMLElement && shellRoot.contains(document.activeElement);
    if (shouldRestoreFocus) {
        document.activeElement.blur();
    }

    // The shared visibility lifecycle also handles a rapid close/reopen.
    forceDrawerState(shellRoot, false, shellConfig.hostIconSelector);
    syncMobileShellDrawerBounds();
    queueMobileShellDrawerBoundsSync();
    requestMobileViewportReset();
    if (shouldRestoreFocus) {
        window.requestAnimationFrame(() => restoreShellFocus(shellKey));
    } else {
        delete shellState?.restoreFocusTarget;
    }
}

function closeWorkspace() {
    closeShell('left');
    closeShell('right');
    closeCharacterPanelUnlessPinned();
}

function buildShell(shellKey) {
    const shellConfig = getShellConfig(shellKey);
    const shellRoot = document.getElementById(shellConfig.rootPanelId);

    if (!(shellRoot instanceof HTMLElement) || shellRoot.dataset.sbShellReady === 'true') {
        return;
    }

    shellRoot.dataset.sbShellReady = 'true';
    shellRoot.dataset.sbShellKey = shellKey;
    shellRoot.classList.add('sb-shell-root', `sb-shell-root-${shellKey}`);

    if (shellKey === 'right') {
        shellRoot.classList.add('fillRight');
    }

    const originalContent = createElement('div', { className: 'sb-shell-column' });
    moveChildrenIntoContainer(shellRoot, originalContent);
    if (!document.body.classList.contains('neconyan')) {
        originalContent.querySelector('#settingsSearch')?.classList.add('sb-legacy-search-hidden');
    }

    const frame = createElement('div', { className: 'sb-shell-frame' });
    const navWrapper = createElement('div', { className: 'sb-shell-nav-wrapper' });
    const navScrollLeft = createElement('button', {
        className: 'sb-shell-nav-scroll sb-shell-nav-scroll-left',
        attrs: {
            type: 'button',
            'aria-label': t`Scroll ${translate(shellConfig.title)} sections left`,
        },
    });
    const nav = createElement('nav', {
        className: 'sb-shell-nav',
        attrs: {
            role: 'tablist',
            'aria-label': getShellSectionsLabel(shellConfig),
            'aria-orientation': 'vertical',
        },
    });
    const navScrollRight = createElement('button', {
        className: 'sb-shell-nav-scroll sb-shell-nav-scroll-right',
        attrs: {
            type: 'button',
            'aria-label': t`Scroll ${translate(shellConfig.title)} sections right`,
        },
    });
    navScrollLeft.innerHTML = '<i class="fa-solid fa-chevron-left" aria-hidden="true"></i>';
    navScrollRight.innerHTML = '<i class="fa-solid fa-chevron-right" aria-hidden="true"></i>';
    navWrapper.append(navScrollLeft, nav, navScrollRight);

    const scrollNavByPage = direction => {
        const scrollRequest = nnMobileShellLifecycle.nav.resolvePageScroll({
            direction,
            clientWidth: nav.clientWidth,
            prefersReducedMotion: prefersReducedMotion(),
        });

        nav.scrollBy(scrollRequest);
    };

    let navTouchDrag = null;
    let suppressNavClickUntil = 0;

    const clearNavTouchDrag = () => {
        navTouchDrag = null;
    };

    const finishNavTouchDrag = event => {
        const dragEnd = nnMobileShellLifecycle.nav.resolveDragEnd({
            dragState: navTouchDrag,
            nowMs: Date.now(),
        });

        if (dragEnd.suppressClickUntil) {
            suppressNavClickUntil = dragEnd.suppressClickUntil;
        }

        if (dragEnd.shouldStopPropagation) {
            event.stopPropagation();
        }

        navTouchDrag = dragEnd.dragState;
    };

    const beginNavTouchDrag = event => {
        const touch = event.touches?.[0];

        navTouchDrag = nnMobileShellLifecycle.nav.createDragState({
            isMobileViewport: isMobileViewport(),
            touch,
            scrollLeft: nav.scrollLeft,
        });
    };

    const updateNavTouchDrag = event => {
        if (!navTouchDrag) {
            return;
        }

        const dragMove = nnMobileShellLifecycle.nav.resolveDragMove({
            dragState: navTouchDrag,
            touch: event.touches?.[0],
        });
        navTouchDrag = dragMove.dragState;

        if (!navTouchDrag) {
            return;
        }

        if (dragMove.shouldPreventDefault && event.cancelable) {
            event.preventDefault();
        }

        if (dragMove.shouldStopPropagation) {
            event.stopPropagation();
        }

        if (dragMove.nextScrollLeft !== null) {
            nav.scrollLeft = dragMove.nextScrollLeft;
            updateNavScrollIndicators();
        }
    };

    const suppressClickAfterNavDrag = event => {
        if (!nnMobileShellLifecycle.nav.shouldSuppressClick({
            nowMs: Date.now(),
            suppressClickUntil: suppressNavClickUntil,
        })) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
    };

    let navIndicatorsFrame = null;
    const updateNavScrollIndicators = () => {
        if (navIndicatorsFrame !== null || !shellRoot.classList.contains('openDrawer')) return;
        navIndicatorsFrame = window.requestAnimationFrame(() => {
            navIndicatorsFrame = null;
            if (!shellRoot.classList.contains('openDrawer')) return;
            const { canScrollLeft, canScrollRight } = nnMobileShellLifecycle.nav.resolveScrollIndicators({
                scrollLeft: nav.scrollLeft,
                clientWidth: nav.clientWidth,
                scrollWidth: nav.scrollWidth,
            });

            navWrapper.classList.toggle('sb-can-scroll-left', canScrollLeft);
            navWrapper.classList.toggle('sb-can-scroll-right', canScrollRight);
            if (navScrollLeft.disabled === canScrollLeft) navScrollLeft.disabled = !canScrollLeft;
            if (navScrollRight.disabled === canScrollRight) navScrollRight.disabled = !canScrollRight;
        });
    };

    nav.addEventListener('scroll', updateNavScrollIndicators, { passive: true });
    nav.addEventListener('click', suppressClickAfterNavDrag, true);
    nav.addEventListener('touchstart', beginNavTouchDrag, { passive: true });
    nav.addEventListener('touchmove', updateNavTouchDrag, { passive: false });
    nav.addEventListener('touchend', finishNavTouchDrag, { passive: true });
    nav.addEventListener('touchcancel', clearNavTouchDrag, { passive: true });
    window.addEventListener('resize', updateNavScrollIndicators, { passive: true });
    navScrollLeft.addEventListener('click', () => scrollNavByPage(-1));
    navScrollRight.addEventListener('click', () => scrollNavByPage(1));

    setTimeout(updateNavScrollIndicators, 100);

    const main = createElement('div', { className: 'sb-shell-main' });
    const header = createElement('div', { className: 'sb-shell-header' });
    const closeButton = createElement('button', {
        className: 'sb-shell-close',
        attrs: {
            type: 'button',
            title: t`Close ${translate(shellConfig.title)}`,
            'aria-label': t`Close ${translate(shellConfig.title)}`,
        },
    });
    const eyebrow = createElement('div', { className: 'sb-shell-kicker', text: shellConfig.title });
    const title = createElement('h2', { className: 'sb-shell-title', text: shellConfig.baseTab.label, attrs: { tabindex: '-1' } });
    const headerIntro = createElement('div', { className: 'neconyan-shell-page-intro' });
    const subtitle = createElement('p', { className: 'sb-shell-subtitle' });
    const shellDescription = createElement('p', { className: 'sb-shell-description', text: shellConfig.subtitle });
    const panelBody = createElement('div', { className: 'sb-shell-body' });
    const resizeHandle = createElement('div', {
        className: 'sb-shell-resize-handle',
        attrs: {
            title: `Resize ${shellConfig.title}`,
        },
    });

    closeButton.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    renderShellSubtitle(subtitle, shellConfig.baseTab.description ?? '', { isHtml: shellConfig.baseTab.descriptionIsHtml === true });
    closeButton.addEventListener('click', () => closeShell(shellKey));
    shellRoot.addEventListener('keydown', event => {
        if (event.key !== 'Escape') {
            return;
        }

        if (closeFocusedShell()) {
            event.preventDefault();
            event.stopPropagation();
        }
    });
    bindShellResizeHandle(resizeHandle, shellKey);

    header.append(closeButton, eyebrow, title, headerIntro, subtitle, shellDescription);
    main.append(header, panelBody);
    if (shellKey === 'left') {
        navWrapper.classList.add('sb-model-native-nav-wrapper');
        nav.setAttribute('aria-orientation', 'horizontal');
        main.prepend(navWrapper);
        frame.append(main, resizeHandle);
    } else {
        frame.append(navWrapper, main, resizeHandle);
    }
    shellRoot.appendChild(frame);

    const shellState = {
        activeTabId: shellConfig.defaultTabId,
        lastOpenedAt: 0,
        tabs: new Map(),
        nav,
        headerTitle: title,
        headerIntro,
        headerSubtitle: subtitle,
        root: shellRoot,
        resizeHandle,
        updateNavScrollIndicators,
    };

    nnState.shells[shellKey] = shellState;

    let wasOpen = shellRoot.classList.contains('openDrawer');
    new MutationObserver(() => {
        const isOpen = shellRoot.classList.contains('openDrawer');

        if (isOpen === wasOpen) {
            return;
        }

        wasOpen = isOpen;

        if (isOpen) {
            shellState.lastOpenedAt = performance.now();
            if (isMobileViewport()) {
                closeMobileNav();
            }
            syncDesktopShellSizing();
            const activeTab = shellState.tabs.get(shellState.activeTabId);
            activeTab?.onActivate?.();
            dispatchShellTabActivated(shellKey, activeTab);
            queueMobileShellActivationRefresh();
            updateNavScrollIndicators();
            window.requestAnimationFrame(() => focusShellPanel(shellKey));
            queueMobileModalStateSync();
            return;
        }

        shellState.tabs.get(shellState.activeTabId)?.onDeactivate?.();
        queueMobileModalStateSync();
    }).observe(shellRoot, { attributes: true, attributeFilter: ['class'] });

    const basePanel = createShellPanel(shellConfig.baseTab);
    basePanel.scroller.appendChild(originalContent);
    registerShellTab(shellKey, shellConfig.baseTab, basePanel);

    const registerEmbeddedTab = (embeddedTab) => {
        const prepared = prepareEmbeddedDrawer(embeddedTab.drawerId, originalContent);
        if (!prepared) {
            return;
        }

        const embeddedPanel = createShellPanel(embeddedTab);
        embeddedPanel.scroller.appendChild(prepared.drawer);
        registerShellTab(shellKey, embeddedTab, embeddedPanel, prepared.drawerContent);
    };

    const leadingEmbeddedTabId = shellKey === 'left' ? 'api' : null;
    const leadingEmbeddedTab = shellConfig.embeddedTabs.find(tab => tab.id === leadingEmbeddedTabId);
    if (leadingEmbeddedTab) {
        registerEmbeddedTab(leadingEmbeddedTab);
    }

    const samplingTab = shellConfig.customTabs.find(tab => tab.id === 'sampling');
    if (samplingTab) {
        const samplingPanel = buildSamplingPanel();
        registerShellTab(shellKey, samplingTab, samplingPanel, samplingPanel.searchRoot);
    }

    for (const embeddedTab of shellConfig.embeddedTabs) {
        if (embeddedTab.id === leadingEmbeddedTabId) {
            continue;
        }

        registerEmbeddedTab(embeddedTab);
    }

    for (const customTab of shellConfig.customTabs) {
        if (customTab.id === 'sampling') {
            continue;
        }

        if (customTab.id === 'agents') {
            const agentPanel = buildInChatAgentsPanel();
            registerShellTab(shellKey, customTab, agentPanel, agentPanel.searchRoot);
            continue;
        }

        if (customTab.id === 'mewmory') {
            const memoryPanel = buildMewmoryPanel();
            registerShellTab(shellKey, customTab, memoryPanel, memoryPanel.searchRoot);
            continue;
        }

        if (customTab.id === 'server') {
            const serverPanel = buildServerAdminPanel();
            registerShellTab(shellKey, customTab, serverPanel, serverPanel.searchRoot);
            continue;
        }

        if (customTab.id === 'console-logs') {
            const consoleLogsPanel = buildConsoleLogsPanel();
            registerShellTab(shellKey, customTab, consoleLogsPanel, consoleLogsPanel.searchRoot);
            continue;
        }

        if (customTab.id === 'included-tool') {
            const includedToolPanel = buildIncludedToolPanel();
            registerShellTab(shellKey, customTab, includedToolPanel, includedToolPanel.searchRoot);
            shellState.tabs.get(customTab.id)?.button?.setAttribute('hidden', '');
        }
    }

    panelBody.append(...Array.from(shellState.tabs.values()).map(tabState => tabState.panel));
    if (shellKey === 'left') {
        mountNeconyanModelWorkspace(shellRoot);
    }

    const storedTabId = migrateLegacyWorldInfoRoute(safeGetItem(shellConfig.storageKey));
    const storedIncludedToolIsUsable = storedTabId !== 'included-tool' || Boolean(getSelectedIncludedTool());
    const nextActiveTab = shellState.tabs.has(storedTabId) && storedIncludedToolIsUsable
        ? storedTabId
        : shellConfig.defaultTabId;
    setActiveTab(shellKey, nextActiveTab);

    if (shellKey === 'right') {
        injectThemePicker();
        injectSillyTavernImportCard();
    }
}

function registerShellTab(shellKey, tabConfig, panelBundle, explicitSearchRoot = null) {
    const shellState = getShellState(shellKey);

    if (!shellState) {
        return;
    }

    const tabDomId = `sb-shell-tab-${shellKey}-${tabConfig.id}`;
    const panelDomId = `sb-shell-panel-${shellKey}-${tabConfig.id}`;
    const button = createElement('button', {
        className: 'sb-shell-tab',
        attrs: {
            id: tabDomId,
            type: 'button',
            role: 'tab',
            tabindex: '-1',
            'aria-selected': 'false',
            'aria-controls': panelDomId,
            'aria-label': tabConfig.label,
            title: tabConfig.label,
            'data-sb-tab': tabConfig.id,
        },
    });

    panelBundle.panel.id = panelDomId;
    panelBundle.panel.setAttribute('aria-labelledby', tabDomId);

    button.innerHTML = `
        <i class="fa-solid ${tabConfig.icon}" aria-hidden="true"></i>
        <span class="sb-shell-tab-copy">
            <strong>${tabConfig.label}</strong>
        </span>
    `;

    button.addEventListener('click', () => {
        setActiveTab(shellKey, tabConfig.id, { focusButton: false });
        openShell(shellKey);
    });

    button.addEventListener('keydown', event => {
        const buttons = Array.from(shellState.nav.querySelectorAll('.sb-shell-tab[data-sb-tab]')).filter(
            item => item instanceof HTMLElement && !item.classList.contains('sb-shell-tab-mobile-rail-hidden') && isTabDisplayed(item),
        );
        const currentIndex = buttons.indexOf(button);

        if (currentIndex === -1) {
            return;
        }

        const lastIndex = buttons.length - 1;
        let nextIndex = currentIndex;

        const isVertical = shellState.nav.getAttribute('aria-orientation') === 'vertical';
        if (event.key === 'ArrowDown' || (!isVertical && event.key === 'ArrowRight')) {
            nextIndex = currentIndex === lastIndex ? 0 : currentIndex + 1;
        } else if (event.key === 'ArrowUp' || (!isVertical && event.key === 'ArrowLeft')) {
            nextIndex = currentIndex === 0 ? lastIndex : currentIndex - 1;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = lastIndex;
        } else {
            return;
        }

        event.preventDefault();
        const nextButton = buttons[nextIndex];
        const nextTabId = nextButton?.getAttribute('data-sb-tab');

        if (nextTabId) {
            setActiveTab(shellKey, nextTabId, { focusButton: true });
        }
    });

    shellState.tabs.set(tabConfig.id, {
        ...tabConfig,
        button,
        panel: panelBundle.panel,
        searchRoot: explicitSearchRoot ?? panelBundle.searchRoot ?? panelBundle.scroller,
        searchIndex: null,
        onActivate: panelBundle.onActivate ?? tabConfig.onActivate ?? null,
        onDeactivate: panelBundle.onDeactivate ?? tabConfig.onDeactivate ?? null,
    });
    shellState.nav.appendChild(button);
    shellState.updateNavScrollIndicators?.();
    syncMobileShellRailActions(shellKey);
}

function createMobileShellRailDivider(label) {
    return createElement('div', {
        className: 'sb-shell-rail-divider',
        attrs: {
            role: 'separator',
            'aria-label': label,
        },
    });
}

function createMobileShellRailButton(item, actionHandler, className = '') {
    const action = normalizeMobileQuickAction({
        type: item.type || 'tab',
        shellKey: item.shellKey,
        tabId: item.tabId,
        icon: item.icon,
        label: item.label,
        sectionLabel: item.sectionLabel,
        displayText: item.displayText,
        dedupeKey: item.dedupeKey,
    });

    if (!action) {
        return null;
    }

    const buttonAttrs = {
        type: 'button',
        title: action.label,
        'aria-label': action.label,
        'data-sb-rail-action': getMobileQuickActionKey(action),
        'data-sb-rail-type': action.type,
        'data-sb-rail-shell-key': action.shellKey,
    };

    if (action.tabId) {
        buttonAttrs['data-sb-rail-tab-id'] = action.tabId;
    }

    const button = createElement('button', {
        className: ['sb-shell-tab', 'sb-shell-rail-action', className].filter(Boolean).join(' '),
        attrs: buttonAttrs,
    });
    const icon = createElement('i', {
        className: `fa-solid ${action.icon || NN_MOBILE_QUICK_ACTION_ICON_FALLBACK}`,
        attrs: {
            'aria-hidden': 'true',
        },
    });
    const copy = createElement('span', { className: 'sb-shell-tab-copy' });
    const label = createElement('strong', { text: action.label });

    copy.appendChild(label);
    button.append(icon, copy);
    button.addEventListener('click', () => actionHandler(action));
    return button;
}

function createRailActionGroup(actions, groupLabel, className = '') {
    const railGroup = createElement('div', {
        className: ['sb-shell-rail-group', className].filter(Boolean).join(' '),
        attrs: {
            'aria-label': groupLabel,
        },
    });

    for (const action of actions) {
        const button = createMobileShellRailButton(action, activateMobileNavAction, 'sb-shell-rail-customize-action');
        if (button) {
            railGroup.appendChild(button);
        }
    }

    return railGroup;
}

function getBuiltInRailActionsForShell(shellKey) {
    const shellState = getShellState(shellKey);
    if (!shellState?.tabs) {
        return [];
    }

    const actions = [];
    for (const tabState of shellState.tabs.values()) {
        actions.push({
            type: 'tab',
            shellKey,
            tabId: tabState.id,
            icon: tabState.icon,
            label: tabState.label,
        });
    }
    return actions;
}

function getAllBuiltInRailActionKeys() {
    const actionKeys = new Set();

    for (const [shellKey, shellConfig] of Object.entries(NN_SHELLS)) {
        const tabConfigs = [
            shellConfig.baseTab,
            ...(Array.isArray(shellConfig.embeddedTabs) ? shellConfig.embeddedTabs : []),
            ...(Array.isArray(shellConfig.customTabs) ? shellConfig.customTabs : []),
        ];

        for (const tabConfig of tabConfigs) {
            if (!tabConfig?.id) {
                continue;
            }

            actionKeys.add(getMobileQuickActionKey({
                type: 'tab',
                shellKey,
                tabId: tabConfig.id,
                icon: tabConfig.icon,
                label: tabConfig.label,
            }));
        }
    }

    return actionKeys;
}

function getBuiltInRailLabelForShell(shellKey) {
    return getShellConfig(shellKey)?.title || shellKey;
}

function syncMobileShellRailActionState(activeShellKey = '', activeTabId = '') {
    document.querySelectorAll('.sb-shell-rail-action[data-sb-rail-shell-key]').forEach(button => {
        if (!(button instanceof HTMLElement)) {
            return;
        }

        const isActive = button.dataset.sbRailShellKey === activeShellKey && button.dataset.sbRailTabId === activeTabId;
        button.classList.toggle('is-active', isActive);
        button.setAttribute('aria-selected', String(isActive));
        if (isActive) {
            button.setAttribute('aria-current', 'page');
        } else {
            button.removeAttribute('aria-current');
        }
    });
}

function syncMobileShellRailTabVisibility(shellState, currentShellKey, hideCustomizeTabs) {
    for (const tabState of shellState.tabs.values()) {
        if (!(tabState.button instanceof HTMLElement)) {
            continue;
        }

        const shouldHide = hideCustomizeTabs;
        const isActive = tabState.id === shellState.activeTabId;
        tabState.button.classList.toggle('sb-shell-tab-mobile-rail-hidden', shouldHide);
        tabState.button.setAttribute('aria-hidden', String(shouldHide));
        tabState.button.setAttribute('tabindex', isActive && !shouldHide ? '0' : '-1');
        tabState.button.toggleAttribute('inert', shouldHide);
    }
}

function syncMobileShellRailActions(shellKey = null) {
    refreshNeconyanRailQuickActions();
    const shellKeys = shellKey ? [shellKey] : ['left', 'right'];
    const railMode = getActiveShellRailMode();
    const navState = getNavState(railMode);
    const hasVerticalRail = navState.layout === 'vertical';
    const isNeconyan = document.body?.classList.contains('neconyan') === true;
    const railQuickActionState = getQuickActionState(railMode);

    const prevSyncingRail = nnIsSyncingRailActions;
    nnIsSyncingRailActions = true;

    try {
        for (const currentShellKey of shellKeys) {
            const shellState = getShellState(currentShellKey);
            if (!(shellState?.nav instanceof HTMLElement)) {
                continue;
            }

            let shouldHideCustomizeTabs = false;

            const createRailBlock = (position) => createElement('div', {
                className: `sb-shell-rail-shortcuts sb-shell-rail-shortcuts-${position}`,
                attrs: {
                    'aria-hidden': 'false',
                },
            });

            let beforeBlock = null;
            let afterBlock = null;

            if (hasVerticalRail && !isNeconyan) {
                const builtInRailLabel = getBuiltInRailLabelForShell(currentShellKey);
                const replacementAction = railMode === 'desktop' && navState.replaceQuickActions
                    ? createNavReplacementQuickAction(navState.replacementTarget)
                    : null;
                const railActionPlan = nnMobileShellLifecycle.railModel.resolveActionVisibility({
                    hasVerticalRail,
                    showCustomize: hasVerticalRail || navState.showCustomize,
                    showQuickActions: navState.showQuickActions,
                    builtInActions: getBuiltInRailActionsForShell(currentShellKey),
                    builtInActionKeys: Array.from(getAllBuiltInRailActionKeys()),
                    quickActions: railQuickActionState,
                    replacementAction,
                    builtInGroupLabel: builtInRailLabel,
                });
                shouldHideCustomizeTabs = railActionPlan.shouldHideCustomizeTabs;

                const createQuickActionsGroup = (actions) => {
                    const quickActionsGroup = createElement('div', {
                        className: 'sb-shell-rail-group sb-shell-rail-group-quick-actions',
                        attrs: {
                            'aria-label': 'Quick Actions',
                        },
                    });

                    if (actions.length) {
                        for (const action of actions) {
                            const button = createMobileShellRailButton(action, activateMobileNavAction, 'sb-shell-rail-quick-action');
                            if (button) {
                                quickActionsGroup.appendChild(button);
                            }
                        }
                    } else {
                        quickActionsGroup.appendChild(createElement('div', {
                            className: 'sb-shell-rail-empty',
                            text: 'No Quick Actions',
                        }));
                    }

                    return quickActionsGroup;
                };

                const pendingBefore = createRailBlock('before');

                for (const group of railActionPlan.beforeGroups) {
                    pendingBefore.appendChild(createMobileShellRailDivider(group.label));
                    pendingBefore.appendChild(createRailActionGroup(
                        group.actions,
                        group.label,
                        `sb-shell-rail-group-${group.label.toLowerCase()}`,
                    ));
                }

                if (pendingBefore.children.length > 0) {
                    beforeBlock = pendingBefore;
                }

                if (railActionPlan.afterGroups.length > 0) {
                    const pendingAfter = createRailBlock('after');
                    for (const group of railActionPlan.afterGroups) {
                        pendingAfter.append(
                            createMobileShellRailDivider(group.label),
                            createQuickActionsGroup(group.actions),
                        );
                    }
                    afterBlock = pendingAfter;
                }
            }

            shellState.nav.querySelectorAll('.sb-shell-rail-shortcuts').forEach(element => element.remove());
            syncMobileShellRailTabVisibility(shellState, currentShellKey, isNeconyan ? false : shouldHideCustomizeTabs);

            if (beforeBlock) {
                shellState.nav.prepend(beforeBlock);
            }
            if (afterBlock) {
                shellState.nav.appendChild(afterBlock);
            }

            shellState.updateNavScrollIndicators?.();
        }

        const activeShellKey = ['left', 'right'].find(currentShellKey => isShellOpen(currentShellKey)) ?? (shellKeys.length === 1 ? shellKeys[0] : '');
        const activeShellState = activeShellKey ? getShellState(activeShellKey) : null;
        syncMobileShellRailActionState(activeShellKey, activeShellState?.activeTabId ?? '');
    } finally {
        if (!prevSyncingRail) {
            requestAnimationFrame(() => {
                nnIsSyncingRailActions = false;
            });
        } else {
            nnIsSyncingRailActions = prevSyncingRail;
        }
    }
}

function routeDrawerTarget(targetId) {
    const route = NN_DRAWER_ROUTES[targetId];
    if (!route) {
        return false;
    }

    if (route.shell === 'characters') {
        openCharacterPanelTab(route.tab);
        return true;
    }

    preloadPanelStylesheets(route.shell, route.tab);
    openShell(route.shell, route.tab);
    return true;
}

function dispatchShellTabActivated(shellKey, tabState) {
    if (!tabState) {
        return;
    }

    document.dispatchEvent(new CustomEvent('sb:shell-tab-activated', {
        detail: {
            shellKey,
            tabId: tabState.id,
            label: tabState.label,
        },
    }));
}

function queueMobileShellActivationRefresh() {
    if (!isMobileViewport()) {
        return;
    }

    queueMobileShellDrawerBoundsSync();
    queueMobileViewportStateSync();
}

function getInlineDrawerAutoCloseId(drawer, index = 0) {
    if (!(drawer instanceof HTMLElement)) {
        return '';
    }

    const drawerId = String(drawer.id || '').trim();
    return drawerId ? `id:${drawerId}:index:${index}` : `index:${index}`;
}

function interceptDrawerOpeners() {
    document.addEventListener('click', event => {
        const opener = event.target instanceof Element ? event.target.closest('.drawer-opener') : null;
        const targetId = opener?.getAttribute('data-target');

        if (!targetId || !routeDrawerTarget(targetId)) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
    }, true);

    // Collapse sibling inline-drawers when one is opened — prevents nested
    // dropdown clutter by keeping only one drawer open per container at a time.
    document.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const toggle = event.target.closest('.inline-drawer-toggle');
        if (!toggle) return;
        if (!nnState.inlineDrawerAutoClose) return;

        const thisDrawer = toggle.closest('.inline-drawer');
        if (!thisDrawer) return;

        // Only collapse if this toggle is about to OPEN (icon currently points down = closed)
        const icon = thisDrawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');
        const isCurrentlyClosed = icon?.classList.contains('fa-circle-chevron-down');
        if (!isCurrentlyClosed) return;

        // Find sibling inline-drawers in the same parent and close any that are open
        const parent = thisDrawer.parentElement;
        if (!parent) return;

        const siblingDrawers = Array.from(parent.children)
            .filter(element => element instanceof HTMLElement && element.classList.contains('inline-drawer'));
        const drawerById = new Map(siblingDrawers.map((drawer, index) => [getInlineDrawerAutoCloseId(drawer, index), drawer]));
        const openedDrawerId = getInlineDrawerAutoCloseId(thisDrawer, siblingDrawers.indexOf(thisDrawer));
        const openDrawerIds = siblingDrawers
            .map((drawer, index) => {
                const siblingIcon = drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');
                return siblingIcon?.classList.contains('fa-circle-chevron-up')
                    ? getInlineDrawerAutoCloseId(drawer, index)
                    : '';
            })
            .filter(Boolean);
        const autoClosePlan = nnMobileShellLifecycle.inlineDrawers.resolveAutoCloseSiblings({
            openedDrawerId,
            openDrawerIds,
            isMobileViewport: isMobileViewport(),
        });

        for (const closeId of autoClosePlan.closeIds) {
            const sibling = drawerById.get(closeId);
            if (!(sibling instanceof HTMLElement)) continue;

            const siblingIcon = sibling.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');
            const siblingContent = sibling.querySelector(':scope > .inline-drawer-content');
            if (!siblingIcon?.classList.contains('fa-circle-chevron-up')) continue;

            // Close it — mirror what ST's handler does
            siblingIcon.classList.replace('fa-circle-chevron-up', 'fa-circle-chevron-down');
            siblingIcon.classList.replace('up', 'down');
            if (window.jQuery && siblingContent) {
                window.jQuery(siblingContent).stop(true, true).slideUp(getUiSlideOptions());
            } else {
                siblingContent?.style.setProperty('display', 'none');
            }
        }
    }, true);
}

function bindInlineDrawerAutoCloseToggle() {
    const checkbox = document.getElementById('sb_auto_close_inline_drawers');
    if (!(checkbox instanceof HTMLInputElement)) {
        return;
    }

    checkbox.checked = nnState.inlineDrawerAutoClose;

    if (checkbox.dataset.sbBound === 'true') {
        return;
    }

    checkbox.addEventListener('change', () => {
        nnState.inlineDrawerAutoClose = checkbox.checked;
        safeSetItem(NN_STORAGE_KEYS.settingsDrawerAutoClose, String(nnState.inlineDrawerAutoClose));
    });

    checkbox.dataset.sbBound = 'true';
}

function bindWorldInfoRoute() {
    if (!window.jQuery) {
        return;
    }

    window.jQuery('#WIDrawerIcon, #WI-SP-button > .drawer-toggle')
        .off('click.sbShellRoute')
        .on('click.sbShellRoute', function (event) {
            event.preventDefault();
            event.stopImmediatePropagation();

            const characterPanel = getCharacterPanel();
            const worldInfoVisible = characterPanel instanceof HTMLElement
                && characterPanel.classList.contains('openDrawer')
                && characterPanel.dataset.menuType === 'world-info';

            if (worldInfoVisible) {
                closeCharacterPanel();
            } else {
                openCharacterPanelTab('world-info');
            }

            return false;
        });
}

function activateMobileNavPageTarget(target) {
    const config = getMobileNavReplacementTargetConfig(target);

    closeMobileNav();

    if (config.shellKey === 'characters') {
        openCharacterPanelTab(config.tabId);
        return;
    }

    if (config.shellKey && config.tabId) {
        openShell(config.shellKey, config.tabId);
    }
}

function updateMobileNavButtonLabel() {
    const button = document.getElementById('sb-hamburger');
    if (!(button instanceof HTMLElement)) {
        return;
    }

    const overlay = document.getElementById('sb-mobile-nav');
    const isOpen = overlay instanceof HTMLElement
        && !overlay.hidden
        && overlay.getAttribute('aria-hidden') === 'false';
    const replacement = getMobileNavReplacementTargetConfig();
    const neconyanMenu = document.body?.classList.contains('neconyan');
    let title = neconyanMenu ? t`Open menu` : t`Open navigation`;

    if (isOpen) {
        title = neconyanMenu ? t`Close menu` : t`Close navigation`;
    } else if (nnState.mobileNav.replaceQuickActions) {
        title = t`Open ${translate(replacement.label)}`;
    }

    if (button.title !== title) {
        button.title = title;
    }
    if (button.getAttribute('aria-label') !== title) {
        button.setAttribute('aria-label', title);
    }
}

function createMobileQuickActionButton(item) {
    const action = normalizeMobileQuickAction(item);
    if (!action) {
        return null;
    }

    const button = createElement('button', {
        className: 'sb-nav-item',
        attrs: {
            type: 'button',
            title: t`Open ${translate(action.label)}`,
            'aria-label': t`Open ${translate(action.label)}`,
        },
    });
    const icon = createElement('i', {
        className: `fa-solid ${action.icon || NN_MOBILE_QUICK_ACTION_ICON_FALLBACK}`,
        attrs: {
            'aria-hidden': 'true',
        },
    });
    const label = createElement('span', { text: action.label });

    button.append(icon, label);
    button.addEventListener('click', () => {
        closeMobileNav();

        if (action.type === 'custom') {
            activateMobileQuickAction(action);
        } else if (action.type === 'shell') {
            openShell(action.shellKey);
        } else if (action.shellKey === 'characters') {
            openCharacterPanelTab(action.tabId);
        } else {
            toggleShellPanel(action.shellKey, action.tabId);
        }
    });

    return button;
}

function refreshNeconyanRailQuickActions() {
    const list = document.querySelector('#neconyan-workspace-rail [data-neconyan-quick-actions]');
    if (!(list instanceof HTMLElement)) return;
    const mode = getActiveShellRailMode();
    const actions = getQuickActionState(mode);
    const signature = JSON.stringify([mode, actions]);
    if (list.dataset.quickActionsSignature === signature) return;
    list.dataset.quickActionsSignature = signature;
    list.replaceChildren();
    for (const item of actions) {
        const action = normalizeMobileQuickAction(item);
        if (!action) continue;
        const button = createElement('button', {
            className: 'neconyan-rail-button',
            attrs: { type: 'button', title: action.label, 'aria-label': action.label },
        });
        button.append(
            createElement('i', { className: `fa-solid ${action.icon || NN_MOBILE_QUICK_ACTION_ICON_FALLBACK}`, attrs: { 'aria-hidden': 'true' } }),
            createElement('span', { text: action.label }),
        );
        button.addEventListener('click', () => activateMobileNavAction(action));
        button.dataset.neconyanQuickTarget = getMobileQuickActionKey(action);
        list.appendChild(button);
    }
    if (!list.children.length) {
        list.appendChild(createElement('p', {
            className: 'neconyan-rail-empty', text: 'No Quick Actions. Use Edit Quick Actions to add shortcuts.',
        }));
        return;
    }
    // Simple Mode shows this line when every shortcut here repeats a page it already lists.
    list.appendChild(createElement('p', {
        className: 'neconyan-rail-empty', text: 'Pin your favourite pages here with the pen.',
        attrs: { hidden: '', 'data-neconyan-quick-actions-tucked': '' },
    }));
}

function editNeconyanRailQuickActions() {
    const mode = getActiveShellRailMode();
    const element = document.querySelector(`#sb-${mode}-settings-outlet .sb-${mode}-quick-actions-group`);
    revealSearchMatch('right', { tabId: 'settings', element });
}

function refreshMobileNavQuickActions() {
    const list = nnState.mobileNav.quickActionContainer
        ?? document.querySelector('#sb-mobile-nav .sb-mobile-quick-action-list');
    if (!(list instanceof HTMLElement)) {
        return;
    }

    nnState.mobileNav.quickActionContainer = list;
    list.replaceChildren();

    if (!nnState.mobileQuickActions.length) {
        list.appendChild(createElement('div', {
            className: 'sb-mobile-quick-action-empty',
            text: 'No mobile Quick Actions selected yet.',
        }));
        return;
    }

    for (const action of nnState.mobileQuickActions) {
        const button = createMobileQuickActionButton(action);
        if (button) {
            list.appendChild(button);
        }
    }
}

function buildMobileNav() {
    if (document.getElementById('sb-mobile-nav')) {
        return;
    }

    const overlay = createElement('div', {
        id: 'sb-mobile-nav',
        attrs: {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'sb-mobile-nav-title',
        },
    });
    const content = createElement('div', { id: 'sb-mobile-nav-content' });
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');

    if ('inert' in overlay) {
        overlay.inert = true;
    }

    const sectionBlock = createElement('section', { className: 'sb-mobile-section' });
    const quickActionTitle = createElement('span', { className: 'sb-mobile-section-title', text: 'Quick Actions' });
    const list = createElement('div', { className: 'sb-mobile-section-list sb-mobile-quick-action-list' });

    sectionBlock.classList.add('sb-mobile-quick-action-section');
    sectionBlock.append(quickActionTitle, list);
    content.append(sectionBlock);
    if (document.body.classList.contains('neconyan')) {
        const workspace = createElement('nav', {
            className: 'neconyan-mobile-workspace',
            attrs: { 'aria-label': 'Workspace' },
        });
        const home = createElement('button', {
            className: 'sb-nav-item',
            attrs: { type: 'button', title: 'Open Home', 'aria-label': 'Open Home', 'data-neconyan-route': 'home' },
            html: '<i class="fa-solid fa-house" aria-hidden="true"></i><span>Home</span>',
        });
        home.addEventListener('click', () => { void returnToLandingPage(); });
        workspace.appendChild(home);
        for (const [shellKey, tabId, label, icon] of [
            ['characters', 'characters', 'Characters', 'fa-address-card'],
            ['left', 'api', 'Connections', 'fa-plug'],
            ['left', 'agents', 'Agents', 'fa-cat'],
            ['left', 'mewmory', 'Mewmory', 'fa-brain'],
            ['characters', 'world-info', 'Lorebooks', 'fa-book-atlas'],
            ['right', 'extensions', 'Extensions', 'fa-cubes'],
            ['right', 'settings', 'Settings', 'fa-gear'],
        ]) {
            const button = createMobileQuickActionButton({ type: 'tab', shellKey, tabId, label, icon });
            if (button) workspace.appendChild(button);
        }
        const modes = createElement('section', {
            className: 'neconyan-mobile-modes',
            attrs: { 'aria-labelledby': 'sb-mobile-modes-title' },
        });
        modes.append(
            createElement('h3', { id: 'sb-mobile-modes-title', className: 'sb-mobile-section-title', text: 'Modes' }),
            ...NECONYAN_MODE_DEFINITIONS.map(mode => createNeconyanModeButton(mode.id, true)),
        );
        workspace.append(sectionBlock, modes);
        content.prepend(workspace);
    }
    nnState.mobileNav.quickActionContainer = list;
    nnState.mobileNav.quickActionSection = sectionBlock;
    nnState.mobileNav.quickActionDivider = null;
    refreshMobileNavQuickActions();

    const header = createElement('div', { className: 'sb-mobile-panel-header' });
    const closeButton = createElement('button', {
        className: 'sb-mobile-panel-close',
        attrs: {
            type: 'button',
            title: 'Close navigation',
            'aria-label': 'Close navigation',
        },
    });
    const headerCopy = createElement('div', { className: 'sb-mobile-panel-copy' });
    const eyebrow = createElement('div', { className: 'sb-shell-kicker', text: 'Menu' });
    const title = createElement('h2', {
        id: 'sb-mobile-nav-title',
        className: 'sb-shell-title',
        text: 'Navigation',
        attrs: {
            tabindex: '-1',
        },
    });
    closeButton.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    closeButton.addEventListener('click', closeMobileNav);
    headerCopy.append(eyebrow, title);
    header.append(headerCopy, closeButton);
    content.prepend(header);

    overlay.appendChild(content);
    overlay.addEventListener('click', event => {
        if (event.target === overlay) {
            closeMobileNav();
        }
    });
    overlay.addEventListener('keydown', event => {
        if (event.key !== 'Escape') {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        closeMobileNav();
    });

    document.body.appendChild(overlay);
    updateMobileNavButtonLabel();

    // Auto-close mobile nav when clicking on main content areas
    const autoCloseSelectors = [
        '#send_textarea',
        '#send_but',
        '.mes',
        '#chat',
        '.drawer-content',
    ];

    document.addEventListener('click', event => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) {
            return;
        }

        const shouldClose = nnMobileShellLifecycle.nav.shouldAutoClose({
            isNavOpen: overlay.classList.contains('sb-nav-open'),
            isTrusted: event.isTrusted,
            elapsedSinceOpenedMs: performance.now() - nnState.mobileNav.lastOpenedAt,
            isHamburgerTarget: Boolean(target.closest('#sb-hamburger')),
            isInsideNav: Boolean(target.closest('#sb-mobile-nav')),
            isAutoCloseArea: autoCloseSelectors.some(selector => target.matches(selector) || target.closest(selector)),
        });

        if (shouldClose) {
            closeMobileNav();
        }
    }, { passive: false });
}

function setMobileNavOpenState(isOpen) {
    if (!isOpen && !(document.getElementById('sb-mobile-nav') instanceof HTMLElement)) {
        return;
    }

    const overlay = ensureMobileNavReady();
    const button = document.getElementById('sb-hamburger');

    if (!(overlay instanceof HTMLElement) || !(button instanceof HTMLElement)) {
        return;
    }

    const wasOpen = !overlay.hidden && overlay.getAttribute('aria-hidden') === 'false';
    const navState = nnMobileShellLifecycle.nav.resolveOpenState({
        requestedOpen: isOpen,
        isMobileViewport: isMobileViewport(),
        wasOpen,
        focusedInside: Boolean(document.activeElement && overlay.contains(document.activeElement)),
    });

    if (navState.shouldRecordOpenedAt) {
        nnState.mobileNav.lastOpenedAt = performance.now();
    }

    // Closing a nav that is already closed is routine on phones: opening any
    // workspace drawer asks it to close first. Write only what differs, so that
    // path neither restyles the document nor rebuilds the quick actions.
    let overlayStateChanged = false;
    if (overlay.hidden !== navState.overlayHidden) {
        overlay.hidden = navState.overlayHidden;
        overlayStateChanged = true;
    }
    if (overlay.classList.contains('sb-nav-open') !== navState.shouldOpen) {
        overlay.classList.toggle('sb-nav-open', navState.shouldOpen);
        overlayStateChanged = true;
    }
    if (overlay.getAttribute('aria-hidden') !== navState.overlayAriaHidden) {
        overlay.setAttribute('aria-hidden', navState.overlayAriaHidden);
        overlayStateChanged = true;
    }
    if ('inert' in overlay && overlay.inert !== navState.overlayInert) {
        overlay.inert = navState.overlayInert;
        overlayStateChanged = true;
    }

    if (button.classList.contains('is-open') !== navState.shouldOpen) {
        button.classList.toggle('is-open', navState.shouldOpen);
    }
    if (button.getAttribute('aria-expanded') !== navState.buttonExpanded) {
        button.setAttribute('aria-expanded', navState.buttonExpanded);
    }
    const closedIcon = document.body?.classList.contains('neconyan')
        ? NN_NECONYAN_MOBILE_NAV_CLOSED_ICON
        : NN_MOBILE_NAV_CLOSED_ICON;
    const buttonIcon = navState.buttonIcon === 'close'
        ? '<i class="fa-solid fa-xmark" aria-hidden="true"></i>'
        : `<i class="fa-solid ${closedIcon}" aria-hidden="true"></i>`;
    if (button.innerHTML !== buttonIcon) {
        button.innerHTML = buttonIcon;
    }
    updateMobileNavButtonLabel();

    if (overlayStateChanged) {
        queueMobileModalStateSync();
    }

    if (wasOpen && !navState.shouldOpen) {
        requestMobileViewportReset();
    }

    if (navState.shouldRefreshQuickActions) {
        refreshMobileNavQuickActions();
    }

    if (navState.shouldFocusTitle) {
        window.requestAnimationFrame(() => {
            overlay.querySelector('#sb-mobile-nav-title')?.focus?.({ preventScroll: true });
        });
    } else if (navState.shouldRestoreButtonFocus) {
        button.focus({ preventScroll: true });
    }
}

function toggleMobileNav() {
    if (document.body.classList.contains('neconyan') && isMobileViewport()) {
        toggleNeconyanMobileMenu();
        return;
    }

    const overlay = ensureMobileNavReady();

    if (!(overlay instanceof HTMLElement)) {
        return;
    }

    const isOpen = !overlay.hidden && overlay.getAttribute('aria-hidden') === 'false';
    const toggleIntent = nnMobileShellLifecycle.nav.resolveToggleIntent({
        isMobileViewport: isMobileViewport(),
        isReplacementEnabled: nnState.mobileNav.replaceQuickActions,
        isOpen,
    });

    if (toggleIntent.action === MOBILE_SHELL_NAV_TOGGLE_ACTION.ACTIVATE_PAGE_TARGET) {
        activateMobileNavPageTarget(nnState.mobileNav.replacementTarget);
        return;
    }

    if (toggleIntent.shouldCloseCompetingPanels) {
        applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
            surface: nnMobileShellLifecycle.overlays.surface.NAV,
            isMobileViewport: isMobileViewport(),
        }));
    }

    setMobileNavOpenState(toggleIntent.action === MOBILE_SHELL_NAV_TOGGLE_ACTION.OPEN_NAV);
}

function closeMobileNav() {
    setMobileNavOpenState(false);
    setNeconyanRailDrawerOpen(false);
}

let neconyanRailDrawerBound = false;

function isNeconyanRailDrawerOpen() {
    return document.body.classList.contains('neconyan-rail-drawer-open')
        && !isUiClosing(document.getElementById('neconyan-workspace-rail'));
}

function ensureNeconyanRailScrim() {
    let scrim = document.getElementById('neconyan-rail-drawer-scrim');
    if (!(scrim instanceof HTMLElement)) {
        scrim = createElement('div', {
            id: 'neconyan-rail-drawer-scrim',
            className: 'neconyan-rail-drawer-scrim',
            attrs: { 'aria-hidden': 'true' },
        });
        scrim.hidden = true;
        scrim.addEventListener('click', () => setNeconyanRailDrawerOpen(false, { restoreFocus: true }));
        document.body.append(scrim);
    }
    return scrim;
}

function setNeconyanRailDrawerOpen(open, { restoreFocus = false } = {}) {
    const rail = document.getElementById('neconyan-workspace-rail');
    const button = document.getElementById('sb-hamburger');
    const mobile = document.body.classList.contains('neconyan') && isMobileViewport();
    const wasOpen = isNeconyanRailDrawerOpen();
    const shouldOpen = Boolean(open) && mobile;

    if (shouldOpen) {
        applyMobileSurfaceExclusivity(nnMobileShellLifecycle.overlays.resolveExclusiveOpen({
            surface: nnMobileShellLifecycle.overlays.surface.RAIL_DRAWER,
            isMobileViewport: true,
        }));
        setMobileNavOpenState(false);
    }

    // Opening a settings sheet asks an already closed rail to close again; settle
    // that without motion or repeated attribute writes.
    const settledClosed = !shouldOpen && !wasOpen && !(rail instanceof HTMLElement && isUiClosing(rail));
    const scrim = ensureNeconyanRailScrim();

    if (settledClosed) {
        // Keep the first scrim creation and repair stale accessibility state, but
        // do not rewrite matching attributes or restyle on every panel open.
        if (scrim.hidden !== true && !isUiClosing(scrim)) {
            scrim.hidden = true;
        }
        if (rail instanceof HTMLElement) {
            if (document.body.classList.contains('neconyan-rail-drawer-open')) {
                document.body.classList.remove('neconyan-rail-drawer-open');
            }
            if (mobile) {
                if ('inert' in rail && rail.inert !== true) {
                    rail.inert = true;
                }
                if (rail.getAttribute('aria-hidden') !== 'true') {
                    rail.setAttribute('aria-hidden', 'true');
                }
            } else {
                if ('inert' in rail && rail.inert !== false) {
                    rail.inert = false;
                }
                if (rail.hasAttribute('aria-hidden')) {
                    rail.removeAttribute('aria-hidden');
                }
            }
        }
        if (button instanceof HTMLElement) {
            if (button.classList.contains('is-open')) {
                button.classList.remove('is-open');
            }
            if (button.getAttribute('aria-expanded') !== 'false') {
                button.setAttribute('aria-expanded', 'false');
            }
            const closedIcon = `<i class="fa-solid ${NN_NECONYAN_MOBILE_NAV_CLOSED_ICON}" aria-hidden="true"></i>`;
            if (button.innerHTML !== closedIcon) {
                button.innerHTML = closedIcon;
            }
            updateMobileNavButtonLabel();
            if (restoreFocus) {
                button.focus({ preventScroll: true });
            }
        }
        return;
    }

    setUiVisibility(scrim, shouldOpen, visible => { scrim.hidden = !visible; }, {
        distance: 0,
        drawerPace: true,
    });

    if (rail instanceof HTMLElement) {
        setUiVisibility(rail, shouldOpen, visible => {
            document.body.classList.toggle('neconyan-rail-drawer-open', visible);
            rail.inert = mobile && !visible;
        }, { animate: mobile, edge: 'left' });
        if (mobile) {
            rail.setAttribute('aria-hidden', String(!shouldOpen));
        } else {
            if ('inert' in rail) {
                rail.inert = false;
            }
            rail.removeAttribute('aria-hidden');
        }
    }

    if (button instanceof HTMLElement) {
        button.classList.toggle('is-open', shouldOpen);
        button.setAttribute('aria-expanded', String(shouldOpen));
        button.innerHTML = shouldOpen
            ? '<i class="fa-solid fa-xmark" aria-hidden="true"></i>'
            : `<i class="fa-solid ${NN_NECONYAN_MOBILE_NAV_CLOSED_ICON}" aria-hidden="true"></i>`;
        updateMobileNavButtonLabel();
        if (restoreFocus) {
            button.focus({ preventScroll: true });
        }
    }

    if (wasOpen && !shouldOpen) {
        requestMobileViewportReset();
    }
}

function toggleNeconyanMobileMenu() {
    if (!document.body.classList.contains('neconyan') || !isMobileViewport()) {
        toggleMobileNav();
        return;
    }
    const closing = isNeconyanRailDrawerOpen();
    setNeconyanRailDrawerOpen(!closing, { restoreFocus: closing });
}

function ensureNeconyanRailDrawerBindings() {
    if (neconyanRailDrawerBound) {
        return;
    }
    neconyanRailDrawerBound = true;

    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !isNeconyanRailDrawerOpen()) {
            return;
        }
        setNeconyanRailDrawerOpen(false, { restoreFocus: true });
    });

    // Delegated from the document because the topbar is built before welcome-screen.js creates the rail.
    document.addEventListener('click', event => {
        if (!isNeconyanRailDrawerOpen() || !(event.target instanceof Element)) {
            return;
        }
        const button = event.target.closest('#neconyan-workspace-rail button');
        if (!(button instanceof HTMLElement) || button.matches('#neconyan-sidebar-toggle, [data-neconyan-refresh-recent], [data-neconyan-section-toggle], [data-neconyan-rail-reorder-toggle], [data-neconyan-rail-reorder-bar] button')) {
            return;
        }
        window.setTimeout(() => setNeconyanRailDrawerOpen(false), 0);
    });

    window.matchMedia(NN_MOBILE_MEDIA_QUERY).addEventListener('change', event => {
        refreshNeconyanRailQuickActions();
        if (!event.matches) {
            setNeconyanRailDrawerOpen(false);
        }
    });

    setNeconyanRailDrawerOpen(false);
}

function injectCharacterDrawerControls() {
    getCharacterPanel()?.classList.add('sb-character-drawer-root');
    mountNeconyanCharacterWorkspace(getCharacterPanel() ?? document);
    ensureCharacterListToolbarLayout();
    ensureCharacterEditorLayout();
    bindCharacterEditorFullscreenToggle();
    bindCreatorNotesFullscreen();

    const dockToggle = document.getElementById('sb_character_dock_toggle');
    const nativePin = document.getElementById('rm_button_panel_pin');
    if (dockToggle instanceof HTMLButtonElement && nativePin instanceof HTMLInputElement && dockToggle.dataset.sbBound !== 'true') {
        dockToggle.dataset.sbBound = 'true';
        const syncPin = () => dockToggle.setAttribute('aria-pressed', String(nativePin.checked));
        nativePin.addEventListener('change', syncPin);
        dockToggle.addEventListener('click', () => { nativePin.click(); syncPin(); });
        new MutationObserver(syncPin).observe(getCharacterPanel(), { attributes: true, attributeFilter: ['class'] });
        syncPin();
    }

    const shellCloseButton = document.getElementById('sb_character_shell_close');
    if (shellCloseButton instanceof HTMLButtonElement && shellCloseButton.dataset.sbBound !== 'true') {
        shellCloseButton.dataset.sbBound = 'true';
        shellCloseButton.addEventListener('click', () => closeCharacterPanel());
    }

    const modeToggle = document.getElementById('sb_character_mode_toggle');
    if (modeToggle instanceof HTMLElement && modeToggle.dataset.sbBound !== 'true') {
        modeToggle.dataset.sbBound = 'true';
        modeToggle.querySelectorAll('[data-sb-character-mode]').forEach((button) => {
            if (!(button instanceof HTMLButtonElement)) {
                return;
            }

            button.addEventListener('click', () => setCharacterShellMode(button.dataset.sbCharacterMode));
        });
    }

    if (document.documentElement.dataset.sbCharacterModeStateBound !== 'true') {
        document.documentElement.dataset.sbCharacterModeStateBound = 'true';
        window.addEventListener('sb:conversation-workspace-state-changed', syncCharacterModeToggle);
    }
    syncCharacterModeToggle();

    const charactersTab = document.getElementById('sb_character_tab_characters');
    if (charactersTab instanceof HTMLButtonElement && charactersTab.dataset.sbBound !== 'true') {
        charactersTab.dataset.sbBound = 'true';
        charactersTab.addEventListener('click', () => { void showCharacterListView(); });
    }

    const groupsTab = document.getElementById('sb_character_tab_groups');
    if (groupsTab instanceof HTMLButtonElement && groupsTab.dataset.sbBound !== 'true') {
        groupsTab.dataset.sbBound = 'true';
        groupsTab.addEventListener('click', () => { void showCharacterListView('groups'); });
    }

    const editorTab = document.getElementById('sb_character_tab_editor');
    const creatorShortcut = document.getElementById('sb_character_open_creator');
    if (creatorShortcut && creatorShortcut.dataset.sbBound !== 'true') {
        creatorShortcut.dataset.sbBound = 'true';
        creatorShortcut.addEventListener('click', () => {
            void openEditedCharacterInCreator().catch(error => toastr.error(error.message));
        });
    }
    if (editorTab instanceof HTMLButtonElement && editorTab.dataset.sbBound !== 'true') {
        editorTab.dataset.sbBound = 'true';
        editorTab.addEventListener('click', () => { void openCharacterEditorTab(); });
    }

    const personaTab = document.getElementById('sb_character_tab_persona');
    if (personaTab instanceof HTMLButtonElement && personaTab.dataset.sbBound !== 'true') {
        personaTab.dataset.sbBound = 'true';
        personaTab.addEventListener('click', () => openCharacterPersonaTab());
    }

    const worldInfoTab = document.getElementById('sb_character_tab_world_info');
    if (worldInfoTab instanceof HTMLButtonElement && worldInfoTab.dataset.sbBound !== 'true') {
        worldInfoTab.dataset.sbBound = 'true';
        worldInfoTab.addEventListener('click', () => openCharacterWorldInfoTab());
    }

    const creatorTab = document.getElementById('sb_character_tab_creator');
    if (creatorTab instanceof HTMLButtonElement && creatorTab.dataset.sbBound !== 'true') {
        creatorTab.dataset.sbBound = 'true';
        creatorTab.addEventListener('click', openCharacterCreatorTab);
    }

    const importTab = document.getElementById('sb_character_tab_import');
    if (importTab instanceof HTMLButtonElement && importTab.dataset.sbBound !== 'true') {
        importTab.dataset.sbBound = 'true';
        importTab.addEventListener('click', () => openCharacterImportTab());
    }

    const importFileAction = document.getElementById('sb_character_import_file_action');
    if (importFileAction instanceof HTMLButtonElement && importFileAction.dataset.sbBound !== 'true') {
        importFileAction.dataset.sbBound = 'true';
        importFileAction.addEventListener('click', () => {
            document.getElementById('character_import_button')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }

    const importUrlAction = document.getElementById('sb_character_import_url_action');
    if (importUrlAction instanceof HTMLButtonElement && importUrlAction.dataset.sbBound !== 'true') {
        importUrlAction.dataset.sbBound = 'true';
        importUrlAction.addEventListener('click', () => {
            document.getElementById('external_import_button')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }

    if (document.documentElement.dataset.sbCharacterImportPreserveBound !== 'true') {
        document.documentElement.dataset.sbCharacterImportPreserveBound = 'true';
        document.addEventListener('neconyan:character-import-tab-preserve', () => {
            window.requestAnimationFrame(preserveCharacterImportTab);
        });
    }

    const emptyBrowseButton = document.getElementById('sb_character_empty_browse');
    if (emptyBrowseButton instanceof HTMLButtonElement && emptyBrowseButton.dataset.sbBound !== 'true') {
        emptyBrowseButton.dataset.sbBound = 'true';
        emptyBrowseButton.addEventListener('click', () => { void showCharacterListView(); });
    }

    const emptyCreateButton = document.getElementById('sb_character_empty_create');
    if (emptyCreateButton instanceof HTMLButtonElement && emptyCreateButton.dataset.sbBound !== 'true') {
        emptyCreateButton.dataset.sbBound = 'true';
        emptyCreateButton.addEventListener('click', () => {
            setCharacterEditorEmptyState(false);
            setCharacterPersonaPanelVisible(false);
            setCharacterImportPanelVisible(false);
            setCharacterWorldInfoPanelVisible(false);
            document.getElementById('rm_button_create')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            syncCharacterShellTabs('editor');
        });
    }

    ensureCharacterPersonaPanel();
    ensureCharacterWorldInfoPanel();

    const characterNav = getCharacterPanel()?.querySelector('.sb-character-native-nav, .sb-character-shell-nav');
    if (characterNav instanceof HTMLElement) {
        characterNav.setAttribute('aria-orientation', 'horizontal');
        if (characterNav.dataset.sbVerticalKeyboardBound !== 'true') {
            characterNav.dataset.sbVerticalKeyboardBound = 'true';
            characterNav.addEventListener('keydown', event => {
                const targetButton = event.target instanceof HTMLElement
                    ? event.target.closest('[data-sb-character-tab]')
                    : null;
                if (!(targetButton instanceof HTMLButtonElement)) {
                    return;
                }

                const buttons = Array.from(characterNav.querySelectorAll('[data-sb-character-tab]'))
                    .filter(button => button instanceof HTMLButtonElement && !button.disabled && !button.hidden && isTabDisplayed(button));
                const currentIndex = buttons.indexOf(targetButton);
                if (currentIndex === -1) {
                    return;
                }

                const lastIndex = buttons.length - 1;
                let nextIndex;
                if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
                    nextIndex = currentIndex === lastIndex ? 0 : currentIndex + 1;
                } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
                    nextIndex = currentIndex === 0 ? lastIndex : currentIndex - 1;
                } else if (event.key === 'Home') {
                    nextIndex = 0;
                } else if (event.key === 'End') {
                    nextIndex = lastIndex;
                } else {
                    return;
                }

                event.preventDefault();
                const nextButton = buttons[nextIndex];
                nextButton?.focus({ preventScroll: true });
                nextButton?.click();
            });
        }
    }

    const target = document.getElementById('CharListButtonAndHotSwaps');
    if (!(target instanceof HTMLElement)) {
        return;
    }

    syncCharacterShellTabs();
}

function bindCharacterEditorExitButton() {
    const button = document.getElementById('sb_character_editor_exit');
    if (!(button instanceof HTMLButtonElement) || button.dataset.sbBound === 'true') {
        return;
    }

    button.dataset.sbBound = 'true';
    button.addEventListener('click', () => {
        setCharacterEditorFullscreenState(false);
        closeCharacterPanel();
    });
}

function setInlineDrawerExpanded(drawer, expand) {
    if (!(drawer instanceof HTMLElement)) {
        return;
    }

    const icon = drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon, :scope > .inline-drawer-toggle .inline-drawer-icon');
    const content = drawer.querySelector(':scope > .inline-drawer-content');

    if (!(icon instanceof HTMLElement) || !(content instanceof HTMLElement)) {
        return;
    }

    const stateChanged = icon.classList.contains('up') !== Boolean(expand) || icon.getAttribute('aria-expanded') !== String(Boolean(expand));
    icon.classList.toggle('down', !expand);
    icon.classList.toggle('fa-circle-chevron-down', !expand);
    icon.classList.toggle('up', expand);
    icon.classList.toggle('fa-circle-chevron-up', expand);
    content.style.display = expand ? 'block' : 'none';
    drawer.querySelector(':scope > .inline-drawer-header, :scope > .inline-drawer-toggle')?.setAttribute('aria-expanded', String(Boolean(expand)));
    icon.setAttribute('aria-expanded', String(Boolean(expand)));
    if (stateChanged) drawer.dispatchEvent(new CustomEvent('inline-drawer-toggle', { bubbles: true }));
}

function getLegacySettingsDrawerStorageKey(drawer) {
    const root = document.getElementById('user-settings-block-content');
    if (!(root instanceof HTMLElement) || !(drawer instanceof HTMLElement) || !root.contains(drawer)) {
        return null;
    }

    if (drawer.id) {
        return `${NN_STORAGE_KEYS.settingsDrawerStatePrefix}:${drawer.id}`;
    }

    const drawers = Array.from(root.querySelectorAll('.inline-drawer'));
    const index = drawers.indexOf(drawer);
    return index === -1 ? null : `${NN_STORAGE_KEYS.settingsDrawerStatePrefix}:${index}`;
}

function sanitizeInlineDrawerStorageSegment(value, fallback = 'drawer') {
    const normalizedValue = normalizeText(value)
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);

    return normalizedValue || fallback;
}

function getInlineDrawerHeaderText(drawer) {
    if (!(drawer instanceof HTMLElement)) {
        return '';
    }

    return drawer.querySelector(':scope > .inline-drawer-header b, :scope > .inline-drawer-header strong, :scope > .inline-drawer-header, :scope > .inline-drawer-toggle b, :scope > .inline-drawer-toggle strong, :scope > .inline-drawer-toggle')
        ?.textContent
        ?? '';
}

function getInlineDrawerContextSegment(element) {
    if (!(element instanceof HTMLElement)) {
        return '';
    }

    const elementId = String(element.id || '').trim();
    // Generated ARIA targets must not change existing drawer persistence keys.
    if (element.classList.contains('sb-shell-panel') && elementId.startsWith('sb-shell-panel-')) return '';
    if (elementId && !elementId.startsWith('select2-') && !/^ui-id-\d+$/i.test(elementId)) {
        return `id:${sanitizeInlineDrawerStorageSegment(elementId, 'scope')}`;
    }

    const worldEntryUid = element.classList.contains('world_entry')
        ? String(element.getAttribute('uid') || element.dataset.uid || '').trim()
        : '';
    if (worldEntryUid) {
        return `world-entry:${sanitizeInlineDrawerStorageSegment(worldEntryUid, 'entry')}`;
    }

    const promptIdentifier = String(element.dataset.pmIdentifier || '').trim();
    if (promptIdentifier) {
        return `prompt:${sanitizeInlineDrawerStorageSegment(promptIdentifier, 'prompt')}`;
    }

    if (element.classList.contains('extension_container')) {
        const extensionName = element.querySelector(':scope > .extension_name, .extension_name')?.textContent ?? '';
        if (extensionName) {
            return `extension:${sanitizeInlineDrawerStorageSegment(extensionName, 'extension')}`;
        }
    }

    return '';
}

function shouldPersistInlineDrawer(drawer) {
    return drawer instanceof HTMLElement
        && !drawer.matches(NN_INLINE_DRAWER_CUSTOM_PERSISTENCE_SELECTOR)
        && !drawer.closest('[data-sb-drawer-persistence="off"]');
}

function isTopLevelExtensionDrawer(drawer) {
    return drawer instanceof HTMLElement
        && Boolean(drawer.closest('#extensions_settings, #extensions_settings2'))
        && !drawer.parentElement?.closest('.inline-drawer');
}

function getInlineDrawerStorageKey(drawer) {
    if (!shouldPersistInlineDrawer(drawer)) {
        return null;
    }

    const contextSegments = [];
    for (let current = drawer.parentElement; current && current !== document.body; current = current.parentElement) {
        const segment = getInlineDrawerContextSegment(current);
        if (segment) {
            contextSegments.unshift(segment);
        }
    }

    if (!contextSegments.length) {
        return null;
    }

    const siblingInlineDrawers = drawer.parentElement
        ? Array.from(drawer.parentElement.children).filter(element => element instanceof HTMLElement && element.classList.contains('inline-drawer'))
        : [];
    const drawerIndex = Math.max(0, siblingInlineDrawers.indexOf(drawer));
    const drawerLabel = sanitizeInlineDrawerStorageSegment(getInlineDrawerHeaderText(drawer));

    return nnMobileShellLifecycle.inlineDrawers.derivePersistenceKey({
        drawerId: drawer.id ? sanitizeInlineDrawerStorageSegment(drawer.id) : '',
        context: {
            storagePrefix: NN_STORAGE_KEYS.settingsDrawerStatePrefix,
            contextSegments,
            drawerLabel,
            drawerIndex,
        },
    }) || null;
}

function getStoredInlineDrawerExpanded(drawer) {
    const storageKey = getInlineDrawerStorageKey(drawer);
    const storedValue = storageKey ? getPersistentStorageItem(storageKey) : null;

    if (storedValue !== null) {
        return normalizeStoredBoolean(storedValue, false);
    }

    const legacyStorageKey = getLegacySettingsDrawerStorageKey(drawer);
    if (!legacyStorageKey || legacyStorageKey === storageKey) {
        return null;
    }

    const legacyStoredValue = getPersistentStorageItem(legacyStorageKey);
    if (legacyStoredValue === null) {
        return null;
    }

    if (storageKey) {
        setPersistentStorageItem(storageKey, legacyStoredValue);
    }

    return normalizeStoredBoolean(legacyStoredValue, false);
}

function getInlineDrawers(root = document) {
    const drawers = [];

    if (root instanceof HTMLElement && root.classList.contains('inline-drawer')) {
        drawers.push(root);
    }

    if ('querySelectorAll' in root) {
        drawers.push(...root.querySelectorAll('.inline-drawer'));
    }

    return drawers;
}

function bindInlineDrawerPersistence(root = document) {
    for (const drawer of getInlineDrawers(root)) {
        if (!(drawer instanceof HTMLElement) || !shouldPersistInlineDrawer(drawer)) {
            continue;
        }

        const storedExpanded = getStoredInlineDrawerExpanded(drawer);
        if (storedExpanded !== null) {
            setInlineDrawerExpanded(drawer, storedExpanded);
        } else if (isTopLevelExtensionDrawer(drawer) && drawer.dataset.sbExtensionDefaultOpen !== 'true') {
            drawer.dataset.sbExtensionDefaultOpen = 'true';
            setInlineDrawerExpanded(drawer, true);
        }

        if (drawer.dataset.sbDrawerPersistenceBound === 'true') {
            continue;
        }

        drawer.addEventListener('inline-drawer-toggle', () => {
            const icon = drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon, :scope > .inline-drawer-toggle .inline-drawer-icon');
            const storageKey = getInlineDrawerStorageKey(drawer);
            if (!(icon instanceof HTMLElement) || !storageKey) {
                return;
            }

            setPersistentStorageItem(storageKey, String(icon.classList.contains('up')));
        });

        drawer.dataset.sbDrawerPersistenceBound = 'true';
    }
}

// Only the drawers that were added, or whose parts were replaced, are restored:
// deriving a key for every drawer in the app on each change cost 100 ms or more
// whenever a chat opened.
function queueInlineDrawerPersistenceBind(records = []) {
    for (const record of records) {
        for (const node of record.addedNodes) {
            // Nodes without a drawer (model rows, datalist options) would make the
            // containment check below quadratic: an 800-model list froze typing.
            const root = node.parentElement?.closest('.inline-drawer')
                ?? (node instanceof HTMLElement && (node.classList.contains('inline-drawer') || node.querySelector('.inline-drawer')) ? node : null);
            if (root) {
                nnInlineDrawerPersistencePendingRoots.add(root);
            }
        }
    }

    if (nnInlineDrawerPersistenceQueued || !nnInlineDrawerPersistencePendingRoots.size) {
        return;
    }

    nnInlineDrawerPersistenceQueued = true;
    window.requestAnimationFrame(() => {
        nnInlineDrawerPersistenceQueued = false;
        const roots = [...nnInlineDrawerPersistencePendingRoots];
        nnInlineDrawerPersistencePendingRoots.clear();
        for (const root of roots) {
            if (root.isConnected && !roots.some(other => other !== root && other.contains(root))) {
                bindInlineDrawerPersistence(root);
            }
        }
    });
}

function getInlineDrawerPersistenceRoots() {
    return [
        document.getElementById('left-nav-panel'),
        document.getElementById('user-settings-block-content'),
        document.getElementById('extensions_settings'),
        document.getElementById('extensions_settings2'),
        document.getElementById('WorldInfo'),
        getCharacterPanel(),
    ].filter(element => element instanceof HTMLElement);
}

function ensureInlineDrawerPersistenceObserver() {
    if (nnInlineDrawerPersistenceObserver) {
        return;
    }

    const roots = getInlineDrawerPersistenceRoots();
    if (!roots.length) {
        return;
    }

    nnInlineDrawerPersistenceObserver = new MutationObserver(records => queueInlineDrawerPersistenceBind(records));
    for (const root of roots) {
        nnInlineDrawerPersistenceObserver.observe(root, { childList: true, subtree: true });
    }
}

function applyDefaultDrawerStates() {
    bindInlineDrawerPersistence(document.body);

    for (const drawerId of ['AppearanceSection', 'ChatCharactersSection']) {
        const drawer = document.getElementById(drawerId);
        if (drawer instanceof HTMLElement && getStoredInlineDrawerExpanded(drawer) === null) {
            setInlineDrawerExpanded(drawer, false);
        }
    }

    ensureInlineDrawerPersistenceObserver();
}

function syncMobileViewportState({ kind = nnMobileShellLifecycle.viewportSync.kind.FULL } = {}) {
    const viewportSyncStep = nnMobileShellLifecycle.viewportSync.step;
    const isMobileViewportActive = isMobileViewport();
    const syncPlan = nnMobileShellLifecycle.viewportSync.resolveSyncPlan({
        isMobileViewport: isMobileViewportActive,
        kind,
    });
    const stepHandlers = {
        [viewportSyncStep.SYNC_SHELL_VIEWPORT_BOUNDS]: () => syncShellViewportBounds(),
        [viewportSyncStep.SYNC_MOBILE_SHELL_DRAWER_BOUNDS]: () => {
            syncMobileShellDrawerBounds();
        },
        [viewportSyncStep.CLOSE_MOBILE_NAV]: () => closeMobileNav(),
        [viewportSyncStep.CLOSE_MOBILE_CHAT_TOOLS]: () => closeMobileChatTools(),
        [viewportSyncStep.SYNC_MOBILE_SHELL_RAIL_ACTIONS]: () => syncMobileShellRailActions(),
        [viewportSyncStep.SYNC_DESKTOP_SHELL_SIZING]: () => syncDesktopShellSizing(),
        [viewportSyncStep.APPLY_TOPBAR_OFFSET]: () => applyTopbarOffset(),
        [viewportSyncStep.SYNC_CHATBAR_VISIBILITY_STATE]: () => syncChatbarVisibilityState({ syncChrome: true }),
        [viewportSyncStep.UPDATE_TOP_BAR_BRAND]: () => updateTopBarBrand(),
        [viewportSyncStep.SCHEDULE_TOPBAR_CONTEXT_REFRESH]: () => scheduleTopbarContextRefresh(0),
        [viewportSyncStep.SYNC_MOBILE_MODAL_STATE]: () => syncMobileModalState(),
    };

    for (const step of syncPlan.steps) {
        const handler = stepHandlers[step];
        if (typeof handler !== 'function') {
            throw new Error(`Unknown mobile viewport sync step: ${step}`);
        }

        handler();
    }

    // Neconyan: after viewport sizing settles, give iOS shell scrollers enough
    // bottom inset to move focused bottom fields above the keyboard without
    // locking the document and exposing a blank Safari background.
    syncIOSKeyboardBottomInset();

    // This is the layout the shell is now synced against. The queue compares
    // later events with it instead of measuring after the browser has already
    // applied the new width.
    nnMobileViewportStateSyncBaseline = readMobileShellLayoutMetrics();
}

function readMobileShellLayoutMetrics() {
    // Pinch zoom can change window.innerWidth on iOS while the layout viewport
    // stays put. documentElement.clientWidth is the CSS width the shell reflows
    // against, so prefer it and fall back where a document is not available.
    const documentElement = typeof document === 'undefined' ? null : document.documentElement;
    const clientWidth = Number(documentElement?.clientWidth);
    const viewportWidth = getLayoutViewportSize().width;
    const width = Number.isFinite(clientWidth) && clientWidth > 0
        ? Math.round(clientWidth)
        : viewportWidth;

    return {
        width,
        isMobileViewport: isMobileViewport(),
    };
}

let nnMobileViewportStateFrameId = 0;
let nnMobileViewportStatePendingKind = '';
let nnMobileViewportStateSyncBaseline = null;
let nnMobileViewportStateSyncFrameBaseline = null;

function queueMobileViewportStateSync(kind = nnMobileShellLifecycle.viewportSync.kind.FULL) {
    const requestedKind = kind === nnMobileShellLifecycle.viewportSync.kind.GEOMETRY
        ? nnMobileShellLifecycle.viewportSync.kind.GEOMETRY
        : nnMobileShellLifecycle.viewportSync.kind.FULL;
    const baseline = readMobileShellLayoutMetrics();

    if (typeof window.requestAnimationFrame !== 'function') {
        // Without a frame there is no separate frame baseline; the completed
        // baseline and the metrics read at the request are all that is available.
        const shouldRunFull = nnMobileShellLifecycle.viewportSync.shouldRunFullSync({
            before: nnMobileViewportStateSyncBaseline,
            after: baseline,
            requestedKind,
        });
        syncMobileViewportState({
            kind: shouldRunFull
                ? nnMobileShellLifecycle.viewportSync.kind.FULL
                : nnMobileShellLifecycle.viewportSync.kind.GEOMETRY,
        });
        return;
    }

    nnMobileViewportStatePendingKind = nnMobileShellLifecycle.viewportSync.resolvePendingKind({
        pendingKind: nnMobileViewportStatePendingKind,
        requestedKind,
    });

    // One pending frame is enough: the strongest request inside it decides the plan.
    if (nnMobileViewportStateFrameId) {
        if (requestedKind === nnMobileShellLifecycle.viewportSync.kind.FULL) {
            window.cancelAnimationFrame(nnMobileViewportStateFrameId);
            nnMobileViewportStateFrameId = 0;
        } else {
            return;
        }
    }

    nnMobileViewportStateSyncFrameBaseline = baseline;
    nnMobileViewportStateFrameId = window.requestAnimationFrame(() => {
        const frameBaseline = nnMobileViewportStateSyncFrameBaseline;
        const pendingKind = nnMobileViewportStatePendingKind;
        const liveMetrics = readMobileShellLayoutMetrics();
        // Both baselines matter: the last completed sync is the layout the shell
        // is actually built for, and the frame baseline catches a change between
        // queue and animation frame. A missing completed baseline runs full.
        const shouldRunFull = nnMobileShellLifecycle.viewportSync.shouldRunFullSync({
            before: nnMobileViewportStateSyncBaseline,
            after: liveMetrics,
            requestedKind: pendingKind,
        }) || nnMobileShellLifecycle.viewportSync.shouldRunFullSync({
            before: frameBaseline,
            after: liveMetrics,
            requestedKind: pendingKind,
        });

        nnMobileViewportStateFrameId = 0;
        nnMobileViewportStatePendingKind = '';
        nnMobileViewportStateSyncFrameBaseline = null;
        syncMobileViewportState({
            kind: shouldRunFull
                ? nnMobileShellLifecycle.viewportSync.kind.FULL
                : nnMobileShellLifecycle.viewportSync.kind.GEOMETRY,
        });
    });
}

function handleMobileShellViewportResize() {
    queueMobileViewportStateSync(nnMobileShellLifecycle.viewportSync.kind.GEOMETRY);
    // Desktop panel widths depend on the layout width. This check is a no-op
    // for height-only movement and visualViewport scroll/pinch, where the
    // layout width is unchanged.
    if (!isMobileViewport()) {
        syncDesktopShellSizingAfterWidthChange();
    }
}

function syncDesktopShellSizingAfterWidthChange() {
    const layoutMetrics = readMobileShellLayoutMetrics();

    if (nnDesktopShellSizingWidth === layoutMetrics.width) {
        return;
    }

    nnDesktopShellSizingWidth = layoutMetrics.width;
    syncDesktopShellSizing();
}

// Preset and template lists open the same searchable picker as the chat switcher.
const PRESET_PICKERS = [
    { id: 'settings_preset', labels: () => ({ title: t`Choose a preset`, subtitle: t`KoboldAI`, search: t`Search presets` }) },
    { id: 'settings_preset_novel', labels: () => ({ title: t`Choose a preset`, subtitle: t`NovelAI`, search: t`Search presets` }) },
    {
        id: 'settings_preset_openai',
        buttonId: 'sb-openai-preset-picker-button',
        panelId: 'sb-openai-preset-picker',
        labels: () => ({ title: t`Choose a preset`, subtitle: t`Chat Completion`, search: t`Search presets` }),
    },
    { id: 'settings_preset_textgenerationwebui', labels: () => ({ title: t`Choose a preset`, subtitle: t`Text Completion`, search: t`Search presets` }) },
    { id: 'context_presets', labels: () => ({ title: t`Context Template`, search: t`Search templates` }) },
    { id: 'instruct_presets', labels: () => ({ title: t`Instruct Template`, search: t`Search templates` }) },
    { id: 'sysprompt_select', labels: () => ({ title: t`System Prompt`, search: t`Search templates` }) },
    { id: 'reasoning_select', labels: () => ({ title: t`Reasoning Template`, search: t`Search templates` }) },
];

function installPresetPickers() {
    for (const { id, ...options } of PRESET_PICKERS) {
        const select = document.getElementById(id);
        if (select instanceof HTMLSelectElement) createSelectPicker(select, options);
    }
}

const BOTTOM_CHAT_BAR_UNITS = [
    {
        id: 'persona',
        zone: 'main',
        elements: () => [getBottomChatBarState().personaBubble],
        onHide: () => closePersonaPicker(),
    },
    {
        id: 'reasoning',
        zone: 'main',
        elements: () => [getBottomChatBarState().reasoningButton],
    },
    {
        id: 'chats',
        zone: 'main',
        elements: () => [getBottomChatBarState().chatSelect, getBottomChatBarState().chatPickerButton],
    },
    {
        id: 'search',
        zone: 'main',
        elements: () => [getBottomChatBarState().searchField],
        onHide: () => {
            if (getBottomChatBarState().searchOpen) {
                setBottomChatSearchOpen(false);
            }
        },
    },
    {
        id: 'scroll',
        zone: 'main',
        elements: () => [getBottomChatBarState().navCluster],
    },
    {
        id: 'collapse',
        zone: 'main',
        elements: () => [getBottomChatBarState().collapseToggleButton],
    },
    {
        id: 'regenerate',
        zone: 'actions',
        elements: () => [getBottomChatBarState().regenerateButton],
    },
    {
        id: 'scratchpad',
        zone: 'actions',
        elements: () => [getBottomChatBarState().scratchpadButton],
    },
    {
        id: 'purrks',
        zone: 'actions',
        elements: () => [getBottomChatBarState().purrksButton],
    },
    {
        id: 'files',
        zone: 'actions',
        elements: () => [getBottomChatBarState().managerButton],
    },
    {
        id: 'newChat',
        zone: 'actions',
        elements: () => [getBottomChatBarState().newChatButton],
    },
    {
        id: 'massDelete',
        zone: 'actions',
        elements: () => [getBottomChatBarState().massDeleteButton],
    },
    {
        id: 'autoName',
        zone: 'actions',
        elements: () => [getBottomChatBarState().autoNameButton],
    },
    {
        id: 'rename',
        zone: 'actions',
        elements: () => [getBottomChatBarState().renameButton],
    },
    {
        id: 'searchToggle',
        zone: 'actions',
        elements: () => [getBottomChatBarState().searchToggleButton],
    },
    {
        id: 'barSettings',
        zone: 'actions',
        elements: () => [getBottomChatBarState().barSettingsButton],
    },
    {
        id: 'hideBar',
        zone: 'actions',
        elements: () => [getBottomChatBarState().hideButton],
    },
    {
        id: 'deleteChat',
        zone: 'actions',
        elements: () => [getBottomChatBarState().deleteButton],
    },
];

function collectBottomChatBarUnitElements(unit) {
    return unit.elements().filter(node => node instanceof HTMLElement);
}

function applyBottomChatBarButtonLayout() {
    const container = document.getElementById('sb-bottom-chat-bar');
    if (!(container instanceof HTMLElement)) {
        return;
    }

    const state = getBottomChatBarState();
    const layout = readBottomChatBarLayout(globalThis.localStorage);
    const visibleIds = new Set();
    const unitById = new Map();

    for (const unit of BOTTOM_CHAT_BAR_UNITS) {
        unitById.set(unit.id, unit);
    }

    const applyZone = (zone, host) => {
        const orderedUnits = layout.order[zone]
            .map(id => unitById.get(id))
            .filter(unit => unit && unit.zone === zone);

        for (const unit of orderedUnits) {
            const nodes = collectBottomChatBarUnitElements(unit);
            const isHidden = layout.hidden.includes(unit.id);

            if (host instanceof HTMLElement) {
                for (const node of nodes) {
                    node.classList.toggle('displayNone', isHidden);
                    node.dataset.sbBottomUnit = unit.id;
                    host.append(node);
                }
            }

            if (isHidden) {
                unit.onHide?.();
                continue;
            }

            visibleIds.add(unit.id);
        }
    };

    applyZone('main', container);
    state.chatPickerButton?.after(state.guidedActions);
    if (state.secondaryRow instanceof HTMLElement) {
        const managementCluster = state.secondaryRow.querySelector('.sb-bottom-chat-management-actions');
        applyZone('actions', managementCluster instanceof HTMLElement ? managementCluster : state.secondaryRow);
        container.append(state.secondaryRow);
    }

    // An empty actions row looks broken, so the row and its collapse toggle
    // hide themselves whenever every chat action is hidden.
    const hasVisibleActions = [...unitById.values()]
        .filter(unit => unit.zone === 'actions' && !(isMobileViewport() && BOTTOM_CHAT_BAR_DESKTOP_ONLY.includes(unit.id)))
        .some(unit => visibleIds.has(unit.id));

    if (state.secondaryRow instanceof HTMLElement) {
        state.secondaryRow.classList.toggle('displayNone', !hasVisibleActions);
    }

    if (state.collapseToggleButton instanceof HTMLElement) {
        state.collapseToggleButton.classList.toggle('displayNone', !hasVisibleActions);
    }
}

function buildBottomChatBar() {
    const container = document.getElementById('sb-bottom-chat-bar');
    if (!(container instanceof HTMLElement)) {
        return;
    }

    getBottomChatBarState().chatPicker?.close();
    container.replaceChildren();

    // Persona bubble
    const personaBubble = createElement('button', {
        id: 'sb-persona-bubble',
        attrs: { type: 'button', title: 'Switch persona' },
    });
    personaBubble.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePersonaPicker();
    });
    updatePersonaBubble(personaBubble);

    const reasoningButton = createElement('button', {
        id: 'sb-reasoning-effort-button',
        className: 'sb-bottom-chat-btn',
        attrs: { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', hidden: '' },
    });
    reasoningButton.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleReasoningEffortPicker();
    });

    const chatSelect = createElement('select', {
        id: 'sb-bottom-chat-select',
        attrs: { title: 'Switch chat', hidden: '', tabindex: '-1', 'aria-hidden': 'true' },
    });
    chatSelect.addEventListener('change', () => {
        void openChatById(chatSelect.value, { owner: getBottomChatBarState().chatList?.key });
    });
    const chatPickerButton = createElement('button', {
        id: 'sb-bottom-chat-picker-button',
        attrs: { type: 'button', title: t`Switch chat`, 'aria-label': t`Switch chat`,
            'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'sb-bottom-chat-picker' },
    });
    chatPickerButton.innerHTML = '<span class="sb-bottom-chat-picker-label"></span><i class="fa-solid fa-chevron-up" aria-hidden="true"></i>';
    const chatPicker = createChatPicker({
        button: chatPickerButton,
        // The picker closes when the listed owner changes, so its rows always belong to the current listing.
        onSelect: chatId => openChatById(chatId, { owner: getBottomChatBarState().chatList?.key }),
        onRefresh: refreshBottomChatSelect,
        onOpen: () => { closePersonaPicker(); closeReasoningEffortPicker(); },
    });
    chatPickerButton.addEventListener('click', () => chatPicker.toggle());

    const collapseToggleBtn = createBottomChatButton({ icon: 'fa-chevron-up', title: 'Hide chat actions', className: 'sb-bottom-chat-collapse-toggle' }, () => {
        setBottomChatSecondaryOpen(!getBottomChatBarState().secondaryOpen);
    });
    collapseToggleBtn.setAttribute('aria-controls', 'sb-bottom-chat-secondary-row');
    collapseToggleBtn.setAttribute('aria-expanded', 'true');

    const search = createBottomChatSearchField();
    const searchToggleBtn = createBottomChatButton({ icon: 'fa-magnifying-glass', title: 'Search chat', className: 'sb-bottom-chat-search-toggle' }, () => {
        const shouldOpen = !getBottomChatBarState().searchOpen;
        setBottomChatSearchOpen(shouldOpen, { focusInput: shouldOpen });
    });
    searchToggleBtn.setAttribute('aria-controls', 'sb-bottom-chat-search-field');
    const guidedActions = createElement('div', { id: 'sb-bottom-chat-guided-actions' });
    const navCluster = createElement('div', { className: 'sb-bottom-chat-nav-actions' });
    const managementCluster = createElement('div', { className: 'sb-bottom-chat-management-actions' });
    const secondaryRow = createElement('div', {
        id: 'sb-bottom-chat-secondary-row',
        className: 'sb-bottom-chat-secondary-row',
        attrs: {
            'aria-label': 'Chat actions',
        },
    });

    const topBtn = createBottomChatButton({ icon: 'fa-arrow-up', title: 'Go to top of chat' }, scrollCurrentChatToTop);
    const bottomBtn = createBottomChatButton({ icon: 'fa-arrow-down', title: 'Go to bottom of chat' }, scrollCurrentChatToBottom);
    const regenerateBtn = createBottomChatButton({ icon: 'fa-arrows-rotate', title: 'Regenerate the last reply' }, () => {
        document.getElementById('option_regenerate')?.click();
    });
    const chatManagerBtn = createBottomChatButton({ icon: 'fa-address-book', title: 'View chat files' }, handleChatManagerClick);
    const newBtn = createBottomChatButton({ icon: 'fa-plus', title: 'New chat' }, handleNewChat);
    const massDeleteBtn = createBottomChatButton({ icon: 'fa-list-check', title: 'Mass delete chats', className: 'sb-advanced-only' }, () => { void handleMassDeleteChats(); });
    const autoNameBtn = createBottomChatButton({ icon: 'fa-wand-magic-sparkles', title: 'Ask the LLM to name this chat', className: 'sb-advanced-only' }, () => { void handleAutoNameChat(); });
    const renameBtn = createBottomChatButton({ icon: 'fa-pencil', title: 'Rename chat' }, () => { void handleRenameChat(); });
    const scratchpadBtn = createBottomChatButton({ icon: 'fa-clipboard-list', title: 'Scratchpad', className: 'sb-bottom-chat-scratchpad' }, () => {
        void import('./scratchpad/index.js')
            .then(module => module.toggleScratchpad())
            .catch(() => toastr.error(t`Scratchpad could not open. Try reloading the page.`));
    });
    const purrksBtn = createBottomChatButton({ icon: 'fa-paw', title: 'Character Purrks', className: 'sb-bottom-chat-purrks' }, () => {
        void import('./purrks/index.js')
            .then(module => module.toggleChatPurrksPopover(purrksBtn))
            .catch(() => toastr.error(t`Character Purrks could not open. Try reloading the page.`));
    });
    purrksBtn.id = 'sb-bottom-chat-purrks-btn';
    purrksBtn.setAttribute('aria-haspopup', 'dialog');
    purrksBtn.setAttribute('aria-expanded', 'false');
    const barSettingsBtn = createBottomChatButton({ icon: 'fa-gear', title: 'Choose bar buttons', className: 'sb-bottom-chat-bar-settings' }, openBottomChatBarButtonSettings);
    const hideBtn = createBottomChatButton({ icon: 'fa-eye-slash', title: 'Hide bottom chat bar' }, () => {
        setBottomChatBarVisible(false);
    });
    const deleteBtn = createBottomChatButton({ icon: 'fa-trash', title: 'Delete chat' }, () => { void handleDeleteChat(); });

    navCluster.append(topBtn, bottomBtn);
    managementCluster.append(regenerateBtn, scratchpadBtn, purrksBtn, chatManagerBtn, newBtn, massDeleteBtn, autoNameBtn, renameBtn, searchToggleBtn, barSettingsBtn, hideBtn, deleteBtn);
    secondaryRow.append(managementCluster);
    container.append(personaBubble, reasoningButton, chatSelect, chatPickerButton, search.field, navCluster, collapseToggleBtn, secondaryRow);

    // Store references for refresh and late context binding retries.
    Object.assign(getBottomChatBarState(), {
        chatSelect,
        chatPickerButton,
        chatPicker,
        personaBubble,
        reasoningButton,
        guidedActions,
        navCluster,
        scratchpadButton: scratchpadBtn,
        purrksButton: purrksBtn,
        newChatButton: newBtn,
        renameButton: renameBtn,
        deleteButton: deleteBtn,
        searchField: search.field,
        searchInput: search.input,
        searchStatus: search.status,
        searchToggleButton: searchToggleBtn,
        collapseToggleButton: collapseToggleBtn,
        secondaryRow,
        scrollTopButton: topBtn,
        scrollBottomButton: bottomBtn,
        regenerateButton: regenerateBtn,
        managerButton: chatManagerBtn,
        massDeleteButton: massDeleteBtn,
        autoNameButton: autoNameBtn,
        barSettingsButton: barSettingsBtn,
        hideButton: hideBtn,
    });
    applyBottomChatBarButtonLayout();
    syncBottomChatBarSecondaryState();
    syncBottomChatBarSearchState();
    setBottomChatBarVisible(nnState.bottomChatBar.visible, { persist: false });

    // Defer initial persona bubble update in case user_avatar isn't ready yet
    setTimeout(() => updatePersonaBubble(personaBubble), 100);
    updateReasoningEffortButton();

    // Close persona picker when clicking outside
    const bottomChatBarState = getBottomChatBarState();
    if (!bottomChatBarState.outsideClickBound) {
        document.addEventListener('click', (e) => {
            const picker = document.getElementById('sb-persona-picker');
            if (picker && !picker.contains(e.target) && e.target !== bottomChatBarState.personaBubble) {
                picker.remove();
            }
            if (!bottomChatBarState.reasoningButton?.contains(e.target) && !document.getElementById('sb-reasoning-effort-picker')?.contains(e.target)) {
                closeReasoningEffortPicker();
            }
        });
        bottomChatBarState.outsideClickBound = true;
    }

    bindBottomChatBarEvents();
    document.dispatchEvent(new Event('neconyan:bottom-chat-bar-built'));
    scheduleBottomChatBarRefresh(0);
}

function scheduleBottomChatBarRefresh(delay = 0) {
    window.clearTimeout(nnState.bottomChatBarRefreshTimer || 0);
    nnState.bottomChatBarRefreshTimer = window.setTimeout(() => {
        nnState.bottomChatBarRefreshTimer = 0;
        void refreshBottomChatSelect();
    }, delay);
}

async function refreshBottomChatSelect() {
    const chatSelect = nnState.bottomChatBar?.chatSelect;
    if (!(chatSelect instanceof HTMLSelectElement)) {
        return;
    }

    const chatContext = getChatUiContext();
    const state = getBottomChatBarState();
    const request = ++state.chatListRequest;
    const key = JSON.stringify([chatContext.group?.id ?? null, chatContext.character?.avatar ?? null]);
    const currentChatName = chatContext.chatId;
    const label = state.chatPickerButton?.querySelector('.sb-bottom-chat-picker-label');
    if (label) {
        label.textContent = currentChatName ? getChatPickerTitle(currentChatName, chatContext.label) : t`No chat selected`;
        label.setAttribute('translate', currentChatName ? 'no' : 'yes');
        state.chatPickerButton.title = currentChatName ? `${t`Switch chat`}: ${currentChatName}` : t`Switch chat`;
    }
    setButtonDisabled(state.chatPickerButton, !chatContext.canBrowseChats);
    const fallback = currentChatName ? [{ fileName: currentChatName }] : [];
    // The picker reloads its list when it opens. While it is closed, a reply or a
    // settings save does not change which chats exist, so the rows already held here
    // stay valid and the same list request does not need repeating.
    const pickerOpen = state.chatPickerButton?.getAttribute('aria-expanded') === 'true';
    const hasCachedListing = !pickerOpen
        && state.chatList?.key === key
        && state.chatList?.revision === chatbarListingRevision;
    state.chatList = { key, current: currentChatName, label: chatContext.label,
        entries: state.chatList?.key === key ? state.chatList.entries : fallback,
        loading: !hasCachedListing && chatContext.canBrowseChats, error: false,
        revision: state.chatList?.revision ?? -1 };
    state.chatPicker?.update(state.chatList);
    if (!chatContext.canBrowseChats) state.chatPicker?.close();

    setButtonDisabled(nnState.bottomChatBar?.searchInput, !chatContext.hasChat);
    setButtonDisabled(nnState.bottomChatBar?.searchToggleButton, !chatContext.hasChat);
    setButtonDisabled(nnState.bottomChatBar?.scrollTopButton, !chatContext.hasChat);
    setButtonDisabled(nnState.bottomChatBar?.scrollBottomButton, !chatContext.hasChat);
    setButtonDisabled(nnState.bottomChatBar?.regenerateButton, !chatContext.hasChat);
    setButtonDisabled(nnState.bottomChatBar?.managerButton, !chatContext.canBrowseChats);
    setButtonDisabled(nnState.bottomChatBar?.massDeleteButton, !chatContext.canBrowseChats);
    setButtonDisabled(nnState.bottomChatBar?.autoNameButton, !chatContext.hasChat);

    if (!chatContext.context || hasCachedListing) {
        return;
    }

    chatSelect.replaceChildren();

    // Add placeholder option showing the current chat
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = currentChatName || 'No chat selected';
    if (currentChatName) placeholder.setAttribute('data-i18n-ignore', '');
    placeholder.selected = true;
    chatSelect.appendChild(placeholder);

    if (!chatContext.canBrowseChats) {
        return;
    }

    try {
        const chats = await getChatFilesForContext(chatContext, { throwOnError: true });
        if (request !== state.chatListRequest || getChatUiContext().chatId !== currentChatName
            || JSON.stringify([getChatUiContext().group?.id ?? null, getChatUiContext().character?.avatar ?? null]) !== key) return;
        const chatNames = chats.map(chat => chat.fileName);
        const entries = chats.map(chat => ({ ...chat, meta: [formatChatTimestamp(chat.lastMessage),
            chat.chatItems > 0 ? formatInterfaceCount('context_messages', chat.chatItems, { translate, getCurrentLocale }) : '', formatChatTokenEstimate(chat.tokenEstimate)].filter(Boolean).join(' · ') }));
        if (currentChatName && !chatNames.includes(currentChatName)) entries.unshift(...fallback);
        state.chatList = { ...state.chatList, entries, loading: false, revision: chatbarListingRevision };
        state.chatPicker?.update(state.chatList);

        chatSelect.replaceChildren();

        for (const chat of chats) {
            const chatName = chat.fileName;
            if (!chatName) continue;
            const option = document.createElement('option');
            option.value = chatName;
            option.textContent = formatChatSelectorLabel(chatName, chat.tokenEstimate);
            // A chat's file name is data; the 'No chat selected' fallback below stays unmarked.
            option.setAttribute('data-i18n-ignore', '');
            option.selected = chatName === currentChatName;
            chatSelect.appendChild(option);
        }

        if (!chatNames.includes(currentChatName)) {
            const fallback = document.createElement('option');
            fallback.value = '';
            if (currentChatName) fallback.setAttribute('data-i18n-ignore', '');
            fallback.textContent = currentChatName || 'No chat selected';
            fallback.selected = true;
            chatSelect.prepend(fallback);
        }

        // Neconyan: an empty listing for a character with a current chat is almost always
        // a save still in flight, so retry a few times instead of hammering the endpoint
        // thirty times. With no open chat there is nothing to wait for.
        if (chatContext.canBrowseChats && chats.length === 0) {
            const attempts = Number(nnState.bottomChatBarRefreshAttempts ?? 0);
            if (attempts < 3 && Boolean(currentChatName)) {
                nnState.bottomChatBarRefreshAttempts = attempts + 1;
                scheduleBottomChatBarRefresh(200 + Math.random() * 50);
            }
        } else {
            nnState.bottomChatBarRefreshAttempts = 0;
        }
    } catch {
        if (request !== state.chatListRequest) return;
        state.chatList = { ...state.chatList, loading: false, error: true };
        state.chatPicker?.update(state.chatList);
        const attempts = Number(nnState.bottomChatBarRefreshAttempts ?? 0);
        if (attempts < 30) {
            nnState.bottomChatBarRefreshAttempts = attempts + 1;
            scheduleBottomChatBarRefresh(250 + Math.random() * 50);
        }
    }
}

const PERSONA_APPENDICES_METADATA_KEY = 'persona_appendices';

function getPersonaAppendixScopeKeyFromContext(context) {
    return String(context?.groupId || context?.characters?.[context?.characterId]?.avatar || PERSONA_APPENDICES_DEFAULT_SCOPE_KEY);
}

function normalizePersonaAppendixSelectionsFromContext(context, avatarId) {
    const descriptor = context?.powerUserSettings?.persona_descriptions?.[avatarId];
    if (!descriptor || typeof descriptor !== 'object') {
        return {};
    }

    const source = descriptor[PERSONA_APPENDICES_SELECTIONS_KEY];
    const normalized = {};

    if (source && typeof source === 'object' && !Array.isArray(source)) {
        for (const [scopeKey, activeIds] of Object.entries(source)) {
            if (!Array.isArray(activeIds)) {
                continue;
            }

            const cleanScopeKey = String(scopeKey || PERSONA_APPENDICES_DEFAULT_SCOPE_KEY);
            normalized[cleanScopeKey] = activeIds
                .map(String)
                .filter((id, index, array) => id && array.indexOf(id) === index);
        }
    }

    descriptor[PERSONA_APPENDICES_SELECTIONS_KEY] = normalized;
    return normalized;
}

function getPersonaAppendicesFromContext(context, avatarId) {
    const descriptor = context?.powerUserSettings?.persona_descriptions?.[avatarId];
    const appendices = Array.isArray(descriptor?.appendices) ? descriptor.appendices : [];
    return appendices.map((appendix, index) => ({
        id: String(appendix?.id || `appendix-${index}`),
        name: String(appendix?.name || `Scenario Note ${index + 1}`),
        description: String(appendix?.description || ''),
    }));
}

function getActivePersonaAppendixIdsFromContext(context, avatarId) {
    const selections = normalizePersonaAppendixSelectionsFromContext(context, avatarId);
    const scopeKey = getPersonaAppendixScopeKeyFromContext(context);
    const metadata = context?.chatMetadata?.[PERSONA_APPENDICES_METADATA_KEY];
    const legacyActiveIds = Array.isArray(metadata?.[avatarId]) ? metadata[avatarId] : [];
    const activeIds = Object.prototype.hasOwnProperty.call(selections, scopeKey) ? selections[scopeKey] : legacyActiveIds;
    const availableIds = new Set(getPersonaAppendicesFromContext(context, avatarId).map(appendix => appendix.id));
    return activeIds.map(String).filter((id, index, array) => availableIds.has(id) && array.indexOf(id) === index);
}

function getActivePersonaAppendicesFromContext(context, avatarId) {
    const activeIds = new Set(getActivePersonaAppendixIdsFromContext(context, avatarId));
    return getPersonaAppendicesFromContext(context, avatarId).filter(appendix => activeIds.has(appendix.id));
}

function getPersonaDisplayNameWithAppendices(context, avatarId, name) {
    if (name === '[Unnamed Persona]') name = t`[Unnamed Persona]`;
    const appendices = getActivePersonaAppendicesFromContext(context, avatarId);
    if (!appendices.length) {
        return name;
    }

    return `${name} + ${appendices.map(appendix => appendix.name).join(' + ')}`;
}

function composePersonaDescriptionFromContext(context, avatarId, activeIds = null) {
    const descriptor = context?.powerUserSettings?.persona_descriptions?.[avatarId];
    const appendices = getPersonaAppendicesFromContext(context, avatarId);
    const activeIdSet = new Set(activeIds ?? getActivePersonaAppendixIdsFromContext(context, avatarId));
    const chunks = [];
    const baseDescription = String(descriptor?.description ?? '').trim();

    if (baseDescription) {
        chunks.push(baseDescription);
    }

    for (const appendix of appendices) {
        const description = String(appendix.description ?? '').trim();
        if (activeIdSet.has(appendix.id) && description) {
            chunks.push(`[${appendix.name}]\n${description}`);
        }
    }

    return chunks.join('\n\n');
}

function syncPersonaDescriptionFromContext(context, avatarId, activeIds = null) {
    if (!context?.powerUserSettings || !avatarId) {
        return;
    }

    const { currentAvatarId } = getCurrentPersonaSelection(context);
    if (currentAvatarId === avatarId) {
        context.powerUserSettings.persona_description = composePersonaDescriptionFromContext(context, avatarId, activeIds);
    }
}

function setActivePersonaAppendixIdsFromContext(context, avatarId, ids) {
    if (!context?.powerUserSettings?.persona_descriptions?.[avatarId] || !avatarId) {
        return;
    }

    const availableIds = new Set(getPersonaAppendicesFromContext(context, avatarId).map(appendix => appendix.id));
    const cleanIds = ids.map(String).filter((id, index, array) => availableIds.has(id) && array.indexOf(id) === index);
    const selections = normalizePersonaAppendixSelectionsFromContext(context, avatarId);
    selections[getPersonaAppendixScopeKeyFromContext(context)] = cleanIds;

    syncPersonaDescriptionFromContext(context, avatarId, cleanIds);
    saveSettingsDebounced();
    const eventTypes = context.eventTypes ?? context.event_types;
    if (context.eventSource && eventTypes?.PERSONA_UPDATED) {
        void context.eventSource.emit(eventTypes.PERSONA_UPDATED, avatarId);
    }
}

function recordPersonaAvatarRevision(avatarId) {
    const key = String(avatarId ?? '');
    const revisions = getBottomChatBarState().personaAvatarRevisions;
    if (!key || !revisions) {
        return;
    }
    revisions.set(key, Math.max(Date.now(), (revisions.get(key) ?? 0) + 1));
}

function updatePersonaBubble(bubble) {
    if (!(bubble instanceof HTMLElement)) {
        bubble = document.getElementById('sb-persona-bubble');
    }
    if (!bubble) {
        return;
    }

    const { context, currentAvatarId, currentName } = getCurrentPersonaSelection();
    const thumbnailUrl = currentAvatarId
        ? getThumbnailUrlForViewport('persona', currentAvatarId)
        : '';
    // A replaced persona picture keeps its file name, so the thumbnail URL
    // alone would repaint the cached copy. PERSONA_AVATAR_CHANGED records a
    // revision that stays on every later render too.
    const revision = currentAvatarId ? getBottomChatBarState().personaAvatarRevisions?.get(currentAvatarId) : 0;
    const avatarUrl = revision ? `${thumbnailUrl}&t=${revision}` : thumbnailUrl;

    if (avatarUrl) {
        bubble.style.backgroundImage = `url("${avatarUrl}")`;
    } else {
        bubble.style.backgroundImage = 'none';
    }
    bubble.setAttribute('title', t`Persona: ${getPersonaDisplayNameWithAppendices(context, currentAvatarId, currentName)}`);
}

function quoteSlashCommandArgument(value) {
    return `"${String(value ?? '').replace(/(["\\])/g, '\\$1')}"`;
}

function getCurrentPersonaSelection(context = getSillyTavernContext()) {
    const personas = context?.powerUserSettings?.personas ?? {};
    const selectedAvatarId = document.querySelector('#user_avatar_block .avatar-container.selected[data-avatar-id]')?.getAttribute('data-avatar-id')
        ?? '';
    const currentAvatarId = String(context?.userAvatar ?? '').trim()
        || String(selectedAvatarId).trim()
        || '';
    const currentName = personas[currentAvatarId] || context?.name1 || 'You';

    return {
        context,
        personas,
        currentAvatarId,
        currentName,
    };
}

function getBottomChatBarState() {
    return nnState.bottomChatBar;
}

function setBottomChatBarVisible(shouldShow, { persist = true } = {}) {
    const nextVisible = Boolean(shouldShow);
    const bottomChatBarState = getBottomChatBarState();
    bottomChatBarState.visible = nextVisible;
    if (!nextVisible) bottomChatBarState.chatPicker?.close();

    const container = document.getElementById('sb-bottom-chat-bar');
    if (container instanceof HTMLElement) {
        container.classList.toggle('displayNone', !nextVisible);
    }

    if (persist) {
        safeSetItem(NN_STORAGE_KEYS.bottomChatBarVisible, String(nextVisible));
    }

    for (const input of document.querySelectorAll('[data-sb-bottom-bar-visible-input]')) {
        if (input instanceof HTMLInputElement) {
            input.checked = nextVisible;
            input.closest('.sb-compact-mode-option')?.classList.toggle('is-selected', nextVisible);
        }
    }

    const optionIcon = document.querySelector('#option_toggle_bottom_bar i');
    const optionSpan = document.querySelector('#option_toggle_bottom_bar span');
    if (optionIcon instanceof HTMLElement) {
        optionIcon.className = `fa-lg fa-solid ${nextVisible ? 'fa-eye-slash' : 'fa-eye'}`;
    }
    if (optionSpan instanceof HTMLElement) {
        optionSpan.textContent = nextVisible ? 'Hide Bottom Bar' : 'Show Bottom Bar';
        optionSpan.setAttribute('data-i18n', nextVisible ? 'Hide Bottom Bar' : 'Show Bottom Bar');
    }
}

function toggleBottomChatBarVisibility() {
    setBottomChatBarVisible(!getBottomChatBarState().visible);
}

function scheduleBottomChatBarBindingRetry(delay = 240) {
    const bottomChatBarState = getBottomChatBarState();

    window.clearTimeout(bottomChatBarState.bindingRetryTimer);
    bottomChatBarState.bindingRetryTimer = window.setTimeout(() => {
        bindBottomChatBarEvents();
    }, delay);
}

let nnBottomChatBarLayoutWidth = null;

function bindBottomChatBarWindowEvents() {
    const bottomChatBarState = getBottomChatBarState();

    if (bottomChatBarState.windowBindingsAttached) {
        return;
    }

    const refreshPresentation = () => {
        syncBottomChatBarSecondaryState();
        syncBottomChatBarSearchState();
        window.requestAnimationFrame(() => updatePersonaBubble(bottomChatBarState.personaBubble));
    };
    const refreshWithContext = () => {
        refreshPresentation();
        scheduleBottomChatBarRefresh(0);
        bindBottomChatBarEvents();
    };
    // Resizing cannot change the chat list. Width changes only need the
    // viewport-dependent presentation (secondary row, search, persona sizing);
    // height-only frames skip it entirely. The list stays current through the
    // context events below and through foreground resume refreshes.
    const refreshLayout = () => {
        const layoutWidth = readMobileShellLayoutMetrics().width;
        if (nnBottomChatBarLayoutWidth === layoutWidth) {
            return;
        }

        nnBottomChatBarLayoutWidth = layoutWidth;
        refreshPresentation();
    };
    const requestForegroundRefresh = nnMobileShellLifecycle.foreground.createRefreshCoalescer({
        refresh: refreshWithContext,
        coalesceMs: NN_FOREGROUND_REFRESH_COALESCE_MS,
        isActive: () => !document.hidden,
    }).request;

    nnBottomChatBarLayoutWidth = readMobileShellLayoutMetrics().width;

    window.addEventListener('pageshow', requestForegroundRefresh, { passive: true });
    window.addEventListener('focus', requestForegroundRefresh, { passive: true });
    window.addEventListener('resize', refreshLayout, { passive: true });
    window.addEventListener('neconyan:litterbox-restored', () => {
        refreshPresentation();
        scheduleBottomChatBarRefresh(0);
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            requestForegroundRefresh();
        }
    });

    bottomChatBarState.windowBindingsAttached = true;
}

function bindBottomChatBarEvents() {
    const bottomChatBarState = getBottomChatBarState();
    const personaBubble = bottomChatBarState.personaBubble;
    const context = getSillyTavernContext();
    const eventSource = context?.eventSource;
    const eventTypes = context?.eventTypes ?? context?.event_types;

    const toggleOption = document.getElementById('option_toggle_bottom_bar');
    if (toggleOption instanceof HTMLElement && !toggleOption.dataset.sbBound) {
        toggleOption.addEventListener('click', (event) => {
            event.preventDefault();
            toggleBottomChatBarVisibility();
        });
        toggleOption.dataset.sbBound = 'true';
    }

    bindBottomChatBarWindowEvents();

    if (!eventSource || !eventTypes) {
        scheduleBottomChatBarRefresh(0);
        window.requestAnimationFrame(() => updatePersonaBubble(personaBubble));
        scheduleBottomChatBarBindingRetry();
        return;
    }

    window.clearTimeout(bottomChatBarState.bindingRetryTimer);

    if (bottomChatBarState.boundEventSource === eventSource) {
        scheduleBottomChatBarRefresh(0);
        window.requestAnimationFrame(() => updatePersonaBubble(personaBubble));
        return;
    }

    const refresh = () => scheduleBottomChatBarRefresh(0);
    const refreshPersona = () => {
        window.requestAnimationFrame(() => {
            updatePersonaBubble(bottomChatBarState.personaBubble);
            refreshOpenPersonaPicker();
        });
    };
    const events = [
        eventTypes.APP_READY,
        eventTypes.CHAT_CHANGED,
        eventTypes.CHAT_RENAMED,
        eventTypes.CHAT_LOADED,
        eventTypes.CHAT_CREATED,
        eventTypes.GROUP_CHAT_CREATED,
        eventTypes.CHAT_DELETED,
        eventTypes.GROUP_CHAT_DELETED,
        eventTypes.MESSAGE_RECEIVED,
        eventTypes.MESSAGE_UPDATED,
        eventTypes.MESSAGE_EDITED,
        eventTypes.MESSAGE_DELETED,
    ].filter(Boolean);
    const personaEvents = [
        eventTypes.PERSONA_CHANGED,
        eventTypes.PERSONA_UPDATED,
        eventTypes.APP_READY,
        eventTypes.CHAT_CHANGED,
        eventTypes.CHAT_LOADED,
        eventTypes.SETTINGS_UPDATED,
    ].filter(Boolean);

    for (const eventName of new Set(events)) {
        eventSource.on(eventName, refresh);
    }

    bindChatListingInvalidation(eventSource, eventTypes);

    for (const eventName of new Set(personaEvents)) {
        eventSource.on(eventName, refreshPersona);
    }

    if (eventTypes.PERSONA_AVATAR_CHANGED) {
        eventSource.on(eventTypes.PERSONA_AVATAR_CHANGED, (avatarId) => {
            recordPersonaAvatarRevision(avatarId);
            refreshPersona();
        });
    }

    const refreshReasoningEffort = () => window.requestAnimationFrame(() => updateReasoningEffortButton());
    const reasoningEvents = [
        eventTypes.APP_READY,
        eventTypes.SETTINGS_LOADED_AFTER,
        eventTypes.SETTINGS_UPDATED,
        eventTypes.MAIN_API_CHANGED,
        eventTypes.CHATCOMPLETION_SOURCE_CHANGED,
        eventTypes.OAI_PRESET_CHANGED_AFTER,
        eventTypes.CONNECTION_PROFILE_LOADED,
    ].filter(Boolean);
    for (const eventName of new Set(reasoningEvents)) {
        eventSource.on(eventName, refreshReasoningEffort);
    }

    bottomChatBarState.boundEventSource = eventSource;
    scheduleBottomChatBarRefresh(0);
    refreshPersona();
}

function getReasoningEffortSelect() {
    const select = document.getElementById('openai_reasoning_effort');
    return select instanceof HTMLSelectElement ? select : null;
}

function isReasoningEffortAvailable(select = getReasoningEffortSelect()) {
    const context = getSillyTavernContext();
    return Boolean(select) && !select.disabled && select.dataset.reasoningControlAvailable !== 'false' && isReasoningEffortSupported({
        mainApi: context?.mainApi,
        source: context?.chatCompletionSettings?.chat_completion_source,
        dataSource: select.closest('[data-source]')?.getAttribute('data-source'),
    });
}

function bindReasoningEffortSelect(select) {
    if (select.dataset.sbReasoningBound === 'true') {
        return;
    }

    select.addEventListener('input', () => updateReasoningEffortButton());
    select.addEventListener('change', () => updateReasoningEffortButton());
    select.addEventListener('neconyan-reasoning-availability-changed', () => {
        closeReasoningEffortPicker({ restoreFocus: true });
        updateReasoningEffortButton();
    });
    select.dataset.sbReasoningBound = 'true';
}

function updateReasoningEffortButton() {
    const button = getBottomChatBarState().reasoningButton;
    if (!(button instanceof HTMLElement)) {
        return;
    }

    const select = getReasoningEffortSelect();
    if (select) bindReasoningEffortSelect(select);
    const available = isReasoningEffortAvailable(select);
    button.hidden = !available;
    button.style.display = available ? '' : 'none';
    button.closest('#sb-bottom-chat-bar')?.classList.toggle('sb-has-reasoning-effort', available);
    if (!available) {
        closeReasoningEffortPicker();
        return;
    }

    const fullLabel = select.selectedOptions[0]?.textContent?.trim() || select.value;
    const unavailable = select.dataset.reasoningUnavailable === 'true';
    const title = select.dataset.reasoningTitle || `${t`Reasoning Effort`}: ${fullLabel}`;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.dataset.effort = select.value;
    button.innerHTML = `<i class="fa-solid ${unavailable ? 'fa-triangle-exclamation' : 'fa-brain'}" aria-hidden="true"></i><span></span>`;
    button.querySelector('span').textContent = getReasoningEffortShortLabel(select.value);
}

function setReasoningEffort(value) {
    const select = getReasoningEffortSelect();
    if (!select || select.value === value || !Array.from(select.options).some(option => option.value === value && !option.disabled && !option.hidden)) {
        return;
    }

    select.value = value;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    updateReasoningEffortButton();
}

function toggleReasoningEffortPicker() {
    if (document.getElementById('sb-reasoning-effort-picker')) {
        closeReasoningEffortPicker({ restoreFocus: true });
        return;
    }

    openReasoningEffortPicker();
}

function openReasoningEffortPicker() {
    getBottomChatBarState().chatPicker?.close();
    const select = getReasoningEffortSelect();
    const button = getBottomChatBarState().reasoningButton;
    if (!(button instanceof HTMLElement) || !isReasoningEffortAvailable(select)) {
        return;
    }

    closePersonaPicker();
    const picker = createElement('div', {
        id: 'sb-reasoning-effort-picker',
        className: 'sb-persona-options',
        attrs: { role: 'listbox', 'aria-label': t`Reasoning Effort` },
    });
    for (const option of Array.from(select.options)) {
        if (option.disabled || option.hidden) continue;
        const isActive = option.value === select.value;
        const item = createElement('button', {
            className: `sb-persona-option${isActive ? ' is-active' : ''}`,
            attrs: { type: 'button', role: 'option', 'aria-selected': String(isActive), 'aria-disabled': String(option.disabled) },
        });
        item.disabled = option.disabled;
        item.innerHTML = `<i class="fa-solid ${isActive ? 'fa-check' : 'fa-brain'} fa-fw" aria-hidden="true"></i><span class="sb-persona-option-name"></span>`;
        item.querySelector('span').textContent = option.textContent?.trim() || option.value;
        item.addEventListener('click', () => {
            if (option.disabled || option.hidden) return;
            setReasoningEffort(option.value);
            closeReasoningEffortPicker({ restoreFocus: true });
        });
        picker.appendChild(item);
    }
    picker.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeReasoningEffortPicker({ restoreFocus: true });
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const items = Array.from(picker.querySelectorAll('.sb-persona-option:not(:disabled)'));
            if (!items.length) return;
            const index = items.indexOf(document.activeElement);
            const step = event.key === 'ArrowDown' ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus({ preventScroll: true });
        }
    });

    document.body.appendChild(picker);
    button.setAttribute('aria-expanded', 'true');
    positionPersonaPicker(picker, button);
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!picker.isConnected || document.getElementById('sb-reasoning-effort-picker') !== picker
            || !button.isConnected || !isReasoningEffortAvailable(select)) return;
        (picker.querySelector('.is-active:not(:disabled)') ?? picker.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
    }));
}

function closeReasoningEffortPicker({ restoreFocus = false } = {}) {
    const picker = document.getElementById('sb-reasoning-effort-picker');
    if (!picker) {
        return;
    }

    picker.remove();
    const button = getBottomChatBarState().reasoningButton;
    button?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
        button?.focus({ preventScroll: true });
    }
}

function togglePersonaPicker() {
    if (document.getElementById('sb-persona-picker')) {
        closePersonaPicker({ restoreFocus: true });
        return;
    }

    openPersonaPicker();
}

function openPersonaPicker() {
    const bubble = document.getElementById('sb-persona-bubble');
    if (!bubble || !getSillyTavernContext()) return;
    getBottomChatBarState().chatPicker?.close();
    closeReasoningEffortPicker();

    const picker = createElement('div', {
        id: 'sb-persona-picker',
        attrs: {
            role: 'dialog',
            'aria-label': 'Switch persona',
        },
    });
    const optionsList = createElement('div', {
        className: 'sb-persona-options',
        attrs: {
            role: 'group',
            'aria-label': t`Choose persona`,
        },
    });
    picker.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closePersonaPicker({ restoreFocus: true });
        }
    });
    picker.appendChild(optionsList);
    document.body.appendChild(picker);
    refreshOpenPersonaPicker();
    const initialOption = optionsList.querySelector('.sb-persona-option.is-active') ?? optionsList.querySelector('.sb-persona-option');
    if (initialOption) {
        focusPersonaOption(optionsList, initialOption);
    } else {
        picker.querySelector('button, input')?.focus({ preventScroll: true });
    }
}

function refreshOpenPersonaPicker() {
    const picker = document.getElementById('sb-persona-picker');
    if (!picker) return;
    const bubble = document.getElementById('sb-persona-bubble');
    const { context, personas, currentAvatarId } = getCurrentPersonaSelection();
    if (!bubble || !context) return;

    const personaDescriptions = context.powerUserSettings?.persona_descriptions ?? {};
    // Keep the two scrollers mounted. A note toggle and its settings save both
    // publish updates, but neither should replay the reveal or move the controls.
    const optionsList = picker.querySelector('.sb-persona-options');
    const entries = Object.entries(personas)
        .filter(([id, name]) => id === currentAvatarId || (name && name !== '[Unnamed Persona]'))
        .map(([id, name]) => [id, name || id, personaDescriptions[id]?.title || '']);
    const optionsKey = JSON.stringify(entries);
    if (optionsList.dataset.entries !== optionsKey) {
        const scrollTop = optionsList.scrollTop;
        optionsList.replaceChildren();
        if (!entries.length) {
            optionsList.append(createElement('div', { className: 'sb-persona-option-empty', text: 'No personas defined' }));
        } else {
            for (const [id, name, title] of entries) addPersonaOption(optionsList, id, name, title);
        }
        optionsList.scrollTop = scrollTop;
        optionsList.dataset.entries = optionsKey;
    }

    for (const option of optionsList.querySelectorAll('.sb-persona-option')) {
        const avatarId = option.dataset.avatarId;
        const isActive = avatarId === currentAvatarId;
        option.classList.toggle('is-active', isActive);
        if (option.getAttribute('aria-pressed') !== String(isActive)) {
            option.setAttribute('aria-pressed', String(isActive));
        }
        const activeAppendices = getActivePersonaAppendicesFromContext(context, avatarId);
        const chipsKey = JSON.stringify(activeAppendices.map(appendix => appendix.name));
        if (option.dataset.chips !== chipsKey) {
            option.dataset.chips = chipsKey;
            option.querySelector('.sb-persona-option-appendices')?.remove();
            if (activeAppendices.length) {
                const chips = createElement('span', { className: 'sb-persona-option-appendices' });
                for (const appendix of activeAppendices) {
                    chips.appendChild(createElement('span', { className: 'sb-persona-appendix-chip', text: `+ ${appendix.name}`, attrs: { 'data-i18n-ignore': '' } }));
                }
                option.querySelector('.sb-persona-option-info').append(chips);
            }
        }
    }

    renderPersonaPickerAppendixControls(picker, context, currentAvatarId);
    renderPersonaPickerAuthorsNoteControls(picker, context, currentAvatarId);
    renderPersonaPickerBarButtonsControls(picker);
    positionPersonaPicker(picker, bubble);
}

function renderPersonaPickerAppendixControls(picker, context, avatarId) {
    const existing = picker.querySelector('.sb-persona-picker-appendices:not(.sb-persona-picker-authors-note, .sb-persona-picker-bar-buttons)');
    if (!avatarId) {
        existing?.remove();
        return;
    }

    const appendices = getPersonaAppendicesFromContext(context, avatarId);
    const personas = context?.powerUserSettings?.personas ?? {};
    const personaName = personas[avatarId] || avatarId;
    const activeIds = new Set(getActivePersonaAppendixIdsFromContext(context, avatarId));
    const notesKey = JSON.stringify([avatarId, personaName, appendices.map(({ id, name }) => [id, name])]);
    const countText = `${activeIds.size}/${appendices.length} on`;
    if (existing?.dataset.notes === notesKey) {
        const count = existing.querySelector('.sb-persona-picker-appendices-count');
        if (count.dataset.activeCount !== String(activeIds.size)) {
            count.dataset.activeCount = String(activeIds.size);
            count.textContent = countText;
        }
        for (const checkbox of existing.querySelectorAll('input')) {
            checkbox.checked = activeIds.has(checkbox.value);
        }
        return;
    }

    const section = createElement('section', {
        className: 'sb-persona-picker-appendices',
        attrs: { 'aria-label': t`Scenario Notes for ${personaName}` },
    });
    section.dataset.notes = notesKey;
    const header = createElement('div', { className: 'sb-persona-picker-appendices-header' });
    const title = createElement('strong', { text: 'Scenario Notes' });
    const count = createElement('span', { className: 'sb-persona-picker-appendices-count', text: countText });
    count.dataset.activeCount = String(activeIds.size);
    count.hidden = !appendices.length;
    const manageButton = createElement('button', {
        className: 'sb-persona-picker-manage menu_button menu_button_icon',
        attrs: { type: 'button', title: 'Manage Scenario Notes' },
    });
    manageButton.innerHTML = '<i class="fa-solid fa-pen-to-square fa-fw" aria-hidden="true"></i><span>Manage</span>';
    manageButton.addEventListener('click', openPersonaAppendicesManager);
    header.append(title, count, manageButton);
    section.appendChild(header);

    if (!appendices.length) {
        const empty = createElement('p', { className: 'sb-persona-picker-appendices-empty', text: 'No Scenario Notes on this persona yet.' });
        section.appendChild(empty);
    } else {
        section.appendChild(createPersonaPickerAppendixToggles(appendices, avatarId, activeIds));
    }
    if (existing) existing.replaceWith(section);
    else picker.querySelector('.sb-persona-options').after(section);
}

function createPersonaPickerAppendixToggles(appendices, avatarId, activeIds) {
    const controls = createElement('div', {
        className: 'sb-persona-picker-appendix-toggles',
        attrs: { role: 'group', 'aria-label': 'Use with Scenario Notes' },
    });
    for (const appendix of appendices) {
        const label = createElement('label', { className: 'sb-persona-picker-appendix-toggle', attrs: { title: appendix.name, 'data-i18n-ignore': '' } });
        const checkbox = createElement('input', {
            attrs: {
                type: 'checkbox',
                value: appendix.id,
            },
        });
        checkbox.checked = activeIds.has(appendix.id);
        checkbox.addEventListener('change', () => {
            const context = getSillyTavernContext();
            const nextIds = getActivePersonaAppendixIdsFromContext(context, avatarId).filter(id => id !== appendix.id);
            if (checkbox.checked) {
                nextIds.push(appendix.id);
            }
            setActivePersonaAppendixIdsFromContext(context, avatarId, nextIds);
            updatePersonaBubble();
            refreshOpenPersonaPicker();
        });

        const labelText = createElement('span', { text: appendix.name });
        label.append(checkbox, labelText);
        controls.appendChild(label);
    }

    return controls;
}

function renderPersonaPickerAuthorsNoteControls(picker, context, avatarId) {
    const existing = picker.querySelector('.sb-persona-picker-authors-note');
    if (!avatarId) {
        existing?.remove();
        return;
    }

    const personas = context?.powerUserSettings?.personas ?? {};
    const personaName = personas[avatarId] || avatarId;
    const personaNotes = context?.extensionSettings?.note?.persona;
    const entry = personaNotes && typeof personaNotes === 'object' ? personaNotes[avatarId] : null;
    const enabled = Boolean(entry?.useNote);
    const hasPrompt = Boolean(String(entry?.prompt ?? '').trim());
    const statusText = enabled && hasPrompt ? 'On' : hasPrompt ? 'Off (saved)' : 'Off';
    const label = formatLocaleSlots(translate('Author\'s Note for ${0}', 'scoped.persona.authors_note_for'), personaName);
    if (existing) {
        if (existing.getAttribute('aria-label') !== label) existing.setAttribute('aria-label', label);
        const status = existing.querySelector('.sb-persona-picker-appendices-count');
        if (status.dataset.status !== statusText) {
            status.dataset.status = statusText;
            status.textContent = statusText;
        }
        return;
    }
    const section = createElement('section', {
        className: 'sb-persona-picker-appendices sb-persona-picker-authors-note',
        attrs: { 'aria-label': label },
    });
    const header = createElement('div', { className: 'sb-persona-picker-appendices-header' });
    const title = createElement('strong', { text: 'Author\'s Note' });
    const status = createElement('span', {
        className: 'sb-persona-picker-appendices-count',
        text: statusText,
    });
    status.dataset.status = statusText;
    const editButton = createElement('button', {
        className: 'sb-persona-picker-manage menu_button menu_button_icon',
        attrs: {
            id: 'sb-persona-picker-authors-note-button',
            type: 'button',
            title: 'Open Persona Author\'s Note',
        },
    });
    editButton.innerHTML = '<i class="fa-solid fa-feather-pointed fa-fw" aria-hidden="true"></i><span>Edit</span>';
    editButton.addEventListener('click', () => {
        closePersonaPicker();
        document.getElementById('persona_author_note_open_button')?.click();
    });
    header.append(title, status, editButton);
    section.appendChild(header);
    picker.insertBefore(section, picker.querySelector('.sb-persona-picker-bar-buttons'));
}

function renderPersonaPickerBarButtonsControls(picker) {
    const existing = picker.querySelector('.sb-persona-picker-bar-buttons');
    if (!isMobileViewport()) {
        existing?.remove();
        return;
    }
    if (existing) {
        return;
    }

    const section = createElement('section', {
        className: 'sb-persona-picker-appendices sb-persona-picker-bar-buttons',
        attrs: { 'aria-label': 'Bottom Bar Buttons' },
    });
    const header = createElement('div', { className: 'sb-persona-picker-appendices-header' });
    const chooseButton = createElement('button', {
        className: 'sb-persona-picker-manage menu_button menu_button_icon',
        attrs: { type: 'button', title: 'Choose bar buttons' },
    });
    chooseButton.innerHTML = '<i class="fa-solid fa-gear fa-fw" aria-hidden="true"></i><span>Choose</span>';
    chooseButton.addEventListener('click', openBottomChatBarButtonSettings);
    header.append(createElement('strong', { text: 'Bottom Bar Buttons' }), chooseButton);
    section.appendChild(header);
    picker.appendChild(section);
}

function openPersonaAppendicesManager() {
    closePersonaPicker();
    openCharacterPanelTab('persona');

    window.setTimeout(() => {
        document.getElementById('persona_workspace_tab_edit')?.click();
        document.getElementById('persona_editor_tab_prompt')?.click();
        const appendicesHeading = document.getElementById('persona_appendices_heading');
        const addButton = document.getElementById('persona_appendix_add');
        const appendicesBlock = appendicesHeading?.closest('details');
        if (appendicesBlock instanceof HTMLDetailsElement) {
            appendicesBlock.open = true;
        }
        scrollElementIntoManagedView(appendicesHeading ?? addButton, { block: 'center', behavior: getReducedMotionScrollBehavior() });
        addButton?.focus({ preventScroll: true });
    }, 160);
}

function positionPersonaPicker(picker, bubble) {
    const bubbleRect = bubble.getBoundingClientRect();
    // The Persona bubble scales about its centre on hover. Anchor to its layout
    // edges so leaving the bubble to click a note doesn't move the picker.
    const bubbleLeft = bubbleRect.left + (bubbleRect.width - bubble.offsetWidth) / 2;
    const bubbleTop = bubbleRect.top + (bubbleRect.height - bubble.offsetHeight) / 2;
    // Measure without hiding or moving the picker. The reveal only translates it.
    const { width, height } = picker.getBoundingClientRect();
    const viewportPadding = 8;
    const left = Math.max(viewportPadding, Math.min(bubbleLeft, window.innerWidth - width - viewportPadding));
    const top = Math.max(viewportPadding, bubbleTop - height - viewportPadding);
    picker.style.left = `${left}px`;
    picker.style.top = `${top}px`;
}

function closePersonaPicker({ restoreFocus = false } = {}) {
    const picker = document.getElementById('sb-persona-picker');
    if (picker) {
        picker.remove();
    }

    if (restoreFocus) {
        document.getElementById('sb-persona-bubble')?.focus({ preventScroll: true });
    }
}

function focusPersonaOption(list, option) {
    option.focus({ preventScroll: true });
    const listRect = list.getBoundingClientRect();
    const optionRect = option.getBoundingClientRect();
    if (optionRect.top < listRect.top) {
        list.scrollTop += optionRect.top - listRect.top;
    } else if (optionRect.bottom > listRect.bottom) {
        list.scrollTop += optionRect.bottom - listRect.bottom;
    }
}

async function selectPersonaOption(avatarId, context) {
    closePersonaPicker();
    const execSlash = context?.executeSlashCommandsWithOptions;
    let switched = false;
    if (typeof execSlash === 'function') {
        try {
            await execSlash(`/persona-set ${quoteSlashCommandArgument(avatarId)}`);
            switched = true;
        } catch (error) {
            console.warn('[Neconyan] Persona switch via slash command failed, falling back to DOM selection.', error);
        }
    }

    if (!switched) {
        // Fallback: try clicking the DOM avatar
        const avatarBlock = document.getElementById('user_avatar_block');
        const domAvatar = avatarBlock?.querySelector(`.avatar-container[title="${CSS.escape(avatarId)}"]`);
        if (domAvatar instanceof HTMLElement) {
            domAvatar.click();
        } else {
            openCharacterPanelTab('persona');
        }
    }

    updatePersonaBubble();
    document.getElementById('sb-persona-bubble')?.focus({ preventScroll: true });
}

function addPersonaOption(optionsList, avatarId, name, title) {
    const row = createElement('div', { className: 'sb-persona-picker-row' });
    const option = createElement('button', {
        className: 'sb-persona-option',
        attrs: {
            type: 'button',
            'data-avatar-id': avatarId,
        },
    });

    const img = createElement('img', {
        className: 'sb-persona-option-avatar',
        attrs: {
            src: `/User Avatars/${avatarId}`,
            alt: '',
            loading: 'lazy',
        },
    });
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; });

    const label = createElement('span', { className: 'sb-persona-option-name' });
    label.textContent = name;
    const info = createElement('div', { className: 'sb-persona-option-info' });
    info.appendChild(label);

    if (title) {
        const desc = createElement('span', { className: 'sb-persona-option-description', attrs: { 'data-i18n-ignore': '' } });
        desc.textContent = title;
        info.appendChild(desc);
    }

    option.append(img, info);

    option.addEventListener('click', () => { void selectPersonaOption(avatarId, getSillyTavernContext()); });
    option.addEventListener('keydown', event => {
        const { key } = event;
        if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
        event.preventDefault();
        const options = Array.from(optionsList.querySelectorAll('.sb-persona-option'));
        const index = options.indexOf(option);
        const offset = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1;
        const next = key === 'Home' ? 0 : key === 'End' ? options.length - 1 : (index + offset + options.length) % options.length;
        if (options[next]) {
            focusPersonaOption(optionsList, options[next]);
        }
    });

    const editLabel = t`Edit ${name}`;
    const editButton = createElement('button', {
        className: 'sb-persona-picker-edit',
        attrs: { type: 'button', title: editLabel, 'aria-label': editLabel },
    });
    editButton.appendChild(createElement('i', { className: 'fa-solid fa-pencil', attrs: { 'aria-hidden': 'true' } }));
    editButton.addEventListener('click', () => {
        closePersonaPicker();
        openCharacterPanelTab('persona', { editAvatarId: avatarId });
    });
    row.append(option, editButton);
    optionsList.appendChild(row);
}

function initAll() {
    if (nnState.initialized) {
        return;
    }

    const leftShellRoot = document.getElementById(getShellConfig('left').rootPanelId);
    const rightShellRoot = document.getElementById(getShellConfig('right').rootPanelId);
    const topBarRoot = document.getElementById('top-bar');
    const bottomChatBarRoot = document.getElementById('sb-bottom-chat-bar');

    if (!(leftShellRoot instanceof HTMLElement)
        || !(rightShellRoot instanceof HTMLElement)
        || !(topBarRoot instanceof HTMLElement)
        || !(bottomChatBarRoot instanceof HTMLElement)) {
        if (!nnState.initObserver && document.body instanceof HTMLElement) {
            nnState.initObserver = new MutationObserver(() => {
                if (!nnState.initialized) {
                    initAll();
                }
            });
            nnState.initObserver.observe(document.body, { childList: true, subtree: true });
        }

        if (!nnState.initRetryTimer && nnState.initRetryCount < NN_INIT_MAX_RETRIES) {
            nnState.initRetryTimer = window.setTimeout(() => {
                nnState.initRetryTimer = 0;
                nnState.initRetryCount += 1;
                initAll();
            }, NN_INIT_RETRY_DELAY_MS);
        }
        return;
    }

    window.clearTimeout(nnState.initRetryTimer);
    nnState.initRetryTimer = 0;
    nnState.initRetryCount = 0;
    nnState.initObserver?.disconnect();
    nnState.initObserver = null;
    nnState.initialized = true;
    document.addEventListener('neconyan:scratchpad-visibility', syncMobileModalState);

    restorePersistedTopbarState();
    seedTopbarScaleDefaults();
    hideHostToggles();
    forceDrawerState(leftShellRoot, false, getShellConfig('left').hostIconSelector);
    forceDrawerState(rightShellRoot, false, getShellConfig('right').hostIconSelector);
    buildShell('left');
    buildShell('right');
    initMobileSwipeRails({ leftLabel: t`Scroll left to see more options`, rightLabel: t`Scroll right to see more options` });
    buildMobileNav();
    bindNeconyanModeStateEvents();
    buildMobileChatTools();
    injectCharacterDrawerControls();
    bindCharacterEditorExitButton();
    bindCharacterDrawerStateObserver();
    setShellTheme(nnState.theme, { persist: false });
    if (settingsReady) reconcileShellThemeSettings();
    setFrontendIconPreference(nnState.frontendIcon, { persist: false });
    registerPanelLookProperties();
    initPanelLookStore();
    applyPanelLook();
    if (panelLookNoticePending) {
        panelLookNoticePending = false;
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('sb:panel-look-notice')), 0);
    }
    setPaperTextureEnabled(nnState.paperTextureEnabled, { persist: false });
    setPaperTextureOpacity(nnState.paperTextureOpacity, { persist: false });
    setCompactMode(nnState.compactMode, { persist: false });
    setTourButtonsHidden(nnState.tourButtonsHidden, { persist: false });
    setDesktopShellSnapToChatWidth(nnState.shellSizing.snapToChatWidth, { persist: false });
    setCharacterDrawerRightLock(nnState.characterDrawer.rightLocked, { persist: false });
    setTopbarScale('desktop', nnState.topbarScale.desktop, { persist: false });
    setTopbarScale('mobile', nnState.topbarScale.mobile, { persist: false });
    setBottomBarScale(nnState.bottomBarScale, { persist: false });
    setDesktopButtonScale(nnState.desktopButtonScale, { persist: false });
    setMobileButtonScale(nnState.mobileButtonScale, { persist: false });
    applyDesktopNavPreferences();
    applyMobileNavPreferences();
    bindComposerControlPlacement();
    initChatAvatarVariables();
    syncDesktopShellSizing();
    buildTopBar();
    // Must follow buildTopBar(): it rearranges the buttons that call creates.
    applyTopbarIconsOnlyPreference();
    bindLandingPageObserver();
    buildBottomChatBar();
    initChatWidgets({ getMode: getActualNeconyanMode });
    createBubblesBottomBoundary({ chat: getChatScrollElement(), toolbar: bottomChatBarRoot, getMode: getActualNeconyanMode });
    // Neconyan: user input ends the ⬇ scroll-to-bottom ladder so a mid-ladder flick is not snapped back.
    getChatScrollElement()?.addEventListener('wheel', cancelPendingBottomChatScroll, { passive: true });
    getChatScrollElement()?.addEventListener('touchstart', cancelPendingBottomChatScroll, { passive: true });
    // Refresh again after the current JS task — APP_READY may have already
    // fired before this listener was registered, so the initial call in
    // buildBottomChatBar() may have found no active chat yet.
    scheduleBottomChatBarRefresh(0);
    bindTopbarDragEvents();
    bindChatbarEvents();
    bindClearCookiesAndCacheButton();
    bindClearJobHistoryButton();
    bindMessageActionExtensionEvents();
    syncMessageActionExtensionVisibility();
    scheduleChatbarRefresh(0);
    interceptDrawerOpeners();
    bindWorldInfoRoute();
    bindCharacterEditorSubTabs();
    applyDefaultDrawerStates();
    bindInlineDrawerAutoCloseToggle();
    syncMobileViewportState();
    scheduleIdlePanelStylesheetWarmup();

    window.addEventListener('resize', handleMobileShellViewportResize, { passive: true });
    window.addEventListener('orientationchange', queueMobileViewportStateSync);
    window.visualViewport?.addEventListener('resize', handleMobileShellViewportResize, { passive: true });
    // Neconyan: iOS can move visualViewport.offsetTop without resizing while the keyboard is open.
    window.visualViewport?.addEventListener('scroll', handleMobileShellViewportResize, { passive: true });
    // Sizing only follows the layout width; pinch zoom resizes the visual viewport alone.
    window.visualViewport?.addEventListener('resize', syncDesktopShellSizingAfterWidthChange, { passive: true });

    // Neconyan: keep focused inputs in mobile settings drawers above the
    // virtual keyboard. The fixed/clipped body blocks native scrolling, so the
    // real panel scroller is nudged manually after viewport changes.
    document.addEventListener('focusin', scheduleMobileFocusedInputScroll);
    document.addEventListener('focusout', scheduleMobileFocusedInputScroll);
    window.visualViewport?.addEventListener('resize', scheduleMobileFocusedInputScroll, { passive: true });
    window.visualViewport?.addEventListener('scroll', scheduleMobileFocusedInputScroll, { passive: true });

    // Neconyan: popup dialogs sit outside the shell scrollers; shift them
    // above the virtual keyboard instead so the browser never pans the visual
    // viewport away from the top bar (see syncMobilePopupKeyboardShift).
    document.addEventListener('focusin', scheduleMobilePopupKeyboardSync);
    document.addEventListener('focusout', scheduleMobilePopupKeyboardSync);
    window.visualViewport?.addEventListener('resize', scheduleMobilePopupKeyboardSync, { passive: true });
    window.visualViewport?.addEventListener('scroll', scheduleMobilePopupKeyboardSync, { passive: true });

    // Neconyan: keep iOS drawer scroller padding in sync with keyboard focus;
    // this provides scroll range for bottom inputs without fixing the document.
    if (isIOSWebKitPlatform()) {
        document.addEventListener('focusin', syncIOSKeyboardBottomInset);
        document.addEventListener('focusout', syncIOSKeyboardBottomInset);
        document.addEventListener('focusin', handleMobileShellViewportResize);
        document.addEventListener('focusout', handleMobileShellViewportResize);
    }

    if (isLegacyIOSWebKitPlatform()) {
        document.addEventListener('focusin', handleComposerKeyboardFocusIn);
        document.addEventListener('focusout', handleMobileKeyboardFocusOut);
    }

    // Neconyan: re-sync shell width when the chat width slider changes so settings
    // panels narrow alongside the chat container (matches standard ST behaviour).
    $(document).on('input change mouseup touchend', '#chat_width_slider', () => {
        syncDesktopShellSizing();
    });

    installPresetPickers();

    // Group Advanced Formatting sections into collapsible drawers
    groupAdvancedFormattingIntoDrawers();

    const neconyanShell = /** @type {any} */ (globalThis.NeconyanShell || {});
    globalThis.NeconyanShell = Object.assign(neconyanShell, {
        refreshRailQuickActions: refreshNeconyanRailQuickActions,
        openCreator: options => openCharacterPanelTab('creator', options),
        editQuickActions: editNeconyanRailQuickActions,
        revealSettingsElement(element) {
            if (element instanceof HTMLElement) {
                revealSearchMatch('right', { tabId: 'settings', element });
            }
        },
        openExtensionSettings,
        openIncludedTool: openNeconyanIncludedToolPage,
        openGallery: openNeconyanGallery,
        openTab(shellKey, tabId) {
            if (shellKey === 'characters') {
                openCharacterPanelTab(tabId);
                return;
            }

            if (NN_SHELLS[shellKey]) {
                openShell(shellKey, tabId);
            }
        },
        openCharacters() {
            toggleCharacterPanel();
        },
        closeCharacters() {
            closeCharacterPanel();
        },
        restorePinnedCharacterPanel,
        closeAgents() {
            if (isShellTabOpen('left', 'agents')) closeShell('left');
        },
        closeMewmory() {
            if (isShellTabOpen('left', 'mewmory')) closeShell('left');
        },
        closeWorkspace,
        isMobileViewport,
        refreshTopBarLabel: updateTopBarBrand,
        highlightCharacterEditorTab() {
            const editorTab = document.querySelector('[data-sb-character-tab="editor"]');
            if (editorTab instanceof HTMLElement) {
                flashHighlight($(editorTab), 1000);
            }
        },
        openGlobalSearch({ focusInput = true } = {}) {
            closeAllDropdowns({ except: 'search' });
            setUniversalSearchOpenState(true, { focusInput });
        },
        showHome() {
            return returnToLandingPage();
        },
        focusTab(route) {
            const normalizedRoute = route === 'left:world-info' ? 'characters:world-info' : String(route || '');
            const [shellKey, tabId] = normalizedRoute.split(':');
            const selector = shellKey === 'characters'
                ? `[data-sb-character-tab="${CSS.escape(tabId || '')}"]`
                : `[data-sb-tab="${CSS.escape(tabId || '')}"]`;
            window.setTimeout(() => {
                const target = document.querySelector(selector);
                if (target instanceof HTMLElement) {
                    target.focus({ preventScroll: true });
                    flashHighlight($(target), 1400);
                }
            }, 80);
        },
        applyTheme(themeId) {
            setShellTheme(themeId);
        },
        setFrontendIcon(iconId) {
            setFrontendIconPreference(iconId);
        },
        setPanelLook(surface, values) {
            setPanelLook(surface ?? null, values);
        },
        resetPanelLook(surface, property) {
            resetPanelLook(surface ?? null, property ?? null);
        },
        getPanelLook() {
            return getPanelLook();
        },
        setTextOutline(values) {
            setTextOutline(values);
        },
        getPanelLookNotice() {
            return getPanelLookNotice();
        },
        answerPanelLookNotice(answer) {
            answerPanelLookNotice(answer);
        },
        openPanelLookSettings() {
            openPanelLookSettings();
        },
        setTopbarScale(mode, value) {
            setTopbarScale(mode, value);
        },
        setMobileButtonScale(value) {
            setMobileButtonScale(value);
        },
        setDesktopButtonScale(value) {
            setDesktopButtonScale(value);
        },
        setCompactMode(value) {
            setCompactMode(value);
        },
        activateMode(mode) {
            return activateNeconyanMode(mode);
        },
        getActiveMode() {
            return getActualNeconyanMode();
        },
        setDesktopShellSnapToChatWidth(value) {
            setDesktopShellSnapToChatWidth(value);
        },
        setMessageStyle,
        openChatTools() {
            if (isMobileViewport()) {
                openMobileChatTools();
                return;
            }

            setChatSidebarOpenState(true);
        },
        toggleChatSidebar() {
            toggleChatSidebar();
        },
        toggleMobileChatTools,
        toggleChatbarVisibility() {
            toggleChatbarVisibility();
        },
        resetTopbarPosition() {
            setTopbarOffset({ x: 0, y: 0 });
        },
        getTheme() {
            return nnState.theme;
        },
        getFrontendIcon() {
            return nnState.frontendIcon;
        },
        getTopbarScale(mode) {
            return mode === 'mobile'
                ? nnState.topbarScale.mobile
                : nnState.topbarScale.desktop;
        },
        getMobileButtonScale() {
            return nnState.mobileButtonScale;
        },
        getDesktopButtonScale() {
            return nnState.desktopButtonScale;
        },
        getCompactMode() {
            return nnState.compactMode;
        },
        getAdvancedMode() {
            // The Advanced/Simple toggle is retired: every control is always available.
            return true;
        },
    });
}

export async function consumeNeconyanRoute() {
    if (!nnState.initialized) {
        return;
    }

    const params = new URLSearchParams(window.location.search);
    const view = params.get('neconyanView');
    if (!view) {
        return;
    }

    if (view === 'conversation') {
        const avatar = params.get('neconyanAvatar') || '';
        const groupId = params.get('groupId')?.trim() || null;
        const characterId = characters.findIndex(character => character?.avatar === avatar);
        if (!groupId && characterId === -1) {
            globalThis.NeconyanShell?.openCharacters?.();
            return;
        }

        const { selectConversationThread } = await import('./neconyan-conversation/chrome.js');
        const opened = await selectConversationThread(avatar, {
            branchId: params.get('branchId') || '',
            groupId,
            personaId: params.get('personaId') || undefined,
            showToast: false,
        });
        if (!opened) {
            toastr.warning('This conversation could not be opened. Choose it from Characters or Home.');
            return;
        }
        const { hideWelcomeHome } = await import('./welcome-screen.js');
        hideWelcomeHome();
    } else if (view === 'characters') {
        openCharacterPanelTab('characters');
    } else if (view === 'world-info') {
        openCharacterPanelTab('world-info');
    } else if (view === 'extensions') {
        openShell('right', 'extensions');
    } else if (view === 'connections') {
        openShell('left', 'api');
    } else if (view === 'settings') {
        openShell('right', 'settings');
    } else if (view === 'boxes-and-kitties' || view === 'kamige-maker') {
        const target = { campaign: params.get('campaign') || '', chronicle: params.get('chronicle') || '', setup: params.get('bkSetup') || '' };
        params.delete('campaign');
        params.delete('chronicle');
        params.delete('bkSetup');
        // Opening waits for the shell to finish starting; the import never delays startup.
        window.addEventListener('neconyan:ready', () => {
            void activateNeconyanMode(view, { route: target });
        }, { once: true });
    } else {
        return;
    }

    for (const key of ['neconyanView', 'neconyanAvatar', 'branchId', 'groupId', 'personaId']) {
        params.delete(key);
    }
    const nextQuery = params.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`);
}

// Settings may arrive before or after the shell DOM is initialised.
eventSource.on(event_types.SETTINGS_LOADED, reconcileShellThemeSettings);

// Init shell UI as soon as DOM is ready.
// Also re-trigger on APP_READY as a safety net for slow-loading environments.
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll);
} else {
    window.setTimeout(initAll, 120);
}

// Safety net: ensure init runs after the full app is ready (covers slow VPS /
// slow networks where DOMContentLoaded fires but scripts haven't set up UI).
const ctx = getSillyTavernContext();
if (ctx?.eventSource && ctx?.event_types) {
    bindMessageActionExtensionEvents();
    ctx.eventSource.on(ctx.event_types.APP_READY, () => {
        if (!nnState.initialized) {
            initAll();
        } else {
            bindMessageActionExtensionEvents();
            syncMessageActionExtensionVisibility();
        }
    });
}

/**
 * The shell is built before the translations load. The page localiser repairs whole captions afterwards, but not scoped
 * keys, joined lines or aria-valuetext, so those are drawn again here. Nothing is saved.
 */
function refreshLabelsBuiltBeforeLocale() {
    if (!nnState.initialized) return;
    for (const mode of ['desktop', 'mobile']) {
        const getButtons = () => [...document.querySelectorAll(`#sb-${mode}-quick-action-list button`)];
        const focused = getButtons().indexOf(document.activeElement);
        renderMobileQuickActionSettingsList(mode);
        if (focused >= 0) getButtons()[focused]?.focus({ preventScroll: true });
    }
    for (const shellKey of ['left', 'right']) {
        getResizableShellRoot(shellKey)?.querySelector('.sb-shell-nav')?.setAttribute('aria-label', getShellSectionsLabel(getShellConfig(shellKey)));
    }
    for (const shellKey of ['left', 'right', 'characters']) syncShellResizeHandleValue(shellKey, null);
}

// Run links after every APP_READY listener, including async Home and extension setup.
window.addEventListener('neconyan:ready', () => {
    announceReloadAfterUpdate();
    startNeconyanUpdateToast();
    refreshLabelsBuiltBeforeLocale();
});

/** Close presentations through their existing lifecycle; never load a default chat. */
export async function prepareSavedChatMode(mode, navigationGuard = () => true) {
    if (isNeconyanModeBusy() || !navigationGuard()) return false;
    if (mode === 'story') {
        const definition = getNeconyanModeDefinition('story');
        if (!findExtension(definition?.extension)?.enabled || typeof getNeconyanModeLifecycle('story')?.setEnabled !== 'function') return false;
    }
    const context = getNeconyanModeContext();
    return await closeActiveNeconyanMode(mode === 'story' ? 'roleplay' : mode, context, { presentationOnly: true, navigationGuard }) && navigationGuard();
}

export async function presentSavedStory(navigationGuard = () => true) {
    if (!navigationGuard()) return false;
    const lifecycle = getNeconyanModeLifecycle('story');
    return typeof lifecycle?.setEnabled === 'function' && await lifecycle.setEnabled(true, { presentationOnly: true, navigationGuard }) !== false && navigationGuard();
}

export async function presentSavedRoleplay(navigationGuard = () => true) {
    if (!navigationGuard()) return false;
    if (getActualNeconyanMode() !== 'story') return true;
    const lifecycle = getNeconyanModeLifecycle('story');
    return typeof lifecycle?.setEnabled === 'function' && await lifecycle.setEnabled(false, { presentationOnly: true, navigationGuard }) !== false && navigationGuard();
}
