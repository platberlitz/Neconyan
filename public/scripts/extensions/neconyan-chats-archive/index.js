const PANEL_SELECTOR = '#right-nav-panel';
const BUTTON_ID = 'sbca_drawer_button';
const OBSERVER_DEBOUNCE_MS = 150;
const SLOW_LOAD_MS = 600;

let active = false;
let observer = null;
let observerTarget = null;
let pending = null;
let readyHandler = null;
let closing = null;
let lifecycleGeneration = 0;
let uiLoad = null;

// The Archive's own files are fetched when it is first wanted, so they are not part of the cold start. A failed load is forgotten,
// so the next press starts again. WebKit never asks again for a file that failed as another module's import, so the files ui.js
// imports are asked for by name first.
function loadUi() {
    uiLoad ??= Promise.all([import('./src/core.js'), import('./src/api.js'), import('./src/saved-work.js')])
        .then(() => import('./src/ui.js'))
        .catch(error => { uiLoad = null; throw error; });
    return uiLoad;
}

const warmUi = () => { loadUi().catch(() => {}); };

async function open(opener) {
    const slow = setTimeout(() => {
        const text = 'Chat Archive is still loading.';
        globalThis.toastr?.info(globalThis.SillyTavern.getContext().translate?.(text) ?? text);
    }, SLOW_LOAD_MS);
    let ui;
    try {
        ui = await loadUi();
    } finally {
        clearTimeout(slow);
    }
    if (active) {
        await ui.openArchive(globalThis.SillyTavern.getContext(), opener);
    }
}

function onOpen(event) {
    event.preventDefault();
    event.stopPropagation();
    const ctx = globalThis.SillyTavern.getContext();
    void open(event.currentTarget).catch(error => {
        console.error('[Chat Archive] failed to open:', error);
        globalThis.toastr?.error(ctx.translate?.('Could not open Chat Archive.') ?? 'Could not open Chat Archive.');
    });
}

function ensureButton() {
    const container = document.getElementById('rm_buttons_container');
    if (!container) {
        return;
    }
    let button = document.getElementById(BUTTON_ID);
    if (!button) {
        const ctx = globalThis.SillyTavern.getContext();
        const label = ctx.translate?.('Chat Archive') ?? 'Chat Archive';
        button = document.createElement('button');
        button.id = BUTTON_ID;
        button.className = 'menu_button sbca-drawer-button';
        button.type = 'button';
        button.title = label;
        button.setAttribute('aria-label', label);
        button.setAttribute('aria-haspopup', 'dialog');
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-box-archive';
        icon.setAttribute('aria-hidden', 'true');
        const text = document.createElement('span');
        text.className = 'sbca-drawer-button-label';
        text.textContent = label;
        button.append(icon, text);
        button.addEventListener('click', onOpen);
        button.addEventListener('pointerenter', warmUi);
        button.addEventListener('focus', warmUi);
    }
    if (button.parentElement !== container) {
        container.append(button);
    }
}

function ensureEntryPoints() {
    ensureButton();
}

function install() {
    ensureEntryPoints();
    const target = document.querySelector(PANEL_SELECTOR) ?? document.body;
    if (!observer) {
        // The fork re-renders the character shell in places; re-assert cheaply.
        observer = new MutationObserver(() => {
            if (pending !== null) {
                return;
            }
            pending = setTimeout(() => {
                pending = null;
                install();
            }, OBSERVER_DEBOUNCE_MS);
        });
    }
    if (observerTarget !== target) {
        observer.disconnect();
        observer.observe(target, { childList: true, subtree: true });
        if (target !== document.body && target.parentElement) {
            observer.observe(target.parentElement, { childList: true });
        }
        observerTarget = target;
    }
}

async function init() {
    const generation = ++lifecycleGeneration;
    if (closing) {
        await closing;
    }
    if (generation !== lifecycleGeneration || active) {
        return;
    }
    active = true;
    const ctx = globalThis.SillyTavern.getContext();
    readyHandler = () => install();
    ctx.eventSource.on(ctx.eventTypes.APP_READY, readyHandler);
    install();
}

async function deactivate() {
    lifecycleGeneration++;
    if (!active) {
        return closing;
    }
    active = false;
    const ctx = globalThis.SillyTavern.getContext();
    if (readyHandler) {
        ctx.eventSource.removeListener(ctx.eventTypes.APP_READY, readyHandler);
        readyHandler = null;
    }
    if (pending !== null) {
        clearTimeout(pending);
        pending = null;
    }
    observer?.disconnect();
    observer = null;
    observerTarget = null;
    document.getElementById(BUTTON_ID)?.remove();
    // Saved search results open the Archive too, so look for it on the page instead of trusting this file's own load.
    const operation = document.querySelector('.sbca-root') ? loadUi().then(ui => ui.closeArchive()) : Promise.resolve();
    closing = operation;
    try {
        await operation;
    } finally {
        if (closing === operation) {
            closing = null;
        }
    }
}

export function activate() {
    return init();
}

export function enable() {
    return init();
}

export function disable() {
    return deactivate();
}
