const MENU_ITEM_ID = 'sbld-menu-item';
const SLOW_LOAD_MS = 600;

let active = false;
let readyHandler = null;
let uiLoad = null;

// The Distiller's own files are fetched when it is first wanted, so they are not part of the cold start. A failed load is
// forgotten, so the next press starts again. WebKit never asks again for a file that failed as another module's import, so
// api.js is asked for by name before ui.js, which imports it.
function loadUi() {
    uiLoad ??= import('./src/api.js')
        .then(() => import('./src/ui.js'))
        .catch((error) => { uiLoad = null; throw error; });
    return uiLoad;
}

const warmUi = () => { loadUi().catch(() => {}); };

async function open(opener) {
    const slow = setTimeout(() => globalThis.toastr?.info('Lorebook Distiller is still loading.'), SLOW_LOAD_MS);
    let ui;
    try {
        ui = await loadUi();
    } finally {
        clearTimeout(slow);
    }
    if (active) {
        await ui.openDistiller(globalThis.SillyTavern.getContext(), opener);
    }
}

function onOpen(event) {
    event.preventDefault();
    event.stopPropagation();
    void open(event.currentTarget).catch((error) => {
        console.error('[Lorebook Distiller] failed to open:', error);
        globalThis.toastr?.error('Could not open Lorebook Distiller.');
    });
}

function ensureMenuItem() {
    const host = document.getElementById('extensionsMenu');
    if (!host) {
        return;
    }
    let item = document.getElementById(MENU_ITEM_ID);
    if (!item) {
        // Wand entries must be divs: the host styles `#extensionsMenu > div`,
        // and a <button> falls back to browser chrome.
        item = document.createElement('div');
        item.id = MENU_ITEM_ID;
        item.className = 'list-group-item flex-container flexGap5 interactable';
        item.title = 'Turn this chat into lorebook entries you approve one by one';
        item.setAttribute('role', 'button');
        item.tabIndex = 0;
        const icon = document.createElement('span');
        icon.className = 'fa-solid fa-book-medical extensionsMenuExtensionButton';
        icon.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = 'Lorebook Distiller';
        item.append(icon, label);
        item.addEventListener('click', onOpen);
        item.addEventListener('pointerenter', warmUi);
        item.addEventListener('focus', warmUi);
        item.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                onOpen(event);
            }
        });
    }
    if (item.parentElement !== host) {
        host.append(item);
    }
}

function init() {
    if (active) {
        return;
    }
    active = true;
    const ctx = globalThis.SillyTavern.getContext();
    readyHandler = () => ensureMenuItem();
    ctx.eventSource.on(ctx.eventTypes.APP_READY, readyHandler);
    ensureMenuItem();
}

async function deactivate() {
    if (!active) {
        return;
    }
    active = false;
    const ctx = globalThis.SillyTavern.getContext();
    if (readyHandler) {
        ctx.eventSource.removeListener(ctx.eventTypes.APP_READY, readyHandler);
        readyHandler = null;
    }
    document.getElementById(MENU_ITEM_ID)?.remove();
    if (uiLoad) {
        await uiLoad.then((ui) => ui.closeDistiller(), () => {});
    }
}

export function activate() {
    init();
}

export function enable() {
    init();
}

export function disable() {
    return deactivate();
}
