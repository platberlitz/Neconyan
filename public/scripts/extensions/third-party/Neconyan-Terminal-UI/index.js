const MODULE = 'Neconyan-Terminal-UI';
const DRAWER_ID = 'sbterm-settings-drawer';
const BANNER_ID = 'sbterm-banner';
const STATUS_ID = 'sbterm-statusline';
const STATUS_DETAILS_ID = 'sbterm-status-details';
const BOTTOM_BAR_VISIBILITY_KEY = 'sb-bottom-chat-bar-visible';
const COMMAND_NAME = 'nnterm';
const LEGACY_COMMAND_NAME = 'sbterm';
const HOME_COMMAND_NAME = 'home';
const hostTranslate = (text, key, options) => globalThis.SillyTavern?.getContext?.()?.translate?.(text, key, options) ?? text;
const CAT_ART = `<svg class="sbterm-kitty" viewBox="0 0 32 28" width="32" height="28" aria-hidden="true" focusable="false" shape-rendering="crispEdges">
    <path class="sbterm-kitty-outline" d="M4 2h4v2h2v2h12V4h2V2h4v12h2v8h-2v2h-4v2H8v-2H4v-2H2v-8h2Z"/>
    <path class="sbterm-kitty-face" d="M6 6h2v2h4v2h8V8h4V6h2v10h2v4h-2v2h-4v2H10v-2H6v-2H4v-4h2Z"/>
    <path class="sbterm-kitty-marking" d="M6 6h2v2h4v6H6Zm14 4h4V8h2v10h-6Z"/>
    <path class="sbterm-kitty-outline" d="M9 15h2v3H9Zm12 0h2v3h-2Zm-6 3h2v2h-2Zm-2 3h2v1h2v-1h2v2h-6ZM0 18h6v2H0Zm26 0h6v2h-6Z"/>
</svg>`;
const PERSON_ART = `<svg class="sbterm-person" viewBox="0 0 32 28" width="32" height="28" aria-hidden="true" focusable="false" shape-rendering="crispEdges">
    <path d="M12 3h8v2h2v8h-2v2h-8v-2h-2V5h2Z"/>
    <path d="M10 17h12v2h2v2h2v5H6v-5h2v-2h2Z"/>
</svg>`;

const PALETTES = [
    ['phosphor-green', 'Phosphor Green'],
    ['terminal-amber', 'Terminal Amber'],
    ['gameboy-dmg', 'Game Boy DMG'],
    ['gameboy-dmg-dark', 'Game Boy DMG Dark'],
    ['teletext', 'Teletext'],
    ['chrome-98', 'Chrome 98'],
    ['dos-cobalt', 'DOS Cobalt'],
    ['paper-tape', 'Paper Tape'],
    ['paper-tape-dark', 'Paper Tape Dark'],
    ['vfd-cyan', 'VFD Cyan'],
    ['dracula', 'Dracula'],
    ['gruvbox', 'Gruvbox'],
    ['solarized-dark', 'Solarized Dark'],
    ['nord', 'Nord'],
    ['neon-grid', 'Neon Grid'],
    ['chrome-hud', 'Chrome HUD'],
    ['glitchwave', 'Glitchwave'],
    ['circuitry', 'Circuitry'],
    ['datastream', 'Datastream'],
    ['biometric-lab', 'Biometric Lab'],
    ['hazard-console', 'Hazard Console'],
    ['vaporwave-sunset', 'Vaporwave Sunset'],
    ['synthwave-drive', 'Synthwave Drive'],
    ['arcade-cabinet', 'Arcade Cabinet'],
    ['cassette-future', 'Cassette Future'],
    ['newsprint', 'Newsprint'],
    ['blueprint', 'Blueprint'],
    ['eldritch-deep', 'Eldritch Deep'],
    ['steampunk-brass', 'Steampunk Brass'],
    ['celestial-chart', 'Celestial Chart'],
    ['frost-rune', 'Frost Rune'],
    ['monochrome-slate', 'Monochrome Slate'],
    ['ember-hearth', 'Ember Hearth'],
    ['construction-paper', 'Construction Paper'],
    ['midnight-kawaii', 'Midnight Kawaii'],
    ['night-orchid', 'Night Orchid'],
    ['catppuccin-mocha', 'Catppuccin Mocha'],
    ['tokyo-night', 'Tokyo Night'],
    ['rose-pine', 'Rosé Pine'],
    ['monokai', 'Monokai'],
    ['commodore-64', 'Commodore 64'],
    ['tuxedo-cat', 'Tuxedo Cat'],
    ['solarized-light', 'Solarized Light'],
    ['sakura-latte', 'Sakura Latte'],
    ['inherit', 'Inherit Active Theme'],
];

const PALETTE_IDS = PALETTES.map(([id]) => id);
// null on a bar toggle = follow the density default (hidden in terminal, shown
// in Full chrome). An explicit boolean — from a command or the drawer checkbox
// — wins in both densities. Since Full chrome is the shipped density, null
// already means "on out of the box" while leaving Terminal something to strip;
// forcing them true made the two densities near-identical.
const DEFAULTS = { version: 4, enabled: false, palette: 'inherit', crt: false, minimal: false, topbarVisible: null, avatarVisible: true, avatarTint: false, chatTopbarVisible: null, bottomBarVisible: null, kittyless: null };

const SHELL_DESTINATIONS = {
    workspace: ['left'],
    presets: ['left', 'presets'],
    api: ['left', 'api'],
    'open-api': ['left', 'api'],
    'open-model': ['left', 'api'],
    sampling: ['left', 'sampling'],
    formatting: ['left', 'advanced-formatting'],
    agents: ['left', 'agents'],
    customize: ['right'],
    settings: ['right', 'settings'],
    extensions: ['right', 'extensions'],
    background: ['right', 'background'],
    server: ['right', 'server'],
    logs: ['right', 'console-logs'],
    characters: ['characters', 'characters'],
    groups: ['characters', 'groups'],
    editor: ['characters', 'editor'],
    'world-info': ['characters', 'world-info'],
    persona: ['characters', 'persona'],
    import: ['characters', 'import'],
};

const destinationLabel = destination => destination.replace(/^open-/, '').replaceAll('-', ' ');

const COMMAND_OPTIONS = [
    ['status', 'Show the current terminal and connection status'],
    ['on', 'Enable Termeownal UI'],
    ['off', 'Disable Termeownal UI without disabling the extension'],
    ['ui terminal', 'Use command-first terminal density'],
    ['ui full', 'Show the complete host chrome'],
    ['crt on', 'Enable the optional CRT overlay'],
    ['crt off', 'Disable the CRT overlay'],
    ['avatar-tint on', 'Tint avatars to the active palette'],
    ['avatar-tint off', 'Show avatars in their original colours'],
    ['kittyless on', 'Hide the cats in Termeownal UI'],
    ['kittyless off', 'Show the cats in Termeownal UI'],
    ...PALETTES.map(([id, name]) => [`palette ${id}`, `Use the ${name} palette`]),
    ...Object.keys(SHELL_DESTINATIONS)
        .filter(destination => !destination.startsWith('open-'))
        .map(destination => [destination, `Open ${destinationLabel(destination)}`]),
    ['search', 'Open global search'],
    ['chat-tools', 'Open recent chat tools'],
    ['open-chats', 'Open recent chats'],
    ['appearance', 'Open appearance settings'],
    ['home', 'Open Neconyan Home'],
    ['conversation', 'Open Conversation Mode'],
    ['roleplay', 'Return to Roleplay Mode'],
    ['meower', 'Open Meower'],
    ['story', 'Open Meownuscript'],
];

/* Top-level /open-* aliases for every page destination. The native /api and
   /model commands stay untouched; their aliases are /open-api and /open-model,
   and every other destination gets an /open-<name> command too. */
const openCommandName = destination => (destination === 'api' || destination.startsWith('open-') ? destination : `open-${destination}`);
const TOGGLE_COMMANDS = ['hide-top-navbar', 'show-top-navbar', 'hide-home', 'hide-avatar', 'show-avatar', 'show-chat-topbar', 'hide-chat-topbar', 'show-bottom-bar', 'hide-bottom-bar'];
const CONVERSATION_COMMANDS = new Set(['selfie', 'remind', 'schedule', 'summarize', 'ooc']);
const TOGGLE_CONFIG = {
    'hide-top-navbar': { patch: { topbarVisible: false }, success: 'Top bar hidden.' },
    'show-top-navbar': { patch: { topbarVisible: true }, success: 'Top bar shown.' },
    'hide-avatar': { patch: { avatarVisible: false }, success: 'Avatars hidden.' },
    'show-avatar': { patch: { avatarVisible: true }, success: 'Avatars shown.' },
    'show-chat-topbar': { patch: { chatTopbarVisible: true }, success: 'Chat top bar shown.' },
    'hide-chat-topbar': { patch: { chatTopbarVisible: false }, success: 'Chat top bar hidden.' },
    'show-bottom-bar': { patch: { bottomBarVisible: true }, success: 'Chat bottom bar shown.' },
    'hide-bottom-bar': { patch: { bottomBarVisible: false }, success: 'Chat bottom bar hidden.' },
};

const COMMAND_GLOSSARY = [
    ['/nnterm', 'Configure Termeownal UI'],
    ['/home', 'Open Neconyan Home'],
    ...Object.keys(SHELL_DESTINATIONS)
        .filter(destination => destination !== 'api')
        .map(destination => [`/${openCommandName(destination)}`, `Open ${destinationLabel(destination)}`]),
    ['/newchat', 'Start a new chat'],
    ['/search', 'Open global search'],
    ['/chat-tools', 'Open recent chat tools'],
    ['/open-chats', 'Open recent chats'],
    ['/appearance', 'Open appearance settings'],
    ['/open-homepage', 'Reveal Neconyan Home'],
    ['/open-conversation', 'Open Conversation Mode'],
    ['/open-roleplay', 'Return to Roleplay Mode'],
    ['/open-meower', 'Open Meower'],
    ['/open-story', 'Open Meownuscript'],
    ['/hide-top-navbar', 'Hide the navigation top bar'],
    ['/show-top-navbar', 'Show the navigation top bar'],
    ['/hide-home', 'Close Home and return to the current mode'],
    ['/hide-avatar', 'Hide chat avatars'],
    ['/show-avatar', 'Show chat avatars'],
    ['/show-chat-topbar', 'Show the chat tool bar'],
    ['/hide-chat-topbar', 'Hide the chat tool bar'],
    ['/show-bottom-bar', 'Show the chat bottom bar'],
    ['/hide-bottom-bar', 'Hide the chat bottom bar'],
];

let active = false;
let commandParser = null;
let registeredCommand = null;
let registeredHomeCommand = null;
let registeredTopLevel = [];
let domController = null;
let conversationObserver = null;
let observedConversationTimeline = null;
let conversationStatusTimer = null;
let autocompleteObserver = null;
let kittylessObserver = null;
let conversationAutocomplete = null;
let conversationAutocompleteInput = null;
let conversationAutocompletePendingInput = null;
let eventBindings = [];
let bottomBarState = null;
let renderSequence = 0;
let tokenSequence = 0;
let lastPromptTokens = null;
let lastPromptIdentity = '';
let lastStatusText = '';
let conversationCommandPending = false;

function ctx() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

function ensureSettings() {
    const context = ctx();
    if (!context?.extensionSettings) {
        return { settings: { ...DEFAULTS }, changed: false };
    }

    let changed = false;
    if (!context.extensionSettings[MODULE] || typeof context.extensionSettings[MODULE] !== 'object') {
        context.extensionSettings[MODULE] = { ...DEFAULTS };
        changed = true;
    }

    const settings = context.extensionSettings[MODULE];
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (!(key in settings)) {
            settings[key] = value;
            changed = true;
        }
    }

    // v3 turned the bar toggles tri-state. A stored `false` from v2 was written
    // by the normalizer, not by the user, and would now read as an explicit hide
    // in Full chrome — so hand them back to the density default.
    if (Number(settings.version) < 3) {
        for (const key of ['topbarVisible', 'chatTopbarVisible', 'bottomBarVisible']) {
            settings[key] = null;
        }
        changed = true;
    }

    // v4 moved the shipped density to Full chrome, where both chat bars are on.
    // Existing installs carry a `minimal` written by the old default rather than
    // by choice, so adopt the new one once.
    if (Number(settings.version) < 4) {
        settings.minimal = DEFAULTS.minimal;
        changed = true;
    }

    const normalized = {
        version: DEFAULTS.version,
        enabled: typeof settings.enabled === 'boolean' ? settings.enabled : DEFAULTS.enabled,
        palette: PALETTE_IDS.includes(settings.palette) ? settings.palette : DEFAULTS.palette,
        crt: typeof settings.crt === 'boolean' ? settings.crt : DEFAULTS.crt,
        minimal: typeof settings.minimal === 'boolean' ? settings.minimal : DEFAULTS.minimal,
        topbarVisible: typeof settings.topbarVisible === 'boolean' ? settings.topbarVisible : null,
        avatarVisible: typeof settings.avatarVisible === 'boolean' ? settings.avatarVisible : DEFAULTS.avatarVisible,
        avatarTint: typeof settings.avatarTint === 'boolean' ? settings.avatarTint : DEFAULTS.avatarTint,
        chatTopbarVisible: typeof settings.chatTopbarVisible === 'boolean' ? settings.chatTopbarVisible : null,
        bottomBarVisible: typeof settings.bottomBarVisible === 'boolean' ? settings.bottomBarVisible : null,
        kittyless: typeof settings.kittyless === 'boolean' ? settings.kittyless : null,
    };

    for (const [key, value] of Object.entries(normalized)) {
        if (settings[key] !== value) {
            settings[key] = value;
            changed = true;
        }
    }

    return { settings, changed };
}

function getSettings() {
    return ensureSettings().settings;
}

// The app-wide Hide cats choice (switch or Kittyless Shell Style), or null before the host has loaded.
function appKittyless() {
    const chosen = globalThis.NeconyanShell?.isKittylessChosen?.();
    return typeof chosen === 'boolean' ? chosen : null;
}

// What the Hide cats (Kittyless) box shows: our own choice, else the app-wide one.
function shownKittyless(settings) {
    return typeof settings.kittyless === 'boolean'
        ? settings.kittyless
        : appKittyless() ?? document.documentElement.dataset.sbKittyless === 'true';
}

// Choosing what the app-wide switch already says goes back to following it (null).
function setKittyless(value) {
    const chosen = appKittyless();
    return updateSettings({ kittyless: chosen !== null && value === chosen ? null : value });
}

// The host stays the only writer of data-sb-kittyless; we only hand it our choice while we are on.
function syncHostKittyless(enabled, settings) {
    globalThis.NeconyanShell?.setKittylessOverride?.(enabled && typeof settings.kittyless === 'boolean' ? settings.kittyless : null);
}

function save() {
    ctx()?.saveSettingsDebounced?.();
}

function restoreBottomBar() {
    if (!bottomBarState) return;
    let hidden = bottomBarState.hidden;
    try {
        const stored = globalThis.localStorage?.getItem?.(BOTTOM_BAR_VISIBILITY_KEY);
        if (stored === 'true' || stored === 'false') hidden = stored === 'false';
    } catch {
        // Fall back to the captured host state when storage is unavailable.
    }
    bottomBarState.node?.classList.toggle('displayNone', hidden);
    bottomBarState = null;
}

function syncBottomBar(enabled, visible) {
    if (!enabled) {
        restoreBottomBar();
        return;
    }

    const node = document.getElementById('sb-bottom-chat-bar');
    if (!node) return;
    if (bottomBarState?.node !== node) {
        restoreBottomBar();
        bottomBarState = { node, hidden: node.classList.contains('displayNone') };
    }
    node.classList.toggle('displayNone', !visible);
}

function apply() {
    if (typeof document === 'undefined' || !document.body) {
        return;
    }

    const settings = getSettings();
    const enabled = active && settings.enabled;
    const terminal = enabled && settings.minimal;
    document.body.classList.toggle('sbterm', enabled);
    document.body.classList.toggle('sbterm-minimal', terminal);
    document.body.classList.toggle('sbterm-crt', enabled && settings.crt);
    // These four gated on `terminal`, so every /hide-* and /show-* command was a
    // silent no-op in Full chrome — it reported success and changed nothing.
    // null means "follow the density default"; an explicit command wins in both.
    const densityDefault = !settings.minimal;
    const topbarVisible = settings.topbarVisible ?? densityDefault;
    const chatTopbarVisible = settings.chatTopbarVisible ?? densityDefault;
    const bottomBarVisible = settings.bottomBarVisible ?? densityDefault;
    document.body.classList.toggle('sbterm-topbar-hidden', enabled && !topbarVisible);
    document.body.classList.toggle('sbterm-avatar-hidden', enabled && !settings.avatarVisible);
    document.body.classList.toggle('sbterm-avatar-tinted', enabled && settings.avatarTint);
    document.body.classList.toggle('sbterm-chat-topbar-hidden', enabled && !chatTopbarVisible);
    document.body.classList.toggle('sbterm-bottom-bar-hidden', enabled && !bottomBarVisible);
    syncHostKittyless(enabled, settings);

    syncBottomBar(enabled, bottomBarVisible);

    if (enabled) {
        document.body.dataset.sbtermPalette = settings.palette;
    } else {
        delete document.body.dataset.sbtermPalette;
    }

    const banner = document.getElementById(BANNER_ID);
    if (banner) banner.hidden = !enabled;

    syncDrawer();
    void renderStatusline();
}

function updateSettings(patch) {
    const settings = getSettings();
    let changed = false;
    for (const [key, value] of Object.entries(patch)) {
        if (settings[key] !== value) {
            settings[key] = value;
            changed = true;
        }
    }
    if (changed) {
        if ('enabled' in patch) {
            // ponytail: /nnterm off (and the settings drawer) must be fully
            // reversible: drop the injected UI, hand host bars back, rebuild
            // on re-enable. Fixes the audit P1 reversibility finding.
            if (settings.enabled) rebuildDom();
            else teardownDom();
        }
        settings.version = DEFAULTS.version;
        save();
        apply();
    }
    return changed;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function checkboxRow(id, labelText, checked, onChange) {
    const label = el('label', 'checkbox_label');
    const input = el('input');
    input.id = id;
    input.type = 'checkbox';
    input.checked = checked;
    input.addEventListener('change', () => onChange(input.checked));
    label.append(input, el('span', undefined, labelText));
    return label;
}

function selectRow(id, labelText, options, selected, onChange) {
    const label = el('label', 'sbterm-setting-row');
    label.appendChild(el('span', undefined, labelText));
    const select = el('select', 'text_pole');
    select.id = id;
    for (const [value, text] of options) {
        const option = el('option', undefined, text);
        option.value = value;
        select.appendChild(option);
    }
    select.value = selected;
    select.addEventListener('change', () => onChange(select.value));
    label.appendChild(select);
    return label;
}

function renderDrawer() {
    if (typeof document === 'undefined') {
        return;
    }

    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host || document.getElementById(DRAWER_ID)) {
        syncDrawer();
        return;
    }

    const settings = getSettings();
    const drawer = el('div', 'inline-drawer');
    drawer.id = DRAWER_ID;

    // Plain <div>, exactly like every host drawer header: a <button> would need
    // a font/colour reset that outranks theme rules on .inline-drawer-header,
    // and the host's a11y pass makes the chevron the keyboard control.
    const toggle = el('div', 'inline-drawer-toggle inline-drawer-header');
    toggle.id = 'sbterm-settings-toggle';
    const icon = el('div', 'inline-drawer-icon fa-solid fa-circle-chevron-down down');
    icon.id = 'sbterm-settings-icon';
    toggle.append(el('b', undefined, 'Termeownal UI'), icon);

    const content = el('div', 'inline-drawer-content sbterm-settings-content');
    content.id = 'sbterm-settings-content';
    // A checkbox is boolean, so ticking one writes an explicit value and drops
    // out of the density default — same thing the matching slash command does.
    const densityDefault = !settings.minimal;
    content.append(
        checkboxRow('sbterm-enabled', 'Enable Termeownal UI', settings.enabled, value => updateSettings({ enabled: value })),
        selectRow('sbterm-density', 'Interface', [['terminal', 'Terminal'], ['full', 'Full chrome']], settings.minimal ? 'terminal' : 'full', value => updateSettings({ minimal: value === 'terminal' })),
        selectRow('sbterm-palette', 'Palette', PALETTES, settings.palette, value => updateSettings({ palette: value })),
        checkboxRow('sbterm-crt', 'CRT overlay (optional)', settings.crt, value => updateSettings({ crt: value })),
        checkboxRow('sbterm-show-topbar', 'Show navigation top bar', settings.topbarVisible ?? densityDefault, value => updateSettings({ topbarVisible: value })),
        checkboxRow('sbterm-show-chat-topbar', 'Show chat tool bar', settings.chatTopbarVisible ?? densityDefault, value => updateSettings({ chatTopbarVisible: value })),
        checkboxRow('sbterm-show-bottom-bar', 'Show chat bottom bar', settings.bottomBarVisible ?? densityDefault, value => updateSettings({ bottomBarVisible: value })),
        checkboxRow('sbterm-show-avatar', 'Show chat avatars', settings.avatarVisible, value => updateSettings({ avatarVisible: value })),
        checkboxRow('sbterm-avatar-tint', 'Tint avatars to palette', settings.avatarTint, value => updateSettings({ avatarTint: value })),
        checkboxRow('sbterm-kittyless', 'Hide cats (Kittyless)', shownKittyless(settings), value => setKittyless(value)),
        el('small', 'sbterm-command-hint', 'Navigate from either prompt with /nnterm. Type /nnterm and use autocomplete.'),
    );

    drawer.append(toggle, content);
    host.appendChild(drawer);
}

function syncDrawer() {
    if (typeof document === 'undefined') {
        return;
    }
    const settings = getSettings();
    const enabled = document.getElementById('sbterm-enabled');
    const density = document.getElementById('sbterm-density');
    const palette = document.getElementById('sbterm-palette');
    const crt = document.getElementById('sbterm-crt');
    if (enabled) enabled.checked = settings.enabled;
    if (density) density.value = settings.minimal ? 'terminal' : 'full';
    if (palette) palette.value = settings.palette;
    if (crt) crt.checked = settings.crt;

    // Slash commands write the same settings, so the boxes have to follow them
    // — and follow the density default while a toggle is still unset.
    const densityDefault = !settings.minimal;
    const visibility = {
        'sbterm-show-topbar': settings.topbarVisible ?? densityDefault,
        'sbterm-show-chat-topbar': settings.chatTopbarVisible ?? densityDefault,
        'sbterm-show-bottom-bar': settings.bottomBarVisible ?? densityDefault,
        'sbterm-show-avatar': settings.avatarVisible,
        'sbterm-avatar-tint': settings.avatarTint,
        'sbterm-kittyless': shownKittyless(settings),
    };
    for (const [id, value] of Object.entries(visibility)) {
        const box = document.getElementById(id);
        if (box) box.checked = value;
    }
}

function ensureStatusline() {
    if (typeof document === 'undefined') {
        return null;
    }

    const existing = document.getElementById(STATUS_ID);
    if (existing) {
        return existing;
    }

    const brand = document.querySelector('#sb-topbar-inner > .sb-topbar-brand');
    if (!brand) {
        return null;
    }

    const banner = el('div', 'sbterm-banner');
    banner.id = BANNER_ID;
    banner.hidden = !active || !getSettings().enabled;

    const mascot = el('button', 'sbterm-mascot sbterm-mascot-button');
    mascot.type = 'button';
    mascot.setAttribute('aria-label', 'Open Agents Quick Access');
    mascot.setAttribute('title', 'Open Agents Quick Access');
    mascot.innerHTML = CAT_ART + PERSON_ART;

    const copy = el('div', 'sbterm-banner-copy');
    copy.appendChild(el('strong', 'sbterm-banner-title', 'Termeownal UI'));

    const status = el('span', 'sbterm-statusline');
    status.id = STATUS_ID;
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    const details = el('button', 'sbterm-status-details', hostTranslate('more', 'scoped.terminal.more', { fallbackKey: 'more' }));
    details.id = STATUS_DETAILS_ID;
    details.type = 'button';
    details.setAttribute('aria-label', hostTranslate('Show full terminal status'));
    details.setAttribute('aria-describedby', STATUS_ID);
    copy.appendChild(status);
    banner.append(mascot, copy, details);
    brand.appendChild(banner);
    return status;
}

function ensureFormMascot() {
    if (typeof document === 'undefined') return null;
    const form = document.querySelector('#neconyan-home-host .neconyan-home-intro');
    if (!form) return null;
    if (!document.querySelector('.sbterm-mascot-form')) {
        const mascot = el('span', 'sbterm-mascot sbterm-mascot-form');
        mascot.setAttribute('aria-hidden', 'true');
        mascot.innerHTML = CAT_ART;
        form.querySelector('.neconyan-home-cat')?.appendChild(mascot);
    }
    if (!document.querySelector('.sbterm-command-glossary')) {
        const glossary = el('details', 'sbterm-command-glossary');
        const heading = el('summary', 'sbterm-command-glossary-title', 'Termeownal commands');
        heading.id = 'sbterm-command-glossary-title';
        glossary.setAttribute('aria-labelledby', heading.id);
        const list = el('ul', 'sbterm-command-glossary-list');
        for (const [command, help] of COMMAND_GLOSSARY) {
            const row = el('li', 'sbterm-command-glossary-row');
            row.append(
                el('code', 'sbterm-command-glossary-command', command),
                el('span', 'sbterm-command-glossary-help', help),
            );
            list.appendChild(row);
        }
        glossary.append(heading, list);
        form.appendChild(glossary);
    }
    return form;
}

function teardownDom() {
    if (typeof document === 'undefined') return;
    domController?.abort();
    domController = null;
    renderSequence++;
    tokenSequence++;
    conversationObserver?.disconnect();
    conversationObserver = null;
    observedConversationTimeline = null;
    if (conversationStatusTimer !== null) clearTimeout(conversationStatusTimer);
    conversationStatusTimer = null;
    autocompleteObserver?.disconnect();
    autocompleteObserver = null;
    conversationAutocomplete?.hide?.();
    autocompleteAlignQueued = false;
    restoreBottomBar();
    document.getElementById(BANNER_ID)?.remove();
    document.querySelector('.sbterm-mascot-form')?.remove();
    document.querySelector('.sbterm-command-glossary')?.remove();
}

function rebuildDom() {
    if (!active || !getSettings().enabled) return;
    bindDomEvents();
    ensureStatusline();
    ensureFormMascot();
    bindMainCommandInput();
    observeConversationTimeline();
    observeAutocomplete();
    void ensureConversationAutocomplete();
}

function cleanStatusPart(value, fallback = '-') {
    const text = String(value ?? '').replace(/[\r\n|]+/g, ' ').trim();
    return text || fallback;
}

function currentChatLabel(context) {
    if (context?.groupId) {
        const group = context.groups?.find(item => String(item?.id) === String(context.groupId));
        return `${cleanStatusPart(group?.name, 'group')}/${cleanStatusPart(context.getCurrentChatId?.(), 'new')}`;
    }

    const character = context?.characters?.[context.characterId];
    const name = character?.name ?? context?.name2;
    const chat = context?.getCurrentChatId?.() ?? character?.chat;
    if (!name && !chat) {
        return 'home';
    }
    return `${cleanStatusPart(name, 'chat')}/${cleanStatusPart(chat, 'new')}`;
}

async function queryHostCommand(context, name) {
    const command = context?.SlashCommandParser?.commands?.[name];
    if (!command?.callback || command === registeredCommand) {
        return '';
    }
    try {
        return cleanStatusPart(await command.callback({ quiet: 'true' }, ''), '');
    } catch {
        return '';
    }
}

async function connectionSummary(context) {
    const disconnected = !context || context.onlineStatus === 'no_connection';
    const api = await queryHostCommand(context, 'api') || cleanStatusPart(context?.mainApi, 'api');
    let model = await queryHostCommand(context, 'model');
    if (!model && context?.mainApi === 'openai') {
        model = cleanStatusPart(context.getChatCompletionModel?.(), '');
    }
    if (!model && !disconnected) {
        model = cleanStatusPart(context?.onlineStatus, '');
    }
    return {
        disconnected,
        text: [api, model && model !== api ? model : ''].filter(Boolean).join('/'),
    };
}

function parseCount(value) {
    const count = Number(String(value ?? '').replaceAll(',', '').trim());
    return Number.isFinite(count) && count >= 0 ? count : null;
}

function formatCount(value) {
    if (!Number.isFinite(value)) return '-';
    if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
    return String(Math.round(value));
}

function statusIdentity(context, connection) {
    return [context?.groupId ?? '', context?.characterId ?? '', context?.getCurrentChatId?.() ?? '', connection].join('\u001f');
}

function isConversationMode() {
    return Boolean(document.querySelector('#sheld[data-sb-conversation-mode=on]'));
}

function currentRunState(connection, conversationMode) {
    if (connection.disconnected) return 'disconnected';
    if (conversationMode) {
        return document.querySelector('.sb-conversation-typing-indicator, .sb-conversation-image-pending') ? 'generating' : 'idle';
    }
    if (document.body?.dataset.generating || document.getElementById('send_form')?.classList.contains('sb-generating-controls')) return 'generating';
    if (document.getElementById('form_sheld')?.classList.contains('isExecutingCommandsFromChatInput')) return 'command';
    return 'idle';
}

async function conversationStatus(context) {
    const fallbackProfile = context?.extensionSettings?.neconyan_conversation?.settings?.connection_profile ?? '';
    let profile = fallbackProfile;
    try {
        const { getSettings: getConversationSettings } = await import('/scripts/neconyan-conversation/settings-store.js');
        profile = getConversationSettings?.()?.connection_profile ?? fallbackProfile;
    } catch {
        // Older hosts may not expose the internal settings module.
    }
    return {
        name: cleanStatusPart(document.querySelector('#sb_conversation_header [data-sb-conversation-name]')?.textContent, 'Conversation'),
        profile: String(profile ?? '').trim(),
    };
}

function scopedConversationConnection(context, profileName) {
    const name = String(profileName ?? '').trim();
    if (!name || typeof context?.ConnectionManagerRequestService?.sendRequest !== 'function') return null;
    const profiles = context.extensionSettings?.connectionManager?.profiles ?? [];
    return profiles.some(profile => profile?.id && profile.name === name)
        ? { disconnected: false, text: `profile:${cleanStatusPart(name)}` }
        : null;
}

async function renderStatusline() {
    if (!active || typeof document === 'undefined') {
        return '';
    }

    const settings = getSettings();
    if (!settings.enabled) {
        lastStatusText = `terminal:off | ui:${settings.minimal ? 'terminal' : 'full'} | palette:${settings.palette}`;
        return lastStatusText;
    }

    const status = ensureStatusline();
    const context = ctx();
    if (!status || !context) {
        return '';
    }

    const sequence = ++renderSequence;
    const conversationMode = isConversationMode();
    const conversation = conversationMode ? await conversationStatus(context) : null;
    const connection = scopedConversationConnection(context, conversation?.profile) ?? await connectionSummary(context);
    if (!active || !getSettings().enabled || sequence !== renderSequence) {
        return lastStatusText;
    }

    const connectionText = connection.text;
    const identity = statusIdentity(context, connectionText);
    const maxContext = parseCount(context.substituteParams?.('{{maxContext}}'));
    const prompt = !conversationMode && identity === lastPromptIdentity ? lastPromptTokens : null;
    const locationPrefix = conversationMode ? 'dm' : 'chat';
    const location = conversationMode ? conversation.name : currentChatLabel(context);
    const promptText = conversationMode ? 'n/a' : `${formatCount(prompt)}/${formatCount(maxContext)}`;
    const runState = currentRunState(connection, conversationMode);
    const nextStatusText = `run:${runState} | ${locationPrefix}:${location} | api:${cleanStatusPart(connectionText)} | prompt:${promptText}`;
    lastStatusText = nextStatusText;
    if (status.textContent !== nextStatusText) status.textContent = nextStatusText;
    if (status.title !== lastStatusText) status.title = lastStatusText;
    if (status.dataset.state !== runState) status.dataset.state = runState;
    const details = document.getElementById(STATUS_DETAILS_ID);
    if (details) {
        const disconnected = runState === 'disconnected';
        const label = disconnected ? 'connect' : hostTranslate('more', 'scoped.terminal.more', { fallbackKey: 'more' });
        const action = disconnected ? 'connect' : 'status';
        const description = hostTranslate(disconnected ? 'Open API connection settings' : 'Show full terminal status');
        if (details.textContent !== label) details.textContent = label;
        if (details.dataset.action !== action) details.dataset.action = action;
        if (details.getAttribute('aria-label') !== description) details.setAttribute('aria-label', description);
        if (details.title !== lastStatusText) details.title = lastStatusText;
    }
    return lastStatusText;
}

async function countPromptTokens(prompt, context) {
    if (Array.isArray(prompt)) {
        const { countChatCompletionPayloadTokensOpenAIAsync } = await import('/scripts/tokenizers.js');
        return countChatCompletionPayloadTokensOpenAIAsync(prompt);
    }
    if (typeof prompt === 'string') {
        return context.getTokenCountAsync?.(prompt);
    }
    return null;
}

async function recordPromptTokens(generateData, dryRun) {
    if (!active || !getSettings().enabled || dryRun || isConversationMode()) {
        return;
    }

    const context = ctx();
    if (!context) return;
    const sequence = ++tokenSequence;
    const connection = await connectionSummary(context);
    if (!active || !getSettings().enabled || sequence !== tokenSequence) return;
    const identity = statusIdentity(context, connection.text);

    try {
        const count = parseCount(await countPromptTokens(generateData?.prompt, context));
        if (!active || sequence !== tokenSequence) return;
        lastPromptTokens = count;
        lastPromptIdentity = identity;
        void renderStatusline();
    } catch (error) {
        if (sequence === tokenSequence) {
            lastPromptTokens = null;
            lastPromptIdentity = '';
            void renderStatusline();
        }
        console.warn('Termeownal UI could not count the assembled prompt', error);
    }
}

function invalidatePromptTokens() {
    tokenSequence += 1;
    lastPromptTokens = null;
    lastPromptIdentity = '';
    void renderStatusline();
}

function notify(message, severity = 'info') {
    const toast = globalThis.toastr?.[severity];
    if (typeof toast === 'function') {
        toast.call(globalThis.toastr, message, 'Termeownal UI');
    } else if (severity === 'warning' || severity === 'error') {
        console.warn(`Termeownal UI: ${message}`);
    }
}

function nextFrame() {
    return new Promise(resolve => (globalThis.requestAnimationFrame ?? globalThis.setTimeout)(resolve));
}

async function openQuickAccess() {
    const shell = globalThis.NeconyanShell;
    if (typeof shell?.openTab !== 'function') {
        notify('Quick Access is unavailable.', 'warning');
        return false;
    }
    shell.openTab('left', 'agents');
    await nextFrame();
    await nextFrame();
    document.querySelector("#ica--agentTabs > .ica--agent-tab[data-tab='quick']")?.click();
    return true;
}

async function openAppearance() {
    const shell = globalThis.NeconyanShell;
    if (typeof shell?.openTab !== 'function') return false;
    shell.openTab('right', 'settings');
    await nextFrame();
    await nextFrame();
    const section = document.getElementById('AppearanceSection');
    const content = section?.querySelector(':scope > .inline-drawer-content');
    if (content && getComputedStyle(content).display === 'none') {
        section.querySelector(':scope > .inline-drawer-toggle')?.click();
        await nextFrame();
    }
    document.getElementById('UI-presets-block')?.scrollIntoView({ block: 'start' });
    return true;
}

async function showHomepage() {
    await globalThis.NeconyanShell?.showHome?.();
    if (getSettings().enabled) ensureFormMascot();
    return document.body.classList.contains('neconyan-home-visible');
}

async function showTerminalHome() {
    return showHomepage();
}

async function openChats() {
    const launcher = document.getElementById('sbca_drawer_button');
    launcher?.click();
    return Boolean(launcher);
}

async function openDestination(destination) {
    const shellTarget = SHELL_DESTINATIONS[destination];
    const shell = globalThis.NeconyanShell;
    if (shellTarget) {
        if (typeof shell?.openTab !== 'function') return false;
        shell.openTab(...shellTarget);
        return true;
    }

    switch (destination) {
        case 'search':
            if (typeof shell?.openGlobalSearch !== 'function') return false;
            shell.openGlobalSearch({ focusInput: true });
            return true;
        case 'chat-tools':
            if (typeof shell?.openChatTools !== 'function') return false;
            shell.openChatTools();
            return true;
        case 'open-chats':
            return openChats();
        case 'appearance':
            return openAppearance();
        case 'home':
            return showTerminalHome();
        case 'open-homepage':
            return showHomepage();
        case 'conversation':
        case 'roleplay':
        case 'meower':
        case 'story':
            return Boolean(await shell?.activateMode?.(destination));
        default:
            return false;
    }
}

async function runSbtermCommand(_named, unnamed) {
    if (!active) {
        return 'Termeownal UI is disabled.';
    }

    const input = String(unnamed ?? '').trim();
    if (!input || input === 'status') {
        const status = await renderStatusline();
        notify(status || 'Status unavailable.');
        return status;
    }

    if (input === 'on' || input === 'off') {
        updateSettings({ enabled: input === 'on' });
        notify(`Termeownal UI ${input === 'on' ? 'enabled' : 'disabled'}.`, 'success');
        return input;
    }

    if (input === 'ui terminal' || input === 'ui full') {
        const mode = input.endsWith('terminal') ? 'terminal' : 'full';
        updateSettings({ minimal: mode === 'terminal' });
        notify(`Interface: ${mode}.`, 'success');
        return mode;
    }

    if (input === 'crt on' || input === 'crt off') {
        const enabled = input.endsWith('on');
        updateSettings({ crt: enabled });
        notify(`CRT overlay ${enabled ? 'enabled' : 'disabled'}.`, 'success');
        return String(enabled);
    }

    if (input === 'avatar-tint on' || input === 'avatar-tint off') {
        const enabled = input.endsWith('on');
        updateSettings({ avatarTint: enabled });
        notify(`Avatar tint ${enabled ? 'enabled' : 'disabled'}.`, 'success');
        return String(enabled);
    }

    if (input === 'kittyless on' || input === 'kittyless off') {
        const hidden = input.endsWith('on');
        setKittyless(hidden);
        if (hidden) {
            notify('Cats hidden in Termeownal UI.', 'success');
        } else {
            notify('Cats shown in Termeownal UI.', 'success');
        }
        return String(hidden);
    }

    if (input.startsWith('palette ')) {
        const palette = input.slice('palette '.length).trim();
        if (!PALETTE_IDS.includes(palette)) {
            notify(`Unknown palette: ${palette || '(empty)'}.`, 'warning');
            return `unknown palette: ${palette}`;
        }
        updateSettings({ palette });
        notify(`Palette: ${palette}.`, 'success');
        return palette;
    }

    if (await openDestination(input)) {
        void renderStatusline();
        return input;
    }

    notify(`Unknown destination or action: ${input}.`, 'warning');
    return `unknown action: ${input}`;
}

async function runHomeCommand() {
    if (!active) return 'Termeownal UI is disabled.';
    const opened = await showTerminalHome();
    if (!opened) notify('Home is unavailable.', 'warning');
    return opened ? 'home' : 'home unavailable';
}

function unregisterCommands() {
    if (registeredCommand && commandParser?.commands?.[COMMAND_NAME] === registeredCommand) {
        delete commandParser.commands[COMMAND_NAME];
    }
    if (registeredCommand && commandParser?.commands?.[LEGACY_COMMAND_NAME] === registeredCommand) {
        delete commandParser.commands[LEGACY_COMMAND_NAME];
    }
    if (registeredHomeCommand && commandParser?.commands?.[HOME_COMMAND_NAME] === registeredHomeCommand) {
        delete commandParser.commands[HOME_COMMAND_NAME];
    }
    for (const { name, command } of registeredTopLevel.splice(0)) {
        if (commandParser?.commands?.[name] === command) delete commandParser.commands[name];
    }
    registeredCommand = null;
    registeredHomeCommand = null;
    commandParser = null;
}

function registerCommand() {
    if (!active || registeredCommand) return Boolean(registeredCommand);
    const context = ctx();
    const parser = context?.SlashCommandParser;
    const SlashCommand = context?.SlashCommand;
    const SlashCommandArgument = context?.SlashCommandArgument;
    const SlashCommandEnumValue = context?.SlashCommandEnumValue;
    const ARGUMENT_TYPE = context?.ARGUMENT_TYPE;
    if (!parser || !SlashCommand || !SlashCommandArgument || !ARGUMENT_TYPE) return false;

    if (parser.commands?.[COMMAND_NAME]) {
        console.error(`Termeownal UI could not register /${COMMAND_NAME}: name collision`);
        return false;
    }

    const enumProvider = SlashCommandEnumValue
        ? () => COMMAND_OPTIONS.map(([value, description]) => new SlashCommandEnumValue(value, description))
        : null;
    const command = SlashCommand.fromProps({
        name: COMMAND_NAME,
        callback: runSbtermCommand,
        helpString: 'Navigate Termeownal UI, change its density or palette, and inspect the live statusline. Existing chat commands such as /api, /model, /preset, /theme, and /chat-manager remain unchanged.',
        returns: 'the selected action or current status',
        unnamedArgumentList: [SlashCommandArgument.fromProps({
            description: 'action or destination',
            typeList: [ARGUMENT_TYPE.STRING],
            enumList: COMMAND_OPTIONS.map(([value]) => value),
            enumProvider,
        })],
    });

    commandParser = parser;
    registeredCommand = command;
    try {
        parser.addCommandObject(command);
        if (!Object.hasOwn(parser.commands, LEGACY_COMMAND_NAME)) {
            Object.defineProperty(parser.commands, LEGACY_COMMAND_NAME, {
                value: command,
                writable: true,
                enumerable: false,
                configurable: true,
            });
        }
        return true;
    } catch (error) {
        if (parser.commands?.[COMMAND_NAME] === command) delete parser.commands[COMMAND_NAME];
        if (parser.commands?.[LEGACY_COMMAND_NAME] === command) delete parser.commands[LEGACY_COMMAND_NAME];
        registeredCommand = null;
        console.error(`Termeownal UI could not register /${COMMAND_NAME}`, error);
        return false;
    }
}

function registerHomeCommand() {
    if (!active || registeredHomeCommand) return Boolean(registeredHomeCommand);
    const context = ctx();
    const parser = context?.SlashCommandParser;
    const SlashCommand = context?.SlashCommand;
    if (!parser || !SlashCommand) return false;

    if (parser.commands?.[HOME_COMMAND_NAME]) {
        console.error(`Termeownal UI could not register /${HOME_COMMAND_NAME}: name collision`);
        return false;
    }

    const command = SlashCommand.fromProps({
        name: HOME_COMMAND_NAME,
        callback: runHomeCommand,
        helpString: 'Open Neconyan Home without closing your chat or losing your draft.',
        returns: 'home or home unavailable',
    });

    commandParser = parser;
    registeredHomeCommand = command;
    try {
        parser.addCommandObject(command);
        return true;
    } catch (error) {
        if (parser.commands?.[HOME_COMMAND_NAME] === command) delete parser.commands[HOME_COMMAND_NAME];
        registeredHomeCommand = null;
        console.error(`Termeownal UI could not register /${HOME_COMMAND_NAME}`, error);
        return false;
    }
}

function registerCommands() {
    registerCommand();
    registerHomeCommand();
    registerTopLevelCommands();
}

function runDestinationCommand(destination) {
    return async () => {
        if (!active) return 'Termeownal UI is disabled.';
        const opened = await openDestination(destination);
        if (!opened) notify(`Could not open ${destination}.`, 'warning');
        return opened ? destination : `${destination} unavailable`;
    };
}

function runToggleCommand(name) {
    return async () => {
        if (!active) return 'Termeownal UI is disabled.';
        if (name === 'hide-home') {
            globalThis.NeconyanWelcome?.concealHome?.();
            return 'Home hidden.';
        }
        const config = TOGGLE_CONFIG[name];
        updateSettings(config.patch);
        notify(config.success, 'success');
        return String(config.patch[Object.keys(config.patch)[0]]);
    };
}

function registerTopLevelCommands() {
    if (!active || registeredTopLevel.length) return;
    const context = ctx();
    const parser = context?.SlashCommandParser;
    const SlashCommand = context?.SlashCommand;
    if (!parser || !SlashCommand) return;

    const register = (name, callback, helpString) => {
        if (parser.commands?.[name]) {
            // /api is expected to collide — the host owns it and /open-api is the
            // alias. Anything else colliding is a command the user will find dead.
            if (name !== 'api') console.warn(`Termeownal UI skipped /${name}: a command with that name already exists`);
            return;
        }
        try {
            const command = SlashCommand.fromProps({ name, callback, helpString, returns: 'the command result' });
            parser.addCommandObject(command);
            registeredTopLevel.push({ name, command });
        } catch (error) {
            console.error(`Termeownal UI could not register /${name}`, error);
        }
    };

    for (const destination of Object.keys(SHELL_DESTINATIONS)) {
        const name = openCommandName(destination);
        register(name, runDestinationCommand(destination), `Open the ${destinationLabel(destination)} panel.`);
    }
    for (const name of ['search', 'chat-tools', 'open-chats', 'appearance', 'open-homepage']) {
        register(name, runDestinationCommand(name), `Open the ${destinationLabel(name)} panel.`);
    }
    for (const destination of ['conversation', 'roleplay', 'meower', 'story']) {
        register(`open-${destination}`, runDestinationCommand(destination), `Open ${destinationLabel(destination)} mode.`);
    }
    for (const name of TOGGLE_COMMANDS) {
        register(name, runToggleCommand(name), name === 'hide-home'
            ? 'Hide Home and return to the current workspace.'
            : `Toggle Termeownal UI: ${name.replaceAll('-', ' ')}.`);
    }
}

function isOwnedCommand(input) {
    const command = String(input ?? '').trim();
    const name = command.match(/^\/([^\s|]+)/)?.[1]?.toLowerCase();
    const topLevel = registeredTopLevel.find(item => item.name === name);
    return active && getSettings().enabled && (
        (registeredCommand && commandParser?.commands?.[name] === registeredCommand && /^\/(?:nnterm|sbterm)(?:\s|$)/.test(command)) ||
        (registeredHomeCommand && commandParser?.commands?.[HOME_COMMAND_NAME] === registeredHomeCommand && /^\/home\s*$/.test(command)) ||
        (topLevel && commandParser?.commands?.[name] === topLevel.command)
    );
}

function isRegisteredConversationCommand(command, input) {
    const name = String(command ?? '').trim().match(/^\/([^\s|]+)/)?.[1]?.toLowerCase();
    return active && getSettings().enabled && input?.id === 'sb_conversation_input' && name && !CONVERSATION_COMMANDS.has(name) && Boolean(ctx()?.SlashCommandParser?.commands?.[name]);
}

/* The host creates a *permanent* Assistant chat whenever a composer submit
   carries text while no character or group is selected, and only runs the
   slash command afterwards (`sendTextareaMessage` in script.js). Terminal
   Home is exactly that state, so every command typed there would spawn an
   Assistant chat. Run any registered command ourselves inside that window. */
function isAssistantTrapCommand(command, input) {
    if (!active || !getSettings().enabled || input?.id !== 'send_textarea') return false;
    const name = String(command ?? '').trim().match(/^\/([^\s|]+)/)?.[1]?.toLowerCase();
    if (!name) return false;
    const context = ctx();
    const noCharacter = context?.characterId === undefined || context?.characterId === null;
    const noGroup = !context?.groupId;
    return Boolean(context && noCharacter && noGroup && context.SlashCommandParser?.commands?.[name]);
}

function clearCommandInput(input) {
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function executeMainCommand(context, command) {
    if (typeof context?.executeSlashCommandsOnChatInput === 'function') {
        return context.executeSlashCommandsOnChatInput(command, { clearChatInput: false, source: MODULE });
    }
    const { executeSlashCommandsOnChatInput } = await import('/scripts/slash-commands.js');
    return executeSlashCommandsOnChatInput(command, { clearChatInput: false, source: MODULE });
}

function executeOwnedCommand(event, input) {
    const command = input.value.trim();
    if (!isOwnedCommand(command) && !isRegisteredConversationCommand(command, input) && !isAssistantTrapCommand(command, input)) return false;
    const context = ctx();
    const conversation = input.id === 'sb_conversation_input';
    const execute = context?.executeSlashCommandsWithOptions;
    if (conversation && typeof execute !== 'function') return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (conversation && conversationCommandPending) {
        notify('A Conversation command is already running.', 'warning');
        return true;
    }
    clearCommandInput(input);
    const recover = (error, message) => {
        if (error) console.error('Termeownal UI could not execute the command', error);
        const restored = input.value === '';
        if (restored) {
            input.value = command;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.focus?.();
        }
        notify(message ?? (restored ? 'Command failed. Your command was restored.' : 'Command failed. Your current input was kept.'), error || !message ? 'error' : 'warning');
    };
    if (conversation) conversationCommandPending = true;
    Promise.resolve().then(() => conversation
        ? execute.call(context, command, {
            handleParserErrors: false,
            handleExecutionErrors: true,
            source: MODULE,
        })
        : executeMainCommand(context, command)
    ).then(result => {
        if (result === null) recover(null, 'Another command is already running. Your command was restored.');
        else if (result?.isError) recover();
    }).catch(recover).finally(() => {
        if (conversation) conversationCommandPending = false;
    });
    return true;
}

function onDocumentClick(event) {
    if (event.type === 'click') {
        const details = event.target?.closest?.('.sbterm-status-details');
        if (details) {
            if (details.dataset.action === 'connect') {
                void openDestination('open-api');
                return;
            }
            const status = document.getElementById('sbterm-statusline');
            if (status?.textContent || status?.title) notify(status.textContent || status.title);
            return;
        }
        if (event.target?.closest?.('.sbterm-mascot-button')) {
            void openQuickAccess();
            return;
        }
    }
    const sendButton = event.target?.closest?.('#send_but') ?? event.target?.closest?.('#gg_simple_send_button');
    if (!sendButton) return;
    if (event.type === 'touchend') {
        const touch = event.changedTouches?.[0];
        const released = touch && document.elementFromPoint?.(touch.clientX, touch.clientY);
        if (!released || !sendButton.contains?.(released)) return;
    }
    const input = document.getElementById('send_textarea');
    if (input) executeOwnedCommand(event, input);
}

function onConversationSubmit(event) {
    if (event.target?.id !== 'sb_conversation_form') return;
    const input = document.getElementById('sb_conversation_input');
    if (input) executeOwnedCommand(event, input);
    queueConversationStatusRefresh();
}

function onCommandKeydown(event) {
    if (event.target?.id !== 'sb_conversation_input') return;
    if (event.key === 'Enter' && conversationAutocompleteInput === event.target && conversationAutocomplete?.isActive) {
        void conversationAutocomplete.handleKeyDown(event);
        if (event.defaultPrevented) return;
    }
    if (event.key !== 'Enter' || event.isComposing) return;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    if (!ctx()?.shouldSendOnEnter?.()) return;
    executeOwnedCommand(event, event.target);
    queueConversationStatusRefresh();
}

function onMainCommandKeydown(event) {
    if (event.defaultPrevented || event.target?.id !== 'send_textarea' || event.key !== 'Enter' || event.isComposing) return;
    if (event.ctrlKey) {
        if (!event.shiftKey && !event.altKey && !event.metaKey && isAssistantTrapCommand(event.target.value, event.target)) {
            executeOwnedCommand(event, event.target);
        }
        return;
    }
    if (event.shiftKey || event.altKey || event.metaKey || !ctx()?.shouldSendOnEnter?.()) return;
    executeOwnedCommand(event, event.target);
}

function bindMainCommandInput() {
    const input = typeof document === 'undefined' ? null : document.getElementById('send_textarea');
    if (input && domController) input.addEventListener('keydown', onMainCommandKeydown, { signal: domController.signal });
}

function observeConversationTimeline() {
    const timeline = active && getSettings().enabled ? document.getElementById('sb_conversation_timeline') : null;
    if (conversationObserver && timeline === observedConversationTimeline) return;
    conversationObserver?.disconnect();
    conversationObserver = null;
    observedConversationTimeline = null;
    if (!timeline || typeof MutationObserver === 'undefined') return;
    observedConversationTimeline = timeline;
    conversationObserver = new MutationObserver(queueConversationStatusRefresh);
    conversationObserver.observe(timeline, { childList: true });
}

function queueConversationStatusRefresh() {
    if (!active || !getSettings().enabled || conversationStatusTimer !== null) return;
    conversationStatusTimer = globalThis.setTimeout(() => {
        conversationStatusTimer = null;
        if (!active || !getSettings().enabled) return;
        observeConversationTimeline();
        void ensureConversationAutocomplete();
        void renderStatusline();
    }, 0);
}

async function ensureConversationAutocomplete() {
    const input = typeof document === 'undefined' ? null : document.getElementById('sb_conversation_input');
    if (!active || !getSettings().enabled || !isConversationMode() || !input) {
        conversationAutocomplete?.hide?.();
        return;
    }
    if (conversationAutocompleteInput === input || conversationAutocompletePendingInput === input) return;

    conversationAutocompletePendingInput = input;
    try {
        const contextInitializer = ctx()?.setSlashCommandAutoComplete;
        const initializer = typeof contextInitializer === 'function'
            ? contextInitializer
            : (await import('/scripts/slash-commands.js')).setSlashCommandAutoComplete;
        if (typeof initializer !== 'function' || !active || !getSettings().enabled || !isConversationMode() || !input.isConnected) return;

        const autocomplete = await initializer(input);
        if (!autocomplete) return;
        const shouldActivate = autocomplete.checkIfActivate.bind(autocomplete);
        autocomplete.checkIfActivate = () => active && getSettings().enabled && isConversationMode() && input.isConnected && shouldActivate();
        conversationAutocomplete?.hide?.();
        conversationAutocomplete = autocomplete;
        conversationAutocompleteInput = input;
        if (!active || !getSettings().enabled || !isConversationMode() || !input.isConnected) autocomplete.hide?.();
    } catch (error) {
        console.error('Termeownal UI could not enable Conversation slash previews', error);
    } finally {
        if (conversationAutocompletePendingInput === input) conversationAutocompletePendingInput = null;
    }
}

let autocompleteAlignQueued = false;

function queueAlignHomeAutocomplete() {
    if (autocompleteAlignQueued) return;
    autocompleteAlignQueued = true;
    const align = () => {
        autocompleteAlignQueued = false;
        if (!active || !getSettings().enabled) return;
        ensureFormMascot();
        void ensureConversationAutocomplete();
    };
    if (typeof globalThis.requestAnimationFrame === 'function') {
        globalThis.requestAnimationFrame(align);
    } else {
        globalThis.setTimeout?.(align, 0);
    }
}

function observeAutocomplete() {
    autocompleteObserver?.disconnect();
    autocompleteObserver = null;
    if (!active || !getSettings().enabled || typeof MutationObserver === 'undefined' || !document.body) return;
    autocompleteObserver = new MutationObserver(queueAlignHomeAutocomplete);
    const workspace = document.getElementById('sheld');
    if (workspace) autocompleteObserver.observe(workspace, { childList: true, subtree: true });
    void ensureConversationAutocomplete();
}

function bindDomEvents() {
    if (typeof document === 'undefined' || domController) return;
    domController = new AbortController();
    const options = { capture: true, signal: domController.signal };
    document.addEventListener('click', onDocumentClick, options);
    /* iOS/WebKit: the host sends from a `touchend` handler bound straight to
       #send_but and suppresses the click that follows (mobile-send-button.js),
       so a click-only interception never runs on a phone. Capturing touchend
       at the document beats that handler; preventDefault() there also stops
       the compatibility click, so the command cannot execute twice. */
    document.addEventListener('touchend', onDocumentClick, options);
    document.addEventListener('submit', onConversationSubmit, options);
    document.addEventListener('keydown', onCommandKeydown, options);
    bindMainCommandInput();
    globalThis.addEventListener?.('sb:conversation-workspace-state-changed', queueConversationStatusRefresh, { signal: domController.signal });
    observeAutocomplete();
}

function bindHostEvents() {
    const context = ctx();
    const source = context?.eventSource;
    const events = context?.eventTypes ?? context?.event_types;
    if (!source || !events || eventBindings.length) return;

    const bind = (name, handler) => {
        const event = events[name];
        if (!event) return;
        source.on(event, handler);
        eventBindings.push([source, event, handler]);
    };

    const ready = () => {
        if (!active) return;
        renderDrawer();
        registerCommands();
        if (getSettings().enabled) rebuildDom();
        else teardownDom();
        apply();
    };
    const rerender = () => {
        void renderStatusline();
    };
    const invalidate = () => invalidatePromptTokens();
    const chatChanged = () => {
        invalidatePromptTokens();
    };

    bind('APP_READY', ready);
    bind('CHAT_CHANGED', chatChanged);
    for (const name of ['MAIN_API_CHANGED', 'ONLINE_STATUS_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED', 'CHATCOMPLETION_MODEL_CHANGED']) {
        bind(name, invalidate);
    }
    bind('SETTINGS_UPDATED', rerender);
    for (const name of ['CHAT_RENAMED', 'CHARACTER_RENAMED', 'GROUP_UPDATED', 'GENERATION_AFTER_COMMANDS', 'GENERATION_ENDED', 'GENERATION_STOPPED']) {
        bind(name, rerender);
    }
    bind('GENERATE_AFTER_DATA', (generateData, dryRun) => void recordPromptTokens(generateData, dryRun));
}

function unbindEvents() {
    globalThis.clearTimeout(conversationStatusTimer);
    conversationStatusTimer = null;
    observedConversationTimeline = null;
    for (const [source, event, handler] of eventBindings.splice(0)) {
        source.removeListener?.(event, handler);
    }
    domController?.abort();
    domController = null;
    conversationObserver?.disconnect();
    conversationObserver = null;
    autocompleteObserver?.disconnect();
    autocompleteObserver = null;
}

// Follow the app-wide Hide cats switch live, so the box updates without reopening the drawer.
function watchHostKittyless() {
    if (typeof MutationObserver === 'undefined' || kittylessObserver) {
        return;
    }
    kittylessObserver = new MutationObserver(() => syncDrawer());
    kittylessObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sb-kittyless'] });
}

function init() {
    if (active) {
        renderDrawer();
        registerCommands();
        if (getSettings().enabled) rebuildDom();
        else teardownDom();
        apply();
        return;
    }

    active = true;
    const { changed } = ensureSettings();
    if (changed) save();
    bindHostEvents();
    watchHostKittyless();
    registerCommands();
    renderDrawer();
    if (getSettings().enabled) rebuildDom();
    else teardownDom();
    apply();
}

function deactivate() {
    active = false;
    syncHostKittyless(false, {});
    kittylessObserver?.disconnect();
    kittylessObserver = null;
    renderSequence += 1;
    tokenSequence += 1;
    unregisterCommands();
    unbindEvents();
    teardownDom();

    if (typeof document !== 'undefined') {
        document.getElementById(DRAWER_ID)?.remove();
        document.getElementById(BANNER_ID)?.remove();
        document.body?.classList.remove('sbterm', 'sbterm-minimal', 'sbterm-crt', 'sbterm-topbar-hidden', 'sbterm-avatar-hidden', 'sbterm-avatar-tinted', 'sbterm-chat-topbar-hidden', 'sbterm-bottom-bar-hidden');
        if (document.body) delete document.body.dataset.sbtermPalette;
    }
}

export function activate() {
    init();
}

export function enable() {
    init();
}

export function disable() {
    deactivate();
}
