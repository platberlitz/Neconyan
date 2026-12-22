/**
 * Story Mode: NovelAI-style co-writing on top of the normal Neconyan chat.
 * This entry keeps only the controls that open Story Mode (src/shell.js) at
 * startup and loads the writing tools (src/main.js) the first time they are
 * used, so a chat that never opens Story Mode never downloads them.
 */
import {
    ENTRY_KEYS,
    assertCapabilities,
    ensureEntryChrome,
    hostBusy,
    observeHostBusy,
    openStoryMode,
    refreshEntryChrome,
    registerStoryCommand,
    releaseEntryChrome,
    shouldPresent,
} from './src/shell.js';

// Set once Story Mode has been shown on this device, so its tools load during the next start.
const TOOLS_USED_KEY = 'NeconyanStoryMode_writingToolsUsed';
const LOAD_FAILED = 'Meownuscript could not load. Try again.';

const subscriptions = [];
let active = false;
let main = null;
let mainLoading = null;
let modeLifecycle = null;
let busyObserver = null;
let toolsUsed = false;

function ctx() {
    return globalThis.SillyTavern.getContext();
}

function registerModeLifecycle() {
    const lifecycles = globalThis.NeconyanModeLifecycle || {};
    modeLifecycle = {
        open: async (options) => (await loadMain())?.open(options) ?? false,
        setEnabled,
        // Before the writing tools have run, only the host's own markers can be busy.
        isBusy: () => (main ? main.isBusy() : hostBusy(ctx())),
        // Resolves once the writing tools have started, so anything they show on start (the first-use
        // hint) is already in the page. Nothing waiting means it resolves at once.
        settled: () => mainLoading ?? Promise.resolve(),
        // The manuscript replaces the host's chat layout while it is shown.
        ownsSurface: true,
        isPresented: () => Boolean(main?.isPresented()),
        isStarting: () => Boolean(main?.isStarting()),
        openStory: async (id) => (await loadMain())?.openStoryById(id) ?? false,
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

/** The entry's own listening ends here: either the writing tools took over or the extension was switched off. */
function stopListening() {
    unsubscribeAll();
    busyObserver?.disconnect();
    busyObserver = null;
}

function refreshEntry() {
    refreshEntryChrome({ busy: Boolean(main ? main.isBusy() : hostBusy(ctx())) });
}

/** The controls that open Story Mode; once the writing tools are in, they own these. */
function mountShell() {
    if (!active || main) {
        return;
    }
    ensureEntryChrome({
        onOpen: () => openStoryMode(async () => (await loadMain())?.open() ?? false),
        // The drawer's options live with the writing tools, so showing the drawer loads them.
        onDrawerOpen: () => {
            rememberToolsUse();
            void loadMain();
        },
        refresh: refreshEntry,
    });
    busyObserver?.disconnect();
    busyObserver = observeHostBusy(refreshEntry);
}

/** Follows the host from the entry: keeps the controls on the page and loads the tools for a chat that opens in Story Mode. */
function listen() {
    stopListening();
    const context = ctx();
    const events = context.eventTypes;
    subscribe(context, events.CHAT_CHANGED, () => {
        mountShell();
        // A chat saved with Story Mode on opens in it, as it did before the tools became lazy.
        if (shouldPresent(ctx())) {
            void loadMain();
        }
    });
    // APP_READY is sticky (the host replays it to late subscribers).
    subscribe(context, events.APP_READY, mountShell);
    // Fallback for a host without a sticky APP_READY.
    if (document.getElementById('send_form')) {
        mountShell();
    }
}

/**
 * Loads the writing tools once and starts them. Resolves to null when the
 * extension was switched off meanwhile or the tools failed to load; a failed
 * load is not cached, so the next attempt tries again.
 */
function loadMain() {
    if (main) {
        return Promise.resolve(main);
    }
    mainLoading ??= import('./src/main.js')
        .then((tools) => {
            mainLoading = null;
            if (!active) {
                return null;
            }
            tools.start();
            main = tools;
            // From here the writing tools follow the host themselves.
            stopListening();
            return tools;
        })
        .catch((error) => {
            console.error('[Story Mode] the writing tools could not load', error);
            mainLoading = null;
            if (active) {
                // A failed start takes the entry chrome and the lifecycle with it.
                registerModeLifecycle();
                listen();
                globalThis.toastr?.error?.(LOAD_FAILED);
            }
            return null;
        });
    return mainLoading;
}

/** Whether Story Mode has been shown on this device, the one sign it will be wanted at the next start. */
function toolsWereUsed() {
    try {
        return Boolean(globalThis.localStorage?.getItem?.(TOOLS_USED_KEY));
    } catch {
        // Storage can be blocked; the tools then load on first use.
        return false;
    }
}

function rememberToolsUse() {
    if (toolsUsed) {
        return;
    }
    toolsUsed = true;
    try {
        globalThis.localStorage?.setItem?.(TOOLS_USED_KEY, '1');
    } catch {
        // Without storage the tools load on first use.
    }
}

function onStoryStateChanged(event) {
    if (event.detail?.enabled === true || event.detail?.starting === true) {
        rememberToolsUse();
    }
}

async function setEnabled(enabled, options = {}) {
    // With the writing tools not in, nothing of Story Mode is on screen to turn off.
    if (!enabled && !main && !mainLoading) return true;
    const tools = await loadMain();
    return tools ? tools.setEnabled(enabled, { renderDrawer: true, ...options }) : false;
}

function start() {
    if (active) {
        return;
    }
    const context = ctx();
    assertCapabilities(context);
    active = true;
    registerModeLifecycle();
    try {
        registerStoryCommand({
            onToggle: async (arg) => {
                const tools = await loadMain();
                if (!tools) {
                    return active ? LOAD_FAILED : 'Meownuscript is disabled.';
                }
                return tools.onStoryCommand(arg);
            },
        });
        window.addEventListener('neconyan:story-state-changed', onStoryStateChanged);
        listen();
        // Whoever already writes in Story Mode gets its tools during start-up instead of after the first chat opens.
        if (toolsWereUsed() || context.extensionSettings?.[ENTRY_KEYS.SETTINGS_KEY]?.defaultOn === true) {
            void loadMain();
        }
    } catch (error) {
        active = false;
        unregisterModeLifecycle();
        stopListening();
        window.removeEventListener('neconyan:story-state-changed', onStoryStateChanged);
        releaseEntryChrome();
        throw error;
    }
}

async function stop() {
    active = false;
    const tools = main;
    main = null;
    mainLoading = null;
    unregisterModeLifecycle();
    stopListening();
    window.removeEventListener('neconyan:story-state-changed', onStoryStateChanged);
    releaseEntryChrome();
    await tools?.stop();
}

export function activate() {
    start();
}

export function enable() {
    start();
}

export function disable() {
    return stop();
}
