import { chat, chat_metadata } from '../../../../script.js';
import { hideChatMessageRange } from '../../../chats.js';
import { localizeMessage, t, translate } from '../../../i18n.js';
import { formatLocaleSlots } from '../../../localization-format.js';
import { shownError } from '../../../shown-error.js';
import { captureVisibleMessageAnchor, measureVisibleMessageAnchorShift, restoreVisibleMessageAnchor } from '../../../chat-render-lifecycle/anchor.js';
import { eventSource, event_types } from '../../../events.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../popup.js';
import { setUiVisibility } from '../../../ui-motion.js';
import { accountStorage } from '../../../util/AccountStorage.js';
import { escapeHtml } from '../../../utils.js';
import { foldSearchText } from '../../../util/fuzzy-search.js';
import { dockStorage, isDockLayoutArranged, registerDockWindow, sideWindowGivesWay } from '../../../window-docks.js';
import { captureMessageTargetState, isMessageTargetCurrent } from '../agent-runner.js';
import { getAgentResultModelName } from '../model-label.js';
import { patchCompanionView, runCompanionViewAction } from './view-state.js';
import { initCompanionWindows, openCompanionWindow, refreshCompanionWindows } from './companion-windows.js';
import {
    areAgentsGloballyEnabled,
    getAgentById,
    getAgents,
    getCompanionConfig,
    getHiddenAgentIds,
    isAgentEnabledForCurrentScope,
    isAgentHidden,
    isCompanionAgent,
    reorderAgentsIntoOrderSlots,
    saveAgent,
    setHiddenAgentIds,
} from '../agent-store.js';
import {
    COMPANION_RESULTS_UPDATED_EVENT,
    captureCompanionResultTarget,
    getAutomaticCompanionAgents,
    getCompanionCoveredMessageIndices,
    getCompanionResults,
    getDisplayedCompanionResults,
    getLatestAssistantCompanionMessageIndex,
    getLatestCompanionResultsMessageIndex,
    getLatestValidCompanionMessageIndex,
    getRetryableCompanionAgents,
    isCompanionRunStoppable,
    isServerReplyCompanionStopping,
    retryFailedCompanionsOnMessage,
    runAutomaticCompanionsOnMessage,
    runCompanionAgentOnMessage,
    runPlotCompassBeforeConversation,
    runCompanionsOnMessage,
    stopCompanionRun,
    stopServerReplyCompanion,
} from './companion-runner.js';
import { isLorebookAgent, sendCompanionResultToLorebook } from './lorebook-sender.js';
import { bindCompanionQuickControls, buildCompanionQuickControlsHtml } from './companion-quick-controls.js';
import { buildPlotCompassControls, markPlotCompassControlsSaved, PLOT_COMPASS_FIELD_SELECTOR, PLOT_COMPASS_TEXT_SELECTOR, readPlotCompassControls, submitPlotCompassOnEnter } from './plot-compass-controls.js';
import { getPlotCompassIdentity } from './plot-compass-context.js';
import { applyPendingPlotCompassRenames, getPlotCompassStamp, isSamePlotCompassIdentity, resolvePlotCompassStamp } from './plot-compass-stamp.js';
import { buildTropeGuardControls, getTropeGuardControlFields, markTropeGuardControlsSaved, readTropeGuardControls } from './trope-guard-controls.js';
import {
    buildLastRunErrorNotice,
    buildTropeGuardRewriteNotice,
    cleanCompanionAgentName,
    editCompanionResult,
    formatCompanionContent,
    getChatroomReplyRunOptions,
    insertChoiceIntoMessageInput,
    isSuppressedCompanionResult,
    refreshCompanionCards,
    togglePlotCompassChoice,
} from './companion-ui.js';
import {
    CHAT_ONLY_INPUT_MAX_CHARS,
    CHATROOM_REPLY_MAX_CHARS,
    MEMORY_SHARD_TEMPLATE_ID,
    appendChatOnlyUserMessage,
    holdsReadableCompanionResults,
    isAssistantMessage,
    isChatOnlyAgent,
    isChatroomAgent,
    isDiceRollerAgent,
    isOpeningNoteCompanionAgent,
    isPlotCompassAgent,
    isTropeGuardAgent,
    getPlotCompassOpeningNote,
    normalizeChatOnlyInput,
    normalizeChatroomReply,
    setPlotCompassObjectives,
    setTropeGuardLists,
} from './companion-shared.js';
import {
    buildDiceCompanionHostHtml,
    captureDiceCompanionWidget,
    DICE_COMPANION_COMPOSER_REQUEST_EVENT,
    notifyDiceCompanionHostsChanged,
    restoreDiceCompanionWidget,
} from './dice-companion-view.js';

// v2: v1 could persist scroll-corrupted positions on iOS (drag hijacked into a page scroll),
// pinning the handle to a screen edge with no way to drag it back. The old key is abandoned.
// The value is either a bare number (legacy: fraction along the right edge) or a JSON
// object { edge, fraction } once the handle has been docked somewhere else.
const HANDLE_POSITION_STORAGE_KEY = 'ica--tracker-panel-handle-top-v2';
const PANEL_LOCK_STORAGE_KEY = 'ica--tracker-panel-locked';
const PANEL_HANDLE_HIDDEN_STORAGE_KEY = 'ica--tracker-panel-handle-hidden';
// Which control opens the panel: the floating side button or a top bar button, never both.
const PANEL_LAUNCHER_STORAGE_KEY = 'ica--tracker-panel-launcher';
const PANEL_WIDTH_STORAGE_KEY = 'ica--tracker-panel-width';
const PANEL_ID = 'ica--tracker-panel';
const DEFAULT_PANEL_WIDTH = 420;
const MIN_PANEL_WIDTH = 320;
const MIN_CHAT_WIDTH = 360;
const PANEL_WIDTH_STEP = 32;
const PANEL_LAUNCHERS = ['handle', 'topbar'];
const TOPBAR_LAUNCHER_ID = 'ica--tracker-panel-topbar';
const HANDLE_DRAG_THRESHOLD_PX = 6;
const HANDLE_EDGES = ['right', 'left', 'top', 'bottom'];
const PHONE_VIEWPORT_QUERY = '(max-width: 768px)';
const COMPANION_WIDTH_CSS_VAR = '--neco-companion-width';
const COMPANION_BESIDE_CLASS = 'neconyan-companion-beside';
const COMPANION_RESIZING_CLASS = 'neconyan-companion-resizing';
const COMPANION_BESIDE_EDGE_CLASSES = {
    left: 'neconyan-companion-beside-left',
    right: 'neconyan-companion-beside-right',
};
const PANEL_ANCHOR_OPTIONS = {
    messageSelector: '.ica--tpanel-agent[data-agent-id]',
    keyAttribute: 'data-agent-id',
};
const HYDRATED_CARD_CLASS = 'is-hydrated';
const PANEL_HYDRATION_FRAME_BUDGET_MS = 6;
const PANEL_HYDRATION_MAX_CARDS_PER_FRAME = 2;
const PANEL_HYDRATION_BELOW_CARDS_PER_FRAME = 1;
const PANEL_HYDRATION_OPEN_DELAY_MS = 450;
const PANEL_HYDRATION_SCROLL_IDLE_MS = 160;
// After a finger lifts from a scrolling panel, momentum keeps it moving; scroll events then extend the hold.
const PANEL_TOUCH_MOMENTUM_MS = 350;
// A redraw or correction held for a scrolling reader runs after this long even if the scroll never seems to end.
const PANEL_SCROLL_SETTLE_MAX_MS = 6000;
const PANEL_REOPEN_SETTLE_PASSES = 4;
const PANEL_REOPEN_SETTLE_MIN_FRAMES = 3;
const PANEL_REOPEN_SETTLE_POST_ANIM_FRAMES = 2;
const PANEL_REOPEN_SETTLE_MAX_MS = 900;
const PANEL_LIVE_RENDER_HYDRATE_MAX_CARDS = 4;
const PANEL_REOPEN_SETTLE_MAX_FRAMES = 60;
const PANEL_REOPEN_HYDRATION_SETTLE_MAX_MS = 5000;

let panelInitialized = false;
let livePreview = null;
let previewResultsSignature = '';
let panelOpen = false;
let panelChatKey = null;
let panelSavedScrollTop = 0;
let panelSavedAnchor = null;
let panelScrollResetPending = false;
let panelHeightCacheWidth = 0;
const panelCardHeightCache = new Map();
const panelPendingMeasuredCards = new Set();
let panelHydrationGeneration = 0;
let panelHydrationTimer = 0;
let panelHydrationFrame = 0;
let panelAnchorSettleFrame = 0;
let panelAnchorSettleState = null;
let panelHydrationScheduledAt = 0;
let panelOpenHydrationEarliestAt = 0;
let panelUserScrollUntil = 0;
let panelPointerActive = false;
// Pointers and touches that began in the panel; a page-wide pointerup or pointercancel ends only these.
const panelActivePointers = new Set();
const panelActiveTouches = new Set();
let panelGestureScrolled = false;
let panelGestureTouch = false;
let panelRenderAfterScroll = false;
let panelScrollSettleTimer = 0;
let panelScrollSettleDeadline = 0;
// A layout correction the browser did not apply while the reader was scrolling, applied once they stop.
let panelPendingScrollShift = null;
let panelScrollWriteCheck = null;
let panelProgrammaticScrollTop = null;
let panelScrollTrackAnchor = null;
let panelHydrationMutating = false;
let panelLocked = getStoredPanelLocked();
let handleHidden = getStoredHandleHidden();
let panelLauncher = getStoredPanelLauncher();
let panelWidth = getStoredPanelWidth();
let panelOpenedAt = 0;
let suppressHandleClickUntil = 0;
let suppressOutsideClickUntil = 0;
let handleNode = null;
let conversationModeObserver = null;
let rightNavObserver = null;
let phoneViewportMedia = null;
let returnFocus = null;
let panelDragActive = false;
let panelResizeActive = false;
let pendingPanelRenderAfterResize = false;
let activePanelResizeStop = null;
let pendingPanelReorders = 0;
let panelReorderChain = Promise.resolve();
let panelSearchQuery = '';
// Earlier notes render only once their 'Previous states' list is opened, a page at a time:
// long chats hold hundreds of notes and the panel re-renders after every companion run.
const PANEL_HISTORY_PAGE_SIZE = 20;
const panelHistoryShown = new Map();

// Neconyan divergence: Conversation Mode owns the shell while active, so the upstream companion panel must hide behind this DOM-state adapter.
export function isConversationModeActive() {
    const sheld = globalThis.document?.getElementById?.('sheld');
    return sheld?.dataset?.sbConversationMode === 'on'
        || sheld?.getAttribute?.('data-sb-conversation-mode') === 'on';
}

/** The panel only covers the composer on the phone layout. */
function isPhonePanelLayout() {
    return globalThis.NeconyanShell?.isMobileViewport?.()
        ?? globalThis.matchMedia?.('(max-width: 768px)')?.matches === true;
}

function syncConversationModePanelVisibility() {
    if (isConversationModeActive()) {
        closeCompanionPanel();
    }
    updateCompanionPanelHandleVisibility();
    refreshCompanionWindows();
}

function observeConversationModeState() {
    const sheld = globalThis.document?.getElementById?.('sheld');
    if (!sheld || typeof globalThis.MutationObserver !== 'function') {
        return;
    }

    if (typeof globalThis.HTMLElement === 'function' && !(sheld instanceof globalThis.HTMLElement)) {
        return;
    }

    // One observer instance for the panel lifecycle; re-init never stacks observers.
    conversationModeObserver?.disconnect?.();
    conversationModeObserver = new globalThis.MutationObserver(syncConversationModePanelVisibility);
    conversationModeObserver.observe(sheld, { attributes: true, attributeFilter: ['data-sb-conversation-mode'] });
}

function scrollChatMessageIntoView(messageElement) {
    const chatRoot = document.getElementById('chat');

    if (!(messageElement instanceof HTMLElement) || !(chatRoot instanceof HTMLElement) || !chatRoot.contains(messageElement)) {
        return;
    }

    const chatRect = chatRoot.getBoundingClientRect();
    const messageRect = messageElement.getBoundingClientRect();
    const delta = (messageRect.top - chatRect.top) - ((chatRect.height - messageRect.height) / 2);

    chatRoot.scrollTo({
        top: Math.min(Math.max(chatRoot.scrollTop + delta, 0), Math.max(0, chatRoot.scrollHeight - chatRoot.clientHeight)),
        behavior: 'smooth',
    });
}

/** Behavior owned by index.js (the agent editor) arrives through this seam — no import cycle. */
let panelHooks = null;
let displayNamesLoad = null;
/** @type {'companions'|'agents'} */
let panelActiveTab = 'companions';

export function configureCompanionPanel(hooks) {
    panelHooks = hooks;
}

export function getCompanionPanelTab() {
    return panelActiveTab;
}

export function setCompanionPanelTab(tab) {
    const next = tab === 'agents' ? 'agents' : 'companions';
    if (panelActiveTab === next) return;
    panelActiveTab = next;
    if (panelOpen) {
        renderPanel();
    }
}

/** Keeps the dragged handle reachable: never closer than 8% to either end of its edge. */
export function clampHandleTopFraction(fraction) {
    const numeric = Number(fraction);
    return Math.min(0.92, Math.max(0.08, Number.isFinite(numeric) ? numeric : 0.5));
}

/** Accepts the legacy bare-number value (right-edge fraction) or the { edge, fraction } JSON. */
export function parseStoredHandlePosition(raw) {
    if (raw === null || raw === undefined || raw === '') {
        return null;
    }

    const numeric = Number(raw);
    if (Number.isFinite(numeric)) {
        return { edge: 'right', fraction: clampHandleTopFraction(numeric) };
    }

    try {
        const parsed = JSON.parse(String(raw));
        if (HANDLE_EDGES.includes(parsed?.edge)) {
            return { edge: parsed.edge, fraction: clampHandleTopFraction(parsed.fraction) };
        }
    } catch {
        // Garbage value: fall through to null.
    }

    return null;
}

function getStoredHandlePosition() {
    try {
        return parseStoredHandlePosition(accountStorage.getItem(HANDLE_POSITION_STORAGE_KEY));
    } catch {
        return null;
    }
}

function storeHandlePosition(edge, fraction) {
    try {
        accountStorage.setItem(HANDLE_POSITION_STORAGE_KEY, JSON.stringify({
            edge: HANDLE_EDGES.includes(edge) ? edge : 'right',
            fraction: clampHandleTopFraction(fraction),
        }));
    } catch {
        // Persistence failure must not make the handle unusable for this session.
    }
}

function getStoredPanelLocked() {
    try {
        return accountStorage.getItem(PANEL_LOCK_STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
}

function storePanelLocked(locked) {
    try {
        accountStorage.setItem(PANEL_LOCK_STORAGE_KEY, locked ? 'true' : 'false');
    } catch {
        // Persistence failure leaves the in-memory lock state unchanged.
    }
}

function getStoredHandleHidden() {
    try {
        return accountStorage.getItem(PANEL_HANDLE_HIDDEN_STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
}

function storeHandleHidden(hidden) {
    try {
        accountStorage.setItem(PANEL_HANDLE_HIDDEN_STORAGE_KEY, hidden ? 'true' : 'false');
    } catch {
        // Persistence failure leaves the in-memory hidden state unchanged.
    }
}

function setCompanionPanelHandleHidden(hidden) {
    handleHidden = Boolean(hidden);
    storeHandleHidden(handleHidden);
    updateCompanionPanelHandleVisibility();
    return handleHidden;
}

export function normalizeCompanionPanelLauncher(launcher) {
    return PANEL_LAUNCHERS.includes(launcher) ? launcher : 'handle';
}

function getStoredPanelLauncher() {
    try {
        return normalizeCompanionPanelLauncher(accountStorage.getItem(PANEL_LAUNCHER_STORAGE_KEY));
    } catch {
        return 'handle';
    }
}

function storePanelLauncher(launcher) {
    try {
        accountStorage.setItem(PANEL_LAUNCHER_STORAGE_KEY, launcher);
    } catch {
        // Persistence failure leaves the in-memory launcher unchanged.
    }
}

function getStoredPanelWidth() {
    try {
        const raw = accountStorage.getItem(PANEL_WIDTH_STORAGE_KEY);
        if (raw === null || raw === undefined || raw === '') {
            return DEFAULT_PANEL_WIDTH;
        }
        const numeric = Number(raw);
        return Number.isFinite(numeric) && numeric >= MIN_PANEL_WIDTH ? Math.round(numeric) : DEFAULT_PANEL_WIDTH;
    } catch {
        return DEFAULT_PANEL_WIDTH;
    }
}

function storePanelWidth(width) {
    try {
        const numeric = Number(width);
        const value = Number.isFinite(numeric) ? Math.round(Math.max(MIN_PANEL_WIDTH, numeric)) : DEFAULT_PANEL_WIDTH;
        accountStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(value));
    } catch {
        // Persistence failure leaves the in-memory width active for this session.
    }
}

export function getCompanionPanelLauncher() {
    return panelLauncher;
}

export function setCompanionPanelLauncher(launcher) {
    panelLauncher = normalizeCompanionPanelLauncher(launcher);
    storePanelLauncher(panelLauncher);
    if (panelOpen) {
        renderPanel();
        $('#ica--tracker-panel').attr('data-edge', getPanelEdge()).attr('data-launcher', panelLauncher);
        syncCompanionPanelDock();
    }
    updateCompanionPanelHandleVisibility();
    return panelLauncher;
}

// The top bar button sits at the right end of the bar, so the panel slides in beside it.
function getPanelEdge() {
    const placed = dockStorage.read()?.[PANEL_ID]?.dock;
    if (placed === 'left' || placed === 'right') return placed;
    const { edge } = (panelLauncher === 'handle' ? getStoredHandlePosition() : null) ?? { edge: 'right' };
    if (placed === 'float') return edge === 'left' ? 'left' : 'right';
    return edge;
}

function getLayoutViewportWidth() {
    const inner = Number(globalThis.innerWidth);
    if (Number.isFinite(inner) && inner > 0) {
        return inner;
    }
    const visual = Number(globalThis.visualViewport?.width);
    if (Number.isFinite(visual) && visual > 0) {
        return visual;
    }
    return 1280;
}

function getCompanionReservedWidth() {
    const body = globalThis.document?.body;
    const style = body && typeof globalThis.getComputedStyle === 'function' ? globalThis.getComputedStyle(body) : null;
    const sidebar = ['--neco-sidebar-offset', '--neco-sidebar-offset-right']
        .reduce((total, name) => total + (Number.parseFloat(style?.getPropertyValue(name)) || 0), 0);
    const pinned = globalThis.document?.querySelector?.('#right-nav-panel.openDrawer.pinnedOpen:not(.sb-character-editor-fullscreen)');
    const pinnedWidth = pinned && typeof pinned.getBoundingClientRect === 'function'
        ? (pinned.getBoundingClientRect().width || 0)
        : 0;
    return Math.max(0, sidebar + pinnedWidth);
}

export function clampCompanionPanelWidth(width, reserved = 0, viewportWidth = getLayoutViewportWidth()) {
    const numeric = Number(width);
    const candidate = Number.isNaN(numeric) || numeric <= 0 ? DEFAULT_PANEL_WIDTH : numeric;
    const safeReserved = Math.max(0, Number(reserved) || 0);
    const safeViewport = Number.isFinite(Number(viewportWidth)) && Number(viewportWidth) > 0 ? Number(viewportWidth) : 1280;
    return Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(candidate, safeViewport - safeReserved - MIN_CHAT_WIDTH)));
}

function getCompanionPanelWidthMetrics() {
    const reserved = getCompanionReservedWidth();
    const maxWidth = clampCompanionPanelWidth(Infinity, reserved);
    const width = clampCompanionPanelWidth(panelWidth, reserved);
    return {
        minWidth: MIN_PANEL_WIDTH,
        maxWidth,
        width,
        reserved,
    };
}

function getCompanionPanelResizeEdge(edge = getPanelEdge(), phone = isPhonePanelLayout()) {
    if (!panelOpen || phone) {
        return null;
    }
    return edge === 'left' || edge === 'right' ? edge : null;
}

/**
 * Carries the panel's dock state to the shell. A body class lets CSS fit the chat beside
 * the open panel without a body-level :has() restyling the page on every DOM change.
 * Phones keep the panel as an overlay, and top/bottom docks remain sheets.
 */
export function syncCompanionPanelDock({ open = panelOpen, edge = getPanelEdge(), phone = isPhonePanelLayout() } = {}) {
    const body = globalThis.document?.body;
    const classList = body?.classList;
    if (typeof classList?.toggle !== 'function') {
        return;
    }

    const beside = Boolean(open && !phone && (edge === 'left' || edge === 'right'));
    classList.toggle(COMPANION_BESIDE_CLASS, beside);
    for (const [candidate, className] of Object.entries(COMPANION_BESIDE_EDGE_CLASSES)) {
        classList.toggle(className, beside && candidate === edge);
    }

    const { minWidth, maxWidth, width } = getCompanionPanelWidthMetrics();
    if (typeof body?.style?.setProperty === 'function') {
        if (beside) {
            body.style.setProperty(COMPANION_WIDTH_CSS_VAR, `${width}px`);
        } else {
            body.style.removeProperty?.(COMPANION_WIDTH_CSS_VAR);
        }
    }
    if (!beside) {
        classList.toggle(COMPANION_RESIZING_CLASS, false);
    }
    dockStorage.sync();

    const resizer = globalThis.document?.querySelector?.('#ica--tracker-panel .ica--tpanel-resizer');
    if (resizer && typeof resizer.setAttribute === 'function') {
        resizer.setAttribute('aria-valuemin', String(minWidth));
        resizer.setAttribute('aria-valuemax', String(maxWidth));
        resizer.setAttribute('aria-valuenow', String(width));
    }
}

function startCompanionPanelResize(event, target) {
    const edge = getCompanionPanelResizeEdge();
    if (!edge) {
        return;
    }
    if (typeof event?.button === 'number' && event.button !== 0) {
        return;
    }
    const handle = target?.closest?.('.ica--tpanel-resizer') ?? target;
    const panel = globalThis.document?.getElementById?.('ica--tracker-panel') ?? $('#ica--tracker-panel')[0];
    if (!handle || !panel || typeof panel.getBoundingClientRect !== 'function') {
        return;
    }

    event?.preventDefault?.();
    const rect = panel.getBoundingClientRect();
    const anchorCoord = edge === 'left' ? rect.left : rect.right;
    const pointerId = event?.pointerId;
    const seenEvents = new WeakSet();

    panelResizeActive = true;
    pendingPanelRenderAfterResize = false;
    pausePanelHydrationFrame();
    globalThis.document?.body?.classList?.add?.(COMPANION_RESIZING_CLASS);
    if (pointerId !== undefined) {
        handle.setPointerCapture?.(pointerId);
    }

    const updateFromClientX = clientX => {
        if (!Number.isFinite(clientX)) {
            return;
        }
        const reserved = getCompanionReservedWidth();
        const rawWidth = edge === 'left' ? clientX - anchorCoord : anchorCoord - clientX;
        panelWidth = clampCompanionPanelWidth(rawWidth, reserved);
        syncCompanionPanelDock();
    };

    const onMove = moveEvent => {
        if (seenEvents.has(moveEvent)) {
            return;
        }
        if (pointerId !== undefined && moveEvent?.pointerId !== undefined && moveEvent.pointerId !== pointerId) {
            return;
        }
        seenEvents.add(moveEvent);
        updateFromClientX(moveEvent?.clientX);
    };

    const stop = endEvent => {
        if (endEvent && seenEvents.has(endEvent)) {
            return;
        }
        if (pointerId !== undefined && endEvent?.pointerId !== undefined && endEvent.pointerId !== pointerId) {
            return;
        }
        if (endEvent) {
            seenEvents.add(endEvent);
        }
        activePanelResizeStop = null;
        handle.removeEventListener?.('pointermove', onMove);
        handle.removeEventListener?.('pointerup', stop);
        handle.removeEventListener?.('pointercancel', stop);
        globalThis.removeEventListener?.('pointermove', onMove);
        globalThis.removeEventListener?.('pointerup', stop);
        globalThis.removeEventListener?.('pointercancel', stop);
        if (pointerId !== undefined && (!handle.hasPointerCapture || handle.hasPointerCapture(pointerId))) {
            try {
                handle.releasePointerCapture?.(pointerId);
            } catch {
                // Ignore if capture was already released by the browser.
            }
        }
        panelResizeActive = false;
        suppressOutsideClickUntil = Date.now() + 250;
        globalThis.document?.body?.classList?.remove?.(COMPANION_RESIZING_CLASS);
        storePanelWidth(panelWidth);
        syncPanelHeightCacheWidth(panel);
        if (pendingPanelRenderAfterResize) {
            pendingPanelRenderAfterResize = false;
            if (panelOpen) {
                renderPanel();
            }
        } else if (panelOpen) {
            schedulePanelHydration();
        }
    };

    activePanelResizeStop = () => stop(null);
    handle.addEventListener?.('pointermove', onMove);
    handle.addEventListener?.('pointerup', stop);
    handle.addEventListener?.('pointercancel', stop);
    globalThis.addEventListener?.('pointermove', onMove);
    globalThis.addEventListener?.('pointerup', stop);
    globalThis.addEventListener?.('pointercancel', stop);
}

function resizeCompanionPanelWithKeys(event) {
    const edge = getCompanionPanelResizeEdge();
    if (!edge) {
        return;
    }
    const key = event?.key ?? event?.originalEvent?.key;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight') {
        return;
    }
    event?.preventDefault?.();
    event?.stopPropagation?.();
    event?.originalEvent?.preventDefault?.();
    event?.originalEvent?.stopPropagation?.();
    const step = edge === 'left'
        ? (key === 'ArrowRight' ? PANEL_WIDTH_STEP : -PANEL_WIDTH_STEP)
        : (key === 'ArrowLeft' ? PANEL_WIDTH_STEP : -PANEL_WIDTH_STEP);
    const reserved = getCompanionReservedWidth();
    const current = clampCompanionPanelWidth(panelWidth, reserved);
    panelWidth = clampCompanionPanelWidth(current + step, reserved);
    syncCompanionPanelDock();
    storePanelWidth(panelWidth);
    if (panelOpen) {
        syncPanelHeightCacheWidth(getCompanionPanelNode());
        schedulePanelHydration();
    }
}

/**
 * The chat only has room for one side workspace. Scratchpad and Notes already close each
 * other, so the panel gives way to whichever of them opened last.
 */
function handleSideWorkspaceVisibilityChange() {
    updateCompanionPanelHandleVisibility();
    if (!panelOpen || isPhonePanelLayout()) {
        return;
    }
    const classList = globalThis.document?.body?.classList;
    const workspaceOpen = [['neconyan-scratchpad-open', 'neconyan-scratchpad'], ['neconyan-notes-open', 'neconyan-notes']]
        .some(([name, id]) => classList?.contains?.(name) && sideWindowGivesWay(PANEL_ID, id));
    if (workspaceOpen) {
        closeCompanionPanel();
    }
}

function getViewportWidth() {
    return globalThis.visualViewport?.width || globalThis.innerWidth || 1;
}

function getViewportHeight() {
    return globalThis.visualViewport?.height || globalThis.innerHeight || 1;
}

/** Picks the dock for a release point: nearest viewport edge plus the fraction along it. */
export function resolveHandleDock(centerX, centerY, viewportWidth, viewportHeight) {
    const distances = {
        left: centerX,
        right: viewportWidth - centerX,
        top: centerY,
        bottom: viewportHeight - centerY,
    };
    const edge = HANDLE_EDGES.reduce((best, candidate) => (distances[candidate] < distances[best] ? candidate : best), 'right');
    const fraction = edge === 'left' || edge === 'right'
        ? centerY / (viewportHeight || 1)
        : centerX / (viewportWidth || 1);

    return { edge, fraction: clampHandleTopFraction(fraction) };
}

/**
 * Positions in pixels via inline style: percentages on position:fixed elements resolve
 * against whatever containing block the page creates (mobile shells included), which can
 * pin the handle to the top edge. Pixels measured from the viewport cannot.
 */
function placeDockedHandle() {
    if (!handleNode?.getBoundingClientRect) {
        return;
    }

    const { edge, fraction } = getStoredHandlePosition() ?? { edge: 'right', fraction: 0.5 };
    handleNode.setAttribute('data-edge', edge);

    const rect = handleNode.getBoundingClientRect();
    const width = rect.width || 40;
    const height = rect.height || 110;
    const viewportWidth = getViewportWidth();
    const viewportHeight = getViewportHeight();

    let left;
    let top;
    if (edge === 'left' || edge === 'right') {
        left = edge === 'left' ? 0 : viewportWidth - width;
        top = clampHandleTopFraction(fraction) * viewportHeight - height / 2;
    } else {
        top = edge === 'top' ? 0 : viewportHeight - height;
        left = clampHandleTopFraction(fraction) * viewportWidth - width / 2;
    }

    handleNode.style.left = `${Math.round(Math.min(Math.max(left, 0), viewportWidth - width))}px`;
    handleNode.style.top = `${Math.round(Math.min(Math.max(top, 0), viewportHeight - height))}px`;
}

function requestHandlePlacement() {
    if (!handleNode) {
        return;
    }

    if (typeof globalThis.requestAnimationFrame === 'function') {
        globalThis.requestAnimationFrame(placeDockedHandle);
    } else {
        placeDockedHandle();
    }
}

/**
 * Touch drives touch, pointer events drive only mouse/pen. iOS WebKit's pointer events are
 * unreliable for touch drags on position:fixed elements (touch-action ignored, scroll
 * takeover firing pointercancel, spotty pointermove delivery after capture) — raw touch
 * events with a non-passive preventDefault have none of those problems.
 */
function bindHandleDrag(handleElement) {
    if (!handleElement?.addEventListener) {
        return;
    }

    handleNode = handleElement;
    placeDockedHandle();
    globalThis.addEventListener?.('resize', requestHandlePlacement);
    globalThis.visualViewport?.addEventListener?.('resize', requestHandlePlacement);

    let activeMode = null;
    let activePointerId = null;
    let startClientX = 0;
    let startClientY = 0;
    let startCenterX = 0;
    let startCenterY = 0;
    let dragging = false;

    const beginDrag = (clientX, clientY) => {
        startClientX = clientX;
        startClientY = clientY;
        const rect = handleElement.getBoundingClientRect();
        startCenterX = rect.left + rect.width / 2;
        startCenterY = rect.top + rect.height / 2;
        dragging = false;
    };

    const moveDrag = (clientX, clientY) => {
        const deltaX = clientX - startClientX;
        const deltaY = clientY - startClientY;
        if (!dragging && Math.max(Math.abs(deltaX), Math.abs(deltaY)) < HANDLE_DRAG_THRESHOLD_PX) {
            return;
        }

        dragging = true;
        const rect = handleElement.getBoundingClientRect();
        handleElement.style.left = `${Math.round(startCenterX + deltaX - rect.width / 2)}px`;
        handleElement.style.top = `${Math.round(startCenterY + deltaY - rect.height / 2)}px`;
    };

    const finishDrag = cancelled => {
        const wasDragging = dragging;
        dragging = false;
        activeMode = null;

        if (!wasDragging) {
            return;
        }

        // The click that follows the gesture would toggle the panel; swallow it.
        suppressHandleClickUntil = Date.now() + 350;

        if (!cancelled) {
            // Snap to the nearest viewport edge and remember the dock.
            const rect = handleElement.getBoundingClientRect();
            const dock = resolveHandleDock(
                rect.left + rect.width / 2,
                rect.top + rect.height / 2,
                getViewportWidth(),
                getViewportHeight(),
            );
            storeHandlePosition(dock.edge, dock.fraction);
        }

        // Cancelled drags re-place from storage; completed ones apply the new dock.
        placeDockedHandle();
        if (!cancelled && panelOpen && panelLauncher === 'handle') {
            $('#ica--tracker-panel').attr('data-edge', getPanelEdge());
            syncCompanionPanelDock();
        }
    };

    handleElement.addEventListener('touchstart', event => {
        if (activeMode || !event.touches?.length) {
            return;
        }
        activeMode = 'touch';
        beginDrag(event.touches[0].clientX, event.touches[0].clientY);
    }, { passive: true });

    handleElement.addEventListener('touchmove', event => {
        if (activeMode !== 'touch' || !event.touches?.length) {
            return;
        }
        // Non-passive: the gesture must never become a page scroll, even where iOS
        // ignores touch-action on fixed elements.
        if (event.cancelable) {
            event.preventDefault();
        }
        moveDrag(event.touches[0].clientX, event.touches[0].clientY);
    }, { passive: false });

    const touchEnd = event => {
        if (activeMode !== 'touch') {
            return;
        }
        finishDrag(event.type === 'touchcancel');
    };
    handleElement.addEventListener('touchend', touchEnd);
    handleElement.addEventListener('touchcancel', touchEnd);

    handleElement.addEventListener('pointerdown', event => {
        if (activeMode || event.pointerType === 'touch') {
            return;
        }
        activeMode = 'pointer';
        activePointerId = event.pointerId;
        handleElement.setPointerCapture?.(event.pointerId);
        beginDrag(event.clientX, event.clientY);
    });

    handleElement.addEventListener('pointermove', event => {
        if (activeMode !== 'pointer' || event.pointerId !== activePointerId) {
            return;
        }
        event.preventDefault();
        moveDrag(event.clientX, event.clientY);
    });

    const pointerEnd = (event, cancelled) => {
        if (activeMode !== 'pointer' || event.pointerId !== activePointerId) {
            return;
        }
        handleElement.releasePointerCapture?.(event.pointerId);
        activePointerId = null;
        finishDrag(cancelled);
    };
    handleElement.addEventListener('pointerup', event => pointerEnd(event, false));
    handleElement.addEventListener('pointercancel', event => pointerEnd(event, true));
}

function getPanelAgents() {
    return getAgents().filter(agent => isCompanionAgent(agent) && agent.category !== 'tool');
}

// Neconyan: the slide-out tracker panel is the home for 'panel'-mode companion state only.
// 'card' renders inline under the reply (handled by isHiddenCompanionResult in companion-ui),
// and 'hidden' is feedback-only and renders nowhere. When a live agent exists we trust its
// current editor config so flipping the Display dropdown takes effect on the next render; for
// orphaned results (deleted agent) we fall back to the mode stored on the result, defaulting to
// the product default ('panel') when absent.
function isPanelDisplayMode(agent, result = {}) {
    if (agent) {
        return getCompanionConfig(agent).displayMode === 'panel';
    }

    return (result.displayMode ?? 'panel') === 'panel';
}

function getLatestAssistantIndex() {
    return chat.findLastIndex(isAssistantMessage);
}

function getLatestValidCompanionIndex() {
    return getLatestValidCompanionMessageIndex();
}

async function savePlotCompassObjective(agent, objectives, getIdentity) {
    if (!agent || !isPlotCompassAgent(agent) || !objectives.length) {
        return;
    }

    await saveAgent(agent.id, { update: draft => {
        if (!draft) return null;
        draft.settings = setPlotCompassObjectives(applyPendingPlotCompassRenames(draft.settings), getIdentity(), objectives);
        return draft;
    } });
}

async function saveTropeGuardLists(agent, { lists, autoRewrite }, getIdentity) {
    if (!agent || !isTropeGuardAgent(agent) || (!lists.length && autoRewrite === undefined)) {
        return;
    }

    await saveAgent(agent.id, { update: draft => {
        if (!draft) return null;
        draft.settings = setTropeGuardLists(applyPendingPlotCompassRenames(draft.settings), getIdentity(), lists, { autoRewrite });
        return draft;
    } });
}

/**
 * Collects the latest stored result and every earlier one per companion agent by walking
 * the chat backwards. Enabled agents without any stored state are included so the panel
 * can explain that they have not run yet.
 */
export function collectPanelAgentStates() {
    const byAgentId = new Map();

    for (const agent of getPanelAgents()) {
        // Neconyan: only 'panel'-mode companions belong in the tracker panel; 'card' and 'hidden' are excluded.
        if (isAgentEnabledForCurrentScope(agent) && isPanelDisplayMode(agent)) {
            byAgentId.set(agent.id, { agentId: agent.id, agent, latest: null, history: [] });
        }
    }

    const preview = livePreview?.element.isConnected ? livePreview.message : null;
    for (let messageIndex = chat.length; messageIndex >= 0; messageIndex--) {
        const isPreview = messageIndex === chat.length;
        const message = isPreview ? preview : chat[messageIndex];
        // Notes on hidden hosts stay listed: "hide story above this shard" hides every earlier
        // shard's message, and skipping them here wiped those shards out of the panel entirely.
        if (!holdsReadableCompanionResults(message)) {
            continue;
        }

        for (const [agentId, result] of Object.entries(getDisplayedCompanionResults(message))) {
            if (!result || typeof result !== 'object') {
                continue;
            }

            if (isSuppressedCompanionResult(agentId, result)) {
                continue;
            }

            // Neconyan: resolve the agent up front so we can filter by display mode before
            // creating any panel state. 'card' and 'hidden' results stay out of the panel;
            // orphaned results fall back to the mode stored on the result itself.
            const existingState = byAgentId.get(agentId);
            const agent = existingState?.agent ?? getPanelAgents().find(candidate => candidate.id === agentId) ?? null;
            if (!isPanelDisplayMode(agent, result)) {
                continue;
            }

            let state = existingState;
            if (!state) {
                state = { agentId, agent, latest: null, history: [] };
                byAgentId.set(agentId, state);
            }

            const entry = { messageIndex, result, hostHidden: Boolean(message.is_system), ...(isPreview ? { preview: message } : {}) };
            if (!state.latest) {
                state.latest = entry;
            } else {
                state.history.push(entry);
            }
        }
    }

    for (const state of byAgentId.values()) {
        if (!isOpeningNoteCompanionAgent(state.agent)) continue;
        const result = getPlotCompassOpeningNote(chat_metadata, state.agentId);
        if (!result || isSuppressedCompanionResult(state.agentId, result)) continue;
        const entry = { messageIndex: -1, result, opening: true };
        if (state.latest) state.history.push(entry);
        else state.latest = entry;
    }

    // Mirror the agents page: order by injection.order; orphaned results sink to the bottom.
    // Enabled companions stay visible even before their first runnable turn so users can
    // see what is on and open settings from the panel.
    const orderOf = state => (state.agent ? Number(state.agent.injection?.order ?? 0) : Number.MAX_SAFE_INTEGER);
    return [...byAgentId.values()]
        .sort((a, b) => orderOf(a) - orderOf(b));
}

function hasCompanionPanelLauncherContent({ waitForNote = false } = {}) {
    // Pausing runs or recovering a setup must not hide readable Companion notes.
    if (isConversationModeActive()) {
        return false;
    }

    // The floating button sits over the chat, so for an automatic Companion it waits for the
    // first note. A manual one is run from the panel, so it needs the button straight away.
    return collectPanelAgentStates().some(state => state.latest
        || (state.agent && (!waitForNote || getCompanionConfig(state.agent).trigger !== 'auto')));
}

export function shouldShowCompanionPanelHandle() {
    if (panelLauncher !== 'handle' || handleHidden
        || globalThis.document?.body?.classList?.contains('neconyan-scratchpad-open')) {
        return false;
    }

    return hasCompanionPanelLauncherContent({ waitForNote: true });
}

export function shouldShowCompanionPanelTopbarButton() {
    return panelLauncher === 'topbar' && hasCompanionPanelLauncherContent();
}

function getStateDisplayName(state) {
    const name = state.agent ? (panelHooks?.displayAgentName?.(state.agent) ?? state.agent.name) : state.latest?.result?.agentName;
    return cleanCompanionAgentName(name, '') || translate('Companion');
}

function getStateIcon(state) {
    const icon = String(state.agent?.icon ?? state.latest?.result?.icon ?? '').trim();
    return icon || 'fa-user-astronaut';
}

function normalizeTokenCount(value) {
    const tokenCount = Number(value);
    return Number.isFinite(tokenCount) && tokenCount > 0 ? Math.round(tokenCount) : 0;
}

function formatTokenCount(value) {
    return normalizeTokenCount(value).toLocaleString();
}

function buildCompanionTokenUsagePillsHtml(result = {}) {
    const inputTokens = normalizeTokenCount(result?.tokenUsage?.inputTokens);
    const outputTokens = normalizeTokenCount(result?.tokenUsage?.outputTokens);

    const pills = [
        inputTokens ? `<span class="ica--card-pill ica--card-pill--tokens" title="${escapeHtml(translate('Estimated input tokens', 'scoped.ica.estimated_input_tokens', { fallbackKey: 'Estimated input tokens' }))}" data-i18n-ignore aria-label="${escapeHtml(formatLocaleSlots(translate('Input tokens ${0}', 'scoped.ica.input_tokens'), formatTokenCount(inputTokens)))}"><span>${escapeHtml(translate('Input', 'scoped.ica.token_meter_input', { fallbackKey: 'Input' }))}</span><strong>${escapeHtml(formatTokenCount(inputTokens))}</strong></span>` : '',
        outputTokens ? `<span class="ica--card-pill ica--card-pill--tokens" title="${escapeHtml(translate('Estimated output tokens', 'scoped.ica.estimated_output_tokens', { fallbackKey: 'Estimated output tokens' }))}" data-i18n-ignore aria-label="${escapeHtml(formatLocaleSlots(translate('Output tokens ${0}', 'scoped.ica.output_tokens'), formatTokenCount(outputTokens)))}"><span>${escapeHtml(translate('Output', 'scoped.ica.token_meter_output', { fallbackKey: 'Output' }))}</span><strong>${escapeHtml(formatTokenCount(outputTokens))}</strong></span>` : '',
    ].filter(Boolean).join('');

    return pills ? `<span class="ica--tpanel-agent-token-pills">${pills}</span>` : '';
}

function buildCompanionEntryBody(agentId, entry, stylePrefix) {
    const status = String(entry.result.status ?? 'done');
    if (status === 'pending') {
        return '<div class="ica--companion-pending"><i class="fa-solid fa-spinner fa-spin"></i><span>Updating…</span></div>';
    }

    if (status === 'error') {
        return `<div class="ica--companion-error">${escapeHtml(localizeMessage(entry.result.error || 'Companion run failed.'))}</div>`;
    }

    return buildLastRunErrorNotice(entry.result) + buildTropeGuardRewriteNotice(entry.result) + formatCompanionContent(agentId, entry.result, entry.preview ?? chat[entry.messageIndex], stylePrefix);
}

function buildPanelEntryBody(agentId, entry) {
    return buildCompanionEntryBody(agentId, entry, '.ica--tpanel-agent-body ');
}

function buildChatOnlyComposer(state) {
    if (!isChatOnlyAgent(state.agent)) {
        return '';
    }

    return `
        <div class="ica--chatonly-composer ica--tpanel-chatonly-composer">
            <label>
                <span class="ica--chatonly-live ica--tpanel-chatonly-live"><i class="fa-solid fa-circle"></i><span>Private side chat</span></span>
                <input type="text" class="text_pole ica--chatonly-input ica--tpanel-chatonly-input" data-role="chat-only-input" maxlength="${CHAT_ONLY_INPUT_MAX_CHARS}" placeholder="Type an aside..." aria-label="Private side chat">
            </label>
            <button type="button" class="menu_button menu_button_icon ica--chatonly-send ica--tpanel-chatonly-send" data-action="panel-chat-only-send" title="Send this aside to Chat Only" aria-label="Send aside">
                <i class="fa-solid fa-paper-plane"></i>
            </button>
        </div>
    `;
}

function buildPlotCompassObjectiveComposer(state) {
    if (!isPlotCompassAgent(state.agent)) {
        return '';
    }

    return buildPlotCompassControls(state.agent, { panel: true });
}

function buildTropeGuardComposer(state) {
    if (!isTropeGuardAgent(state.agent)) {
        return '';
    }

    return buildTropeGuardControls(state.agent, { panel: true });
}

function buildChatroomReplyComposer(state) {
    if (!isChatroomAgent(state.agent)) {
        return '';
    }

    return `
        <div class="ica--chatonly-composer ica--tpanel-chatroom-reply">
            <label>
                <input type="text" class="text_pole ica--chatonly-input ica--tpanel-chatroom-reply-input" data-role="chatroom-reply-input" maxlength="${CHATROOM_REPLY_MAX_CHARS}" placeholder="Respond to the chatroom..." aria-label="Respond to the chatroom">
            </label>
            <button type="button" class="menu_button menu_button_icon ica--chatonly-send ica--tpanel-chatroom-reply-send" data-action="panel-chatroom-reply-send" title="Send your reply to the chatroom" aria-label="Send reply">
                <i class="fa-solid fa-paper-plane"></i>
            </button>
        </div>
    `;
}

function buildPanelEntryControls(state) {
    return [
        buildPlotCompassObjectiveComposer(state),
        buildTropeGuardComposer(state),
        buildChatOnlyComposer(state),
        buildChatroomReplyComposer(state),
    ].filter(Boolean).join('');
}

/** Names the model that wrote a note, shortened when Short Model Name is on. */
function buildModelPillHtml(result = {}) {
    const modelName = getAgentResultModelName(result);
    if (!modelName) {
        return '';
    }
    const fullModel = String(result?.model || result?.modelLabel || '').trim() || modelName;
    return `<span class="ica--card-pill ica--card-pill--model" title="${escapeHtml(formatLocaleSlots(translate('Model: ${0}', 'scoped.ica.panel_model_title', { fallbackKey: 'Model: ${0}' }), fullModel))}" data-i18n-ignore aria-label="${escapeHtml(formatLocaleSlots(translate('Model ${0}', 'scoped.ica.panel_model_name'), modelName))}"><i class="fa-solid fa-microchip" aria-hidden="true"></i><span>${escapeHtml(modelName)}</span></span>`;
}

/** Marks a note whose host message is hidden from prompts - the note itself still counts. */
function buildAbsorbedPillHtml(entry) {
    return entry?.hostHidden
        ? '<span class="ica--card-pill ica--card-pill--absorbed" title="The messages associated with this note are hidden from chat history, but this note remains as context seen by the LLM.">Absorbed</span>'
        : '';
}

function getLivePreviewJobId() {
    return livePreview?.element.isConnected ? String(livePreview.jobId ?? livePreview.element.dataset?.roleplayJob ?? '') : '';
}

function isPanelEntryStoppable(agentId, entry) {
    if (entry?.preview) {
        const jobId = getLivePreviewJobId();
        return Boolean(jobId) && !isServerReplyCompanionStopping(jobId, agentId);
    }
    const message = chat[entry?.messageIndex];
    return Boolean(message) && isCompanionRunStoppable(message, agentId);
}

function buildPanelStopButton(stoppable) {
    return `<button type="button" class="ica--cdash-action ica--tpanel-stop" data-action="panel-stop" title="Stop this companion" aria-label="Stop this companion"${stoppable ? '' : ' disabled'}><i class="fa-solid fa-stop"></i></button>`;
}

function getAutomaticEmptyLabel() {
    const exact = { fallbackKey: 'No state yet. It will appear after the next reply.' };
    // Some shipped translations predate the complete sentence and still use the old suffix slot.
    const fallback = translate('', exact.fallbackKey)
        ? exact
        : { fallbackKey: 'No state yet. It will appear after the next reply${0}.' };
    return formatLocaleSlots(translate('No state yet. It will appear after the next reply.', 'scoped.ica.panel_empty_auto', fallback), '');
}

function buildPanelAgentSection(state) {
    const agentId = state.agentId ?? state.agent?.id ?? '';
    const latest = state.latest;
    const name = getStateDisplayName(state);
    const searchText = escapeHtml(foldSearchText([name, state.agent?.name, latest?.result?.content].filter(Boolean).join(' ')));
    const icon = getStateIcon(state);
    const isHidden = isAgentHidden(agentId);
    const canSendToLorebook = isLorebookAgent(state.agent);
    const pending = latest?.result?.status === 'pending';
    // While a note is being written (or the reply it belongs to is still live) every control
    // stays in place but greyed out, so only Stop can be pressed.
    const locked = pending || Boolean(latest?.preview);
    const lockedAttribute = locked ? ' disabled' : '';
    const runDisabled = !areAgentsGloballyEnabled() || locked || livePreview?.element.isConnected ? ' disabled' : '';
    const stopButton = pending ? buildPanelStopButton(isPanelEntryStoppable(agentId, latest)) : '';

    const settingsButton = state.agent
        ? `<button type="button" class="ica--cdash-action" data-action="panel-edit" title="Open this companion's full editor" aria-label="Open full editor"${lockedAttribute}><i class="fa-solid fa-gear"></i></button>`
        : '';
    const windowButton = state.agent
        ? `<button type="button" class="ica--cdash-action" data-action="panel-open-window" title="Open a floating window that stays beside the chat" aria-label="Open floating window"${lockedAttribute}><i class="fa-solid fa-window-restore"></i></button>`
        : '';
    const runLatestButton = state.agent
        ? `<button type="button" class="ica--cdash-action" data-action="panel-run-latest" title="Run this companion on the latest assistant reply" aria-label="Run companion"${runDisabled}><i class="fa-solid fa-play"></i></button>`
        : '';
    const hiddenTitle = isHidden ? 'Unhide this companion' : 'Hide this companion (skipped on auto-trigger)';
    const hiddenLabel = isHidden ? 'Unhide companion' : 'Hide companion';
    const hiddenIcon = isHidden ? 'fa-eye-slash' : 'fa-eye';
    const hiddenButton = `<button type="button" class="ica--cdash-action" data-action="panel-hide" title="${hiddenTitle}" aria-label="${hiddenLabel}"${lockedAttribute}><i class="fa-solid ${hiddenIcon}"></i></button>`;
    // Orphaned results have no agent to persist an order onto, so they get no drag handle.
    const dragHandleButton = state.agent
        ? `<button type="button" class="ica--cdash-action ica--tpanel-drag-handle" title="Drag to reorder (arrow keys nudge)" aria-label="Reorder companion"${lockedAttribute}><i class="fa-solid fa-grip-vertical"></i></button>`
        : '';

    if (state.agent && isDiceRollerAgent(state.agent)) {
        // Hidden, it keeps only its header like the other hidden companions, and
        // leaves no host for the roller to move into.
        const diceBody = isHidden
            ? ''
            : `
                <p class="ica--tpanel-dice-hint">Roll here. Add to message puts the result in the box; Send puts it in the story for the next reply to treat as settled.</p>
                ${buildDiceCompanionHostHtml({ agentId, surface: 'panel' })}`;
        return `
            <section class="ica--tpanel-agent ica--tpanel-agent--dice" data-agent-id="${escapeHtml(agentId)}" data-hidden="${isHidden}" data-search-text="${searchText}">
                <div class="ica--tpanel-agent-head">
                    <span class="ica--tpanel-agent-name"><i class="fa-solid ${escapeHtml(icon)}"></i><span data-i18n-ignore>${escapeHtml(name)}</span></span>
                    <span class="ica--tpanel-agent-actions">${dragHandleButton}${hiddenButton}${windowButton}${settingsButton}</span>
                </div>${diceBody}
            </section>
        `;
    }

    if (!latest) {
        const emptyLabel = isPlotCompassAgent(state.agent)
            ? translate('Press Save and run to start planning.')
            : isTropeGuardAgent(state.agent)
                ? translate('List the tropes to avoid, then press Save and run.')
                : getCompanionConfig(state.agent).trigger === 'manual'
                    ? translate('No state yet. It will appear after the next reply you run it on.', 'scoped.ica.panel_empty_manual')
                    : getAutomaticEmptyLabel();
        return `
            <section class="ica--tpanel-agent" data-agent-id="${escapeHtml(agentId)}" data-hidden="${isHidden}" data-search-text="${searchText}">
                <div class="ica--tpanel-agent-head">
                    <span class="ica--tpanel-agent-name"><i class="fa-solid ${escapeHtml(icon)}"></i><span data-i18n-ignore>${escapeHtml(name)}</span></span>
                    <span class="ica--tpanel-agent-actions">${dragHandleButton}${hiddenButton}${runLatestButton}${windowButton}${settingsButton}</span>
                </div>
                <div class="ica--cdash-empty" data-i18n-ignore>${escapeHtml(emptyLabel)}</div>
                ${buildPanelEntryControls(state)}
                ${buildCompanionQuickControlsHtml(state.agent, { scope: 'panel', displayAgentName: panelHooks?.displayAgentName })}
            </section>
        `;
    }

    const shownHistory = state.history.slice(0, panelHistoryShown.get(agentId) ?? 0);
    const hiddenHistoryCount = state.history.length - shownHistory.length;
    const historyHtml = state.history.length > 0
        ? `
            <details class="ica--tpanel-history" data-history-agent-id="${escapeHtml(agentId)}">
                <summary data-i18n-ignore>${escapeHtml(formatLocaleSlots(translate('Previous states (${0})', 'scoped.ica.previous_states'), state.history.length))}</summary>
                ${shownHistory.map(entry => `
                    <div class="ica--tpanel-history-entry" data-message-index="${entry.messageIndex}" data-host-hidden="${Boolean(entry.hostHidden)}">
                        <div class="ica--tpanel-history-head">
                            <span>${entry.opening ? 'Before the conversation' : `Message #${entry.messageIndex}`}</span>
                            ${buildAbsorbedPillHtml(entry)}
                            ${buildModelPillHtml(entry.result)}
                            ${buildCompanionTokenUsagePillsHtml(entry.result)}
                            ${canSendToLorebook && String(entry.result?.status ?? 'done') === 'done' ? '<button type="button" class="ica--cdash-action" data-action="panel-send-to-lorebook" title="Send this state to the attached lorebook" aria-label="Send history entry to lorebook"><i class="fa-solid fa-book-medical"></i></button>' : ''}
                            ${entry.opening ? '' : '<button type="button" class="ica--cdash-action" data-action="panel-edit-note" title="Edit this state\'s text" aria-label="Edit history entry"><i class="fa-solid fa-pen-to-square"></i></button>'}
                        </div>
                        <div class="ica--tpanel-agent-body">${buildPanelEntryBody(agentId, entry)}</div>
                    </div>
                `).join('')}
                ${shownHistory.length > 0 && hiddenHistoryCount > 0 ? `
                    <div class="ica--tpanel-history-more">
                        <span data-i18n-ignore>${escapeHtml(formatLocaleSlots(translate('Showing ${0} of ${1}', 'scoped.ica.panel_history_count'), shownHistory.length, state.history.length))}</span>
                        <button type="button" class="menu_button" data-action="panel-history-more">Show older notes</button>
                    </div>` : ''}
            </details>
        `
        : '';

    // A hidden host cannot be re-run: runSingleCompanionAgent rejects system messages, so the
    // rerun controls would silently do nothing. Editing the stored text and jumping still work.
    const rerunButtons = latest.opening || latest.hostHidden || !state.agent
        ? ''
        : `
                    <button type="button" class="ica--cdash-action" data-action="panel-regenerate" title="Write this note again from the message it came from" aria-label="Write note again"${runDisabled}><i class="fa-solid fa-rotate-right"></i></button>
                    <button type="button" class="ica--cdash-action" data-action="panel-fix" title="Write this note again with strict format rules (use when the model wrote roleplay instead)" aria-label="Fix note format"${runDisabled}><i class="fa-solid fa-wrench"></i></button>`;

    return `
        <section class="ica--tpanel-agent" data-agent-id="${escapeHtml(agentId)}" ${latest.preview ? 'data-roleplay-draft="true"' : `data-message-index="${latest.messageIndex}"`} data-hidden="${isHidden}" data-host-hidden="${Boolean(latest.hostHidden)}" data-search-text="${searchText}">
            <div class="ica--tpanel-agent-head">
                <span class="ica--tpanel-agent-name"><i class="fa-solid ${escapeHtml(icon)}"></i><span data-i18n-ignore>${escapeHtml(name)}</span></span>
                <span class="ica--tpanel-agent-when">${latest.preview ? 'Live reply' : latest.opening ? 'Before the conversation' : `#${latest.messageIndex}`}</span>
                ${buildAbsorbedPillHtml(latest)}
                ${buildModelPillHtml(latest.result)}
                ${buildCompanionTokenUsagePillsHtml(latest.result)}
                <span class="ica--tpanel-agent-actions">
                    ${stopButton}
                    ${dragHandleButton}
                    ${hiddenButton}
                    ${runLatestButton}${rerunButtons}
                    ${canSendToLorebook && ['done', 'pending'].includes(String(latest.result?.status ?? 'done')) ? `<button type="button" class="ica--cdash-action" data-action="panel-send-to-lorebook" title="Send this state to the attached lorebook" aria-label="Send state to lorebook"${lockedAttribute}><i class="fa-solid fa-book-medical"></i></button>` : ''}
                    ${latest.opening ? '' : `<button type="button" class="ica--cdash-action" data-action="panel-edit-note" title="Edit this note by hand (for example, type your Plot Compass objective)" aria-label="Edit note"${lockedAttribute}><i class="fa-solid fa-pen-to-square"></i></button>`}
                    ${windowButton}
                    ${settingsButton}
                    ${latest.opening ? '' : `<button type="button" class="ica--cdash-action" data-action="panel-jump" title="Scroll to the source message" aria-label="Scroll to source message"${lockedAttribute}><i class="fa-solid fa-comment-dots"></i></button>`}
                </span>
            </div>
            <div class="ica--tpanel-agent-body">${buildPanelEntryBody(agentId, latest)}</div>
            ${latest.preview ? '' : buildPanelEntryControls(state)}
            ${latest.preview ? '' : buildCompactionButton(state)}
            ${buildCompanionQuickControlsHtml(state.agent, { scope: 'panel', displayAgentName: panelHooks?.displayAgentName })}
            ${historyHtml}
        </section>
    `;
}

/** Only messages actually supplied to this summary can be replaced by it. */
function buildCompactionButton(state) {
    const isMemoryShard = state.agent?.sourceTemplateId === MEMORY_SHARD_TEMPLATE_ID
        || /memory shard/i.test(String(state.agent?.name ?? state.latest?.result?.agentName ?? ''));
    if (!isMemoryShard || !state.latest || state.latest.messageIndex < 1 || state.latest.result?.status !== 'done') {
        return '';
    }

    if (state.latest.hostHidden || getCompanionCoveredMessageIndices(state.latest.messageIndex, state.agentId ?? state.agent?.id).length === 0) {
        return '';
    }

    return `
        <button type="button" class="menu_button menu_button_icon ica--tpanel-compact" data-action="panel-hide-before" title="Exclude only the unchanged messages included in this summary from prompts.">
            <i class="fa-solid fa-broom"></i>
            <span>Hide summarised messages</span>
        </button>
    `;
}

function buildPanelRunButtonHtml({ action, icon, label, title, count = 0, disabled = false, extraClass = '' }) {
    const countHtml = count > 0 ? `<span class="ica--tpanel-action-count">${count}</span>` : '';
    return `<button type="button" class="menu_button menu_button_icon ica--tpanel-run-btn${extraClass}" data-action="${action}" title="${escapeHtml(title)}"${disabled ? ' disabled' : ''}><i class="fa-solid ${icon}" aria-hidden="true"></i><span>${escapeHtml(label)}</span>${countHtml}</button>`;
}

function buildPanelRunButtonsHtml(states = []) {
    const runAllTitle = 'Run every switched-on companion on the latest reply, including those set to run only when you ask';
    // Keep the bar in place while a reply or a note is being written, greyed out, so nothing
    // can start a second run underneath the one in progress.
    if (livePreview?.element.isConnected || states.some(state => state.latest?.result?.status === 'pending')) {
        return `<div class="ica--tpanel-run" role="group" aria-label="Run companions">
            ${buildPanelRunButtonHtml({ action: 'panel-regenerate-all', icon: 'fa-play', label: 'Run all', title: 'Companions are writing; wait or stop them first', disabled: true })}
            ${buildPanelRunButtonHtml({ action: 'panel-run-auto', icon: 'fa-bolt', label: 'Run automatic', title: 'Companions are writing; wait or stop them first', disabled: true })}
        </div>`;
    }
    if (!areAgentsGloballyEnabled()) {
        return `<div class="ica--tpanel-run" role="group" aria-label="Run companions">${buildPanelRunButtonHtml({ action: 'panel-regenerate-all', icon: 'fa-play', label: 'Run all', title: 'Switch Agents on to run companions', disabled: true })}</div>`;
    }

    const automaticCount = getAutomaticCompanionAgents(getLatestAssistantCompanionMessageIndex()).length;
    const retryIndex = getLatestCompanionResultsMessageIndex();
    const retryCount = getRetryableCompanionAgents(retryIndex).length;
    let automaticTitle = 'No automatic companions are ready to run on the latest reply';
    if (automaticCount === 1) {
        automaticTitle = `Run the ${automaticCount} automatic companion on the latest reply`;
    } else if (automaticCount > 1) {
        automaticTitle = `Run the ${automaticCount} automatic companions on the latest reply`;
    }
    const retryTitle = retryCount === 1
        ? `Run the ${retryCount} companion that failed on message #${retryIndex} again`
        : `Run the ${retryCount} companions that failed on message #${retryIndex} again`;

    return `
        <div class="ica--tpanel-run" role="group" aria-label="Run companions">
            ${buildPanelRunButtonHtml({ action: 'panel-regenerate-all', icon: 'fa-play', label: 'Run all', title: runAllTitle })}
            ${buildPanelRunButtonHtml({ action: 'panel-run-auto', icon: 'fa-bolt', label: 'Run automatic', title: automaticTitle, count: automaticCount, disabled: automaticCount === 0 })}
            ${retryCount > 0 ? buildPanelRunButtonHtml({ action: 'panel-retry-failed', icon: 'fa-triangle-exclamation', label: 'Run failed again', title: retryTitle, count: retryCount, extraClass: ' ica--tpanel-retry' }) : ''}
        </div>
    `;
}

function collectPanelActiveAgents() {
    const visible = typeof panelHooks?.getVisibleAgents === 'function'
        ? panelHooks.getVisibleAgents()
        : getAgents();
    return visible
        .filter(agent => agent && !isCompanionAgent(agent) && !isAgentHidden(agent.id))
        .map(agent => ({
            agent,
            enabled: isAgentEnabledForCurrentScope(agent),
            order: Number.isFinite(Number(agent.order)) ? Number(agent.order) : 100,
        }))
        .sort((a, b) => Number(b.enabled) - Number(a.enabled)
            || a.order - b.order
            || String(a.agent.name || '').localeCompare(String(b.agent.name || '')));
}

function getPanelActiveAgentBadge(agent) {
    if (agent?.category === 'tool' || agent?.execution === 'tool') return translate('Tool');
    if (agent?.phase === 'pre' || agent?.phase === 'intercept') return translate('Before reply');
    return translate('After reply');
}

function buildPanelActiveAgentsHtml(entries) {
    const globalNotice = areAgentsGloballyEnabled()
        ? ''
        : `<div class="ica--tpanel-agents-notice"><i class="fa-solid fa-power-off" aria-hidden="true"></i> <span>${t`Agents are switched off globally. Turn them on in Agents settings to run them.`}</span></div>`;

    if (entries.length === 0) {
        return `${globalNotice}<div class="ica--cdash-empty">${t`No prompt or reply agents are set up yet. Add one from the Agents page.`}</div>`;
    }

    const rows = entries.map(({ agent, enabled }) => {
        const name = (panelHooks?.displayAgentName?.(agent) ?? agent.name) || translate('Untitled Agent');
        const action = enabled
            ? translate('Disable ${0}', 'scoped.ica.panel_disable_agent', { fallbackKey: 'Disable ${0}' })
            : translate('Enable ${0}', 'scoped.ica.panel_enable_agent', { fallbackKey: 'Enable ${0}' });
        const badge = getPanelActiveAgentBadge(agent);
        return `
            <div class="ica--tpanel-agent-toggle-row${enabled ? ' is-enabled' : ''}" data-active-agent-id="${escapeHtml(agent.id)}">
                <div class="ica--tpanel-agent-toggle-meta">
                    <span class="ica--tpanel-agent-toggle-name" data-i18n-ignore>${escapeHtml(name)}</span>
                    <span class="ica--tpanel-agent-toggle-badge">${escapeHtml(badge)}</span>
                </div>
                <button type="button" class="ica--tpanel-agent-toggle${enabled ? ' is-enabled' : ''}" data-action="panel-toggle-agent" data-agent-id="${escapeHtml(agent.id)}" aria-pressed="${enabled}" aria-label="${escapeHtml(formatLocaleSlots(action, name))}" title="${escapeHtml(enabled ? translate('Disable agent') : translate('Enable agent'))}" data-i18n-ignore>
                    <i class="fa-solid ${enabled ? 'fa-toggle-on' : 'fa-toggle-off'}" aria-hidden="true"></i>
                    <span>${escapeHtml(enabled ? translate('On') : translate('Off'))}</span>
                </button>
            </div>
        `;
    }).join('');

    return `${globalNotice}<div class="ica--tpanel-agents-list">${rows}</div>`;
}

export function buildPanelHtml() {
    const states = collectPanelAgentStates();
    const activeAgents = collectPanelActiveAgents();
    const enabledActiveCount = activeAgents.filter(entry => entry.enabled).length;
    const isCompanionsTab = panelActiveTab !== 'agents';
    const { minWidth, maxWidth, width } = typeof getCompanionPanelWidthMetrics === 'function'
        ? getCompanionPanelWidthMetrics()
        : { minWidth: 320, maxWidth: 920, width: 420 };
    const body = states.length > 0
        ? states.map(buildPanelAgentSection).join('')
        : '<div class="ica--cdash-empty">No companion agents are enabled and no tracked state is stored in this chat yet. Convert a tracker to companion execution or enable a companion to see its state here.</div>';
    const runButtonsHtml = buildPanelRunButtonsHtml(states);

    return `
        <div class="ica--tpanel-resizer" data-role="panel-resizer" role="separator" aria-orientation="vertical" aria-label="${escapeHtml(t`Resize Companions`)}" tabindex="0" aria-valuemin="${minWidth}" aria-valuemax="${maxWidth}" aria-valuenow="${width}"></div>
        <div class="ica--tpanel-header">
            <span class="ica--tpanel-title"><i class="fa-solid fa-cat"></i> Companions</span>
            <span class="ica--tpanel-agent-actions">
                <button type="button" class="ica--cdash-action${panelLocked ? ' is-active' : ''}" data-action="panel-lock" title="${panelLocked ? 'Unlock panel auto-close' : 'Keep panel open until unlocked'}" aria-label="${panelLocked ? 'Unlock panel' : 'Lock panel'}" aria-pressed="${panelLocked}"><i class="fa-solid ${panelLocked ? 'fa-lock' : 'fa-lock-open'}"></i></button>
                ${panelLauncher === 'handle' ? '<button type="button" class="ica--cdash-action" data-action="panel-hide-handle" title="Hide the floating button" aria-label="Hide the floating button"><i class="fa-solid fa-eye-slash"></i></button>' : ''}
                <button type="button" class="ica--cdash-action" data-action="panel-close" title="Close panel" aria-label="Close panel"><i class="fa-solid fa-xmark"></i></button>
                <button type="button" class="ica--cdash-action neco-window-menu-button" data-action="panel-window-menu" title="${escapeHtml(t`Window options for ${t`Companions`}`)}" aria-label="${escapeHtml(t`Window options for ${t`Companions`}`)}" aria-haspopup="menu" aria-expanded="false"><i class="fa-solid fa-ellipsis-vertical"></i></button>
            </span>
        </div>
        <div class="ica--tpanel-tabs" role="tablist" aria-label="${escapeHtml(t`Companion panel views`)}">
            <button type="button" class="ica--tpanel-tab${isCompanionsTab ? ' is-active' : ''}" role="tab" data-action="panel-tab" data-panel-tab="companions" aria-selected="${isCompanionsTab}" aria-controls="ica--tpanel-results">${t`Companions`}</button>
            <button type="button" class="ica--tpanel-tab${!isCompanionsTab ? ' is-active' : ''}" role="tab" data-action="panel-tab" data-panel-tab="agents" aria-selected="${!isCompanionsTab}" aria-controls="ica--tpanel-active-agents">${t`Active agents`} <span class="ica--tpanel-tab-count">${enabledActiveCount}/${activeAgents.length}</span></button>
        </div>
        <div class="ica--tpanel-search"${isCompanionsTab ? '' : ' hidden'}>
            <label for="ica--tpanel-search">${t`Search companions and notes`}</label>
            <div class="ica--tpanel-search-row">
                <input id="ica--tpanel-search" type="search" class="text_pole" data-role="panel-search" value="${escapeHtml(panelSearchQuery)}" placeholder="${escapeHtml(t`Name or latest note…`)}" autocomplete="off" aria-controls="ica--tpanel-results">
                <button type="button" class="menu_button ica--tpanel-search-clear" data-action="panel-search-clear" aria-label="${escapeHtml(t`Clear companion search`)}" title="${escapeHtml(t`Clear companion search`)}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <small data-role="panel-search-status" role="status" aria-live="polite"></small>
        </div>
        <div class="ica--tpanel-runbar-slot"${isCompanionsTab ? '' : ' hidden'}>${runButtonsHtml}</div>
        <div class="ica--tpanel-body" id="ica--tpanel-results" role="tabpanel"${isCompanionsTab ? '' : ' hidden'}>${body}</div>
        <div class="ica--tpanel-agents-body" id="ica--tpanel-active-agents" role="tabpanel"${!isCompanionsTab ? '' : ' hidden'}>${buildPanelActiveAgentsHtml(activeAgents)}</div>
        <div class="ica--cdash-empty" data-role="panel-search-empty" hidden>${t`No companions match. Try another name or clear the search.`}</div>
        <div class="ica--tpanel-jump" data-role="panel-jump" role="group" aria-label="${escapeHtml(t`Jump through the panel`)}" hidden>
            <button type="button" class="ica--tpanel-jump-btn" data-action="panel-scroll-top" title="${escapeHtml(t`Jump to top`)}" aria-label="${escapeHtml(t`Jump to top`)}" aria-disabled="true"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>
            <button type="button" class="ica--tpanel-jump-btn" data-action="panel-scroll-bottom" title="${escapeHtml(t`Jump to bottom`)}" aria-label="${escapeHtml(t`Jump to bottom`)}"><i class="fa-solid fa-arrow-down" aria-hidden="true"></i></button>
        </div>
    `;
}

// Within this many pixels of an end, the matching jump button has nothing left to do.
const PANEL_JUMP_EDGE_SLACK = 4;
let panelJumpFrame = 0;
let panelJumpResizeObserver = null;
let stopPanelBottomFollow = null;

function shouldReducePanelMotion() {
    return Boolean(document.body?.classList?.contains('reduced-motion')
        || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

function getCompanionPanelNode() {
    return document.getElementById?.('ica--tracker-panel') ?? $('#ica--tracker-panel')[0] ?? null;
}

function getPanelAgentSections(panel) {
    return Array.from(panel?.querySelectorAll?.(PANEL_ANCHOR_OPTIONS.messageSelector) ?? []);
}

function getPanelSectionAgentId(section) {
    return section?.getAttribute?.(PANEL_ANCHOR_OPTIONS.keyAttribute) || section?.dataset?.agentId || '';
}

function isPanelSectionFiltered(section) {
    return Boolean(section?.classList?.contains?.('displayNone'));
}

function isPanelSectionHidden(section) {
    return section?.getAttribute?.('data-hidden') === 'true';
}

function isPanelSectionCacheable(section) {
    if (!section || !getPanelSectionAgentId(section)) {
        return false;
    }
    if (isPanelSectionFiltered(section) || isPanelSectionHidden(section)) {
        return false;
    }
    if (section.querySelector?.('.ica--companion-pending')) {
        return false;
    }
    return true;
}

function isPanelSectionRendered(section, panelRect) {
    if (!section) {
        return false;
    }
    if (section.classList?.contains?.(HYDRATED_CARD_CLASS)) {
        return true;
    }
    const child = section.firstElementChild;
    if (typeof child?.checkVisibility === 'function') {
        try {
            return child.checkVisibility({ contentVisibilityAuto: true });
        } catch {
            // Fall back to viewport geometry when the browser rejects the options object.
        }
    }
    if (!panelRect || typeof section.getBoundingClientRect !== 'function') {
        return true;
    }
    const rect = section.getBoundingClientRect();
    if (!rect || !(rect.height > 0)) {
        return false;
    }
    return rect.bottom > panelRect.top && rect.top < panelRect.bottom;
}

// contain-intrinsic-block-size sets the content-box block size (even under box-sizing: border-box),
// so subtract vertical padding and borders to match the rendered border-box height exactly.
function measureCardContentBlockSize(section) {
    if (!section || typeof section.getBoundingClientRect !== 'function') {
        return 0;
    }
    const rect = section.getBoundingClientRect();
    const borderBoxHeight = Number(rect?.height) || 0;
    if (!(borderBoxHeight > 0)) {
        return 0;
    }
    const contentHeight = borderBoxHeight - measureCardChromeBlockSize(section);
    return contentHeight > 0 ? Math.round(contentHeight * 100) / 100 : 0;
}

function measureCardChromeBlockSize(section) {
    if (!section || typeof globalThis.getComputedStyle !== 'function') {
        return 0;
    }
    try {
        const style = globalThis.getComputedStyle(section);
        if (!style) {
            return 0;
        }
        return (Number.parseFloat(style.paddingTop) || 0)
            + (Number.parseFloat(style.paddingBottom) || 0)
            + (Number.parseFloat(style.borderTopWidth) || 0)
            + (Number.parseFloat(style.borderBottomWidth) || 0);
    } catch {
        // Ignore stubbed nodes that are not real DOM elements.
        return 0;
    }
}

function setCardIntrinsicBlockSize(section, contentHeight) {
    if (!section?.style || !(contentHeight > 0)) {
        return;
    }
    const value = `auto ${contentHeight}px`;
    if (typeof section.style.setProperty === 'function') {
        if (section.style.getPropertyValue?.('contain-intrinsic-block-size') !== value) {
            section.style.setProperty('contain-intrinsic-block-size', value);
        }
    } else if (section.style.containIntrinsicBlockSize !== value) {
        section.style.containIntrinsicBlockSize = value;
    }
}

function clearCardIntrinsicBlockSize(section) {
    if (!section?.style) {
        return;
    }
    if (typeof section.style.removeProperty === 'function') {
        if (section.style.getPropertyValue?.('contain-intrinsic-block-size')) {
            section.style.removeProperty('contain-intrinsic-block-size');
        }
    } else if (section.style.containIntrinsicBlockSize !== undefined) {
        delete section.style.containIntrinsicBlockSize;
    }
}

function isSamePanelChat(chatId) {
    const chatKey = typeof chatId === 'string' || typeof chatId === 'number' ? String(chatId) : '';
    const same = chatKey !== '' && chatKey === panelChatKey;
    panelChatKey = chatKey;
    return same;
}

function clearPanelCardHeightCache(panel = getCompanionPanelNode()) {
    panelCardHeightCache.clear();
    panelPendingMeasuredCards.clear();
    panelHeightCacheWidth = 0;
    panelScrollTrackAnchor = null;
    setPanelOverflowAnchorDisabled(panel, false);
    for (const section of getPanelAgentSections(panel)) {
        clearCardIntrinsicBlockSize(section);
    }
}

function syncPanelHeightCacheWidth(panel) {
    const width = Number(panel?.clientWidth) || 0;
    if (!(width > 0)) {
        return false;
    }
    if (panelHeightCacheWidth > 0 && Math.abs(width - panelHeightCacheWidth) > 1) {
        panelCardHeightCache.clear();
        panelPendingMeasuredCards.clear();
        panelScrollTrackAnchor = null;
        for (const section of getPanelAgentSections(panel)) {
            clearCardIntrinsicBlockSize(section);
            if (panelOpen && section.classList?.contains?.(HYDRATED_CARD_CLASS) && isPanelSectionCacheable(section)) {
                panelPendingMeasuredCards.add(section);
            }
        }
        panelHeightCacheWidth = width;
        return true;
    }
    panelHeightCacheWidth = width;
    return false;
}

function cachePanelSectionHeight(section, { applyIntrinsic = true } = {}) {
    if (!isPanelSectionCacheable(section)) {
        return 0;
    }
    const agentId = getPanelSectionAgentId(section);
    const contentHeight = measureCardContentBlockSize(section);
    if (!(contentHeight > 0)) {
        return 0;
    }
    panelCardHeightCache.set(agentId, contentHeight);
    if (applyIntrinsic) {
        setCardIntrinsicBlockSize(section, contentHeight);
    }
    return contentHeight;
}

function flushPendingMeasuredCards() {
    if (panelPendingMeasuredCards.size === 0) {
        return;
    }
    for (const section of panelPendingMeasuredCards) {
        if (section?.isConnected !== false && isPanelSectionCacheable(section) && section.classList?.contains?.(HYDRATED_CARD_CLASS)) {
            cachePanelSectionHeight(section, { applyIntrinsic: true });
        }
    }
    panelPendingMeasuredCards.clear();
}

// Safari / WebKit either lacks CSS overflow-anchor or only partially anchors when
// off-screen content-visibility: auto cards above the viewport unlock during scroll.
function needsManualOverflowAnchor() {
    if (globalThis.CSS?.supports && !globalThis.CSS.supports('overflow-anchor', 'auto')) {
        return true;
    }
    if (globalThis.document?.body?.classList?.contains?.('safari')) {
        return true;
    }
    const ua = String(globalThis.navigator?.userAgent || '');
    return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|Android/i.test(ua);
}

function setPanelOverflowAnchorDisabled(panel, disabled) {
    if (!panel?.style) {
        return;
    }
    if (disabled) {
        if (typeof panel.style.setProperty === 'function') {
            panel.style.setProperty('overflow-anchor', 'none');
        } else {
            panel.style.overflowAnchor = 'none';
        }
    } else if (typeof panel.style.removeProperty === 'function') {
        panel.style.removeProperty('overflow-anchor');
    } else {
        delete panel.style.overflowAnchor;
    }
}

// WebKit's own anchoring also misses growth above the viewport once every card is drawn (late images,
// the dice widget), so the manual correction stays on for as long as the panel is open.
function capturePanelScrollTrackAnchor(panel) {
    if (!needsManualOverflowAnchor() || !panelOpen || !panel) {
        panelScrollTrackAnchor = null;
        setPanelOverflowAnchorDisabled(panel, false);
        return null;
    }
    setPanelOverflowAnchorDisabled(panel, true);
    const panelRect = typeof panel.getBoundingClientRect === 'function' ? panel.getBoundingClientRect() : null;
    if (!panelRect || !(panelRect.height > 0)) {
        panelScrollTrackAnchor = null;
        return null;
    }
    const scrollTop = Number(panel.scrollTop) || 0;
    let firstVisible = null;
    let firstFullyTopVisible = null;
    for (const section of getPanelAgentSections(panel)) {
        if (isPanelSectionFiltered(section) || typeof section.getBoundingClientRect !== 'function') {
            continue;
        }
        const rect = section.getBoundingClientRect();
        if (!rect || !(rect.height > 0) || rect.bottom <= panelRect.top || rect.top >= panelRect.bottom) {
            continue;
        }
        if (!firstVisible) {
            firstVisible = { section, rect };
        }
        if (rect.top >= panelRect.top) {
            firstFullyTopVisible = { section, rect };
            break;
        }
    }
    // Prefer a card whose top edge starts inside the viewport so an expanding card peeking
    // into the top edge cannot grow downward without shifting the tracked position.
    const chosen = firstFullyTopVisible || firstVisible;
    const messageId = chosen ? getPanelSectionAgentId(chosen.section) : '';
    if (!messageId) {
        panelScrollTrackAnchor = null;
        return null;
    }
    const edge = firstFullyTopVisible ? 'top' : 'bottom';
    const edgeOffset = edge === 'bottom'
        ? chosen.rect.bottom - panelRect.top
        : chosen.rect.top - panelRect.top;
    panelScrollTrackAnchor = {
        messageId,
        edge,
        contentPos: edgeOffset + scrollTop,
        scrollTop,
    };
    return panelScrollTrackAnchor;
}

function compensateManualScrollAnchor(panel) {
    if (!needsManualOverflowAnchor() || !panelOpen || !panel || panelHydrationMutating) {
        return false;
    }
    if (stopPanelBottomFollow || panelDragActive || panelResizeActive) {
        panelScrollTrackAnchor = null;
        return false;
    }
    verifyPanelScrollWrite(panel);
    const scrollTop = Number(panel.scrollTop) || 0;
    if (scrollTop <= 1) {
        capturePanelScrollTrackAnchor(panel);
        return false;
    }
    const tracked = panelScrollTrackAnchor;
    if (!tracked?.messageId) {
        capturePanelScrollTrackAnchor(panel);
        return false;
    }
    const target = getPanelAgentSections(panel)
        .find(section => getPanelSectionAgentId(section) === tracked.messageId);
    if (!target || isPanelSectionFiltered(target) || typeof target.getBoundingClientRect !== 'function' || typeof panel.getBoundingClientRect !== 'function') {
        capturePanelScrollTrackAnchor(panel);
        return false;
    }
    const panelRect = panel.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (!panelRect || !targetRect || !(targetRect.height > 0)) {
        capturePanelScrollTrackAnchor(panel);
        return false;
    }
    // Skip compensation after large scrollbar teleports so distant cards do not pull the reader back.
    const maxLocalDelta = Math.max((Number(panelRect.height) || 0) * 2.5, 1600);
    if (Math.abs(scrollTop - tracked.scrollTop) > maxLocalDelta) {
        capturePanelScrollTrackAnchor(panel);
        return false;
    }
    const edgeOffset = tracked.edge === 'bottom'
        ? targetRect.bottom - panelRect.top
        : targetRect.top - panelRect.top;
    const currentContentPos = edgeOffset + scrollTop;
    const delta = currentContentPos - tracked.contentPos;
    if (Math.abs(delta) >= 1) {
        // Already owing a correction the browser refused mid-gesture: add to it rather than fight the finger again.
        if (panelPendingScrollShift && isPanelReaderScrolling()) {
            holdPanelScrollShift(delta, scrollTop);
            capturePanelScrollTrackAnchor(panel);
            return false;
        }
        const maxScroll = Math.max(0, (Number(panel.scrollHeight) || 0) - (Number(panel.clientHeight) || 0));
        const nextScrollTop = Math.max(0, Math.min(maxScroll, scrollTop + delta));
        if (Math.abs(nextScrollTop - scrollTop) >= 0.5) {
            writePanelScrollCorrection(panel, scrollTop, nextScrollTop);
            capturePanelScrollTrackAnchor(panel);
            return true;
        }
    }
    capturePanelScrollTrackAnchor(panel);
    return false;
}

/**
 * Writes a layout correction. iOS can ignore a programmatic scroll while the finger owns the scroll,
 * either at once or by overriding it on the next frame; the refused part is held, not lost, and lands
 * when the reader stops. The tracked point is recaptured from the layout either way, so it never treats
 * an uncorrected position as already corrected.
 */
function writePanelScrollCorrection(panel, scrollTop, nextScrollTop) {
    panel.scrollTop = nextScrollTop;
    const applied = Number(panel.scrollTop) || 0;
    const wanted = nextScrollTop - scrollTop;
    const missed = nextScrollTop - applied;
    if (Math.abs(missed) > 1) {
        holdPanelScrollShift(missed, applied);
    }
    if (Math.abs(applied - scrollTop) >= 0.5) {
        panelProgrammaticScrollTop = applied;
    }
    panelScrollWriteCheck = isPanelTouchScrolling() && Math.abs(missed) <= 1
        ? { previous: scrollTop, expected: applied, delta: wanted }
        : null;
    if (panelScrollWriteCheck && typeof globalThis.requestAnimationFrame === 'function') {
        globalThis.requestAnimationFrame(() => verifyPanelScrollWrite(panel));
    }
}

/** On the frame or scroll after a write during a touch, checks whether the browser undid it. */
function verifyPanelScrollWrite(panel) {
    const check = panelScrollWriteCheck;
    if (!check || !panel) {
        return;
    }
    panelScrollWriteCheck = null;
    const current = Number(panel.scrollTop) || 0;
    if (Math.abs(current - check.expected) <= 1) {
        return;
    }
    if (Math.abs(current - check.previous) < Math.abs(current - check.expected)) {
        holdPanelScrollShift(check.delta, current);
    }
}

function holdPanelScrollShift(delta, scrollTop) {
    panelPendingScrollShift = {
        delta: (panelPendingScrollShift?.delta || 0) + delta,
        scrollTop,
    };
    schedulePanelScrollSettled();
}

function applyPendingPanelScrollShift(panel) {
    const pending = panelPendingScrollShift;
    panelPendingScrollShift = null;
    panelScrollWriteCheck = null;
    if (!pending || !panel || !panelOpen || !(Math.abs(pending.delta) >= 0.5)) {
        return false;
    }
    const scrollTop = Number(panel.scrollTop) || 0;
    const panelHeight = Number(panel.clientHeight) || 0;
    // After a long fling the shifted cards are far away; moving the reader for them would be the jump.
    if (Math.abs(scrollTop - pending.scrollTop) > Math.max(panelHeight * 2.5, 1600)) {
        capturePanelScrollTrackAnchor(panel);
        return false;
    }
    const maxScroll = Math.max(0, (Number(panel.scrollHeight) || 0) - panelHeight);
    const nextScrollTop = Math.max(0, Math.min(maxScroll, scrollTop + pending.delta));
    if (Math.abs(nextScrollTop - scrollTop) >= 0.5) {
        panel.scrollTop = nextScrollTop;
        panelProgrammaticScrollTop = Number(panel.scrollTop) || 0;
    }
    capturePanelScrollTrackAnchor(panel);
    return true;
}

function snapshotRenderedPanelCardHeights(panel, { applyIntrinsic = true, unhydrate = false } = {}) {
    if (!panel) {
        return;
    }
    const panelRect = typeof panel.getBoundingClientRect === 'function' ? panel.getBoundingClientRect() : null;
    for (const section of getPanelAgentSections(panel)) {
        if (isPanelSectionCacheable(section) && isPanelSectionRendered(section, panelRect)) {
            cachePanelSectionHeight(section, { applyIntrinsic });
        } else if (applyIntrinsic && isPanelSectionHidden(section)) {
            clearCardIntrinsicBlockSize(section);
        } else if (applyIntrinsic) {
            const cached = panelCardHeightCache.get(getPanelSectionAgentId(section));
            if (cached > 0) {
                setCardIntrinsicBlockSize(section, cached);
            }
        }
        if (unhydrate) {
            section.classList?.remove?.(HYDRATED_CARD_CLASS);
        }
    }
}

function applyCachedCardIntrinsicHeights(panel) {
    if (!panel) {
        return;
    }
    for (const section of getPanelAgentSections(panel)) {
        if (isPanelSectionHidden(section)) {
            clearCardIntrinsicBlockSize(section);
            continue;
        }
        const cached = panelCardHeightCache.get(getPanelSectionAgentId(section));
        if (cached > 0) {
            setCardIntrinsicBlockSize(section, cached);
        }
    }
}

function resolvePanelAnchorCandidate(panel, anchor) {
    if (!panel || !anchor?.messageId) {
        return null;
    }
    const sections = getPanelAgentSections(panel);
    let candidate = anchor;
    while (candidate?.messageId) {
        const target = sections.find(section => getPanelSectionAgentId(section) === candidate.messageId);
        if (target && !isPanelSectionFiltered(target)) {
            return { anchor: candidate, element: target };
        }
        candidate = candidate.fallback || null;
    }
    return null;
}

function getEffectivePanelAnchor(panel, anchor) {
    const resolved = resolvePanelAnchorCandidate(panel, anchor);
    if (!resolved) {
        return null;
    }
    const { anchor: matched, element } = resolved;
    let offsetTop = matched.offsetTop;
    // When the reader was scrolled inside a tall card that later became much shorter,
    // restoring the old deep negative offset pushes the card mostly or wholly above
    // the viewport. Keep the card in view only when the old offset would leave less
    // than half of the card (and less than half of what was visible before) on screen.
    if (offsetTop < 0 && Number.isFinite(matched.visibleBottom) && matched.visibleBottom > 0) {
        const cardHeight = element.getBoundingClientRect?.().height || 0;
        if (cardHeight > 0) {
            const visibleAfterRestore = offsetTop + cardHeight;
            const minHealthyVisible = Math.min(cardHeight * 0.5, matched.visibleBottom * 0.5);
            if (visibleAfterRestore < minHealthyVisible) {
                offsetTop = Math.min(0, matched.visibleBottom - cardHeight);
            }
        }
    }
    return {
        messageId: matched.messageId,
        offsetTop,
    };
}

function restorePanelAnchor(panel, anchor) {
    const effective = getEffectivePanelAnchor(panel, anchor);
    if (!effective) {
        return false;
    }
    const before = Number(panel.scrollTop) || 0;
    const restored = restoreVisibleMessageAnchor(panel, effective, PANEL_ANCHOR_OPTIONS);
    const after = Number(panel.scrollTop) || 0;
    if (Math.abs(after - before) >= 0.5) {
        panelProgrammaticScrollTop = after;
    }
    return restored;
}

/**
 * Picks the card the reader is actually viewing so a peeking card above or below
 * does not hijack the reopen position when notes change height while closed.
 * Keeps a neighbouring visible card as a fallback if the primary card disappears.
 */
function capturePanelReopenAnchor(panel) {
    if (!panel || typeof panel.getBoundingClientRect !== 'function' || typeof panel.querySelectorAll !== 'function') {
        return captureVisibleMessageAnchor(panel, PANEL_ANCHOR_OPTIONS);
    }
    const panelRect = panel.getBoundingClientRect();
    if (!(panelRect?.height > 0)) {
        return captureVisibleMessageAnchor(panel, PANEL_ANCHOR_OPTIONS);
    }

    const visible = [];
    for (const section of panel.querySelectorAll(PANEL_ANCHOR_OPTIONS.messageSelector)) {
        if (isPanelSectionFiltered(section)) {
            continue;
        }
        const rect = section.getBoundingClientRect?.();
        if (!rect || rect.height <= 0) {
            continue;
        }
        if (rect.bottom <= panelRect.top) {
            continue;
        }
        if (rect.top >= panelRect.bottom) {
            break;
        }
        const agentId = section.getAttribute(PANEL_ANCHOR_OPTIONS.keyAttribute);
        if (!agentId) {
            continue;
        }
        const offsetTop = rect.top - panelRect.top;
        const visibleTop = Math.max(rect.top, panelRect.top);
        const visibleBottom = Math.min(rect.bottom, panelRect.bottom);
        const visibleHeight = Math.max(0, visibleBottom - visibleTop);
        if (visibleHeight <= 0) {
            continue;
        }
        visible.push({
            messageId: agentId,
            offsetTop,
            visibleBottom: visibleBottom - panelRect.top,
            visibleHeight,
        });
    }

    if (visible.length === 0) {
        return captureVisibleMessageAnchor(panel, PANEL_ANCHOR_OPTIONS);
    }

    const containing = visible[0];
    const firstStartingInView = visible.find(candidate => candidate.offsetTop >= 0) ?? null;
    let primary = containing;
    if (containing.offsetTop < 0 && firstStartingInView) {
        const keepContaining = containing.visibleHeight >= panelRect.height * 0.35
            && containing.visibleHeight > firstStartingInView.visibleHeight;
        if (!keepContaining) {
            primary = firstStartingInView;
        }
    }

    const fallback = primary === containing
        ? (firstStartingInView ?? visible.find(candidate => candidate !== primary) ?? null)
        : containing;

    return {
        messageId: primary.messageId,
        offsetTop: primary.offsetTop,
        visibleBottom: primary.visibleBottom,
        fallback: fallback
            ? {
                messageId: fallback.messageId,
                offsetTop: fallback.offsetTop,
                visibleBottom: fallback.visibleBottom,
            }
            : null,
    };
}

function hasRunningPanelAnimation(panel) {
    if (typeof panel?.getAnimations !== 'function') {
        return false;
    }
    try {
        return panel.getAnimations().some(anim => anim?.playState === 'running');
    } catch {
        return false;
    }
}

function cancelPanelAnchorSettle() {
    if (panelAnchorSettleFrame) {
        globalThis.cancelAnimationFrame?.(panelAnchorSettleFrame);
        panelAnchorSettleFrame = 0;
    }
    panelAnchorSettleState = null;
}

function settleActivePanelAnchor(panel) {
    const state = panelAnchorSettleState;
    if (!state || state.panel !== panel) {
        return false;
    }
    if (!panelOpen || state.generation !== panelHydrationGeneration || !panel.isConnected) {
        cancelPanelAnchorSettle();
        return false;
    }
    if (panelPointerActive || panelDragActive || panelResizeActive || stopPanelBottomFollow || Date.now() < panelUserScrollUntil) {
        cancelPanelAnchorSettle();
        return false;
    }
    const effective = getEffectivePanelAnchor(panel, state.anchor);
    if (!effective) {
        cancelPanelAnchorSettle();
        return false;
    }
    const shift = measureVisibleMessageAnchorShift(panel, effective, PANEL_ANCHOR_OPTIONS);
    if (shift === null) {
        cancelPanelAnchorSettle();
        return false;
    }
    const currentScrollTop = Number(panel.scrollTop) || 0;
    const scrollDelta = currentScrollTop - state.expectedScrollTop;
    let handledLayoutScroll = false;
    if (Math.abs(scrollDelta) > 1) {
        // On a user scroll (scrollbar drag, keyboard scroll), the anchored card
        // shifts by -scrollDelta (so shift + scrollDelta is ~0). On browser
        // scroll-anchoring or maxScroll clamping after layout changes above,
        // shift + scrollDelta reflects the layout change instead.
        if (Math.abs(shift + scrollDelta) <= 2) {
            cancelPanelAnchorSettle();
            return false;
        }
        state.expectedScrollTop = currentScrollTop;
        handledLayoutScroll = true;
    }
    if (Math.abs(shift) >= 0.5) {
        panelHydrationMutating = true;
        try {
            restorePanelAnchor(panel, state.anchor);
        } finally {
            panelHydrationMutating = false;
        }
        state.expectedScrollTop = Number(panel.scrollTop) || 0;
        capturePanelScrollTrackAnchor(panel);
        syncPanelJumpButtons();
        return true;
    }
    return handledLayoutScroll;
}

function schedulePanelAnchorSettle(panel, anchor) {
    cancelPanelAnchorSettle();
    if (!panel || !anchor?.messageId || typeof globalThis.requestAnimationFrame !== 'function') {
        return;
    }
    const state = {
        panel,
        anchor,
        generation: panelHydrationGeneration,
        expectedScrollTop: Number(panel.scrollTop) || 0,
        deadline: Date.now() + PANEL_REOPEN_SETTLE_MAX_MS,
        hydrationDeadline: Date.now() + PANEL_REOPEN_HYDRATION_SETTLE_MAX_MS,
        remainingQuietFrames: PANEL_REOPEN_SETTLE_MIN_FRAMES,
        framesRun: 0,
    };
    panelAnchorSettleState = state;

    const tick = () => {
        panelAnchorSettleFrame = 0;
        if (panelAnchorSettleState !== state) {
            return;
        }
        state.framesRun += 1;
        const corrected = settleActivePanelAnchor(panel);
        if (panelAnchorSettleState !== state) {
            return;
        }
        // Cards above the reader take their real height one by one after the slide, and the browser
        // can paint one of them early. Hold the reading position until they are all in.
        const hydrating = hasUnhydratedPanelCards(panel);
        const withinLimits = hydrating
            ? Date.now() < state.hydrationDeadline
            : state.framesRun < PANEL_REOPEN_SETTLE_MAX_FRAMES && Date.now() < state.deadline;
        if (!withinLimits) {
            cancelPanelAnchorSettle();
            return;
        }
        if (hydrating || hasRunningPanelAnimation(panel)) {
            state.remainingQuietFrames = PANEL_REOPEN_SETTLE_POST_ANIM_FRAMES;
        } else if (corrected) {
            state.remainingQuietFrames = PANEL_REOPEN_SETTLE_POST_ANIM_FRAMES;
        } else {
            state.remainingQuietFrames -= 1;
        }
        if (state.remainingQuietFrames > 0) {
            panelAnchorSettleFrame = globalThis.requestAnimationFrame(tick);
        } else {
            cancelPanelAnchorSettle();
        }
    };

    panelAnchorSettleFrame = globalThis.requestAnimationFrame(tick);
}

function pausePanelHydrationFrame() {
    if (panelHydrationTimer) {
        globalThis.clearTimeout?.(panelHydrationTimer);
        panelHydrationTimer = 0;
    }
    if (panelHydrationFrame) {
        globalThis.cancelAnimationFrame?.(panelHydrationFrame);
        panelHydrationFrame = 0;
    }
    panelHydrationScheduledAt = 0;
}

function stopPanelHydration() {
    panelHydrationGeneration += 1;
    pausePanelHydrationFrame();
    cancelPanelAnchorSettle();
    panelPendingMeasuredCards.clear();
}

function isPanelHydrationPaused() {
    return Boolean(
        !panelOpen
        || panelDragActive
        || pendingPanelReorders > 0
        || panelResizeActive
        || stopPanelBottomFollow
        || panelPointerActive,
    );
}

function hasUnhydratedPanelCards(panel) {
    return getPanelAgentSections(panel).some(section =>
        !isPanelSectionFiltered(section) && !section.classList?.contains?.(HYDRATED_CARD_CLASS));
}

function schedulePanelHydration({ delayMs = 0, resetDelay = false } = {}) {
    if (isPanelHydrationPaused() || typeof globalThis.requestAnimationFrame !== 'function') {
        return;
    }
    const panel = getCompanionPanelNode();
    if (!panel || (!hasUnhydratedPanelCards(panel) && panelPendingMeasuredCards.size === 0)) {
        return;
    }

    const now = Date.now();
    if (resetDelay) {
        panelOpenHydrationEarliestAt = 0;
    }
    const openWaitMs = Math.max(0, panelOpenHydrationEarliestAt - now);
    const waitMs = Math.max(delayMs, panelUserScrollUntil - now, openWaitMs, 0);
    const targetTime = now + waitMs;

    if (!resetDelay) {
        if (waitMs === 0 && panelHydrationFrame) {
            return;
        }
        if (panelHydrationTimer && panelHydrationScheduledAt >= targetTime) {
            return;
        }
    }

    pausePanelHydrationFrame();
    const generation = panelHydrationGeneration;

    const queueFrame = () => {
        if (!panelOpen || generation !== panelHydrationGeneration || isPanelHydrationPaused()) {
            return;
        }
        panelHydrationFrame = globalThis.requestAnimationFrame(() => {
            panelHydrationFrame = 0;
            panelHydrationScheduledAt = 0;
            runPanelHydrationSlice(generation);
        });
    };

    if (waitMs > 0 && typeof globalThis.setTimeout === 'function') {
        panelHydrationScheduledAt = targetTime;
        panelHydrationTimer = globalThis.setTimeout(() => {
            panelHydrationTimer = 0;
            panelHydrationScheduledAt = 0;
            queueFrame();
        }, waitMs);
    } else {
        panelHydrationScheduledAt = now;
        queueFrame();
    }
}

function runPanelHydrationSlice(generation) {
    if (generation !== panelHydrationGeneration || isPanelHydrationPaused()) {
        return;
    }
    const now = Date.now();
    if (now < panelUserScrollUntil) {
        schedulePanelHydration({ delayMs: panelUserScrollUntil - now });
        return;
    }

    const panel = getCompanionPanelNode();
    if (!panel || !panel.isConnected) {
        return;
    }

    syncPanelHeightCacheWidth(panel);
    // Compensate any unanchored upward-scroll expansion before hydration reads or refreshes the tracked anchor.
    compensateManualScrollAnchor(panel);
    flushPendingMeasuredCards();

    const panelRect = typeof panel.getBoundingClientRect === 'function' ? panel.getBoundingClientRect() : null;
    if (!panelRect || !(panelRect.height > 0)) {
        return;
    }

    const sections = getPanelAgentSections(panel);
    const visible = [];
    const below = [];
    const above = [];

    for (const section of sections) {
        if (isPanelSectionFiltered(section) || section.classList?.contains?.(HYDRATED_CARD_CLASS)) {
            continue;
        }
        const rect = typeof section.getBoundingClientRect === 'function' ? section.getBoundingClientRect() : null;
        if (!rect) {
            continue;
        }
        if (rect.bottom > panelRect.top && rect.top < panelRect.bottom) {
            visible.push(section);
        } else if (rect.top >= panelRect.bottom) {
            below.push(section);
        } else {
            above.push(section);
        }
    }

    // Hydrate closest-above first so scrolling upward meets already-measured cards.
    above.reverse();

    const perfNow = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());
    const sliceStart = perfNow();

    panelHydrationMutating = true;
    let promoted = 0;
    let promotedBelow = 0;
    try {
        for (const section of visible) {
            section.classList?.add?.(HYDRATED_CARD_CLASS);
            cachePanelSectionHeight(section, { applyIntrinsic: true });
        }

        // Below-viewport promotions cause 0px scroll shift, so defer measuring them to the
        // next frame to avoid forcing synchronous layout before paint.
        while (below.length > 0 && promotedBelow < PANEL_HYDRATION_BELOW_CARDS_PER_FRAME && promoted < PANEL_HYDRATION_MAX_CARDS_PER_FRAME) {
            if (promoted > 0 && perfNow() - sliceStart >= PANEL_HYDRATION_FRAME_BUDGET_MS) {
                break;
            }
            const section = below.shift();
            section.classList?.add?.(HYDRATED_CARD_CLASS);
            panelPendingMeasuredCards.add(section);
            promoted += 1;
            promotedBelow += 1;
        }

        // Only run above-viewport work on frames with no deferred below-viewport mutation, so
        // synchronous anchor measurement never forces layout on a newly promoted below card.
        while (promotedBelow === 0 && above.length > 0 && promoted < PANEL_HYDRATION_MAX_CARDS_PER_FRAME) {
            if (promoted > 0 && perfNow() - sliceStart >= PANEL_HYDRATION_FRAME_BUDGET_MS) {
                break;
            }
            const section = above.shift();
            const anchor = captureVisibleMessageAnchor(panel, PANEL_ANCHOR_OPTIONS);
            const scrollTopBefore = Number(panel.scrollTop) || 0;
            section.classList?.add?.(HYDRATED_CARD_CLASS);
            cachePanelSectionHeight(section, { applyIntrinsic: true });
            restorePanelAnchor(panel, anchor);
            const scrollTopAfter = Number(panel.scrollTop) || 0;
            if (Math.abs(scrollTopAfter - scrollTopBefore) >= 0.5) {
                panelProgrammaticScrollTop = scrollTopAfter;
            }
            promoted += 1;
        }
    } finally {
        panelHydrationMutating = false;
    }

    if (promoted > 0 || (below.length === 0 && above.length === 0)) {
        capturePanelScrollTrackAnchor(panel);
    }

    if (promoted > 0) {
        schedulePanelJumpSync();
    }

    if (below.length > 0 || above.length > 0 || panelPendingMeasuredCards.size > 0) {
        schedulePanelHydration();
    }
}

// Notes that changed while the panel was closed only reach their new height when the browser
// paints them, a frame or two after opening. Paint the cards on and near the screen now and
// put the reading anchor back after each pass, so the reopened panel lands where it was left.
function hydratePanelCardsNearAnchor(panel, anchor) {
    panelHydrationMutating = true;
    try {
        const resolved = resolvePanelAnchorCandidate(panel, anchor);
        if (resolved?.element && !resolved.element.classList?.contains?.(HYDRATED_CARD_CLASS)) {
            resolved.element.classList?.add?.(HYDRATED_CARD_CLASS);
            cachePanelSectionHeight(resolved.element, { applyIntrinsic: true });
        }
        for (let pass = 0; pass < PANEL_REOPEN_SETTLE_PASSES; pass++) {
            restorePanelAnchor(panel, anchor);
            const panelRect = panel.getBoundingClientRect();
            const margin = panelRect.height;
            let promoted = 0;
            for (const section of getPanelAgentSections(panel)) {
                if (isPanelSectionFiltered(section) || section.classList?.contains?.(HYDRATED_CARD_CLASS)) {
                    continue;
                }
                const rect = section.getBoundingClientRect();
                if (rect.bottom > panelRect.top - margin && rect.top < panelRect.bottom + margin) {
                    section.classList?.add?.(HYDRATED_CARD_CLASS);
                    cachePanelSectionHeight(section, { applyIntrinsic: true });
                    promoted += 1;
                }
            }
            if (promoted === 0) {
                break;
            }
        }
        restorePanelAnchor(panel, anchor);
    } finally {
        panelHydrationMutating = false;
    }
}

function handlePanelScroll() {
    schedulePanelJumpSync();
    const panel = getCompanionPanelNode();
    const currentScrollTop = Number(panel?.scrollTop) || 0;
    if (panelProgrammaticScrollTop !== null && Math.abs(currentScrollTop - panelProgrammaticScrollTop) <= 1.5) {
        panelProgrammaticScrollTop = null;
        capturePanelScrollTrackAnchor(panel);
        return;
    }
    panelProgrammaticScrollTop = null;
    if (stopPanelBottomFollow) {
        return;
    }
    if (panelAnchorSettleState?.panel === panel) {
        if (settleActivePanelAnchor(panel)) {
            return;
        }
        cancelPanelAnchorSettle();
    }
    if (panelPointerActive) {
        panelGestureScrolled = true;
    }
    compensateManualScrollAnchor(panel);
    panelUserScrollUntil = Math.max(panelUserScrollUntil, Date.now() + PANEL_HYDRATION_SCROLL_IDLE_MS);
    if (panelOpen && (hasUnhydratedPanelCards(panel) || panelPendingMeasuredCards.size > 0)) {
        schedulePanelHydration({ delayMs: PANEL_HYDRATION_SCROLL_IDLE_MS });
    }
}

/** A finger, pen or mouse is down in the panel, or it is still scrolling or coasting from one. */
function isPanelReaderScrolling() {
    return panelPointerActive || Date.now() < panelUserScrollUntil;
}

function isPanelTouchScrolling() {
    return panelActiveTouches.size > 0 || (panelGestureTouch && panelGestureScrolled && Date.now() < panelUserScrollUntil);
}

function resetPanelReaderGesture() {
    panelPointerActive = false;
    panelActivePointers.clear();
    panelActiveTouches.clear();
    panelGestureScrolled = false;
    panelGestureTouch = false;
    panelUserScrollUntil = 0;
    panelRenderAfterScroll = false;
    panelPendingScrollShift = null;
    panelScrollWriteCheck = null;
    if (panelScrollSettleTimer) {
        globalThis.clearTimeout?.(panelScrollSettleTimer);
        panelScrollSettleTimer = 0;
    }
    panelScrollSettleDeadline = 0;
}

function getTouchKeys(event) {
    const list = event?.changedTouches;
    if (!list || !(list.length > 0)) {
        return ['touch'];
    }
    return Array.from(list, touch => `touch:${touch?.identifier ?? ''}`);
}

function handlePanelPointerStart(event) {
    if (event?.type === 'touchstart') {
        const live = event.touches?.length > 0 ? new Set(Array.from(event.touches, touch => `touch:${touch?.identifier ?? ''}`)) : null;
        // A touch whose end never reached us is not still down if the browser no longer lists it.
        if (live) {
            for (const key of panelActiveTouches) {
                if (!live.has(key)) panelActiveTouches.delete(key);
            }
        }
        for (const key of getTouchKeys(event)) {
            panelActiveTouches.add(key);
        }
        // Touch events keep going to their first target even if a redraw detaches it, where the page never hears them.
        const target = event.target;
        if (typeof target?.addEventListener === 'function' && target !== globalThis) {
            target.addEventListener('touchend', handlePanelPointerEnd, { passive: true, once: true });
            target.addEventListener('touchcancel', handlePanelPointerEnd, { passive: true, once: true });
        }
    } else {
        panelActivePointers.add(`pointer:${event?.pointerId ?? ''}`);
    }
    if (!panelPointerActive) {
        panelGestureScrolled = false;
        panelGestureTouch = false;
    }
    if (event?.type === 'touchstart' || event?.pointerType === 'touch') {
        panelGestureTouch = true;
    }
    panelPointerActive = true;
    if (panelScrollSettleTimer) {
        globalThis.clearTimeout?.(panelScrollSettleTimer);
        panelScrollSettleTimer = 0;
    }
    panelScrollSettleDeadline = 0;
    cancelPanelAnchorSettle();
    pausePanelHydrationFrame();
}

/**
 * iOS sends pointercancel as soon as a touch turns into a scroll, while the finger is still down,
 * and pointerup or pointercancel from anywhere on the page reaches this listener. Only the end of a
 * pointer or touch that began in the panel counts; a touch stays down until its touchend or touchcancel.
 */
function handlePanelPointerEnd(event) {
    if (!panelPointerActive) {
        return;
    }
    const type = event?.type;
    if (type === 'pointerup' || type === 'pointercancel') {
        if (!panelActivePointers.delete(`pointer:${event?.pointerId ?? ''}`)) {
            return;
        }
    } else if (type === 'touchend' || type === 'touchcancel') {
        const before = panelActiveTouches.size;
        for (const key of getTouchKeys(event)) {
            panelActiveTouches.delete(key);
        }
        if (event?.touches && event.touches.length === 0) {
            panelActiveTouches.clear();
        }
        if (panelActiveTouches.size === before && before > 0) {
            return;
        }
        // The pointer side of a touch can end after its touchend, or not at all after a cancel.
        panelActivePointers.clear();
    } else {
        panelActivePointers.clear();
        panelActiveTouches.clear();
    }
    if (panelActivePointers.size > 0 || panelActiveTouches.size > 0) {
        return;
    }
    panelPointerActive = false;
    if (panelGestureTouch && panelGestureScrolled) {
        panelUserScrollUntil = Math.max(panelUserScrollUntil, Date.now() + PANEL_TOUCH_MOMENTUM_MS);
    }
    if (panelOpen) {
        schedulePanelHydration();
        schedulePanelScrollSettled();
    }
}

/** Runs the redraw or correction held back for a scrolling reader once the panel stops moving. */
function schedulePanelScrollSettled() {
    if (!panelRenderAfterScroll && !panelPendingScrollShift) {
        return;
    }
    // A finger can rest on the panel for as long as the reader likes; lifting it schedules this again.
    if (panelPointerActive) {
        return;
    }
    if (typeof globalThis.setTimeout !== 'function') {
        runPanelScrollSettled();
        return;
    }
    const now = Date.now();
    panelScrollSettleDeadline ||= now + PANEL_SCROLL_SETTLE_MAX_MS;
    if (panelScrollSettleTimer) {
        return;
    }
    const wait = Math.max(16, panelUserScrollUntil - now);
    panelScrollSettleTimer = globalThis.setTimeout(() => {
        panelScrollSettleTimer = 0;
        runPanelScrollSettled();
    }, Math.min(wait, Math.max(16, panelScrollSettleDeadline - now)));
}

function runPanelScrollSettled() {
    if (!panelOpen) {
        panelRenderAfterScroll = false;
        panelPendingScrollShift = null;
        panelScrollSettleDeadline = 0;
        return;
    }
    if (panelPointerActive) {
        return;
    }
    if (Date.now() < panelUserScrollUntil && Date.now() < panelScrollSettleDeadline) {
        schedulePanelScrollSettled();
        return;
    }
    panelScrollSettleDeadline = 0;
    const panel = getCompanionPanelNode();
    if (panelPendingScrollShift) {
        applyPendingPanelScrollShift(panel);
    }
    if (panelRenderAfterScroll) {
        panelRenderAfterScroll = false;
        // The redraw captures where the reader is now, so it never puts them back where the scroll began.
        renderPanel({ afterScroll: true });
    }
}

/** Shows the jump buttons only while the panel scrolls, and marks the one already at its end. */
function syncPanelJumpButtons() {
    const panel = document.getElementById?.('ica--tracker-panel');
    const group = panel?.querySelector?.('[data-role="panel-jump"]');
    if (!group) return;
    // The group reserves its own space at the end, so leave it out when asking whether the panel overflows.
    const reserved = group.hidden ? 0 : (Number(group.offsetHeight) || 0) + 12;
    const maxScroll = Math.max(0, (Number(panel.scrollHeight) || 0) - (Number(panel.clientHeight) || 0));
    const hidden = !panelOpen || maxScroll - reserved <= PANEL_JUMP_EDGE_SLACK;
    if (group.hidden !== hidden) group.hidden = hidden;
    if (hidden) return;
    const scrollTop = Number(panel.scrollTop) || 0;
    const ends = {
        'panel-scroll-top': scrollTop <= PANEL_JUMP_EDGE_SLACK,
        'panel-scroll-bottom': scrollTop >= maxScroll - PANEL_JUMP_EDGE_SLACK,
    };
    for (const [action, atEnd] of Object.entries(ends)) {
        // aria-disabled rather than disabled, so a keyboard user keeps focus on the button they pressed.
        const button = group.querySelector(`[data-action="${action}"]`);
        if (button && button.getAttribute('aria-disabled') !== String(atEnd)) button.setAttribute('aria-disabled', String(atEnd));
    }
}

function schedulePanelJumpSync() {
    if (panelJumpFrame) return;
    if (typeof globalThis.requestAnimationFrame !== 'function') {
        syncPanelJumpButtons();
        return;
    }
    panelJumpFrame = globalThis.requestAnimationFrame(() => {
        panelJumpFrame = 0;
        syncPanelJumpButtons();
    });
}

// Expanding history, filtering and pending cards all change the body's height without a scroll.
function observePanelJumpSize(panel) {
    if (!panel || typeof globalThis.ResizeObserver !== 'function') return;
    panelJumpResizeObserver ??= new globalThis.ResizeObserver(() => {
        const currentPanel = getCompanionPanelNode();
        if (panelOpen && !panelResizeActive && syncPanelHeightCacheWidth(currentPanel)) {
            schedulePanelHydration();
        } else if (panelOpen && !settleActivePanelAnchor(currentPanel)) {
            compensateManualScrollAnchor(currentPanel);
        }
        schedulePanelJumpSync();
    });
    panelJumpResizeObserver.disconnect();
    panelJumpResizeObserver.observe(panel);
    const body = panel.querySelector?.('.ica--tpanel-body');
    if (body) panelJumpResizeObserver.observe(body);
}

function jumpPanel(direction) {
    const panel = document.getElementById?.('ica--tracker-panel');
    if (!panel) return;
    cancelPanelAnchorSettle();
    panelScrollTrackAnchor = null;
    stopPanelBottomFollow?.({ resumeHydration: false });
    const behavior = shouldReducePanelMotion() ? 'auto' : 'smooth';
    if (direction !== 'top' && typeof globalThis.requestAnimationFrame === 'function') {
        followPanelBottom(panel, behavior === 'smooth');
    } else if (typeof panel.scrollTo === 'function') {
        panel.scrollTo({ top: direction === 'top' ? 0 : panel.scrollHeight, behavior });
    } else {
        panel.scrollTop = direction === 'top' ? 0 : panel.scrollHeight;
    }
    schedulePanelJumpSync();
}

// Cards that have not drawn yet only estimate their height, so the bottom moves away as the
// last ones appear, and a native smooth scroll stops short at the bottom it saw when it began.
// Aim at the current bottom every frame instead, until it holds still or the reader takes over.
function followPanelBottom(panel, smooth) {
    const controller = new AbortController();
    let frame = 0;
    panelScrollTrackAnchor = null;
    pausePanelHydrationFrame();
    stopPanelBottomFollow = ({ resumeHydration = true, userAborted = false } = {}) => {
        globalThis.cancelAnimationFrame?.(frame);
        controller.abort();
        stopPanelBottomFollow = null;
        if (panelOpen) {
            capturePanelScrollTrackAnchor(panel);
        }
        if (resumeHydration && panelOpen) {
            schedulePanelHydration({
                delayMs: userAborted ? PANEL_HYDRATION_SCROLL_IDLE_MS : 0,
                resetDelay: true,
            });
        }
    };
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
        panel.addEventListener(type, () => stopPanelBottomFollow?.({ userAborted: true }), { passive: true, signal: controller.signal });
    }
    let started = 0;
    let lastTime = 0;
    let lastHeight = -1;
    let settled = 0;
    const step = time => {
        if (controller.signal.aborted) return;
        started ||= time;
        const elapsed = lastTime ? Math.min(time - lastTime, 100) : 16;
        lastTime = time;
        if (!panelOpen || !panel.isConnected || time - started > 4000) {
            stopPanelBottomFollow?.();
            return;
        }
        const remaining = panel.scrollHeight - panel.clientHeight - panel.scrollTop;
        // Newly reached cards draw a frame or two after the scroll, so the bottom has to stay put a while.
        settled = remaining <= 1 && panel.scrollHeight === lastHeight ? settled + 1 : 0;
        lastHeight = panel.scrollHeight;
        if (settled >= 6) {
            stopPanelBottomFollow?.();
            return;
        }
        if (remaining > 0) {
            const distance = smooth ? Math.max(remaining * (1 - Math.pow(0.8, elapsed / 16)), Math.min(remaining, 2)) : remaining;
            panel.scrollTop += distance;
            panelProgrammaticScrollTop = panel.scrollTop;
        }
        frame = globalThis.requestAnimationFrame(step);
    };
    frame = globalThis.requestAnimationFrame(step);
}

/** Filter existing sections so private drafts and expanded notes survive each keystroke. */
function applyPanelSearch({ rendering = false } = {}) {
    const panel = document.getElementById?.('ica--tracker-panel');
    if (!panel) return;
    const terms = foldSearchText(panelSearchQuery).trim().split(/\s+/).filter(Boolean);
    const sections = [...panel.querySelectorAll('.ica--tpanel-agent')];
    let matches = 0;
    let changed = false;
    for (const section of sections) {
        const filtered = !terms.every(term => section.dataset.searchText?.includes(term));
        // A class, not the hidden attribute: Chrome restyles the whole panel for every
        // hidden change because :has() rules watch it.
        if (section.classList.contains('displayNone') !== filtered) {
            section.classList.toggle('displayNone', filtered);
            changed = true;
        }
        if (!filtered) matches++;
    }
    const status = panel.querySelector('[data-role="panel-search-status"]');
    const statusText = terms.length ? t`${matches} of ${sections.length} companions` : '';
    if (status && status.textContent !== statusText) status.textContent = statusText;
    const empty = panel.querySelector('[data-role="panel-search-empty"]');
    const emptyHidden = panelActiveTab === 'agents' || !terms.length || matches > 0 || sections.length === 0;
    if (empty && empty.hidden !== emptyHidden) empty.hidden = emptyHidden;
    const clear = panel.querySelector('[data-action="panel-search-clear"]');
    if (clear && clear.disabled !== !panelSearchQuery) clear.disabled = !panelSearchQuery;
    if (!changed && !rendering) return;
    const body = panel.querySelector('.ica--tpanel-body');
    if (body && typeof $(body).sortable === 'function' && $(body).sortable('instance')) $(body).sortable('refresh');
    notifyDiceCompanionHostsChanged();
    if (!rendering && panelOpen) {
        panelScrollTrackAnchor = null;
        applyCachedCardIntrinsicHeights(panel);
        capturePanelScrollTrackAnchor(panel);
        schedulePanelHydration();
    }
}

// Every forced style pass over the freshly inserted panel restyles most of the app, which costs
// whole seconds with large themed companions. renderPanel therefore does all of its writes first,
// reads layout once (the anchor restore), leaves the jump buttons to the next frame and creates
// the drag sortable only when a grip is pressed.
function renderPanel({ applyOpenState, afterScroll = false } = {}) {
    // Replacing the sortable DOM cancels a live drag. Until its saves finish, the
    // store also still contains the previous order, so keep the dropped rows visible.
    if (panelDragActive || pendingPanelReorders > 0 || panelResizeActive) {
        if (panelResizeActive) {
            pendingPanelRenderAfterResize = true;
        }
        applyOpenState?.();
        return;
    }
    // A redraw keeps the reading place by writing the scroll position, which fights a finger or a
    // momentum scroll on iOS. Wait until the panel stops, then capture the new place and redraw.
    if (!applyOpenState && panelOpen && !afterScroll && isPanelReaderScrolling()) {
        panelRenderAfterScroll = true;
        schedulePanelScrollSettled();
        return;
    }
    panelRenderAfterScroll = false;

    const panelElement = $('#ica--tracker-panel');
    const panel = panelElement[0];
    const wasVisible = Boolean(!applyOpenState && panelOpen);
    // A reopen that is still settling knows where the reader was; the position on screen may not be there yet.
    const settlingAnchor = wasVisible && panelAnchorSettleState?.panel === panel
        && panelAnchorSettleState.generation === panelHydrationGeneration
        && resolvePanelAnchorCandidate(panel, panelAnchorSettleState.anchor)
        ? panelAnchorSettleState.anchor
        : null;
    if (wasVisible) {
        cancelPanelAnchorSettle();
        syncPanelHeightCacheWidth(panel);
    }
    const panelRect = wasVisible && typeof panel?.getBoundingClientRect === 'function'
        ? panel.getBoundingClientRect()
        : null;
    const anchor = wasVisible
        ? (settlingAnchor ?? capturePanelReopenAnchor(panel))
        : captureVisibleMessageAnchor(panel, PANEL_ANCHOR_OPTIONS);
    const previousHeights = new Map();
    const previousSections = new Map();
    for (const section of getPanelAgentSections(panel)) {
        const agentId = getPanelSectionAgentId(section);
        const rect = section.getBoundingClientRect();
        previousHeights.set(agentId, rect.height);
        previousSections.set(agentId, section);
        if (wasVisible && isPanelSectionCacheable(section) && isPanelSectionRendered(section, panelRect)) {
            cachePanelSectionHeight(section, { applyIntrinsic: false });
        }
    }

    // Before the new content, so an opening slide's visibility check meets the old, settled markup.
    applyOpenState?.();

    panelScrollTrackAnchor = null;
    const scope = {};
    const target = captureMessageTargetState(scope);
    const liveDice = captureDiceCompanionWidget(panel);
    patchCompanionView(panelElement, buildPanelHtml(), () => isMessageTargetCurrent(scope, target), {
        listSelector: '#ica--tpanel-results',
        itemKey: 'agentId',
    });
    if (liveDice) restoreDiceCompanionWidget(panel, liveDice);
    applyPanelSearch({ rendering: true });
    // Read before the live cards drop their saved heights: a note that turned pending while the panel
    // was closed has no height on screen to hold, only the one saved when the panel closed.
    const savedHeights = new Map(panelCardHeightCache);
    const liveSections = wasVisible ? hydrateLiveRenderedPanelCards(panel, previousSections) : [];
    applyCachedCardIntrinsicHeights(panel);

    for (const section of getPanelAgentSections(panel)) {
        if (!section.querySelector?.('.ica--companion-pending')) {
            continue;
        }
        const agentId = getPanelSectionAgentId(section);
        const savedHeight = savedHeights.get(agentId);
        const heldHeight = Math.max(
            previousHeights.get(agentId) || 0,
            savedHeight > 0 ? savedHeight + measureCardChromeBlockSize(section) : 0,
        );
        if (heldHeight > 0) {
            section.style.minHeight = `${heldHeight}px`;
        }
    }

    restorePanelAnchor(panel, anchor);
    for (const section of liveSections) {
        cachePanelSectionHeight(section, { applyIntrinsic: true });
    }
    if (wasVisible) {
        capturePanelScrollTrackAnchor(panel);
        if (!panelPointerActive && !stopPanelBottomFollow && Date.now() >= panelUserScrollUntil) {
            schedulePanelAnchorSettle(panel, anchor);
        }
    }
    armPanelSortable(panel);
    observePanelJumpSize(panel);
    schedulePanelJumpSync();
    if (wasVisible) {
        schedulePanelHydration();
    }
}

/**
 * A note that changes while the panel is open arrives as a new card. Its saved height belongs to
 * the old note, and an unrendered card would take that height first and its real one a frame or two
 * later, moving everything below it after the position was already restored. Rendering the changed
 * cards at once gives the restore their real heights.
 * @param {HTMLElement} panel
 * @param {Map<string, Element>} previousSections Cards by agent id before the render.
 * @returns {Element[]} The finished cards rendered here, to be measured after the restore.
 */
function hydrateLiveRenderedPanelCards(panel, previousSections) {
    const rendered = [];
    for (const section of getPanelAgentSections(panel)) {
        const agentId = getPanelSectionAgentId(section);
        if (!agentId || previousSections.get(agentId) === section) {
            continue;
        }
        if (isPanelSectionFiltered(section) || isPanelSectionHidden(section)) {
            continue;
        }
        const pending = Boolean(section.querySelector?.('.ica--companion-pending'));
        if (!pending && rendered.length >= PANEL_LIVE_RENDER_HYDRATE_MAX_CARDS) {
            continue;
        }
        panelCardHeightCache.delete(agentId);
        clearCardIntrinsicBlockSize(section);
        section.classList?.add?.(HYDRATED_CARD_CLASS);
        if (!pending) {
            rendered.push(section);
        }
    }
    return rendered;
}

const armedSortablePanels = new WeakSet();

// pointerdown arrives before the mousedown and touchstart that jQuery UI (and touch-punch)
// listen for, so a sortable created here still receives the same gesture.
function armPanelSortable(panel) {
    if (!panel?.addEventListener || armedSortablePanels.has(panel)) {
        return;
    }

    armedSortablePanels.add(panel);
    panel.addEventListener('pointerdown', event => {
        const body = event.target?.closest?.('.ica--tpanel-drag-handle')?.closest('.ica--tpanel-body');
        if (body && panel.contains(body) && $(body).sortable?.('instance') === undefined) {
            setupPanelSortable();
        }
    }, true);
}

/** Persists the panel's visual order onto injection.order so the agents page stays in step. */
async function applyPanelReorder(orderedIds) {
    pendingPanelReorders += 1;
    // A second drop can arrive before the first save returns. Compute each store
    // update after the preceding one commits, rather than from stale order slots.
    const save = panelReorderChain.then(() => reorderAgentsIntoOrderSlots(orderedIds));
    panelReorderChain = save.catch(() => {});
    try {
        const changed = await save;
        if (changed && typeof panelHooks?.refreshAgentList === 'function') {
            panelHooks.refreshAgentList();
        }
    } catch (error) {
        console.error('[InChatAgents] Companion panel reorder failed:', error);
        toastr.error('Could not save the companion order. Please try again.');
    } finally {
        pendingPanelReorders -= 1;
        if (panelOpen) {
            renderPanel();
        }
    }
}

function setupPanelSortable() {
    const body = $('#ica--tracker-panel .ica--tpanel-body');
    if (!body.length || typeof body.sortable !== 'function') {
        return;
    }

    if (body.sortable('instance') !== undefined) {
        body.sortable('destroy');
    }

    body.sortable({
        items: '.ica--tpanel-agent:not(.displayNone)',
        handle: '.ica--tpanel-drag-handle',
        // jQuery UI's mouse widget matches event.target against `cancel` before the `handle`
        // gate runs; its default (`input, textarea, button, select, option`) would swallow every
        // drag that starts on the grip because the grip is a <button>. Cancel the section's other
        // controls but leave the drag handle draggable.
        cancel: 'input, textarea, .menu_button, .neco-dice, .ica--cdash-action:not(.ica--tpanel-drag-handle), .ica--tpanel-drag-handle:disabled',
        tolerance: 'pointer',
        distance: 5,
        placeholder: 'ica--tpanel-agent-placeholder',
        forcePlaceholderSize: true,
        start: function (_event, ui) {
            panelDragActive = true;
            pausePanelHydrationFrame();
            ui.placeholder.height(ui.item.outerHeight());
        },
        stop: async function () {
            const orderedIds = body.children('.ica--tpanel-agent:not(.displayNone)').map((_, el) => el.dataset.agentId).get().filter(Boolean);
            panelDragActive = false;
            await applyPanelReorder(orderedIds);
        },
    });
}

/** Renders the first `count` earlier notes of one companion; the rest wait behind 'Show older notes'. */
export function revealPanelHistory(agentId, count = PANEL_HISTORY_PAGE_SIZE) {
    if (!agentId) {
        return;
    }

    panelHistoryShown.set(agentId, Math.max(0, Number(count) || 0));
    refreshCompanionPanel();
}

function handlePanelHistoryToggle(event) {
    const details = event.target;
    const agentId = details?.dataset?.historyAgentId;
    if (!agentId) {
        return;
    }

    if (!details.open) {
        panelHistoryShown.delete(agentId);
        panelScrollTrackAnchor = null;
        const section = details.closest?.(PANEL_ANCHOR_OPTIONS.messageSelector);
        if (panelOpen && section && isPanelSectionCacheable(section)) {
            cachePanelSectionHeight(section, { applyIntrinsic: true });
        }
    } else if (!panelHistoryShown.has(agentId)) {
        panelScrollTrackAnchor = null;
        revealPanelHistory(agentId, PANEL_HISTORY_PAGE_SIZE);
    }
}

/** Re-renders the open panel; lets other surfaces (the agents page) push order changes in. */
export function refreshCompanionPanel() {
    if (panelOpen) {
        renderPanel();
    }
    refreshCompanionWindows();
}

// The top bar button is removed rather than hidden, so the bar's extension slot really empties
// and gives its gap back. Appending into the slot directly places it on the first pass; before the
// shell builds the bar, #top-settings-holder plus the opt-in attribute gets it adopted later.
function syncCompanionPanelTopbarButton() {
    const doc = globalThis.document;
    const existing = doc?.getElementById?.(TOPBAR_LAUNCHER_ID);

    if (!shouldShowCompanionPanelTopbarButton()) {
        existing?.remove();
        return;
    }

    if (existing) {
        existing.setAttribute('aria-expanded', String(panelOpen));
        return;
    }

    const host = doc?.getElementById?.('sb-topbar-extension-slot') ?? doc?.getElementById?.('top-settings-holder');
    if (!host || typeof doc.createElement !== 'function') {
        return;
    }

    const button = doc.createElement('button');
    button.type = 'button';
    button.id = TOPBAR_LAUNCHER_ID;
    button.className = 'sb-proxy-button sb-proxy-button-icon-only ica--tpanel-topbar-button';
    button.title = 'Open the Companion panel';
    button.setAttribute('aria-label', 'Open the Companion panel');
    button.setAttribute('aria-controls', 'ica--tracker-panel');
    button.setAttribute('aria-expanded', String(panelOpen));
    button.setAttribute('data-sb-topbar-adopt', 'true');
    // fa-paw, not the panel's fa-cat: the Agents quick-access button already shows a cat in this bar.
    button.innerHTML = '<i class="fa-solid fa-paw" aria-hidden="true"></i><span>Companions</span>';
    button.addEventListener('click', () => toggleCompanionPanel());
    host.append(button);
}

export function updateCompanionPanelHandleVisibility() {
    const conversationModeActive = isConversationModeActive();
    const shouldShow = shouldShowCompanionPanelHandle();
    $('#ica--tracker-panel-handle').toggle(shouldShow);
    syncCompanionPanelTopbarButton();
    // Conversation Mode hides both companion wand entries (panel + dashboard).
    $('#ica_tracker_panel_wand_item').toggle?.(!conversationModeActive);
    $('#ica_companions_wand_item').toggle?.(!conversationModeActive);
    if (shouldShow) {
        // Sizes are only measurable once visible; (re)place on the next frame.
        requestHandlePlacement();
    }
}

export function openCompanionPanel() {
    if (isConversationModeActive()) {
        closeCompanionPanel();
        updateCompanionPanelHandleVisibility();
        return;
    }

    // One side workspace shares the chat width. The panel opened last takes that space.
    if (!isPhonePanelLayout()) {
        if (sideWindowGivesWay('neconyan-scratchpad', PANEL_ID)) globalThis.NeconyanScratchpad?.hide?.();
        if (sideWindowGivesWay('neconyan-notes', PANEL_ID)) globalThis.NeconyanNotes?.hide?.();
    }

    const wasOpen = panelOpen;
    if (!wasOpen) {
        // Returning accounts can open this panel before the Agents library has loaded.
        displayNamesLoad ??= panelHooks?.loadDisplayNames?.()?.then(loaded => {
            if (loaded && panelOpen) renderPanel();
        }).finally(() => { displayNamesLoad = null; });
        returnFocus = document.activeElement;
        stopPanelHydration();
        panelOpenHydrationEarliestAt = Date.now() + PANEL_HYDRATION_OPEN_DELAY_MS;
    }
    const restoreScrollTop = !wasOpen ? panelSavedScrollTop : 0;
    const restoreAnchor = !wasOpen ? panelSavedAnchor : null;
    const resetScrollTop = !wasOpen && panelScrollResetPending;
    if (!wasOpen) {
        panelScrollResetPending = false;
    }
    if (handleHidden && panelLauncher === 'handle') {
        setCompanionPanelHandleHidden(false);
    }
    panelOpen = true;
    panelOpenedAt = Date.now();
    // The open state goes in with the new content, so the browser restyles the page once.
    renderPanel({
        applyOpenState: () => {
            const edge = getPanelEdge();
            const panel = $('#ica--tracker-panel').attr('data-edge', edge).attr('data-launcher', panelLauncher);
            syncCompanionPanelDock();
            setUiVisibility(panel[0], true, () => panel.addClass('is-open'), { edge });
            panel.attr('aria-hidden', 'false');
            $('#ica--tracker-panel-handle').attr('aria-expanded', 'true');
            globalThis.document?.getElementById?.(TOPBAR_LAUNCHER_ID)?.setAttribute('aria-expanded', 'true');
        },
    });
    if (restoreScrollTop > 0 || restoreAnchor) {
        const panelNode = getCompanionPanelNode();
        if (panelNode) {
            syncPanelHeightCacheWidth(panelNode);
            // Unhide the sticky jump group before setting scrollTop so its height is included
            // in scrollHeight and does not clamp a saved bottom position short.
            syncPanelJumpButtons();
            const beforeScroll = Number(panelNode.scrollTop) || 0;
            if (restoreScrollTop > 0) {
                panelNode.scrollTop = restoreScrollTop;
            }
            if (restoreAnchor) {
                if (restorePanelAnchor(panelNode, restoreAnchor)) {
                    hydratePanelCardsNearAnchor(panelNode, restoreAnchor);
                }
                schedulePanelAnchorSettle(panelNode, restoreAnchor);
            }
            const afterScroll = Number(panelNode.scrollTop) || 0;
            if (Math.abs(afterScroll - beforeScroll) >= 0.5) {
                panelProgrammaticScrollTop = afterScroll;
            }
            capturePanelScrollTrackAnchor(panelNode);
            syncPanelJumpButtons();
        }
    } else {
        const panelNode = getCompanionPanelNode();
        if (resetScrollTop && panelNode && panelNode.scrollTop > 0) {
            panelNode.scrollTop = 0;
            panelProgrammaticScrollTop = 0;
        }
        if (needsManualOverflowAnchor()) {
            setPanelOverflowAnchorDisabled(panelNode, true);
        }
    }
    notifyDiceCompanionHostsChanged();
    // The panel only gains its height once it is shown, so measure again on the next frame.
    schedulePanelJumpSync();
    schedulePanelHydration({ delayMs: !wasOpen ? PANEL_HYDRATION_OPEN_DELAY_MS : 0 });
    document.querySelector('#ica--tracker-panel [data-action="panel-close"]')?.focus({ preventScroll: true });
}

export function closeCompanionPanel() {
    const restoreFocus = document.activeElement?.closest?.('#ica--tracker-panel');
    const panel = $('#ica--tracker-panel');
    const panelNode = panel[0];
    stopPanelHydration();
    panelOpenHydrationEarliestAt = 0;
    resetPanelReaderGesture();
    panelScrollTrackAnchor = null;
    setPanelOverflowAnchorDisabled(panelNode, false);
    if (panelOpen) {
        panelSavedScrollTop = panelNode?.scrollTop || 0;
        panelSavedAnchor = panelSavedScrollTop > 0
            ? capturePanelReopenAnchor(panelNode)
            : null;
        syncPanelHeightCacheWidth(panelNode);
        snapshotRenderedPanelCardHeights(panelNode, { applyIntrinsic: true, unhydrate: true });
    }
    stopPanelBottomFollow?.({ resumeHydration: false });
    panelOpen = false;
    activePanelResizeStop?.();
    syncCompanionPanelDock();
    setUiVisibility(panelNode, false, () => panel.removeClass('is-open'), { edge: getPanelEdge() });
    panel.attr('aria-hidden', 'true');
    $('#ica--tracker-panel-handle').attr('aria-expanded', 'false');
    globalThis.document?.getElementById?.(TOPBAR_LAUNCHER_ID)?.setAttribute('aria-expanded', 'false');
    notifyDiceCompanionHostsChanged();
    if (restoreFocus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
}

export function isCompanionPanelLocked() {
    return panelLocked;
}

export function setCompanionPanelLocked(locked) {
    panelLocked = Boolean(locked);
    storePanelLocked(panelLocked);
    const button = document.querySelector('#ica--tracker-panel [data-action="panel-lock"]');
    if (button) {
        button.classList.toggle('is-active', panelLocked);
        button.setAttribute('title', panelLocked ? t`Unlock panel auto-close` : t`Keep panel open until unlocked`);
        button.setAttribute('aria-label', panelLocked ? t`Unlock panel` : t`Lock panel`);
        button.setAttribute('aria-pressed', String(panelLocked));
        const icon = button.querySelector('i');
        icon?.classList.toggle('fa-lock', panelLocked);
        icon?.classList.toggle('fa-lock-open', !panelLocked);
    }
    return panelLocked;
}

export function toggleCompanionPanel() {
    if (panelOpen) {
        closeCompanionPanel();
    } else {
        openCompanionPanel();
    }
}

async function handlePanelAction(event) {
    event.preventDefault();
    event.stopPropagation();

    const button = $(event.currentTarget);
    const action = button.attr('data-action');

    if (action === 'panel-search-clear') {
        panelSearchQuery = '';
        $('#ica--tpanel-search').val('').trigger('focus');
        applyPanelSearch();
        return;
    }

    if (action === 'panel-close') {
        closeCompanionPanel();
        return;
    }

    if (action === 'panel-tab') {
        setCompanionPanelTab(button.attr('data-panel-tab'));
        return;
    }

    if (action === 'panel-toggle-agent') {
        const targetAgentId = button.attr('data-agent-id') || '';
        const targetAgent = getAgentById(targetAgentId);
        if (!targetAgent || typeof panelHooks?.toggleAgentEnabled !== 'function') {
            return;
        }
        button.prop('disabled', true);
        try {
            await panelHooks.toggleAgentEnabled(targetAgent);
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-scroll-top' || action === 'panel-scroll-bottom') {
        jumpPanel(action === 'panel-scroll-top' ? 'top' : 'bottom');
        return;
    }

    if (action === 'panel-history-more') {
        const agentId = button.closest('[data-history-agent-id]').attr('data-history-agent-id');
        revealPanelHistory(agentId, (panelHistoryShown.get(agentId) ?? 0) + PANEL_HISTORY_PAGE_SIZE);
        return;
    }

    if (action === 'panel-lock') {
        setCompanionPanelLocked(!panelLocked);
        return;
    }

    if (action === 'panel-window-menu') {
        dockStorage.openMenu(PANEL_ID, button[0]);
        return;
    }

    if (action === 'panel-hide-handle') {
        setCompanionPanelHandleHidden(true);
        closeCompanionPanel();
        toastr.info('Floating button hidden. Open the Companion panel from the Extensions menu to bring it back.');
        return;
    }

    if (action === 'panel-run-auto') {
        const replyIndex = getLatestAssistantCompanionMessageIndex();
        if (replyIndex < 0) {
            toastr.warning('No reply yet to run companions on.');
            return;
        }
        button.prop('disabled', true);
        try {
            const results = await runAutomaticCompanionsOnMessage(replyIndex);
            if (!results.length) {
                toastr.info('No automatic companions are ready to run on the latest reply.');
            }
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-retry-failed') {
        const retryIndex = getLatestCompanionResultsMessageIndex();
        if (retryIndex < 0 || getRetryableCompanionAgents(retryIndex).length === 0) {
            toastr.info('Nothing to retry on the latest message.');
            return;
        }
        button.prop('disabled', true);
        try {
            const results = await retryFailedCompanionsOnMessage(retryIndex);
            const failures = results.filter(result => result?.status !== 'done' || result?.lastRunError);
            const failedAgain = failures.length;
            if (!results.length) {
                toastr.info('The chat changed before the retry finished.');
            } else if (failedAgain > 0) {
                console.warn('[InChatAgents] Companion retry failed again:', failures.map(result => ({ status: result?.status ?? 'missing', error: result?.lastRunError || result?.error || null })));
                toastr.warning(failedAgain === 1
                    ? t`1 companion failed again. Check your connection, then try again.`
                    : t`${failedAgain} companions failed again. Check your connection, then try again.`);
            } else {
                toastr.success(formatLocaleSlots(results.length === 1
                    ? translate('Retried ${0} companion.', 'scoped.ica.retry_companion_one', { fallbackKey: 'Retried ${0} companion.' })
                    : translate('Retried ${0} companions.', 'scoped.ica.retry_companion_many', { fallbackKey: 'Retried ${0} companions.' }), results.length));
            }
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-regenerate-all') {
        const lastValidIndex = getLatestValidCompanionIndex();
        if (lastValidIndex < 0) {
            toastr.warning('No message yet to run companions on.');
            return;
        }
        button.prop('disabled', true);
        try {
            await runCompanionsOnMessage(lastValidIndex);
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    const section = button.closest('.ica--tpanel-agent');
    const agentId = section.attr('data-agent-id') || '';

    if (action === 'panel-stop') {
        const stopped = section.attr('data-roleplay-draft') === 'true'
            ? await stopServerReplyCompanion(getLivePreviewJobId(), agentId)
            : await stopCompanionRun(Number(section.attr('data-message-index')), agentId);
        if (!stopped) toastr.info('This companion cannot be stopped yet. Try again in a moment.');
        if (panelOpen) renderPanel();
        return;
    }

    if (action === 'panel-open-window') {
        if (!agentId) {
            toastr.warning('No companion selected.');
            return;
        }
        // The panel sits above the floating window; close it only after the window exists.
        if (!openCompanionWindow(agentId)) {
            return;
        }
        closeCompanionPanel();
        return;
    }

    if (action === 'panel-hide') {
        if (!agentId) {
            toastr.warning('No companion selected.');
            return;
        }

        const hiddenAgentIds = getHiddenAgentIds();
        if (hiddenAgentIds.has(agentId)) {
            hiddenAgentIds.delete(agentId);
        } else {
            hiddenAgentIds.add(agentId);
        }
        setHiddenAgentIds(hiddenAgentIds);
        refreshCompanionCards();

        if (panelOpen) {
            renderPanel();
        }
        return;
    }

    const messageIndex = Number(button.closest('[data-message-index]').attr('data-message-index'));

    if (action === 'panel-run-latest') {
        if (!agentId) {
            toastr.warning('No companion selected.');
            return;
        }
        const lastValidIndex = getLatestValidCompanionIndex();
        if (lastValidIndex < 0) {
            toastr.warning('No message yet to run this companion on.');
            return;
        }
        button.prop('disabled', true);
        try {
            await runCompanionAgentOnMessage(agentId, lastValidIndex);
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-chat-only-send') {
        const agent = getPanelAgents().find(candidate => candidate.id === agentId);
        if (!agent || !isChatOnlyAgent(agent)) {
            toastr.warning('Chat Only is not available.');
            return;
        }

        const inputField = section.find('[data-role="chat-only-input"]');
        const userInput = normalizeChatOnlyInput(inputField.val());
        if (!userInput) {
            toastr.warning('Type an aside first.');
            return;
        }

        const lastAssistantIndex = getLatestAssistantIndex();
        if (lastAssistantIndex < 0) {
            toastr.warning('No assistant reply yet to chat beside.');
            return;
        }

        const state = collectPanelAgentStates().find(candidate => candidate.agentId === agentId || candidate.agent?.id === agentId);
        const transcript = appendChatOnlyUserMessage(state?.latest?.result?.content ?? '', userInput);
        button.prop('disabled', true);
        inputField.prop('disabled', true);
        try {
            const result = await runCompanionAgentOnMessage(agentId, lastAssistantIndex, {
                pendingContent: transcript,
                extraContextSections: [{
                    title: 'Chat Only side chat',
                    content: transcript,
                }],
            });
            if (result?.status === 'done' && !result.lastRunError) inputField.val('');
        } finally {
            button.prop('disabled', false);
            inputField.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-chatroom-reply-send') {
        const agent = getPanelAgents().find(candidate => candidate.id === agentId);
        if (!agent || !isChatroomAgent(agent)) {
            toastr.warning('Chatroom reply is not available.');
            return;
        }

        const inputField = section.find('[data-role="chatroom-reply-input"]');
        const userInput = normalizeChatroomReply(inputField.val());
        if (!userInput) {
            toastr.warning('Type a reply first.');
            return;
        }

        const lastAssistantIndex = getLatestAssistantIndex();
        if (lastAssistantIndex < 0) {
            toastr.warning('No assistant reply yet to respond to.');
            return;
        }

        button.prop('disabled', true);
        inputField.prop('disabled', true);
        try {
            const result = await runCompanionAgentOnMessage(
                agentId,
                lastAssistantIndex,
                getChatroomReplyRunOptions(agentId, lastAssistantIndex, userInput),
            );
            if (result?.status === 'done' && !result.lastRunError) inputField.val('');
        } finally {
            button.prop('disabled', false);
            inputField.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-trope-guard-save') {
        const agent = getPanelAgents().find(candidate => candidate.id === agentId);
        if (!agent || !isTropeGuardAgent(agent)) {
            toastr.warning('Trope Guard is not available.');
            return;
        }

        const values = readTropeGuardControls(section[0]);
        const inputField = $(getTropeGuardControlFields(section[0]));
        // A redraw can still be waiting after the chat changed, so save for the chat these controls show.
        const stamp = getPlotCompassStamp(section[0]);
        const getIdentity = () => resolvePlotCompassStamp(stamp) ?? getPlotCompassIdentity();
        const chatIsShown = () => isSamePlotCompassIdentity(getIdentity(), getPlotCompassIdentity());
        const runIndex = getLatestValidCompanionIndex();

        const runTarget = chat[runIndex];
        const target = runTarget ? captureMessageTargetState(runTarget) : null;
        button.prop('disabled', true);
        inputField.prop('disabled', true);
        try {
            await saveTropeGuardLists(agent, values, getIdentity);
            markTropeGuardControlsSaved(inputField);
            if (!runTarget) {
                if (!chatIsShown() || getLatestValidCompanionIndex() >= 0) {
                    toastr.warning('The chat changed while saving, so the tropes were saved but Trope Guard did not run.');
                    return;
                }
                const result = await runPlotCompassBeforeConversation(agentId);
                if (!result) toastr.warning('Tropes saved, but Trope Guard could not run in this chat.');
                else toastr.success('Trope lists saved.');
                return;
            }
            if (!chatIsShown() || !isMessageTargetCurrent(runTarget, target, runIndex)) {
                toastr.warning('The chat changed while saving, so the tropes were saved but Trope Guard did not run.');
                return;
            }
            await runCompanionAgentOnMessage(agentId, runIndex);
            toastr.success('Trope lists saved.');
        } finally {
            button.prop('disabled', false);
            inputField.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-plot-compass-save') {
        const agent = getPanelAgents().find(candidate => candidate.id === agentId);
        if (!agent || !isPlotCompassAgent(agent)) {
            toastr.warning('Plot Compass is not available.');
            return;
        }

        const objectives = readPlotCompassControls(section[0]);
        const inputField = section.find(PLOT_COMPASS_FIELD_SELECTOR);
        // A redraw can still be waiting after the chat changed, so save for the chat these controls show.
        const stamp = getPlotCompassStamp(section[0]);
        const getIdentity = () => resolvePlotCompassStamp(stamp) ?? getPlotCompassIdentity();
        const chatIsShown = () => isSamePlotCompassIdentity(getIdentity(), getPlotCompassIdentity());
        const runIndex = getLatestValidCompanionIndex();

        const runTarget = chat[runIndex];
        const target = runTarget ? captureMessageTargetState(runTarget) : null;
        button.prop('disabled', true);
        inputField.prop('disabled', true);
        try {
            await savePlotCompassObjective(agent, objectives, getIdentity);
            markPlotCompassControlsSaved(inputField);
            if (!runTarget) {
                if (!chatIsShown() || getLatestValidCompanionIndex() >= 0) {
                    toastr.warning('The chat changed while saving, so the objective was saved but not run.');
                    return;
                }
                const result = await runPlotCompassBeforeConversation(agentId);
                if (!result) toastr.warning('Objective saved, but Plot Compass could not run in this chat.');
                else toastr.success('Plot Objectives saved.');
                return;
            }
            if (!chatIsShown() || !isMessageTargetCurrent(runTarget, target, runIndex)) {
                toastr.warning('The chat changed while saving, so the objective was saved but not run.');
                return;
            }
            await runCompanionAgentOnMessage(agentId, runIndex);
            toastr.success('Plot Objectives saved.');
        } finally {
            button.prop('disabled', false);
            inputField.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-hide-before' && Number.isInteger(messageIndex) && messageIndex > 0) {
        const indices = getCompanionCoveredMessageIndices(messageIndex, agentId);
        if (indices.length === 0) {
            toastr.info('This shard has no unchanged, visible source messages to hide.');
            return;
        }

        const isCurrent = captureCompanionResultTarget(messageIndex, agentId);
        const result = await new Popup(
            `Hide the ${indices.length} unchanged messages included in this shard from prompts? Older messages outside its summary remain included. You can unhide the messages later.`,
            POPUP_TYPE.CONFIRM,
        ).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }
        if (!isCurrent() || JSON.stringify(getCompanionCoveredMessageIndices(messageIndex, agentId)) !== JSON.stringify(indices)) {
            toastr.warning('The chat changed while the confirmation was open, so nothing was hidden.');
            return;
        }

        const ranges = [];
        for (const index of indices) {
            const range = ranges.at(-1);
            if (range && range[1] === index - 1) range[1] = index;
            else ranges.push([index, index]);
        }
        let hiddenCount = 0;
        for (const [start, end] of ranges) {
            if (!isCurrent()) return;
            const remaining = new Set(getCompanionCoveredMessageIndices(messageIndex, agentId));
            if (indices.some(index => index >= start && !remaining.has(index))) return;
            if (await hideChatMessageRange(start, end, false) === false) return;
            hiddenCount += end - start + 1;
        }
        if (!isCurrent()) return;
        toastr.success(`Hid ${hiddenCount} message(s) from prompts.`);
        if (panelOpen) {
            renderPanel();
        }
        return;
    }

    if (action === 'panel-edit-note' && agentId && Number.isInteger(messageIndex)) {
        const message = chat[messageIndex];
        const result = getCompanionResults(message)[agentId];
        if (!result) {
            toastr.warning('No stored state to edit.');
            return;
        }
        await editCompanionResult(messageIndex, agentId, message, result);
        if (panelOpen) {
            renderPanel();
        }
        return;
    }

    if (action === 'panel-send-to-lorebook' && agentId && Number.isInteger(messageIndex)) {
        const result = getCompanionResults(chat[messageIndex])[agentId];
        if (!result) {
            toastr.warning('No stored state to send.');
            return;
        }

        button.prop('disabled', true);
        try {
            await sendCompanionResultToLorebook(result.content);
        } finally {
            button.prop('disabled', false);
        }
        return;
    }

    if (action === 'panel-edit') {
        if (!agentId || typeof panelHooks?.openEditor !== 'function') {
            toastr.warning('The agent editor is not available.');
            return;
        }
        // The editor is its own popup; close the panel so they do not overlap on sheet edges.
        closeCompanionPanel();
        panelHooks.openEditor(agentId);
        return;
    }

    if (action === 'panel-jump') {
        closeCompanionPanel();
        const messageElement = document.querySelector(`.mes[mesid="${messageIndex}"]`);
        if (messageElement) {
            scrollChatMessageIntoView(messageElement);
        } else {
            toastr.info('That message is above the rendered window. Scroll up in the chat to load it.');
        }
        return;
    }

    if ((action === 'panel-regenerate' || action === 'panel-fix') && agentId && Number.isInteger(messageIndex)) {
        button.prop('disabled', true);
        try {
            await runCompanionAgentOnMessage(agentId, messageIndex, { repair: action === 'panel-fix' });
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
    }
}

export function initCompanionPanel() {
    if (panelInitialized) {
        return;
    }

    panelInitialized = true;
    document.addEventListener('neconyan:roleplay-preview-rendered', ({ detail }) => {
        const signature = JSON.stringify(detail.message.extra?.inChatAgentCompanionResults ?? {});
        const changed = livePreview?.element !== detail.element || signature !== previewResultsSignature;
        livePreview = detail;
        previewResultsSignature = signature;
        if (changed) refreshCompanionWindows();
        if (changed && panelOpen) renderPanel();
    });
    document.addEventListener('neconyan:roleplay-preview-removed', ({ detail }) => {
        if (livePreview?.element !== detail.element) return;
        livePreview = null;
        previewResultsSignature = '';
        refreshCompanionWindows();
        if (panelOpen) renderPanel();
    });
    $(document.body).append('<div id="ica--tracker-panel" class="ica--tpanel" data-edge="right" role="region" aria-label="Companions" aria-hidden="true"></div>');
    $(document.body).append(`
        <button type="button" id="ica--tracker-panel-handle" class="ica--tpanel-handle" data-edge="right" title="Open the Companion panel" aria-label="Open the Companion panel" aria-controls="ica--tracker-panel" aria-expanded="false" style="display:none">
            <i class="fa-solid fa-cat"></i>
        </button>
    `);

    bindCompanionQuickControls($('#ica--tracker-panel')[0], {
        scope: 'panel',
        displayAgentName: panelHooks?.displayAgentName,
        refreshPromptControls: panelHooks?.refreshPromptControls,
        save: async (_, draft) => {
            if (typeof panelHooks?.saveCompanionDraft !== 'function') throw new Error('Companion settings are not available.');
            await panelHooks.saveCompanionDraft(draft);
        },
        openMore: agentId => {
            if (typeof panelHooks?.openConnections !== 'function') return;
            closeCompanionPanel();
            return panelHooks.openConnections(agentId);
        },
    });
    // 'toggle' does not bubble, so listen in the capture phase for every history list.
    const panelNode = $('#ica--tracker-panel')[0];
    panelNode?.addEventListener('toggle', handlePanelHistoryToggle, true);
    panelNode?.addEventListener('scroll', handlePanelScroll, { passive: true });
    panelNode?.addEventListener('wheel', cancelPanelAnchorSettle, { passive: true });
    panelNode?.addEventListener('pointerdown', handlePanelPointerStart, { passive: true });
    panelNode?.addEventListener('touchstart', handlePanelPointerStart, { passive: true });
    globalThis.addEventListener?.('pointerup', handlePanelPointerEnd, { passive: true });
    globalThis.addEventListener?.('pointercancel', handlePanelPointerEnd, { passive: true });
    globalThis.addEventListener?.('touchend', handlePanelPointerEnd, { passive: true });
    globalThis.addEventListener?.('touchcancel', handlePanelPointerEnd, { passive: true });
    globalThis.addEventListener?.('blur', handlePanelPointerEnd);
    $('#ica--tracker-panel').on('click', '[data-action]', event =>
        runCompanionViewAction(event.currentTarget, () => handlePanelAction(event)).catch(error => {
            console.error('[InChatAgents] Companion panel action failed:', error);
            toastr.error(error?.message ? shownError(error) : 'That action could not finish. Try again.');
        }));
    $('#ica--tracker-panel').on('input', '[data-role="panel-search"]', event => {
        panelSearchQuery = event.currentTarget.value;
        applyPanelSearch();
    });
    $('#ica--tracker-panel').on('keydown', PLOT_COMPASS_TEXT_SELECTOR, submitPlotCompassOnEnter);
    $('#ica--tracker-panel').on('pointerdown', '.ica--tpanel-resizer', event => {
        startCompanionPanelResize(event?.originalEvent ?? event, event?.currentTarget ?? event?.target);
    });
    $('#ica--tracker-panel').on('keydown', '.ica--tpanel-resizer', resizeCompanionPanelWithKeys);
    $('#ica--tracker-panel').on('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (event.target.matches('[data-role="panel-search"]') && panelSearchQuery) {
                panelSearchQuery = '';
                event.target.value = '';
                applyPanelSearch();
                return;
            }
            closeCompanionPanel();
        }
    });
    $('#ica--tracker-panel').on('keydown', '.ica--tpanel-drag-handle', async function (event) {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
            return;
        }

        event.preventDefault();
        event.stopPropagation();

        const section = this.closest('.ica--tpanel-agent');
        const sections = [...this.closest('.ica--tpanel-body').querySelectorAll('.ica--tpanel-agent:not(.displayNone)')];
        const sibling = sections[sections.indexOf(section) + (event.key === 'ArrowUp' ? -1 : 1)];
        if (!section || !sibling?.classList?.contains('ica--tpanel-agent')) {
            return;
        }

        if (event.key === 'ArrowUp') {
            sibling.before(section);
        } else {
            sibling.after(section);
        }

        const agentId = section.dataset.agentId || '';
        const orderedIds = $('#ica--tracker-panel .ica--tpanel-body')
            .children('.ica--tpanel-agent:not(.displayNone)')
            .map((_, el) => el.dataset.agentId)
            .get()
            .filter(Boolean);
        await applyPanelReorder(orderedIds);
        // Keep keyboard nudges chainable without stealing focus from a search or draft
        // the user moved to while the reordered companions were being saved.
        if (document.activeElement && document.activeElement !== document.body && document.activeElement !== this) return;
        $('#ica--tracker-panel .ica--tpanel-agent')
            .filter((_, el) => el.dataset.agentId === agentId)
            .find('.ica--tpanel-drag-handle')
            .trigger('focus');
    });
    $('#ica--tracker-panel').on('click', '.ica--tpanel-agent-body .ica--choice-line', function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (this.classList?.contains('ica--plot-choice')) {
            void togglePlotCompassChoice(this);
            return;
        }
        const inserted = insertChoiceIntoMessageInput(this.dataset?.icaChoiceText ?? this.textContent);
        if (inserted && !panelLocked) {
            closeCompanionPanel();
        }
    });
    $('#ica--tracker-panel-handle').on('click', () => {
        if (Date.now() < suppressHandleClickUntil) {
            return;
        }
        toggleCompanionPanel();
    });
    bindHandleDrag($('#ica--tracker-panel-handle')[0]);

    initCompanionWindows({
        getLivePreview: () => (livePreview?.element.isConnected ? livePreview.message : null),
        formatEntry: (agentId, entry) => {
            const agent = getAgentById(agentId);
            if (isDiceRollerAgent(agent)) {
                return buildDiceCompanionHostHtml({ agentId, surface: 'window', messageIndex: entry?.messageIndex ?? -1 });
            }
            return buildCompanionEntryBody(agentId, entry, '.ica--cwin-body ');
        },
        isConversationModeActive,
    });

    if (!$('#ica_tracker_panel_wand_item').length) {
        const menuItem = $(`
            <div id="ica_tracker_panel_wand_item" class="list-group-item flex-container flexGap5 interactable" title="Open the Companion panel" tabindex="0">
                <div class="fa-solid fa-cat extensionsMenuExtensionButton"></div>
                <span>Companion panel</span>
            </div>
        `);
        menuItem.on('click', () => openCompanionPanel());
        $('#extensionsMenu').append(menuItem);
    }

    // Tapping anywhere outside the panel closes it unless the user locks it open.
    // The grace window keeps the click that opened the panel from immediately closing it.
    // Keep the panel open while a popup dialog or fullscreen textarea overlay is active,
    // or when the clicked control belonged to a popup or was detached by its own handler.
    // Clicks fired by code, such as the composer focus after a chat loads, are not taps.
    $(document).on('click', event => {
        if (!panelOpen || panelLocked || panelResizeActive || isDockLayoutArranged() || Date.now() < suppressOutsideClickUntil || Date.now() - panelOpenedAt < 250) {
            return;
        }
        if (event.originalEvent?.isTrusted !== true) {
            return;
        }
        if (document?.querySelector?.('dialog.popup[open], .ica--textarea-fullscreen-overlay')) {
            return;
        }
        if (event.target?.isConnected === false) {
            return;
        }
        if (event.target?.closest?.(`#ica--tracker-panel, #ica--tracker-panel-handle, #ica--cwin-layer, .ica--cwin, dialog.popup, .popup, .neco-window-menu, .ica--textarea-fullscreen-overlay, #${TOPBAR_LAUNCHER_ID}`)) {
            return;
        }
        closeCompanionPanel();
    });

    eventSource.on(COMPANION_RESULTS_UPDATED_EVENT, () => {
        if (panelOpen) {
            renderPanel();
        }
        refreshCompanionWindows();
        updateCompanionPanelHandleVisibility();
    });

    const refreshEvents = [event_types.CHAT_CHANGED, event_types.MESSAGE_DELETED, event_types.MESSAGE_SWIPED].filter(Boolean);
    for (const eventName of refreshEvents) {
        eventSource.on(eventName, (chatId) => {
            // Adopting a server reply rebuilds the open chat and announces it
            // with the same id; only a different chat starts the panel afresh.
            if (eventName === event_types.CHAT_CHANGED && !isSamePanelChat(chatId)) {
                stopPanelHydration();
                panelOpenHydrationEarliestAt = 0;
                panelSavedScrollTop = 0;
                panelSavedAnchor = null;
                // A hidden panel keeps its scroll offset, so the next open starts at the top itself.
                panelScrollResetPending = !panelOpen;
                resetPanelReaderGesture();
                panelProgrammaticScrollTop = null;
                clearPanelCardHeightCache(getCompanionPanelNode());
            }
            // Chat changes must reach the windows synchronously; a stale note is worse than a repaint.
            refreshCompanionWindows();
            if (panelOpen) {
                renderPanel();
            }
            updateCompanionPanelHandleVisibility();
        });
    }

    // On phones the panel covers the composer. A deliberate Add reveals it and
    // overrides the panel lock; desktop keeps the panel and its lock.
    document.addEventListener(DICE_COMPANION_COMPOSER_REQUEST_EVENT, () => {
        if (panelOpen && isPhonePanelLayout()) {
            closeCompanionPanel();
        }
    });

    registerDockWindow({
        id: PANEL_ID,
        title: () => t`Companions`,
        icon: 'fa-cat',
        normalWidth: DEFAULT_PANEL_WIDTH,
        defaultSide: () => (getPanelEdge() === 'left' ? 'left' : 'right'),
        getElement: getCompanionPanelNode,
        getWidth: () => panelWidth,
        setWidth: width => {
            panelWidth = width;
            storePanelWidth(width);
            syncCompanionPanelDock();
        },
        isOpen: () => panelOpen,
        isBeside: () => !isPhonePanelLayout() && ['left', 'right'].includes(getPanelEdge()),
        showBeside: () => {},
        open: openCompanionPanel,
        close: closeCompanionPanel,
    });
    observeConversationModeState();
    // The story's handle must not cover Scratchpad messages, and one side workspace owns the width.
    document.addEventListener('neconyan:scratchpad-visibility', handleSideWorkspaceVisibilityChange);
    document.addEventListener('neconyan:notes-visibility', handleSideWorkspaceVisibilityChange);
    phoneViewportMedia?.removeEventListener?.('change', syncCompanionPanelDock);
    phoneViewportMedia = globalThis.matchMedia?.(PHONE_VIEWPORT_QUERY) ?? null;
    phoneViewportMedia?.addEventListener?.('change', syncCompanionPanelDock);
    rightNavObserver?.disconnect?.();
    rightNavObserver = null;
    const rightNavPanel = globalThis.document?.getElementById?.('right-nav-panel');
    if (rightNavPanel && typeof MutationObserver === 'function') {
        rightNavObserver = new MutationObserver(() => {
            if (panelOpen) {
                syncCompanionPanelDock();
            }
        });
        rightNavObserver.observe(rightNavPanel, { attributes: true, attributeFilter: ['class'] });
    }
    globalThis.addEventListener?.('resize', syncCompanionPanelDock);
    globalThis.visualViewport?.addEventListener?.('resize', syncCompanionPanelDock);
    syncConversationModePanelVisibility();
    syncCompanionPanelDock();
}
