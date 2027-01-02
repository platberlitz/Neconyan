// main.js - extracted from index.js (mechanical split)
import { clearDomCache } from './attribution.js';
import { destroyGradientAnimationController } from './animation-controller.js';
import { scanAllMessages, stripColorBlocksFromDisplay, syncDialogueCounts } from './color-blocks.js';
import { loadCastSoloCards, seedCastColorsForActiveCard } from './cast-color-sync.js';
import { deleteCharacterKeys } from './character-operations.js';
import { setupContextMenu } from './context-menu.js';
import { DOM_RETRY_REFRESH_DELAYS, POST_MUTATION_DOM_REPAIR_DELAY_MS, clearDecoratedWatchers, clearDialogueCountCache, clearSessionAttributionVerifications, decorateAllMessages, reconcileMessageQuoteOverridesAfterDeletion, scheduleDomRefreshSeries, scheduleDomSettleRefresh, scheduleMessageDomRepair, setupChatObserver, setupChatRootObserver, startDomHealthCheck, stopDomHealthCheck, undecorateAllMessages } from './dom-engine.js';
import { scheduleCustomFontRefresh } from './fonts.js';
import { redo, undo } from './history.js';
import { applyHtmlBreakingSpanRepair, applyOverreachingSpanRepair, applyToolCallMessageRepair, cancelPendingNewMessageWork, commit, onNewMessage, repaintDomAfterCharacterDataChange, resumePendingChatSave } from './live-colors.js';
import { consumeMainAiQuietGenerationEnd, populateProfileDropdown } from './llm.js';
import { detectTheme, getReadableSurfaceSignature, hasMessageSurface, invalidateThemeCache } from './palettes.js';
import { buildMinimalPromptInstruction, flushPromptInjection, getEffectivePromptMode, injectPrompt } from './prompts.js';
import { installSoundEffectPopCleanup, markFreshSoundEffects } from './sound-effect-pop.js';
import { eventSource, event_types, getContext } from './st-api.js';
import { attributionChatGeneration, autoSyncPendingRecord, characterColors, expandedCharacterRows, groupProfiles, isDomEngine, isStreamingGenerationActive, lastCharKey, lastProcessedMessageSignature, pendingAttributionVerifications, runtimeState, selectedCharacterKeys, setAttributionChatGeneration, setEnabledLifecycleSynchronizer, setIsStreamingGenerationActive, setLastCharKey, setLastProcessedMessageSignature, setPendingAttributionVerifications, setSwapMode, settings, swapMode } from './state.js';
import { beginStreamingPaint, endStreamingPaint, paintPreviewMessage } from './streaming-paint.js';
import { confirmAutoSyncRecord, doAutoSyncMarkersMatch, ensureRegexScript, getAutoSyncRecord, getCharKey, getStorageKey, hasInstalledTrimRules, initAutoSync, loadData, markCurrentPersonaKept, migrateLegacyLocalStorageIfNeeded, migrateRenamedCharacterStorage, migrateRenamedChatStorage, persistLocalEnabledState, saveData, stopAutoSyncPolling, syncAutoSyncPolling, tryLoadFromCard, updateAutoSyncUI } from './storage.js';
import { applyRestoredPersonaColor, applyThemeOrBrightnessChange, clearAutoColorizeIndicators, createUI, ensurePersonaCharacter, mountWandMenuItem, renamePersonaCharacter, syncUIWithSettings, updateCharList, updateLegend } from './ui.js';
import { registerSettingsSetupTask } from '../../../../settings-setup.js';
import { cancelStreamingAttributionVerification, captureLoadedAttributionMessageBaseline, clearAutoAttributionVerificationQueue, queueAutoAttributionVerificationForRenderedMessages, scheduleStreamingAttributionVerification } from './verify.js';

let lastAppliedAutoTheme = null;
let lastAppliedAutoSurface = null;
let themeRefreshTimers = [];
let loudGenerationActive = false;
// Impersonate streams into the input box but still fires token events.
let impersonateGenerationActive = false;
let automaticRuntimeActive = false;
let enabledStorageInitialized = false;
let castSeedCharKey = null;
let regexInstallTimer = null;
let resolveRegexInstall = null;
let dialogueColorsMacroRegistered = false;

// The host repaints its theme at an unknown time after SETTINGS_UPDATED (CSS variables,
// transitions, background images), so a single early probe reads the old surface and
// concludes nothing changed. A short series catches the settle whenever it lands; once a
// probe repaints, the refreshed baselines make every later probe a no-op.
const THEME_SETTLE_PROBE_DELAYS_MS = [100, 400, 1200, 2500];

function scheduleAutoThemeProbes() {
    for (const timer of themeRefreshTimers) clearTimeout(timer);
    themeRefreshTimers = [];
    if (!settings.enabled) return;
    themeRefreshTimers = THEME_SETTLE_PROBE_DELAYS_MS.map(delay => setTimeout(() => {
        if (!settings.enabled || settings.themeMode !== 'auto') return;
        invalidateThemeCache();
        const currentTheme = detectTheme();
        // With no message on screen there is no surface to judge, so the last one stands.
        const currentSurface = hasMessageSurface() ? getReadableSurfaceSignature() : null;
        const themeChanged = lastAppliedAutoTheme
            && (currentTheme !== lastAppliedAutoTheme
                || (currentSurface !== null && currentSurface !== lastAppliedAutoSurface));
        lastAppliedAutoTheme = currentTheme;
        if (currentSurface !== null) lastAppliedAutoSurface = currentSurface;
        if (themeChanged) applyThemeOrBrightnessChange(() => {}, { saveImmediately: true, saveOnlyChanges: true });
    }, delay));
}

function finishRegexScriptInstall() {
    clearTimeout(regexInstallTimer);
    regexInstallTimer = null;
    resolveRegexInstall?.();
    resolveRegexInstall = null;
}

function scheduleRegexScriptInstall() {
    finishRegexScriptInstall();
    // Adding the trim rules changes settings, which a reply the server writes must not see land later.
    registerSettingsSetupTask('dialogue-colors trim rules', new Promise(resolve => { resolveRegexInstall = resolve; }));
    regexInstallTimer = setTimeout(() => {
        regexInstallTimer = null;
        try {
            if (settings.enabled) ensureRegexScript();
        } finally {
            finishRegexScriptInstall();
        }
    }, 1000);
}

function startAutomaticRuntime() {
    if (!settings.enabled || automaticRuntimeActive) return false;
    if (!enabledStorageInitialized) {
        migrateLegacyLocalStorageIfNeeded();
        loadData();
        initAutoSync();
        enabledStorageInitialized = true;
        syncUIWithSettings();
    } else {
        syncAutoSyncPolling();
    }
    automaticRuntimeActive = true;
    return true;
}

function stopAutomaticRuntime() {
    cancelPendingNewMessageWork();
    automaticRuntimeActive = false;
    for (const timer of themeRefreshTimers) clearTimeout(timer);
    themeRefreshTimers = [];
    finishRegexScriptInstall();
    stopAutoSyncPolling();
    loudGenerationActive = false;
    impersonateGenerationActive = false;
    setIsStreamingGenerationActive(false);
    clearAutoAttributionVerificationQueue({ clearCooldown: true });
    cancelStreamingAttributionVerification({ clearOverrides: true });
    endStreamingPaint();
    if (runtimeState.chatChangedRafId) cancelAnimationFrame(runtimeState.chatChangedRafId);
    runtimeState.chatChangedRafId = null;
    clearTimeout(runtimeState.chatChangedSettleTimer);
    runtimeState.chatChangedSettleTimer = null;
    clearTimeout(runtimeState.dialogueRecountTimer);
    runtimeState.dialogueRecountTimer = null;
    stopDomHealthCheck();
    clearDecoratedWatchers();
    undecorateAllMessages();
    setupContextMenu();
    runtimeState.chatRootObserver?.disconnect();
    runtimeState.chatRootObserver = null;
    clearTimeout(runtimeState.chatRootObserverTimer);
    runtimeState.chatRootObserverTimer = null;
    destroyGradientAnimationController();
    scheduleCustomFontRefresh(0);
    flushPromptInjection();
    updateLegend();
}

export function syncAutomaticRuntime() {
    // Activation can load settings several times before the checkbox handler's
    // normal save. Make the explicit choice authoritative for every such load.
    persistLocalEnabledState(settings.enabled === true);
    // Presets carry {{dialoguecolors}} whether or not colouring is on. An
    // unregistered macro reaches the model as literal text, so register it even
    // while disabled, when it resolves to nothing.
    registerDialogueColorsMacro();
    if (!settings.enabled) {
        stopAutomaticRuntime();
        return false;
    }
    const activated = startAutomaticRuntime();
    // Once the trim rules are in place, a settings save no longer needs a one-second
    // setup task that server-routed replies must wait for.
    if (activated || !hasInstalledTrimRules()) scheduleRegexScriptInstall();
    if (!activated) return false;

    // A chat/card may have changed while disabled. Load and reconcile that
    // context before any activation repaint or observer can use the old table.
    handleChatChanged();
    setupContextMenu();
    invalidateThemeCache();
    lastAppliedAutoTheme = settings.themeMode === 'auto' ? detectTheme() : null;
    // At start-up no message is drawn yet. Repainting against the bare page rewrote every
    // saved colour, and the first message rewrote them back, two full settings uploads on
    // each start. The settle probes repaint once a chat shows a message.
    lastAppliedAutoSurface = lastAppliedAutoTheme && hasMessageSurface() ? getReadableSurfaceSignature() : null;
    if (lastAppliedAutoSurface) applyThemeOrBrightnessChange(() => {}, { saveImmediately: true, saveOnlyChanges: true });
    return true;
}

export function registerKeyboardShortcuts() {
    if (runtimeState.keyboardSetup) return;
    document.addEventListener('keydown', e => {
        const eventTarget = e.target?.closest ? e.target : e.target?.parentElement;
        const isEditing = eventTarget?.isContentEditable
            || eventTarget?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false" i])');
        if (isEditing) return;

        const key = e.key.toLowerCase();
        if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey && document.activeElement?.closest('#dc-ext')) { e.preventDefault(); undo(); }
        if ((e.ctrlKey || e.metaKey) && (key === 'y' || (key === 'z' && e.shiftKey)) && document.activeElement?.closest('#dc-ext')) { e.preventDefault(); redo(); }
    });
    runtimeState.keyboardSetup = true;
}

export function resetDialogueCountsForNewChat() {
    cancelPendingNewMessageWork();
    loudGenerationActive = false;
    impersonateGenerationActive = false;
    clearTimeout(runtimeState.dialogueRecountTimer);
    runtimeState.dialogueRecountTimer = null;
    if (!settings.enabled || !automaticRuntimeActive) return;
    setLastProcessedMessageSignature('');

    const removed = settings.clearUnpinnedOnNewChat === true
        && deleteCharacterKeys(Object.keys(characterColors)).removedKeys.length > 0;
    let changed = false;
    for (const entry of Object.values(characterColors)) {
        if (!entry || typeof entry !== 'object') continue;
        if ((Number(entry.dialogueCount) || 0) === 0) continue;
        entry.dialogueCount = 0;
        changed = true;
    }

    if (removed) {
        commit();
        repaintDomAfterCharacterDataChange(0);
    } else if (changed) updateCharList();
}

// Cast members take their solo cards' colours only after the card's own saved colours are in,
// so a colour the card already has for a member is never replaced. Returns the keys seeded now.
function seedCastColorsAfterCardLoad(cardLoad, charKey) {
    const isCurrent = () => settings.enabled && getCharKey() === charKey;
    const applyLateSeed = () => {
        const result = seedCastColorsForActiveCard({ live: true });
        if (result.changed) {
            updateCharList();
            injectPrompt();
            repaintDomAfterCharacterDataChange(0);
        }
        return result;
    };
    // The character list only carries shallow cards, so a solo card's own saved colours
    // arrive with a separate read; members wait for it instead of taking a fallback colour.
    const loadPendingSoloCards = result => {
        if (!result?.pending) return;
        loadCastSoloCards()
            .then(loaded => {
                if (loaded && isCurrent()) applyLateSeed();
            })
            .catch(error => console.error('[Dialogue Colors] Cast solo cards failed to load:', error));
    };
    // Lines already in the chat, such as a group's greeting, take the seeded colours now
    // rather than whenever a later save or sync happens to repaint them.
    if (!cardLoad || typeof cardLoad.then !== 'function') {
        const result = seedCastColorsForActiveCard({ live: true });
        loadPendingSoloCards(result);
        return result.seededKeys;
    }
    cardLoad
        .then(() => {
            if (isCurrent()) loadPendingSoloCards(applyLateSeed());
        })
        .catch(error => console.error('[Dialogue Colors] Cast colour seeding failed:', error));
    return [];
}

export function handleChatChanged() {
    cancelPendingNewMessageWork();
    loudGenerationActive = false;
    impersonateGenerationActive = false;
    clearTimeout(runtimeState.dialogueRecountTimer);
    runtimeState.dialogueRecountTimer = null;
    if (!settings.enabled) {
        stopAutomaticRuntime();
        return;
    }
    if (!automaticRuntimeActive) return;
    resumePendingChatSave();
    selectedCharacterKeys.clear();
    setAttributionChatGeneration(attributionChatGeneration + 1);
    setIsStreamingGenerationActive(false);
    cancelStreamingAttributionVerification({ clearOverrides: true });
    endStreamingPaint();
    setPendingAttributionVerifications([]);
    clearAutoAttributionVerificationQueue({ clearCooldown: true });
    captureLoadedAttributionMessageBaseline();
    clearAutoColorizeIndicators();
    clearDomCache();
    clearDialogueCountCache();
    clearSessionAttributionVerifications();
    stopDomHealthCheck();
    clearDecoratedWatchers();
    const currentCharKey = getCharKey();
    let castSeededKeys = [];
    let cardLoad = null;
    if (currentCharKey !== lastCharKey) {
        expandedCharacterRows.clear();
        setSwapMode(null);
        loadData();
        if (!Object.keys(characterColors).length && !Object.keys(groupProfiles).length) {
            cardLoad = tryLoadFromCard({ colorsOnly: true });
        }
        setLastCharKey(currentCharKey);
        setLastProcessedMessageSignature('');
        syncUIWithSettings();
    }
    // Startup loads the colour table before the first chat opens, so the key check above can
    // be skipped for the first card; cast seeding keeps its own record of the card it last saw.
    if (castSeedCharKey !== currentCharKey) {
        castSeedCharKey = currentCharKey;
        castSeededKeys = seedCastColorsAfterCardLoad(cardLoad, currentCharKey);
    }
    // A bare reconcileMessageQuoteOverridesAfterDeletion() is reserved for an
    // actual deletion; activation must not discard ambiguous ID-less records.
    reconcileMessageQuoteOverridesAfterDeletion(undefined, { deletion: false });
    // Undo the damage older versions did to tool-call messages, before stripColorBlocksFromDisplay
    // hides the block it looks for and before the deferred scanAllMessages below re-ingests it.
    // Not gated on a setting: the guard in isColorableMessage is its own gate, so once a chat is
    // repaired the condition can never be true again, and this writes only when it changed something.
    void applyToolCallMessageRepair({ silent: true })
        .catch(error => console.error('[Dialogue Colors] Tool-call repair failed:', error));
    // Same shape, same reason: undo the font tags older versions spliced into HTML elements
    // before the display strip and the deferred rescan read the message text.
    void applyHtmlBreakingSpanRepair({ silent: true })
        .catch(error => console.error('[Dialogue Colors] HTML markup repair failed:', error));
    // And pull back the spans a model closed at the end of the sentence instead of after the
    // closing delimiter, which paints the speech tag in the speaker's color.
    void applyOverreachingSpanRepair({ silent: true })
        .catch(error => console.error('[Dialogue Colors] Color span trim failed:', error));
    if (settings.autoPersonaCharacter === true) ensurePersonaCharacter({ silent: true });
    const chat = getContext()?.chat || [];
    syncDialogueCounts(chat);
    updateCharList();
    injectPrompt();
    stripColorBlocksFromDisplay();
    setupChatRootObserver();
    setupChatObserver();
    startDomHealthCheck();
    scheduleDomRefreshSeries(150);
    scheduleCustomFontRefresh(150);
    const scanGeneration = attributionChatGeneration;
    const scanStorageKey = getStorageKey();
    if (runtimeState.chatChangedRafId) cancelAnimationFrame(runtimeState.chatChangedRafId);
    runtimeState.chatChangedRafId = requestAnimationFrame(() => {
        runtimeState.chatChangedRafId = null;
        if (!settings.enabled) return;
        setupChatObserver();
        startDomHealthCheck();
        decorateAllMessages();
        scheduleDomSettleRefresh(DOM_RETRY_REFRESH_DELAYS);
        scheduleCustomFontRefresh(0);
    });
    clearTimeout(runtimeState.chatChangedSettleTimer);
    runtimeState.chatChangedSettleTimer = setTimeout(() => {
        runtimeState.chatChangedSettleTimer = null;
        if (!settings.enabled) return;
        if (scanGeneration !== attributionChatGeneration || scanStorageKey !== getStorageKey()) return;
        setupChatObserver();
        startDomHealthCheck();
        scheduleDomSettleRefresh(DOM_RETRY_REFRESH_DELAYS);
        scheduleCustomFontRefresh(0);
    }, 250);
    // Colours seeded from solo cards are not a reason to skip the first scan of a new chat.
    const shouldInitialScan = settings.enabled
        && settings.autoScanOnLoad !== false
        && Object.keys(characterColors).every(key => castSeededKeys.includes(key));
    if (shouldInitialScan) {
        setTimeout(() => {
            if (!settings.enabled || settings.autoScanOnLoad === false) return;
            if (scanGeneration !== attributionChatGeneration || scanStorageKey !== getStorageKey()) return;
            if (document.querySelectorAll('.mes').length) scanAllMessages({ notify: false });
            stripColorBlocksFromDisplay();
            setupChatObserver();
            startDomHealthCheck();
            scheduleDomRefreshSeries(0);
            scheduleCustomFontRefresh(0);
        }, 1000);
    }
}

function scheduleExactDialogueRecount(chat) {
    if (!Array.isArray(chat)) return;
    clearTimeout(runtimeState.dialogueRecountTimer);
    runtimeState.dialogueRecountTimer = setTimeout(() => {
        runtimeState.dialogueRecountTimer = null;
        if (!settings.enabled || !automaticRuntimeActive || getContext()?.chat !== chat) return;
        if (syncDialogueCounts(chat)) updateCharList();
        updateLegend();
    }, 100);
}

export function handleCharacterMessageRendered(mesIndex) {
    if (!settings.enabled || !automaticRuntimeActive) return;
    const chat = getContext()?.chat;
    const index = Number(mesIndex);
    const message = Array.isArray(chat) && Number.isInteger(index) && index >= 0 ? chat[index] : null;
    if (message) {
        scheduleMessageDomRepair(index, {
            delay: 0,
            source: 'lifecycle',
            forceVerify: true,
            verifyDelay: 250,
            renderFallback: false,
        });
        onNewMessage(index, message, chat);
    } else {
        onNewMessage();
    }
    scheduleDomRefreshSeries(120);
    scheduleCustomFontRefresh(120);
}

export function handleMessageUpdated(mesIndex) {
    if (!settings.enabled || !automaticRuntimeActive) return;
    // A swipe reuses the same mesid with an entirely different body, so the
    // frozen streaming assignments and the cached target must both be dropped.
    cancelStreamingAttributionVerification();
    endStreamingPaint();
    scheduleExactDialogueRecount(getContext()?.chat);
    const index = Number(mesIndex);
    if (Number.isFinite(index) && index >= 0) {
        scheduleMessageDomRepair(index, {
            delay: 0,
            source: 'lifecycle',
            forceVerify: true,
            verifyDelay: 250,
            renderFallback: false,
        });
        scheduleCustomFontRefresh(100);
        return;
    }

    scheduleDomRefreshSeries(200);
    scheduleCustomFontRefresh(200);

    const chatGeneration = attributionChatGeneration;
    setTimeout(() => {
        if (!settings.enabled || !isDomEngine()) return;
        if (chatGeneration !== attributionChatGeneration) return;
        decorateAllMessages();
        queueAutoAttributionVerificationForRenderedMessages({ delay: 250 });
    }, POST_MUTATION_DOM_REPAIR_DELAY_MS);
}

export function handleMessageDeleted() {
    cancelPendingNewMessageWork();
    if (!settings.enabled || !automaticRuntimeActive) return;
    clearTimeout(runtimeState.dialogueRecountTimer);
    runtimeState.dialogueRecountTimer = null;
    cancelStreamingAttributionVerification();
    endStreamingPaint();
    reconcileMessageQuoteOverridesAfterDeletion();
    clearDialogueCountCache();
    const chat = getContext()?.chat || [];
    if (syncDialogueCounts(chat)) updateCharList();
    updateLegend();
    scheduleDomRefreshSeries(0);
    scheduleCustomFontRefresh(0);
}

export function registerEventHandlers() {
    if (runtimeState.eventsRegistered) return;
    runtimeState.eventHandlers = {
        previewRendered: ({ detail }) => {
            if (settings.enabled && automaticRuntimeActive) paintPreviewMessage(detail?.message, detail?.element);
        },
        generationStarted: (type, _options, dryRun) => {
            if (!settings.enabled || !automaticRuntimeActive) return;
            if (dryRun) return;
            if (type !== 'quiet') loudGenerationActive = true;
            if (type !== 'quiet') impersonateGenerationActive = type === 'impersonate';
        },
        generationAfterCommands: (_type, _options, dryRun) => {
            if (settings.enabled && automaticRuntimeActive && !dryRun) flushPromptInjection();
        },
        characterMessageRendered: handleCharacterMessageRendered,
        messageRendered: () => { if (settings.enabled && automaticRuntimeActive) { scheduleDomRefreshSeries(120); scheduleCustomFontRefresh(120); } },
        messageUpdated: handleMessageUpdated,
        messageDeleted: handleMessageDeleted,
        // No timers here. The host emits this before its .mes_text write, so
        // the first token arms the streaming observer and later tokens only
        // check that the observed target still exists; the observer repaints
        // each visible write in the same frame.
        streamToken: () => { if (settings.enabled && automaticRuntimeActive && !impersonateGenerationActive) { setIsStreamingGenerationActive(true); beginStreamingPaint(); scheduleStreamingAttributionVerification(); } },
        generationEnded: () => {
            if (!settings.enabled || !automaticRuntimeActive) return;
            // GENERATION_ENDED has no type payload. A preceding non-quiet start
            // takes priority over an overlapping extension quiet request.
            let isQuietEnd = false;
            if (loudGenerationActive) loudGenerationActive = false;
            else isQuietEnd = consumeMainAiQuietGenerationEnd();
            if (!isQuietEnd) impersonateGenerationActive = false;
            // Streaming teardown runs even for quiet ends, or the frozen
            // assignments get replayed onto a different message body.
            setIsStreamingGenerationActive(false);
            endStreamingPaint();
            cancelStreamingAttributionVerification();
            if (isQuietEnd) return;
            // Frozen mid-stream guesses are corrected here, in one pass, once
            // the full text (and its trailing speech tags) is available.
            scheduleDomRefreshSeries(0);
            scheduleCustomFontRefresh(0);
            // Run post-generation verification sweep for unverified rendered messages.
            if (isDomEngine()) queueAutoAttributionVerificationForRenderedMessages({ delay: 300 });
        },
        generationInterrupted: () => {
            cancelPendingNewMessageWork();
            loudGenerationActive = false;
            impersonateGenerationActive = false;
            // ponytail: host suppresses GENERATION_ENDED on stop/error, so teardown must run here too.
            if (!automaticRuntimeActive) return;
            setIsStreamingGenerationActive(false);
            endStreamingPaint();
            cancelStreamingAttributionVerification();
        },
        chatCreated: resetDialogueCountsForNewChat,
        chatChanged: () => {
            handleChatChanged();
            if (settings.enabled && automaticRuntimeActive) scheduleAutoThemeProbes();
        },
        // Storage identity follows host renames even while colouring is disabled.
        chatRenamed: async payload => {
            try {
                const result = await migrateRenamedChatStorage(payload);
                if (!result.ok) console.warn('[Dialogue Colors] Chat storage rename migration was not persisted.', result);
                if (result.activeChanged && settings.enabled) handleChatChanged();
            } catch (error) {
                console.warn('[Dialogue Colors] Chat storage rename migration failed.', error);
            }
        },
        // Same as chat renames: skipping this while disabled orphans the card's colours for good.
        characterRenamed: (oldValue, newValue) => {
            void migrateRenamedCharacterStorage(oldValue, newValue)
                .then(result => {
                    if (!result?.ok) console.warn('[Dialogue Colors] Character storage rename migration was not persisted.', result);
                })
                .catch(error => console.warn('[Dialogue Colors] Character storage rename migration failed.', error));
        },
        personaChanged: () => {
            if (!settings.enabled || !automaticRuntimeActive) {
                updateCharList();
                return;
            }
            // Each persona keeps its own pinned color, so a switch has to swap the pin in
            // before anything repaints, whether or not the persona entry is auto-created.
            // applyRestoredPersonaColor persists and repaints the swap; the settings list
            // alone would leave the chat showing the previous persona's color.
            const autoPersona = settings.autoPersonaCharacter === true;
            applyRestoredPersonaColor();
            if (autoPersona) ensurePersonaCharacter({ silent: true });
            const kept = markCurrentPersonaKept();
            if (kept) saveData();
            if (!isDomEngine()) decorateAllMessages();
            updateCharList();
        },
        personaRenamed: payload => {
            if (!settings.enabled || !automaticRuntimeActive) return;
            if (renamePersonaCharacter(payload?.oldName, payload?.newName)) updateCharList();
        },
        settingsUpdated: () => {
            syncAutomaticRuntime();
            if (!settings.enabled) return;
            scheduleAutoThemeProbes();
            const record = getAutoSyncRecord(false);
            if (!record) return;
            if (!autoSyncPendingRecord || doAutoSyncMarkersMatch(record, autoSyncPendingRecord)) {
                confirmAutoSyncRecord(record);
            }
        },
    };
    lastAppliedAutoTheme = null;
    document.addEventListener('neconyan:roleplay-preview-rendered', runtimeState.eventHandlers.previewRendered);
    if (event_types.GENERATION_STARTED) eventSource.on(event_types.GENERATION_STARTED, runtimeState.eventHandlers.generationStarted);
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, runtimeState.eventHandlers.generationAfterCommands);
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, runtimeState.eventHandlers.characterMessageRendered);
    if (event_types.USER_MESSAGE_RENDERED) eventSource.on(event_types.USER_MESSAGE_RENDERED, runtimeState.eventHandlers.messageRendered);
    if (event_types.MESSAGE_UPDATED) eventSource.on(event_types.MESSAGE_UPDATED, runtimeState.eventHandlers.messageUpdated);
    if (event_types.MESSAGE_SWIPED) eventSource.on(event_types.MESSAGE_SWIPED, runtimeState.eventHandlers.messageUpdated);
    if (event_types.MESSAGE_DELETED) eventSource.on(event_types.MESSAGE_DELETED, runtimeState.eventHandlers.messageDeleted);
    for (const eventName of new Set([event_types.STREAM_TOKEN_RECEIVED, event_types.SMOOTH_STREAM_TOKEN_RECEIVED].filter(Boolean))) {
        eventSource.on(eventName, runtimeState.eventHandlers.streamToken);
    }
    if (event_types.GENERATION_ENDED) eventSource.on(event_types.GENERATION_ENDED, runtimeState.eventHandlers.generationEnded);
    for (const eventName of new Set([
        event_types.GENERATION_STOPPED,
        event_types.GENERATION_ERROR,
        event_types.GENERATION_FAILED,
        event_types.CHAT_RESET,
    ].filter(Boolean))) {
        eventSource.on(eventName, runtimeState.eventHandlers.generationInterrupted);
    }
    if (event_types.CHAT_CREATED) eventSource.on(event_types.CHAT_CREATED, runtimeState.eventHandlers.chatCreated);
    if (event_types.GROUP_CHAT_CREATED) eventSource.on(event_types.GROUP_CHAT_CREATED, runtimeState.eventHandlers.chatCreated);
    eventSource.on(event_types.CHAT_CHANGED, runtimeState.eventHandlers.chatChanged);
    if (event_types.CHAT_RENAMED) eventSource.on(event_types.CHAT_RENAMED, runtimeState.eventHandlers.chatRenamed);
    if (event_types.CHARACTER_RENAMED) eventSource.on(event_types.CHARACTER_RENAMED, runtimeState.eventHandlers.characterRenamed);
    if (event_types.PERSONA_CHANGED) eventSource.on(event_types.PERSONA_CHANGED, runtimeState.eventHandlers.personaChanged);
    if (event_types.PERSONA_UPDATED) eventSource.on(event_types.PERSONA_UPDATED, runtimeState.eventHandlers.personaChanged);
    if (event_types.PERSONA_RENAMED) eventSource.on(event_types.PERSONA_RENAMED, runtimeState.eventHandlers.personaRenamed);
    eventSource.on(event_types.SETTINGS_UPDATED, runtimeState.eventHandlers.settingsUpdated);
    eventSource.on(event_types.CHAT_CHANGED, () => populateProfileDropdown());
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, (messageId, type) => markFreshSoundEffects(messageId, type));
    installSoundEffectPopCleanup();
    // ponytail: the host builds #extensionsMenu on its own schedule; mounting is idempotent,
    // so whichever of init() or APP_READY runs second does nothing.
    if (event_types.APP_READY) eventSource.on(event_types.APP_READY, mountWandMenuItem);
    runtimeState.eventsRegistered = true;
}

/**
 * The one {{dialoguecolors}} value: disabled, local DOM and colorize-profile modes
 * deliver nothing, and profile outranks auto-detection, exactly as the registered
 * macro below. Exported so server-owned prompts capture the same text the browser
 * macro would have delivered instead of reaching the model as a literal placeholder.
 */
export function resolveDialogueColorsMacro() {
    // Profile mode colors in a second request, so the macro delivers nothing:
    // a leftover {{dialoguecolors}} in a preset must not reach the reply model.
    if (!settings.enabled || isDomEngine() || getEffectivePromptMode() === 'profile') return '';
    return buildMinimalPromptInstruction();
}

export function registerDialogueColorsMacro() {
    if (dialogueColorsMacroRegistered) return;
    try {
        const context = getContext();
        const macroCallback = () => resolveDialogueColorsMacro();

        if (context && context.registerMacro) {
            context.registerMacro('dialoguecolors', macroCallback);
            dialogueColorsMacroRegistered = true;
            console.log('[Dialogue Colors] Macro registered: {{dialoguecolors}}');
        } else {
            console.warn('[Dialogue Colors] registerMacro not available - macro mode will not work');
        }
    } catch (e) {
        console.error('[Dialogue Colors] Failed to register macro:', e);
    }
}

export async function install() {
    setEnabledLifecycleSynchronizer(syncAutomaticRuntime);
    globalThis.DialogueColorsInterceptor = async function (_chat, _contextSize, _abort, type) {
        if (type !== 'quiet' && settings.enabled && automaticRuntimeActive && !isDomEngine()) flushPromptInjection();
    };
    registerEventHandlers();
    await new Promise(resolve => setTimeout(resolve, 100));
    init();
}

export function init() {
    // Load enough state to render the settings UI, but do not migrate or persist
    // anything until the stored enabled flag is known.
    loadData({ persistPrevious: false, persistMigrations: false, allowMetadataPersistence: false });
    syncAutomaticRuntime();

    let waitAttempts = 0;
    let finishPanel;
    runtimeState.panelReady = new Promise(resolve => { finishPanel = resolve; });
    const waitUI = setInterval(() => {
        waitAttempts++;
        if (document.getElementById('extensions_settings')) {
            clearInterval(waitUI);
            finishPanel();
            createUI();
            mountWandMenuItem();
            registerKeyboardShortcuts();
            updateAutoSyncUI();
            populateProfileDropdown();
            if (settings.enabled) {
                clearDomCache();
                flushPromptInjection();
                setupChatRootObserver();
                setupChatObserver();
                startDomHealthCheck();
                scheduleDomRefreshSeries(150);
                scheduleCustomFontRefresh(150);
            }
        } else if (waitAttempts > 60) {
            clearInterval(waitUI);
            finishPanel();
            console.warn('[Dialogue Colors] #extensions_settings never appeared after 30s; the settings panel was not created. Reload SillyTavern to retry.');
        }
    }, 500);
}
