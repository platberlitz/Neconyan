/**
 * Story Mode: NovelAI-style co-writing on top of the normal Neconyan chat.
 * The chat is the manuscript (one message = one block); this file only wires
 * the host's events to src/api.js (host I/O) and src/ui.js (DOM).
 * index.js loads it the first time Story Mode is opened, so none of this is
 * part of a cold start.
 */
import * as api from './api.js';
import * as ui from './ui.js';
import { BODY_CLASS, parseStoryArg } from './core.js';
import * as manuscript from './manuscript.js';
import * as selection from './selection.js';
import * as presets from './presets.js';
import * as codex from './codex.js';
import { invalidateSource } from './state-contract.js';
import * as promptBlocks from './prompt-blocks.js';
import { cancelDeferredStep, SUMMARIES_PROMPT_KEY } from './compaction.js';
import * as studio from './studio.js';
import { createWorkshopDeps } from './workshop-host.js';
import * as wiring from './studio-wiring.js';
import { assertCapabilities, observeHostBusy, openStoryMode } from './shell.js';
import { hideStartPanel, showStartPanel } from './start-panel.js';
import { createBlankStory, listBlankStories, openBlankStory } from './standalone.js';
import { askTitle, deleteStory, duplicateStory, renameStory } from './blank-stories.js';
import { mountUnsaved, syncUnsaved, unmountUnsaved } from './unsaved.js';

const subscriptions = [];
let workshop = null;
let workshopLoading = null;
let active = false;
let mounted = false;
let changingMode = false;
let observer = null;
let busyObserver = null;
let stampFrame = 0;
let modeLifecycle = null;
let presented = false;
let starting = false;
let startNeedsCharacter = false;
let holdStart = 0;

function leaveSource() {
    invalidateSource();
    api.forgetSourceHistory();
    cancelDeferredStep();
    api.clearRules();
    api.clearDirection();
    promptBlocks.clearPromptBlocks();
    ctx().setExtensionPrompt(SUMMARIES_PROMPT_KEY, '', 0, 0);
    wiring.disposeStoryTray();
}

function registerModeLifecycle() {
    const lifecycles = globalThis.NeconyanModeLifecycle || {};
    modeLifecycle = {
        open,
        setEnabled: (enabled, options = {}) => setEnabled(enabled, { renderDrawer: true, ...options }),
        isBusy: () => api.isBusy(),
        ownsSurface: true,
        isPresented,
        isStarting,
        openStory: openStoryById,
    };
    lifecycles.story = modeLifecycle;
    globalThis.NeconyanModeLifecycle = lifecycles;
}

function unregisterModeLifecycle() {
    if (globalThis.NeconyanModeLifecycle?.story === modeLifecycle) {
        delete globalThis.NeconyanModeLifecycle.story;
    }
    modeLifecycle = null;
}

function ctx() {
    return globalThis.SillyTavern.getContext();
}

function subscribe(context, eventType, handler) {
    if (!eventType) {
        return;
    }
    context.eventSource.on(eventType, handler);
    subscriptions.push({ eventType, handler });
}

function unsubscribeAll() {
    const context = ctx();
    for (const { eventType, handler } of subscriptions.splice(0)) {
        context.eventSource.removeListener(eventType, handler);
    }
}

function scheduleStamp() {
    if (!document.body.classList.contains(BODY_CLASS)) {
        return;
    }
    cancelAnimationFrame(stampFrame);
    stampFrame = requestAnimationFrame(() => {
        if (!document.body.classList.contains(BODY_CLASS)) {
            return;
        }
        try {
            ui.stampBlocks();
            ui.refreshBar();
            manuscript.renderAll();
            codex.onChatChanged();
            wiring.refreshStudioWiring();
        } catch (error) {
            console.warn('[Story Mode] stamping failed', error);
        }
    });
}

/** Re-resolves the per-chat state and makes the page match it. */
function apply({ renderDrawer = true } = {}) {
    if (!active) {
        return;
    }
    const enabled = api.isEnabled();
    const changed = presented !== enabled;
    if (presented && !enabled) leaveSource();
    presented = enabled;
    if (enabled) {
        api.setRules();
    } else {
        api.clearRules();
        api.clearDirection();
    }
    api.applyAgentGate();
    if (enabled) closeStart({ notify: false });
    ui.applyState(enabled);
    void syncUnsaved(enabled);
    if (enabled) codex.syncCodexPanel();
    else codex.renderEntityMarks();
    selection.applyState(enabled);
    if (changed) {
        void workshop?.refresh();
        wiring.studioChatChanged();
    }
    window.dispatchEvent(new CustomEvent('neconyan:story-state-changed', { detail: { enabled } }));
    if (renderDrawer) {
        ui.renderDrawer();
    }
}

export async function setEnabled(enabled, { renderDrawer = false, presentationOnly = false, navigationGuard = () => true } = {}) {
    if (!navigationGuard()) return false;
    if (!active || changingMode) return false;
    if (!enabled && starting && !presented) {
        closeStart();
        return true;
    }
    if (api.isBusy()) {
        api.toast('info', 'Let the current reply finish before changing Meownuscript.');
        return false;
    }
    if (!enabled && ctx().standaloneStory) return closeBlankStory();
    if (!api.hasChat()) {
        api.toast('info', 'Open a chat first, then turn it into a story.');
        ui.renderDrawer();
        return false;
    }
    changingMode = true;
    if (!enabled && presented) {
        leaveSource();
        presented = false;
    }
    try {
        if (presentationOnly) {
            if (!api.presentChat(enabled)) return false;
        } else if (!await api.setChatFlag(enabled)) return false;
    } catch (error) {
        console.error('[Story Mode] mode preference was not saved', error);
        api.toast('error', 'Meownuscript could not save this chat preference. Try again.');
        apply({ renderDrawer: true });
        return false;
    } finally {
        changingMode = false;
    }
    if (!navigationGuard()) return false;
    if (enabled && document.body.classList.contains('neconyan')) {
        window.dispatchEvent(new CustomEvent('sb:close-conversation-workspace'));
        window.dispatchEvent(new CustomEvent('neconyan:open-story'));
    }
    apply({ renderDrawer });
    if (!enabled) {
        void workshop?.refresh();
        wiring.studioChatChanged();
    }
    return true;
}

function storyState(enabled, extra = {}) {
    window.dispatchEvent(new CustomEvent('neconyan:story-state-changed', { detail: { enabled, ...extra } }));
}

function describeStart() {
    const context = ctx();
    const group = context.groupId == null ? null : context.groups?.find(item => String(item.id) === String(context.groupId));
    const character = context.characterId == null ? null : context.characters?.[context.characterId];
    const hasCharacter = Boolean(group || character);
    const blank = Boolean(context.standaloneStory);
    return {
        hasCharacter,
        isGroup: Boolean(group),
        name: group?.name || character?.name || (!blank && context.name2) || 'this character',
        hasChat: api.hasChat() && !blank,
        canStartNew: hasCharacter && typeof context.doNewChat === 'function',
    };
}

const startHandlers = {
    describe: describeStart,
    startNew: startNewStory,
    turnIntoStory: () => setEnabled(true, { renderDrawer: true }),
    chooseCharacter,
    listStories: async () => (await import('./timelines.js')).listStoryChats(),
    openStory,
    startBlank: startBlankStory,
    openBundle: openBundleFile,
    listBlank: listBlankStories,
    openBlank: (story) => openStoryById(story.id),
    exportBlank: exportBlankStory,
    renameBlank: renameStory,
    duplicateBlank: duplicateStory,
    deleteBlank: deleteStory,
};

function showStart() {
    const first = !starting;
    starting = true;
    startNeedsCharacter = !describeStart().hasCharacter;
    if (!showStartPanel(startHandlers)) {
        starting = false;
        return false;
    }
    if (first) {
        if (document.body.classList.contains('neconyan')) {
            window.dispatchEvent(new CustomEvent('sb:close-conversation-workspace'));
            window.dispatchEvent(new CustomEvent('neconyan:open-story'));
        }
        storyState(false, { starting: true });
    }
    return true;
}

function closeStart({ notify = true } = {}) {
    if (!starting) return;
    starting = false;
    startNeedsCharacter = false;
    hideStartPanel();
    if (notify) storyState(presented, { starting: false });
}

async function startNewStory() {
    if (!active || !starting) return false;
    if (api.isBusy()) {
        api.toast('info', 'Let the current reply finish before starting a new story.');
        return false;
    }
    const context = ctx();
    const before = context.getCurrentChatId?.() ?? context.chatId;
    holdStart += 1;
    try {
        await context.doNewChat();
    } catch (error) {
        console.error('[Story Mode] a new chat could not be started', error);
    } finally {
        holdStart -= 1;
    }
    if (!active || (!starting && !presented)) return false;
    const after = ctx().getCurrentChatId?.() ?? ctx().chatId;
    if (!after || after === before) {
        api.toast('error', 'A new story could not be started. Try again.');
        if (starting) showStart();
        return false;
    }
    if (await setEnabled(true, { renderDrawer: true })) return true;
    if (!presented) showStart();
    return false;
}

function chooseCharacter() {
    const shell = globalThis.NeconyanShell;
    if (typeof shell?.openTab === 'function') {
        shell.openTab('characters', 'characters');
        return true;
    }
    api.toast('info', 'Open the Characters panel and choose a character first.');
    return false;
}

async function openStory(item) {
    const context = ctx();
    if (!active || !starting || !item?.id || api.isBusy()) return false;
    holdStart += 1;
    try {
        if (context.groupId != null) await context.openGroupChat(context.groupId, item.id);
        else await context.openCharacterChat(item.id);
    } catch (error) {
        console.error('[Story Mode] the story could not be opened', error);
    } finally {
        holdStart -= 1;
    }
    if (!active || (!starting && !presented)) return false;
    if ((ctx().getCurrentChatId?.() ?? ctx().chatId) !== item.id) {
        api.toast('error', 'That story could not be opened. Try again.');
        if (starting) showStart();
        return false;
    }
    if (presented && api.getChatFlag() === true) return true;
    // Older versions saved `false` whenever the mode was left, so choosing the story here is what marks it again.
    if (await setEnabled(true, { renderDrawer: true })) return true;
    if (!presented) showStart();
    return false;
}

/** Settings can ask for Mewmory in every new chat, and a new story counts as one. Writing never waits for it. */
function enableMemory() {
    import('../../../../mewmory/index.js')
        .then(({ enableMewmoryForNewChat }) => enableMewmoryForNewChat())
        .catch(error => console.warn('[Story Mode] Mewmory was not turned on for the new story:', error));
}

async function startBlankStory() {
    if (!active) return false;
    if (api.isBusy()) {
        api.toast('info', 'Let the current reply finish before starting a new story.');
        return false;
    }
    const title = await askTitle('Name your story, or leave it empty for now', { okButton: 'Start writing' });
    if (title === null || !active) return false;
    let story;
    try {
        story = await createBlankStory(title);
    } catch (error) {
        console.error('[Story Mode] a blank story could not be created', error);
        api.toast('error', 'A new story could not be started. Try again.');
        return false;
    }
    if (!await openStoryById(story.id)) return false;
    enableMemory();
    document.getElementById('send_textarea')?.focus();
    return true;
}

async function openBundleFile(file) {
    if (!active) return false;
    if (api.isBusy()) {
        api.toast('info', 'Let the current reply finish before opening another story.');
        return false;
    }
    const { openStoryBundle } = await import('./bundle-story.js');
    const story = await openStoryBundle(file, { onUncertain: () => { if (starting) showStart(); } });
    return story && active ? openStoryById(story.id) : false;
}

/** Opens a story that belongs to no character, from the start page or from the account's search. */
export async function openStoryById(id) {
    if (!active || changingMode) return false;
    if (api.isBusy()) {
        api.toast('info', 'Let the current reply finish before opening another story.');
        return false;
    }
    if (ctx().standaloneStory?.id !== id) {
        holdStart += 1;
        try {
            await openBlankStory(id);
        } catch (error) {
            console.error('[Story Mode] the story could not be opened', error);
        } finally {
            holdStart -= 1;
        }
        if (!active) return false;
        if (ctx().standaloneStory?.id !== id) {
            api.toast('error', 'That story could not be opened. Try again.');
            if (starting) showStart();
            return false;
        }
    }
    return setEnabled(true, { renderDrawer: true, presentationOnly: true });
}

async function exportBlankStory(story) {
    if (!await openStoryById(story.id)) return false;
    const { openExportDialog } = await import('./export.js');
    await openExportDialog();
    return true;
}

/** A blank story only exists in this mode, so leaving the mode saves it and closes it. */
async function closeBlankStory() {
    try {
        await ctx().closeCurrentChat();
    } catch (error) {
        console.error('[Story Mode] the story could not be closed', error);
    }
    return !ctx().standaloneStory;
}

/** Puts the open blank story away and shows the start page with the list of stories. */
export async function showStories() {
    if (!active || api.isBusy()) return false;
    if (ctx().standaloneStory && !await closeBlankStory()) return false;
    return showStart();
}

/**
 * Opening Story Mode never changes a chat by itself: a chat that is already a
 * story shows its manuscript, any other chat gets the start page.
 */
export async function open({ navigationGuard = () => true } = {}) {
    if (!navigationGuard()) return false;
    if (!active || changingMode) return false;
    if (api.hasChat() && api.isStoryChat()) {
        return setEnabled(true, { renderDrawer: true, presentationOnly: true, navigationGuard });
    }
    if (presented) return true;
    return showStart();
}

export async function onStoryCommand(arg) {
    if (!active) {
        return 'Meownuscript is disabled.';
    }
    const next = parseStoryArg(arg, api.isEnabled());
    if (next === null) {
        return 'Use /meownuscript on, /meownuscript off or /meownuscript toggle.';
    }
    if (!api.hasChat()) {
        return 'Open a chat first.';
    }
    if (!await setEnabled(next, { renderDrawer: true })) return 'Meownuscript preference was not saved.';
    return next ? 'on' : 'off';
}

/** Whether Story Mode is on for the open chat. */
export function isEnabled() {
    return api.isEnabled();
}

export function isBusy() {
    return api.isBusy();
}

/** Whether the manuscript or the start page is on screen in place of the host chat layout. */
export function isPresented() {
    return active && (presented || starting);
}

/** Whether the start page is on screen, so the open chat is not shown as a story. */
export function isStarting() {
    return active && starting;
}

function observeChat() {
    const chat = document.getElementById('chat');
    if (!chat || observer) {
        return;
    }
    observer = new MutationObserver(() => {
        ui.checkEditor();
        // Streaming mutates the last block on every chunk; the end-of-generation hook stamps once instead.
        if (document.body.dataset.generating !== 'true') {
            scheduleStamp();
        }
    });
    observer.observe(chat, { childList: true, subtree: true });
    ui.checkEditor();
}

/** Follow the host markers as well as its completion events. */
function observeBusy() {
    busyObserver ??= observeHostBusy(api.refreshBusy);
}

/** The Workshop loads after the rest of Story Mode, so a failure there leaves the writing tools working. */
function mountWorkshop() {
    if (workshop || workshopLoading) return;
    const loading = import('./workshop.js')
        .then(({ installWorkshop }) => {
            if (workshopLoading !== loading || !mounted) return;
            workshop = installWorkshop(createWorkshopDeps({ api, ui, selection, manuscript, studio, buildRoleSystem: api.buildRoleSystem }));
        })
        .catch(error => console.error('[Story Mode] the Workshop could not start', error))
        .finally(() => {
            if (workshopLoading === loading) workshopLoading = null;
        });
    workshopLoading = loading;
}

/** Resolves to the Workshop once its lazy import has finished, or null. */
async function getWorkshop() {
    if (!workshop && workshopLoading) await workshopLoading;
    return workshop;
}

function unmountWorkshop() {
    workshopLoading = null;
    workshop?.stop();
    workshop = null;
}

function mountAll() {
    // APP_READY is sticky (the host replays it to late subscribers), so the
    // subscription and the direct fallback below both arrive here: mount once.
    if (mounted) {
        return;
    }
    mounted = true;
    ui.mountBar();
    mountUnsaved({ add: ui.onAdd, submit: ui.onSubmit });
    ui.bindClickToEdit();
    ui.bindEscapeSave();
    selection.mount();
    presets.mount({ onEditPromptBlocks: () => studio.runAction('onPromptBlocks') });
    codex.mount();
    mountWorkshop();
    wiring.installStudioWiring({ getWorkshop, showStories });
    // Both adopt the button, the wand entry and the drawer that index.js keeps on the page.
    ui.ensureMenuItem({ onOpen: () => openStoryMode(() => open()) });
    ui.ensureDrawer({ onChatToggle: setEnabled, onChange: () => apply() });
    observeChat();
    observeBusy();
    api.registerCommands({ onToggle: onStoryCommand });
    apply();
    ui.setBusy(api.isBusy());
}

export function start() {
    if (active) {
        return;
    }
    const context = ctx();
    assertCapabilities(context);
    const events = context.eventTypes;
    active = true;
    registerModeLifecycle();
    try {
        api.setHooks({
            consentChanged: () => {
                if (active) ui.renderDrawer();
            },
            afterGeneration: (action) => {
                if (!active || action.source?.signal.aborted) return;
                if (action.success) ui.clearDirectionInput(action.direction);
                if (action.success) manuscript.settleBeat(action);
                ui.reportGenerationResult(action);
                scheduleStamp();
            },
            passagesAdded: () => {
                if (active) wiring.redrawBudget();
            },
            busyChanged: (busy) => {
                if (!active) return;
                ui.setBusy(busy);
                selection.onBusyChanged();
            },
        });
        subscribe(context, events.CHAT_CHANGED, (_id, change) => {
            if (change?.sameChat === true) {
                scheduleStamp();
                return;
            }
            leaveSource();
            api.clearRedo();
            ui.clearDirectionInput();
            selection.reset();
            ui.cleanupStamps();
            ui.setBusy(api.isBusy());
            apply();
            if (starting && !holdStart) {
                if (startNeedsCharacter) showStart();
                else closeStart();
            }
            void workshop?.refresh();
            wiring.studioChatChanged();
        });
        subscribe(context, events.APP_READY, () => {
            try {
                mountAll();
            } catch (error) {
                console.error('[Story Mode] could not mount', error);
            }
        });
        subscribe(context, events.MESSAGE_SENT, (index) => {
            api.onMessageSent(index);
            api.clearRedoIfDiverged();
        });
        subscribe(context, events.MESSAGE_EDITED, (index) => {
            api.onMessageEdited(index);
            api.clearRedoIfDiverged();
            scheduleStamp();
        });
        for (const name of ['MESSAGE_UPDATED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MESSAGE_RECEIVED']) {
            subscribe(context, events[name], () => {
                api.clearRedoIfDiverged();
                scheduleStamp();
            });
        }
        subscribe(context, events.GENERATION_STARTED, (type, options, dryRun) => {
            api.onGenerationStarted(type, options, dryRun);
            // Agents gate: re-assert before every generation (the user may have flipped an agent in the Agents tab).
            if (!dryRun) {
                api.applyAgentGate();
            }
        });
        subscribe(context, events.GENERATION_ENDED, api.refreshBusy);
        subscribe(context, events.GENERATION_STOPPED, api.refreshBusy);
        void api.loadAgentStore().then((store) => {
            if (active && store) {
                api.applyAgentGate();
                ui.renderDrawer();
            }
        });
        for (const name of ['MORE_MESSAGES_LOADED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED']) {
            subscribe(context, events[name], scheduleStamp);
        }
        // Fallback for a host without a sticky APP_READY; mountAll() itself runs once.
        if (document.getElementById('send_form')) {
            mountAll();
        }
    } catch (error) {
        closeStart({ notify: false });
        leaveSource();
        presented = false;
        active = false;
        unregisterModeLifecycle();
        mounted = false;
        unsubscribeAll();
        observer?.disconnect();
        observer = null;
        busyObserver?.disconnect();
        busyObserver = null;
        cancelAnimationFrame(stampFrame);
        api.releaseAgentGate();
        selection.unmount();
        presets.unmount();
        codex.unmount();
        wiring.stopStudioWiring();
        unmountWorkshop();
        unmountUnsaved();
        ui.unmountAll();
        throw error;
    }
}

export async function stop() {
    closeStart();
    leaveSource();
    presented = false;
    active = false;
    unregisterModeLifecycle();
    mounted = false;
    unsubscribeAll();
    observer?.disconnect();
    observer = null;
    busyObserver?.disconnect();
    busyObserver = null;
    cancelAnimationFrame(stampFrame);
    try {
        api.releaseAgentGate();
        if (!api.isInflight()) {
            api.clearRules();
            api.clearDirection();
        }
        api.clearRedo();
    } catch (error) {
        console.warn('[Story Mode] cleanup skipped a step', error);
    }
    selection.unmount();
    presets.unmount();
    codex.unmount();
    wiring.stopStudioWiring();
    unmountWorkshop();
    unmountUnsaved();
    ui.unmountAll();
}
