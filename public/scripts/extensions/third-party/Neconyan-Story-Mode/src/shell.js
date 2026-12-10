/**
 * Startup chrome and host checks that need none of the writing tools: the mode
 * button, the wand entry, the settings drawer shell and the /story command.
 * index.js keeps these alive from startup and loads src/main.js on first use,
 * so a chat that never opens Story Mode never downloads the writing tools.
 */

const EXTENSION_NAME = 'Neconyan-Story-Mode';
const MODE_BUTTON_ID = 'sbstory-mode-button';
const MENU_ITEM_ID = 'sbstory-menu-item';
const DRAWER_ID = 'sbstory-settings';
// The same keys as core.js, which imports the writing tools and so stays out of startup.
const SETTINGS_KEY = 'Neconyan-Story-Mode';
const CHAT_KEY = 'story_mode';
const CARD_KEY = 'story_mode';

let modeButton = null;
let menuItem = null;
let drawer = null;
let drawerWatch = null;
let drawerSight = null;
let entryToggle = null;
let entryDrawerOpen = null;
let entryRefresh = null;
let storyToggle = null;
let storyCommandRegistered = false;

export function el(tag, { className = '', text = '', attrs = {} } = {}) {
    const node = document.createElement(tag);
    if (className) {
        node.className = className;
    }
    if (text) {
        node.textContent = text;
    }
    for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) {
            continue;
        }
        node.setAttribute(key, value === true ? '' : String(value));
    }
    return node;
}

/** The keys shell.js reads on its own, for tests that keep them in step with core.js. */
export const ENTRY_KEYS = Object.freeze({ SETTINGS_KEY, CHAT_KEY, CARD_KEY });

/** The same answer as api.hasChat(), without loading api.js. */
export function hasChat(context) {
    return Boolean(context?.chatId) || (Array.isArray(context?.chat) && context.chat.length > 0);
}

/** Everything api.isBusy() can report before Story Mode has run anything of its own. */
export function hostBusy(context) {
    if (typeof document === 'undefined') {
        return false;
    }
    return document.body?.dataset?.generating === 'true'
        || Boolean(document.getElementById?.('send_form')?.classList?.contains('sb-generating-controls'))
        || context?.swipe?.state?.() === 'swiping';
}

/**
 * The choice api.isEnabled() makes for the open chat, read without the writing
 * tools: the chat flag beats the card default, which beats the global default.
 */
export function shouldPresent(context) {
    if (!hasChat(context)) {
        return false;
    }
    const chatFlag = context.chatMetadata?.[CHAT_KEY]?.enabled;
    if (typeof chatFlag === 'boolean') {
        return chatFlag;
    }
    let cardDefault;
    if (!context.groupId && context.characterId !== undefined && context.characterId !== null && context.characterId !== '') {
        const config = context.characters?.[context.characterId]?.data?.extensions?.[CARD_KEY];
        if (config && typeof config === 'object' && typeof config.default === 'boolean') {
            cardDefault = config.default;
        }
    }
    if (typeof cardDefault === 'boolean') {
        return cardDefault;
    }
    return context.extensionSettings?.[SETTINGS_KEY]?.defaultOn === true;
}

/**
 * Throws when the host lacks something Story Mode calls, so the loader reports
 * the extension as failed instead of leaving it half working.
 */
export function assertCapabilities(context) {
    const missing = [];
    for (const [name, available] of [
        ['extension settings', context.extensionSettings && typeof context.saveSettingsDebounced === 'function'],
        ['event source', typeof context.eventSource?.on === 'function' && typeof context.eventSource?.removeListener === 'function'],
        ['chat metadata', typeof context.saveMetadata === 'function'],
        ['generation', typeof context.generate === 'function' && typeof context.generateRaw === 'function' && typeof context.generateQuietPrompt === 'function'],
        ['request-specific generation controls', context.generationSupportsRequestControls === true],
        ['prompt injection', typeof context.setExtensionPrompt === 'function'],
        ['message editing', typeof context.updateMessageBlock === 'function' && typeof context.deleteLastMessage === 'function' && typeof context.addOneMessage === 'function' && typeof context.saveChat === 'function'],
        ['swipes', typeof context.swipe?.to === 'function'],
        ['card fields', typeof context.writeExtensionField === 'function'],
        ['message formatting', typeof context.messageFormatting === 'function'],
    ]) {
        if (!available) {
            missing.push(name);
        }
    }
    for (const event of ['APP_READY', 'CHAT_CHANGED', 'MESSAGE_SENT', 'MESSAGE_EDITED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED']) {
        if (!context.eventTypes?.[event]) {
            missing.push(`event ${event}`);
        }
    }
    if (missing.length > 0) {
        throw new Error(`Unsupported Neconyan context; missing ${missing.join(', ')}`);
    }
}

/** Follows the host's generating markers; returns the observer, or null while the composer does not exist. */
export function observeHostBusy(callback) {
    const sendForm = document.getElementById('send_form');
    if (!sendForm) {
        return null;
    }
    const observer = new MutationObserver(callback);
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-generating'] });
    observer.observe(sendForm, { attributes: true, attributeFilter: ['class'] });
    return observer;
}

function syncEntry() {
    entryRefresh?.();
}

function ensureModeButton() {
    const modes = document.getElementById('sb_character_mode_toggle');
    if (!document.body.classList.contains('neconyan') || !modes || modeButton) {
        return;
    }
    modeButton = el('button', {
        className: 'sb-character-shell-mode-button',
        attrs: { id: MODE_BUTTON_ID, type: 'button', 'aria-pressed': 'false' },
    });
    modeButton.append(
        el('i', { className: 'fa-solid fa-book-open', attrs: { 'aria-hidden': 'true' } }),
        el('span', { text: 'Story Mode' }),
    );
    modeButton.addEventListener('click', async () => {
        modeButton.disabled = true;
        try {
            const chatVisible = Boolean(document.getElementById('chat')?.getClientRects().length);
            const changed = await entryToggle?.(chatVisible ? undefined : true);
            if (changed) document.getElementById('sb_character_shell_close')?.click();
        } finally {
            entryRefresh?.();
        }
    });
    modes.insertAdjacentElement('afterend', modeButton);
    window.addEventListener('neconyan:hopper-state-changed', syncEntry);
    window.addEventListener('sb:conversation-workspace-state-changed', syncEntry);
}

function ensureWandItem() {
    const host = document.getElementById('extensionsMenu');
    if (!host) {
        return;
    }
    // a11y.js restamps every `.options-content .list-group-item` as a listitem a tick later.
    const restateRole = () => setTimeout(() => menuItem?.setAttribute('role', 'button'), 0);
    if (!menuItem) {
        // Wand entries must be divs: the host styles `#extensionsMenu > div`.
        menuItem = el('div', { className: 'list-group-item flex-container flexGap5 interactable', attrs: { id: MENU_ITEM_ID, role: 'button', tabindex: '0' } });
        menuItem.append(
            el('div', { className: 'fa-solid fa-feather-pointed extensionsMenuExtensionButton', attrs: { 'aria-hidden': 'true' } }),
            el('span', { className: 'sbstory-menu-label', text: 'Story Mode' }),
            el('span', { className: 'sbstory-menu-state' }),
        );
        const activate = (event) => {
            event.preventDefault();
            void entryToggle?.();
        };
        menuItem.addEventListener('click', activate);
        menuItem.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.stopPropagation();
                activate(event);
            }
        });
        restateRole();
    }
    if (menuItem.parentElement !== host) {
        host.append(menuItem);
        restateRole();
    }
}

/** Mirrors the host's icon into ARIA. */
function syncDrawerIcon() {
    const toggle = drawer?.querySelector(':scope > .inline-drawer-toggle');
    const icon = drawer?.querySelector(':scope > .inline-drawer-toggle .inline-drawer-icon');
    if (!toggle || !icon) {
        return;
    }
    const expanded = icon.classList.contains('up');
    if (toggle.getAttribute('aria-expanded') !== String(expanded)) {
        toggle.setAttribute('aria-expanded', String(expanded));
    }
}

/** The host lifts `hidden` only to show the drawer, as Story Mode's own settings page does. */
function syncDrawerVisibility() {
    if (drawer && !drawer.hidden) {
        entryDrawerOpen?.();
    }
}

function ensureDrawerShell() {
    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host) {
        return;
    }
    if (!drawer) {
        drawer = el('div', { className: 'inline-drawer sbstory-drawer', attrs: { id: DRAWER_ID, 'data-extension-name': EXTENSION_NAME } });
        // Same markup as every bundled drawer so host and theme CSS style it; the host toggles it on click.
        const toggle = el('div', { className: 'inline-drawer-toggle inline-drawer-header', attrs: { role: 'button', tabindex: '0', 'aria-expanded': 'false', 'aria-controls': `${DRAWER_ID}-content` } });
        // tabindex -1: keyboard.js would otherwise make the icon a second, silent tab stop inside the header button.
        const icon = el('div', { className: 'fa-solid fa-circle-chevron-down inline-drawer-icon down', attrs: { 'aria-hidden': 'true', tabindex: '-1' } });
        toggle.append(el('b', { text: 'Story Mode' }), icon);
        toggle.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                toggle.click();
            }
        });
        // The content lives with the writing tools, so showing the drawer loads them.
        toggle.addEventListener('click', () => entryDrawerOpen?.());
        const content = el('div', { className: 'inline-drawer-content', attrs: { id: `${DRAWER_ID}-content` } });
        drawer.append(toggle, content);
        // The settings search reveals a drawer without opening it.
        drawer.addEventListener('sb:reveal-search-target', () => entryDrawerOpen?.());
        // The host flips the icon's classes on click and when it restores a remembered open state.
        drawerWatch = new MutationObserver(syncDrawerIcon);
        drawerWatch.observe(icon, { attributes: true, attributeFilter: ['class'] });
        // Every top-level drawer starts expanded, and the Extensions list keeps the
        // drawers of bundled tools hidden, so an expanded drawer says nothing about
        // what the person opened. Showing one is the host un-hiding it.
        drawerSight = new MutationObserver(syncDrawerVisibility);
        drawerSight.observe(drawer, { attributes: true, attributeFilter: ['hidden'] });
    }
    // The included-tool page borrows this drawer, so it stays wherever the host last put it.
    if (!drawer.parentElement) {
        host.append(drawer);
    }
}

/**
 * Creates the mode button, the wand entry and the settings drawer shell, or
 * keeps the ones already on the page. A caller hands each control its own
 * handler; the newest handler that is not null is the one that runs.
 */
export function ensureEntryChrome({ onToggle = null, onDrawerOpen = null, refresh = null } = {}) {
    if (onToggle) {
        entryToggle = onToggle;
    }
    if (onDrawerOpen) {
        entryDrawerOpen = onDrawerOpen;
    }
    if (refresh) {
        entryRefresh = refresh;
    }
    ensureModeButton();
    ensureWandItem();
    ensureDrawerShell();
    entryRefresh?.();
}

/** Keeps the mode button and the wand entry in step with the open chat. */
export function refreshEntryChrome({ enabled, hasChat: chatOpen, busy }) {
    if (modeButton) {
        modeButton.disabled = !chatOpen || busy;
        const visible = enabled && Boolean(document.getElementById('chat')?.getClientRects().length);
        modeButton.setAttribute('aria-pressed', String(Boolean(visible)));
        modeButton.title = !chatOpen ? 'Open a chat to use Story Mode'
            : visible ? 'Turn Story Mode off for this chat' : 'Write this chat as a continuous story';
    }
    if (!menuItem) {
        return;
    }
    const state = menuItem.querySelector('.sbstory-menu-state');
    if (state) {
        state.textContent = enabled ? 'On' : 'Off';
        state.toggleAttribute('data-on', Boolean(enabled));
    }
    menuItem.title = enabled ? 'Turn Story Mode off for this chat' : 'Turn Story Mode on for this chat';
    menuItem.setAttribute('aria-pressed', String(Boolean(enabled)));
    menuItem.setAttribute('role', 'button');
}

/** The settings drawer on the page, or null while its host does not exist. */
export function getEntryDrawer() {
    return drawer;
}

/** Removes the entry chrome. The /story command stays registered, as the host offers no removal. */
export function releaseEntryChrome() {
    modeButton?.remove();
    menuItem?.remove();
    drawerWatch?.disconnect();
    drawerSight?.disconnect();
    drawer?.remove();
    window.removeEventListener('neconyan:hopper-state-changed', syncEntry);
    window.removeEventListener('sb:conversation-workspace-state-changed', syncEntry);
    modeButton = null;
    menuItem = null;
    drawer = null;
    drawerWatch = null;
    drawerSight = null;
    entryToggle = null;
    entryDrawerOpen = null;
    entryRefresh = null;
}

/**
 * Registers /story once and hands it the given handler; later calls only swap
 * the handler, because the host warns about a command registered twice.
 * Returns whether the command can run.
 */
export function registerStoryCommand({ onToggle }) {
    storyToggle = onToggle;
    if (storyCommandRegistered) {
        return true;
    }
    const context = globalThis.SillyTavern.getContext();
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = context;
    if (!SlashCommandParser || !SlashCommand || !SlashCommandArgument) {
        return false;
    }
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'story',
        callback: (_named, unnamed) => storyToggle(String(unnamed ?? '')),
        returns: 'on or off',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'on, off or toggle',
                typeList: [ARGUMENT_TYPE?.STRING ?? 'string'],
                isRequired: false,
                enumList: ['on', 'off', 'toggle'],
            }),
        ],
        helpString: 'Turns Story Mode on or off for the current chat. With no argument it toggles.',
    }));
    storyCommandRegistered = true;
    return true;
}
