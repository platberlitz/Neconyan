/**
 * The Story Studio shell: the studio header, the Outline & Binder pane, the
 * Studio Inspector with its four mount points, the slide-over drawers and
 * phone sheets, Zen Focus Mode, the desktop resize handles, and the paper and
 * typography popover. Pane state and widths are kept per device (layout-store.js).
 *
 * With Story Mode on, `#sheld` itself becomes the studio: this module only adds
 * children to it (the header, the two panes and a scrim) and sets data
 * attributes on body, which style.css turns into the three layouts.
 *
 * Later phases plug into the inspector with registerInspectorPanel(); nothing
 * here needs to change for that.
 */
import * as api from './api.js';
import { BODY_CLASS, FONT_SIZE_BOUNDS, savedStoryTitle } from './core.js';
import { WIDTH_BOUNDS, clampWidth, readLayout, writeLayout } from './layout-store.js';
import { button as menuButton, floatRoot, h, hideFloat, isFloatOpen, isHomeVisible, onDismiss, placeFixed, showFloat, storyOwnsKey } from './dom.js';
import {
    FONT_STACKS, LINE_HEIGHTS, PAGE_WIDTHS, PAPERS, PARAGRAPH_STYLES, PAPER_TONES,
    paperCss, pickPaper, resolvePaper,
} from './papers.js';

export const STUDIO_CLASS = 'sbstory-studio';

/** Brings the ordinary chat rows back under the manuscript; style.css hides them without it. */
const CHAT_TOOLS_CLASS = 'sbstory-chat-tools';

/** Stable ids that later phases and tests can mount into or query. */
export const STUDIO_MOUNTS = Object.freeze({
    header: 'sbstory-studio-header',
    binder: 'sbstory-binder',
    inspector: 'sbstory-inspector',
    presetSlot: 'sbstory-preset-slot',
    words: 'sbstory-words-slot',
    codex: 'sbstory-inspector-codex',
    ideas: 'sbstory-inspector-ideas',
    workshop: 'sbstory-inspector-workshop',
    librarian: 'sbstory-inspector-librarian',
    prompts: 'sbstory-inspector-prompts',
    popover: 'sbstory-paper-popover',
});

export const INSPECTOR_TABS = Object.freeze([
    { id: 'codex', label: 'Codex' },
    { id: 'ideas', label: 'Ideas' },
    { id: 'workshop', label: 'Workshop' },
    { id: 'librarian', label: 'Librarian' },
    { id: 'prompts', label: 'Prompts & Debug' },
]);

/** What an inspector panel says until a later phase fills it through registerInspectorPanel(). */
const PANEL_PLACEHOLDERS = Object.freeze({
    codex: 'Nothing is in the Codex yet.',
    ideas: 'Your ideas are on their way.',
    workshop: 'The Workshop has nothing to show yet.',
    librarian: 'The Librarian has nothing to show yet.',
    prompts: 'No prompt blocks or debug traces yet.',
});

/** Header actions other modules own; Prompt Blocks opens its own tab when nobody claims it. */
const actions = { onConnection: null, onWizard: null, onExport: null, onPromptBlocks: null, onPrewriteSection: null, onStories: null };

/** The header's More menu. Show chat tools and Zen are check boxes; the rest run and close the menu. */
const MORE_MENU_LABEL = 'More studio tools';

export const media = {
    desktop: '(min-width: 1100px)',
    phone: '(max-width: 768px)',
};

let nodes = null;
let paperStyle = null;
let controller = null;
let panels = new Map();
let headerSlots = new Map();
let paperListeners = new Set();
let toneObserver = null;
let toneMedia = null;
let headerSize = null;
/* Desktop panes start open beside the page and save each explicit choice on this device; narrow sheets stay separate. */
const view = { binder: null, inspector: null, sheet: null, tab: 'codex', popover: false, notice: null, zen: null, chatTools: null };
let layoutLoaded = false;

export function isDesktopLayout() {
    return window.matchMedia(media.desktop).matches;
}

function button(id, icon, label, attrs = {}) {
    return menuButton(label, { icon, attrs: { id, ...attrs } });
}

function chip(label, attrs = {}) {
    const node = h('button', 'menu_button sbstory-chip', label, { type: 'button', ...attrs });
    node.addEventListener('mousedown', (event) => event.preventDefault());
    return node;
}

/** The surface tone the page shows: the shell's own marker first, then the system setting. */
export function currentTone() {
    const marked = document.documentElement.dataset.sbSurfaceTone;
    if (marked === 'dark' || marked === 'light') {
        return marked;
    }
    toneMedia ??= window.matchMedia('(prefers-color-scheme: dark)');
    return toneMedia.matches ? 'dark' : 'light';
}

// ---------------------------------------------------------------- mounting

function ensurePaperSheet() {
    if (paperStyle?.isConnected) {
        return;
    }
    paperStyle = document.getElementById('sbstory-papers');
    if (!paperStyle) {
        paperStyle = h('style', '', paperCss(), { id: 'sbstory-papers' });
        document.head.append(paperStyle);
    }
}

/** An inspector panel shows what a later phase registered, or the studio's own empty state. */
function fillPanel(panel, name) {
    panel.replaceChildren();
    const entry = panels.get(name);
    if (entry) {
        try {
            entry.render(panel);
            return;
        } catch (error) {
            console.error('[Story Mode] inspector panel failed', error);
        }
    }
    const text = PANEL_PLACEHOLDERS[name];
    if (text) panel.append(h('p', 'sbstory-empty', text));
}

function buildInspector() {
    const inspector = h('aside', 'sbstory-pane sbstory-inspector', '', { id: STUDIO_MOUNTS.inspector, 'aria-label': 'Studio Inspector' });
    const head = h('div', 'sbstory-pane-head');
    head.append(h('h2', 'sbstory-pane-title', 'Inspector'), closeChip('inspector', 'Close inspector'));
    const tabs = h('div', 'sbstory-inspector-tabs', '', { role: 'tablist', 'aria-label': 'Inspector sections' });
    tabs.addEventListener('keydown', onTabKey);
    for (const tab of INSPECTOR_TABS) {
        tabs.append(buildTab(tab));
    }
    inspector.append(head, tabs);
    for (const tab of INSPECTOR_TABS) {
        const panel = h('section', 'sbstory-inspector-panel', '', {
            id: STUDIO_MOUNTS[tab.id], role: 'tabpanel', 'aria-labelledby': `sbstory-tab-${tab.id}`, hidden: tab.id !== view.tab,
        });
        panel.dataset.sbstoryPanel = tab.id;
        inspector.append(panel);
    }
    return inspector;
}

/**
 * Tabs carry the chip look without the host's button class: the host's
 * accessibility pass re-labels every such button as a plain button, which
 * would silence the selected state.
 */
function buildTab(tab) {
    const node = h('button', 'sbstory-chip sbstory-tab', tab.label, {
        type: 'button', id: `sbstory-tab-${tab.id}`, role: 'tab', 'aria-controls': STUDIO_MOUNTS[tab.id],
        'aria-selected': tab.id === view.tab ? 'true' : 'false', tabindex: tab.id === view.tab ? null : '-1',
    });
    node.dataset.sbstoryTab = tab.id;
    node.addEventListener('click', () => openInspectorTab(tab.id));
    return node;
}

/** Arrow, Home and End keys move between the inspector tabs and open the one they land on. */
function onTabKey(event) {
    const current = Math.max(0, INSPECTOR_TABS.findIndex((tab) => tab.id === view.tab));
    let next = null;
    if (event.key === 'ArrowRight') next = (current + 1) % INSPECTOR_TABS.length;
    else if (event.key === 'ArrowLeft') next = (current - 1 + INSPECTOR_TABS.length) % INSPECTOR_TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = INSPECTOR_TABS.length - 1;
    if (next === null) return;
    // The tab list owns these keys here; the host's document swipe handler must not see them.
    event.preventDefault();
    event.stopPropagation();
    const tab = INSPECTOR_TABS[next];
    openInspectorTab(tab.id);
    document.getElementById(`sbstory-tab-${tab.id}`)?.focus();
}

function closeChip(side, label) {
    const node = h('button', 'menu_button sbstory-chip sbstory-pane-close', '', { type: 'button', 'aria-label': label, title: label, 'data-sbstory-close': side });
    node.append(h('i', 'fa-solid fa-xmark', '', { 'aria-hidden': 'true' }));
    node.addEventListener('click', () => closePane(side));
    return node;
}

function buildHeader() {
    const header = h('header', 'sbstory-header', '', { id: STUDIO_MOUNTS.header, 'aria-label': 'Meownuscript' });
    const start = h('div', 'sbstory-header-group');
    const end = h('div', 'sbstory-header-group');
    const center = h('div', 'sbstory-header-center');
    const binderToggle = button('sbstory-binder-toggle', 'fa-list-ul', 'Outline', { 'aria-controls': STUDIO_MOUNTS.binder, 'aria-expanded': 'false' });
    binderToggle.addEventListener('click', () => togglePane('binder'));
    const inspectorToggle = button('sbstory-inspector-toggle', 'fa-sliders', 'Inspector', { 'aria-controls': STUDIO_MOUNTS.inspector, 'aria-expanded': 'false' });
    inspectorToggle.addEventListener('click', () => togglePane('inspector'));
    const paperToggle = button('sbstory-paper-toggle', 'fa-font', 'Paper & Type', { 'aria-controls': STUDIO_MOUNTS.popover, 'aria-expanded': 'false' });
    paperToggle.addEventListener('click', () => {
        if (!view.popover && !storyOwnsKey()) paperToggle.focus({ preventScroll: true });
        setPopover(!view.popover);
    });
    const moreButton = button('sbstory-more-button', 'fa-ellipsis', MORE_MENU_LABEL, { 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'sbstory-studio-menu' });
    moreButton.addEventListener('click', () => toggleStudioMenu());
    // The rarer tools (Prompt Blocks, Story Wizard, Export, Zen, Settings) share the More menu on every screen.
    start.append(binderToggle);
    end.append(paperToggle, inspectorToggle, moreButton);
    center.append(
        h('div', 'sbstory-preset-slot', '', { id: STUDIO_MOUNTS.presetSlot }),
        h('span', 'sbstory-title', 'Meownuscript', { 'data-i18n-ignore': '' }),
        h('span', 'sbstory-words-slot', '', { id: STUDIO_MOUNTS.words }),
    );
    header.append(start, center, end);
    header.append(buildPopover());
    return header;
}

function buildBinder() {
    const binder = h('aside', 'sbstory-pane sbstory-binder', '', { id: STUDIO_MOUNTS.binder, 'aria-label': 'Outline and Binder' });
    const head = h('div', 'sbstory-pane-head');
    head.append(h('h2', 'sbstory-pane-title', 'Outline & Binder'), closeChip('binder', 'Close outline'));
    const actions = h('div', 'sbstory-pane-actions');
    const addChapter = chip('+ Chapter', { 'data-sbstory-add': 'chapter', title: 'Add a chapter heading above the last passage' });
    const addScene = chip('+ Scene', { 'data-sbstory-add': 'scene', title: 'Add a scene break above the last passage' });
    actions.append(addChapter, addScene);
    const outline = h('div', 'sbstory-outline', '', { id: 'sbstory-outline' });
    const beatsHead = h('div', 'sbstory-pane-head sbstory-pane-subhead');
    beatsHead.append(h('h2', 'sbstory-pane-title', 'Scene beats'));
    const beats = h('div', 'sbstory-beats-list', '', { id: 'sbstory-beats-list' });
    binder.append(head, actions, outline, beatsHead, beats);
    return binder;
}

const RESIZE_LABELS = Object.freeze({ binder: 'Resize the Outline pane', inspector: 'Resize the Inspector pane' });
const RESIZE_STEP = 16;
/* The manuscript column keeps at least this much room while a pane is dragged wider. */
const MANUSCRIPT_MIN = 360;

function paneWidth(side) {
    const pane = nodes?.[side];
    const measured = pane && !pane.hidden ? pane.getBoundingClientRect().width : 0;
    return clampWidth(side, measured) ?? WIDTH_BOUNDS[side].min;
}

/** The widest a pane may grow now: its own bound, less what the other pane and the manuscript need. */
function widthLimit(side) {
    const other = side === 'binder' ? 'inspector' : 'binder';
    const otherWidth = isOpen(other) && !isZen() ? paneWidth(other) : 0;
    const room = Math.floor(window.innerWidth - otherWidth - MANUSCRIPT_MIN);
    return Math.max(WIDTH_BOUNDS[side].min, Math.min(WIDTH_BOUNDS[side].max, room));
}

function applyPaneWidth(side, width) {
    const value = clampWidth(side, width);
    const name = `--sbst-${side}-width`;
    if (value === null) document.body.style.removeProperty(name);
    else document.body.style.setProperty(name, `${value}px`);
    const handle = nodes?.[`${side}Handle`];
    if (handle) handle.setAttribute('aria-valuenow', String(value ?? paneWidth(side)));
    return value;
}

/** Sets a pane width within its bounds; `save` keeps it for this device. Null goes back to the default width. */
export function setPaneWidth(side, width, { save = true } = {}) {
    if (side !== 'binder' && side !== 'inspector') return null;
    const value = width === null ? null : Math.min(widthLimit(side), clampWidth(side, width) ?? WIDTH_BOUNDS[side].min);
    applyPaneWidth(side, value);
    if (save) writeLayout({ [`${side}Width`]: value });
    return value;
}

function buildResizeHandle(side) {
    const bounds = WIDTH_BOUNDS[side];
    const handle = h('div', `sbstory-resize-handle sbstory-resize-${side}`, '', {
        role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': RESIZE_LABELS[side],
        'aria-controls': STUDIO_MOUNTS[side], 'aria-valuemin': bounds.min, 'aria-valuemax': bounds.max,
        title: `${RESIZE_LABELS[side]}. Double-click to reset`,
    });
    handle.dataset.sbstoryResize = side;
    /* Dragging right widens the Outline and narrows the Inspector, which sits on the other side. */
    const direction = side === 'binder' ? 1 : -1;
    let drag = null;
    handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        drag = { x: event.clientX, width: paneWidth(side), pointer: event.pointerId };
        handle.setPointerCapture?.(event.pointerId);
        document.body.classList.add('sbstory-resizing');
    });
    handle.addEventListener('pointermove', (event) => {
        if (!drag || event.pointerId !== drag.pointer) return;
        setPaneWidth(side, drag.width + (event.clientX - drag.x) * direction, { save: false });
    });
    const finish = (event) => {
        if (!drag || event.pointerId !== drag.pointer) return;
        drag = null;
        handle.releasePointerCapture?.(event.pointerId);
        document.body.classList.remove('sbstory-resizing');
        setPaneWidth(side, paneWidth(side));
    };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('dblclick', () => setPaneWidth(side, null));
    handle.addEventListener('keydown', (event) => {
        const current = paneWidth(side);
        let next = null;
        if (event.key === 'ArrowRight') next = current + RESIZE_STEP * direction;
        else if (event.key === 'ArrowLeft') next = current - RESIZE_STEP * direction;
        else if (event.key === 'Home') next = bounds.min;
        else if (event.key === 'End') next = bounds.max;
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        setPaneWidth(side, next);
    });
    return handle;
}

/** Reads this device's pane layout once per page; later changes write straight back to it. */
function loadLayout() {
    if (layoutLoaded) return;
    layoutLoaded = true;
    const layout = readLayout();
    /* Always load desktop choices, so a page opened narrow and later widened still respects them. */
    view.binder = layout.binder;
    view.inspector = layout.inspector;
    if (layout.tab && INSPECTOR_TABS.some((tab) => tab.id === layout.tab)) view.tab = layout.tab;
    view.zen = layout.zen;
}

/** Creates the shell once and places it inside #sheld, which keeps its host siblings. */
export function mountStudio() {
    if (nodes) {
        return nodes;
    }
    ensurePaperSheet();
    controller = new AbortController();
    const sheld = document.getElementById('sheld');
    if (!sheld) {
        return null;
    }
    loadLayout();
    const header = buildHeader();
    const binder = buildBinder();
    const inspector = buildInspector();
    const binderHandle = buildResizeHandle('binder');
    const inspectorHandle = buildResizeHandle('inspector');
    const scrim = h('button', 'sbstory-scrim', '', { type: 'button', id: 'sbstory-scrim', 'aria-label': 'Close the open panel', tabindex: '-1', hidden: true });
    scrim.addEventListener('click', () => {
        view.sheet = null;
        syncPanes();
    });
    const chat = document.getElementById('chat');
    sheld.prepend(header);
    sheld.insertBefore(binder, chat ?? null);
    sheld.insertBefore(binderHandle, chat ?? null);
    sheld.append(inspectorHandle, inspector, scrim);
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && view.popover && storyOwnsKey(event)) {
            event.preventDefault();
            setPopover(false);
            popoverAnchor()?.focus();
        }
    }, { signal: controller.signal });
    document.addEventListener('pointerdown', (event) => {
        if (!view.popover || !(event.target instanceof Node)) return;
        const popover = document.getElementById(STUDIO_MOUNTS.popover);
        if (popover?.contains(event.target) || document.getElementById('sbstory-paper-toggle')?.contains(event.target)) return;
        setPopover(false);
    }, { signal: controller.signal });
    window.addEventListener('resize', placePopover, { signal: controller.signal });
    // Auto paper follows the shell's tone marker, then the system setting.
    toneObserver = new MutationObserver(() => refreshPaper());
    toneObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sb-surface-tone'] });
    toneMedia ??= window.matchMedia('(prefers-color-scheme: dark)');
    toneMedia.addEventListener?.('change', refreshPaper, { signal: controller.signal });
    // The panes change from columns to slide-overs at the studio width; narrowing never opens a sheet on its own.
    window.matchMedia(media.desktop).addEventListener?.('change', () => {
        if (document.body.classList.contains(BODY_CLASS) && !isHomeVisible()) view.sheet = null;
        syncPanes();
    }, { signal: controller.signal });
    nodes = { sheld, header, binder, inspector, scrim, binderHandle, inspectorHandle };
    window.addEventListener('resize', () => closeStudioMenu(), { signal: controller.signal });
    const layout = readLayout();
    applyPaneWidth('binder', layout.binderWidth);
    applyPaneWidth('inspector', layout.inspectorWidth);
    headerSize ??= new ResizeObserver(measureHeader);
    headerSize.observe(header);
    measureHeader();
    syncPanes();
    syncZen();
    refreshPaper();
    renderPanels();
    renderHeaderSlots();
    return nodes;
}

export function unmountStudio() {
    controller?.abort();
    controller = null;
    toneObserver?.disconnect();
    toneObserver = null;
    headerSize?.disconnect();
    if (nodes) {
        for (const node of Object.values(nodes)) {
            if (node !== nodes.sheld) node.remove();
        }
        nodes.sheld.style.removeProperty('--sbst-header-height');
    }
    closeStudioMenu();
    nodes.menu?.remove();
    nodes.menu = null;
    nodes = null;
    view.popover = false;
    view.notice = null;
    const body = document.body;
    for (const name of ['--sbst-binder-width', '--sbst-inspector-width', '--sbst-font-size']) body.style.removeProperty(name);
    body.classList.remove(STUDIO_CLASS, CHAT_TOOLS_CLASS, 'sbstory-indent', 'sbstory-zen', 'sbstory-resizing');
    for (const name of Object.keys(body.dataset)) {
        if (name.startsWith('sbstory')) delete body.dataset[name];
    }
}

/** Called by ui.applyState(): shows or hides the whole studio with Story Mode. */
export function applyStudio(enabled) {
    const body = document.body;
    if (!enabled) {
        closeStudioMenu();
        setPopover(false);
        body.classList.remove(STUDIO_CLASS, CHAT_TOOLS_CLASS, 'sbstory-indent', 'sbstory-zen', 'sbstory-paper-dark');
        for (const name of Object.keys(body.dataset)) {
            if (name.startsWith('sbstory')) delete body.dataset[name];
        }
        // The nodes stay mounted for a quick return; nothing of the studio shows outside Story Mode.
        if (nodes) {
            for (const node of [nodes.header, nodes.binder, nodes.inspector, nodes.binderHandle, nodes.inspectorHandle, nodes.scrim]) {
                node.hidden = true;
            }
        }
        return;
    }
    mountStudio();
    document.getElementById(STUDIO_MOUNTS.header)?.removeAttribute('hidden');
    body.classList.add(STUDIO_CLASS);
    syncChatTools();
    applyTypography();
    refreshPaper();
    syncPanes();
    syncZen();
    renderPopover();
}

// ---------------------------------------------------------------- panes, zen, tabs

function isOpen(side) {
    return isDesktopLayout() ? view[side] !== 'closed' : view.sheet === side;
}

function setOpen(side, open) {
    if (isDesktopLayout()) {
        const value = open ? 'open' : 'closed';
        view[side] = value;
        writeLayout({ [side]: value });
        return;
    }
    if (open) view.sheet = side;
    else if (view.sheet === side) view.sheet = null;
}

/** Keeps the slide-overs below the studio header, whatever height it wraps to. */
function measureHeader() {
    if (!nodes) return;
    const height = Math.ceil(nodes.header.getBoundingClientRect().height);
    if (height > 0) nodes.sheld.style.setProperty('--sbst-header-height', `${height}px`);
}

/** A closed pane leaves the page entirely, tab stops included; focus inside it moves to its header toggle. */
function showPane(pane, shown, toggleId) {
    if (!shown && !pane.hidden && pane.contains(document.activeElement)) {
        document.getElementById(toggleId)?.focus({ preventScroll: true });
    }
    pane.hidden = !shown;
}

export function togglePane(side) {
    if (side !== 'binder' && side !== 'inspector') return;
    const zen = document.body.classList.contains('sbstory-zen');
    if (zen) {
        // Leaving Zen opens the pane that was asked for.
        void setZen(false);
        setOpen(side, true);
    } else {
        setOpen(side, !isOpen(side));
    }
    syncPanes();
}

export function openPane(side) {
    if (side !== 'binder' && side !== 'inspector') return;
    setOpen(side, true);
    syncPanes();
}

/** Closes one pane, as its own close chip does; below the three-pane width the scrim leaves with it. */
export function closePane(side) {
    if (side !== 'binder' && side !== 'inspector') return;
    setOpen(side, false);
    syncPanes();
}

export function closePanes() {
    if (isDesktopLayout()) {
        setOpen('binder', false);
        setOpen('inspector', false);
    } else {
        view.sheet = null;
    }
    syncPanes();
}

function syncPanes() {
    const body = document.body;
    if (!nodes || !body.classList.contains(BODY_CLASS)) return;
    measureHeader();
    const zen = body.classList.contains('sbstory-zen');
    const binderOpen = isOpen('binder') && !zen;
    const inspectorOpen = isOpen('inspector') && !zen;
    body.dataset.sbstoryBinder = binderOpen ? 'open' : 'closed';
    body.dataset.sbstoryInspector = inspectorOpen ? 'open' : 'closed';
    // In the three-pane layout a closed pane gives its column back to the manuscript.
    showPane(nodes.binder, binderOpen, 'sbstory-binder-toggle');
    showPane(nodes.inspector, inspectorOpen, 'sbstory-inspector-toggle');
    document.getElementById('sbstory-binder-toggle')?.setAttribute('aria-expanded', String(binderOpen));
    document.getElementById('sbstory-inspector-toggle')?.setAttribute('aria-expanded', String(inspectorOpen));
    nodes.menu?.querySelector('[data-sbstory-menu-zen]')?.setAttribute('aria-checked', String(zen));
    // Below the three-pane width the panes are slide-overs; the scrim closes them.
    const overlay = !isDesktopLayout() && (binderOpen || inspectorOpen);
    nodes.scrim.hidden = !overlay;
    nodes.binderHandle.hidden = !binderOpen;
    nodes.inspectorHandle.hidden = !inspectorOpen;
}

/** Zen is kept per device; a device that never chose follows the older account-wide setting. */
export function isZen() {
    if (typeof view.zen === 'boolean') return view.zen;
    return api.getSettings().zen === true;
}

export async function setZen(enabled) {
    view.zen = Boolean(enabled);
    document.body.classList.toggle('sbstory-zen', view.zen);
    syncPanes();
    writeLayout({ zen: view.zen });
}

function syncZen() {
    document.body.classList.toggle('sbstory-zen', isZen());
    syncPanes();
}

function showsChatTools() {
    // The chat tools act on a character's chat, which a blank story does not have.
    return !api.isBlankStory() && (view.chatTools ?? readLayout().chatTools ?? false);
}

/** Only this class changes: the host's own choices about its rows are never written. */
function syncChatTools() {
    document.body.classList.toggle(CHAT_TOOLS_CLASS, showsChatTools());
    const focused = document.activeElement;
    if (focused?.closest?.('#form_sheld') && !focused.getClientRects().length) {
        document.getElementById('sbstory-more-button')?.focus({ preventScroll: true });
    }
}

function setChatTools(shown) {
    view.chatTools = Boolean(shown);
    syncChatTools();
    writeLayout({ chatTools: view.chatTools });
}

export function openInspectorTab(id) {
    if (!INSPECTOR_TABS.some((tab) => tab.id === id)) return;
    view.tab = id;
    writeLayout({ tab: id });
    if (isZen()) void setZen(false);
    openPane('inspector');
    for (const tab of INSPECTOR_TABS) {
        const selected = tab.id === id;
        const tabButton = document.getElementById(`sbstory-tab-${tab.id}`);
        if (tabButton) {
            tabButton.setAttribute('aria-selected', String(selected));
            if (selected) tabButton.removeAttribute('tabindex');
            else tabButton.setAttribute('tabindex', '-1');
        }
        const panel = document.getElementById(STUDIO_MOUNTS[tab.id]);
        if (panel) panel.hidden = !selected;
    }
    for (const listener of tabListeners) listener(id);
}

const tabListeners = new Set();

/** Runs `listener(id)` whenever a tab is opened. Returns a function that stops it. */
export function onInspectorTab(listener) {
    tabListeners.add(listener);
    return () => tabListeners.delete(listener);
}

export function currentTab() {
    return view.tab;
}

// ---------------------------------------------------------------- More menu

let stopMenuDismiss = null;

/** Closes the More menu. `restoreFocus` puts keyboard focus back on its button. */
function closeStudioMenu({ restoreFocus = false } = {}) {
    stopMenuDismiss?.();
    stopMenuDismiss = null;
    const menu = nodes?.menu;
    if (menu && isFloatOpen(menu)) hideFloat(menu);
    if (restoreFocus) document.getElementById('sbstory-more-button')?.focus({ preventScroll: true });
    document.getElementById('sbstory-more-button')?.setAttribute('aria-expanded', 'false');
}

function studioMenuItem(label, { icon, checked = null, disabled = false, onClick, dataset } = {}) {
    const node = menuButton(label, {
        className: 'sbstory-studio-menu-item',
        disabled,
        onClick,
        attrs: { role: checked === null ? 'menuitem' : 'menuitemcheckbox', ...(checked === null ? {} : { 'aria-checked': String(checked) }), dataset: dataset ?? {} },
    });
    if (icon) node.prepend(h('i', `fa-solid ${icon}`, '', { 'aria-hidden': 'true' }));
    return node;
}

/** Opens Story Mode's settings page, the same settings the Extensions drawer shows. */
function openSettings() {
    if (globalThis.NeconyanShell?.openIncludedTool?.('third-party/Neconyan-Story-Mode') === true) return;
    api.toast('info', 'Meownuscript settings are in Extensions, under Meownuscript.');
}

/** Builds the menu's entries from the actions claimed so far, so unclaimed tools are left out. */
function studioMenuItems() {
    const run = (name, fallback) => () => {
        closeStudioMenu();
        if (!runAction(name)) fallback?.();
    };
    const zen = isZen();
    const chatTools = showsChatTools();
    const chatToolsItem = studioMenuItem('Show chat tools', {
        icon: 'fa-comments', checked: chatTools, dataset: { sbstoryMenuChatTools: '' },
        onClick: () => {
            closeStudioMenu({ restoreFocus: true });
            setChatTools(!chatTools);
        },
    });
    const zenItem = studioMenuItem('Zen Focus Mode', {
        icon: 'fa-moon', checked: zen, dataset: { sbstoryMenuZen: '' },
        onClick: () => {
            closeStudioMenu({ restoreFocus: true });
            void setZen(!zen);
        },
    });
    const phoneItems = window.matchMedia(media.phone).matches ? [
        studioMenuItem('Connection', { icon: 'fa-plug', onClick: run('onConnection') }),
        studioMenuItem('Paper & Type', {
            icon: 'fa-font',
            onClick: () => {
                closeStudioMenu({ restoreFocus: true });
                setPopover(true);
            },
        }),
    ] : [];
    return [
        ...phoneItems,
        api.isBlankStory() ? studioMenuItem('Your stories', { icon: 'fa-book-bookmark', onClick: run('onStories') }) : null,
        studioMenuItem('Prompt Blocks', { icon: 'fa-layer-group', onClick: run('onPromptBlocks') }),
        studioMenuItem('Story Wizard', { icon: 'fa-wand-magic-sparkles', onClick: run('onWizard') }),
        studioMenuItem('Export', { icon: 'fa-file-export', disabled: !(api.manuscript()?.words > 0), onClick: run('onExport') }),
        actions.onPrewriteSection
            ? studioMenuItem('Clarify & Brief', { icon: 'fa-clipboard-list', onClick: () => { closeStudioMenu(); void actions.onPrewriteSection('plan'); } })
            : null,
        actions.onPrewriteSection
            ? studioMenuItem('Directions', { icon: 'fa-signs-post', onClick: () => { closeStudioMenu(); void actions.onPrewriteSection('directions'); } })
            : null,
        api.isBlankStory() ? null : chatToolsItem,
        zenItem,
        studioMenuItem('Settings', { icon: 'fa-gear', onClick: () => { closeStudioMenu(); openSettings(); } }),
    ].filter(Boolean);
}

/** Opens or closes the header's More menu: a body-level float under its button. */
function toggleStudioMenu() {
    const anchor = document.getElementById('sbstory-more-button');
    if (!anchor || !nodes) return;
    const menu = nodes.menu ??= floatRoot('sbstory-studio-menu', { id: 'sbstory-studio-menu', role: 'menu', 'aria-label': MORE_MENU_LABEL });
    if (isFloatOpen(menu)) {
        closeStudioMenu({ restoreFocus: true });
        return;
    }
    setPopover(false);
    const entries = studioMenuItems();
    menu.replaceChildren(...entries);
    const items = entries.filter(item => !item.disabled);
    menu.onkeydown = (event) => {
        const at = items.indexOf(document.activeElement);
        let next = null;
        if (event.key === 'ArrowDown') next = (at + 1) % items.length;
        else if (event.key === 'ArrowUp') next = (at - 1 + items.length) % items.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = items.length - 1;
        else if (event.key === 'Tab') closeStudioMenu();
        if (next === null) return;
        event.preventDefault();
        items[next].focus();
    };
    showFloat(menu);
    placeFixed(menu, anchor.getBoundingClientRect(), { prefer: 'below', align: 'end' });
    anchor.setAttribute('aria-expanded', 'true');
    stopMenuDismiss = onDismiss(menu, (reason) => closeStudioMenu({ restoreFocus: reason !== 'outside' }), { anchors: [anchor] });
    items[0].focus({ preventScroll: true });
}

/** Claims the header actions: `onWizard`, `onExport` and `onPromptBlocks`. Returns a stop function. */
export function configureStudio(handlers = {}) {
    const previous = { ...actions };
    for (const key of Object.keys(actions)) {
        if (typeof handlers[key] === 'function') actions[key] = handlers[key];
    }
    return () => Object.assign(actions, previous);
}

/** Runs a header action. Returns false when nothing claimed it, so a caller can fall back. */
export function runAction(name) {
    const handler = actions[name];
    if (typeof handler === 'function') {
        Promise.resolve()
            .then(() => handler())
            .catch((error) => {
                console.error(`[Story Mode] ${name} failed`, error);
                api.toast('error', 'That did not open. Try again.');
            });
        return true;
    }
    if (name === 'onPromptBlocks') {
        openInspectorTab('prompts');
        return true;
    }
    return false;
}

/** A mount point by name: codex, workshop, librarian, prompts, presetSlot, binder or header. */
export function getMountPoint(name) {
    return document.getElementById(STUDIO_MOUNTS[name]) ?? null;
}

/**
 * Hands a mount point to a later phase. `render(container)` runs now when the
 * shell is mounted and again whenever the studio is re-created. Returns a stop
 * function that gives the panel back its empty state.
 */
export function registerInspectorPanel(name, { render } = {}) {
    if (typeof render !== 'function') return () => {};
    const entry = { name, render };
    panels.set(name, entry);
    const mount = getMountPoint(name);
    if (mount) fillPanel(mount, name);
    return () => {
        if (panels.get(name) !== entry) return;
        panels.delete(name);
        const panel = getMountPoint(name);
        if (panel) fillPanel(panel, name);
    };
}

function renderPanels() {
    for (const tab of INSPECTOR_TABS) {
        const mount = getMountPoint(tab.id);
        if (mount) fillPanel(mount, tab.id);
    }
}

function renderHeaderSlots() {
    for (const [name, entry] of headerSlots) {
        const mount = getMountPoint(name);
        if (!mount) continue;
        mount.replaceChildren();
        try {
            entry.render(mount);
        } catch (error) {
            console.error('[Story Mode] header slot failed', error);
        }
    }
}

/**
 * Hands a header mount point (`presetSlot`) to a later phase. `render(container)` runs now when the
 * studio is mounted and again whenever the studio is re-created. Returns a stop function.
 */
export function registerHeaderSlot(name, { render } = {}) {
    if (typeof render !== 'function') return () => {};
    const entry = { name, render };
    headerSlots.set(name, entry);
    renderHeaderSlots();
    return () => {
        if (headerSlots.get(name) !== entry) return;
        headerSlots.delete(name);
        const mount = getMountPoint(name);
        if (mount) mount.replaceChildren();
    };
}

// ---------------------------------------------------------------- paper and typography

export function applyTypography() {
    const settings = api.getSettings();
    const body = document.body;
    body.dataset.sbstoryFont = settings.font;
    body.dataset.sbstoryWidth = settings.width;
    body.dataset.sbstoryLeading = settings.lineHeight;
    body.dataset.sbstoryGrain = settings.grain ? 'on' : 'off';
    body.classList.toggle('sbstory-indent', settings.paragraph === 'indent');
    const size = Number(settings.fontSize) || 0;
    if (size > 0) {
        body.dataset.sbstoryFontSize = 'custom';
        body.style.setProperty('--sbst-font-size', `${size}px`);
    } else {
        delete body.dataset.sbstoryFontSize;
        body.style.removeProperty('--sbst-font-size');
    }
}

/** Font Size: a slider with − and + steppers and an 'App size' reset, saved with the Story Mode settings. */
function fontSizeControl(settings, change) {
    const wrap = h('div', 'sbstory-pop-field sbstory-pop-font-size');
    const id = 'sbstory-pop-font-size';
    const current = Number(settings.fontSize) || 0;
    const shown = current || 16;
    const label = h('label', '', 'Font Size', { for: id });
    const row = h('div', 'sbstory-font-size-row');
    const output = h('output', 'sbstory-font-size-value', current ? `${current}px` : 'App size', { for: id, 'aria-live': 'polite' });
    const step = (delta) => change({ fontSize: Math.min(FONT_SIZE_BOUNDS.max, Math.max(FONT_SIZE_BOUNDS.min, shown + delta)) });
    const smaller = chip('A−', { 'data-sbstory-focus': 'font-size-down', 'aria-label': 'Smaller text', title: 'Smaller text', disabled: current === FONT_SIZE_BOUNDS.min });
    smaller.classList.add('sbstory-font-size-step');
    smaller.addEventListener('click', () => step(-FONT_SIZE_BOUNDS.step));
    const slider = h('input', 'sbstory-font-size-slider', '', {
        id, type: 'range', min: FONT_SIZE_BOUNDS.min, max: FONT_SIZE_BOUNDS.max, step: FONT_SIZE_BOUNDS.step,
        value: shown, 'data-sbstory-focus': id, 'aria-valuetext': current ? `${current} pixels` : 'App size',
    });
    slider.addEventListener('change', () => change({ fontSize: Number(slider.value) }));
    slider.addEventListener('input', () => {
        document.body.style.setProperty('--sbst-font-size', `${slider.value}px`);
        document.body.dataset.sbstoryFontSize = 'custom';
        output.textContent = `${slider.value}px`;
    });
    const larger = chip('A+', { 'data-sbstory-focus': 'font-size-up', 'aria-label': 'Larger text', title: 'Larger text', disabled: current === FONT_SIZE_BOUNDS.max });
    larger.classList.add('sbstory-font-size-step');
    larger.addEventListener('click', () => step(FONT_SIZE_BOUNDS.step));
    const reset = chip('App size', { 'data-sbstory-focus': 'font-size-reset', 'aria-pressed': String(!current), title: 'Use the app\'s own message text size' });
    reset.classList.add('sbstory-font-size-reset');
    reset.addEventListener('click', () => change({ fontSize: 0 }));
    row.append(smaller, slider, larger, output);
    wrap.append(label, row, reset);
    return wrap;
}

/** Resolves the stock for this chat and paints it: body[data-sbstory-paper] plus body.sbstory-paper-tone. */
export function refreshPaper() {
    if (!document.body.classList.contains(BODY_CLASS)) return;
    const settings = api.getSettings();
    const override = typeof api.getStoryMeta === 'function' ? api.getStoryMeta().paper : null;
    const paper = resolvePaper({ settings, override, tone: currentTone() });
    const body = document.body;
    if (body.dataset.sbstoryPaper !== paper.id) body.dataset.sbstoryPaper = paper.id;
    body.dataset.sbstoryPaperMode = paper.mode;
    body.classList.toggle('sbstory-paper-dark', paper.tone === 'dark');
    renderPopover();
    for (const listener of paperListeners) {
        try {
            listener(paper);
        } catch (error) {
            console.warn('[Story Mode] paper listener failed', error);
        }
    }
}

/** Notified with the resolved paper after every change. Returns an unsubscribe function. */
export function addPaperListener(listener) {
    paperListeners.add(listener);
    return () => paperListeners.delete(listener);
}

export function resolvedPaper() {
    const override = typeof api.getStoryMeta === 'function' ? api.getStoryMeta().paper : null;
    return resolvePaper({ settings: api.getSettings(), override, tone: currentTone() });
}

/** Phones keep Paper & Type in the More menu, so its popover hangs from that button there. */
function popoverAnchor() {
    const toggle = document.getElementById('sbstory-paper-toggle');
    return toggle?.getClientRects().length ? toggle : document.getElementById('sbstory-more-button');
}

function setPopover(open) {
    view.popover = Boolean(open);
    const toggle = document.getElementById('sbstory-paper-toggle');
    const popover = document.getElementById(STUDIO_MOUNTS.popover);
    if (popover) popover.hidden = !view.popover;
    toggle?.setAttribute('aria-expanded', String(view.popover));
    if (view.popover) {
        renderPopover();
        placePopover();
    } else {
        view.notice = null;
    }
}

/** Keeps the popover under the studio header and inside the viewport; it never reaches the host top bar. */
function placePopover() {
    const popover = document.getElementById(STUDIO_MOUNTS.popover);
    const toggle = popoverAnchor();
    const header = document.getElementById(STUDIO_MOUNTS.header);
    if (!popover || !toggle || !header || popover.hidden) return;
    const width = popover.offsetWidth;
    const top = Math.max(0, Math.round(header.getBoundingClientRect().bottom) + 8);
    const anchor = toggle.getBoundingClientRect().right;
    const left = Math.round(Math.min(Math.max(8, anchor - width), window.innerWidth - width - 8));
    popover.style.top = `${top}px`;
    popover.style.left = `${left}px`;
    popover.style.right = 'auto';
    popover.style.maxHeight = `max(160px, calc(var(--sb-shell-viewport-height, 100dvh) - ${top + 8}px))`;
}

function selectControl(id, label, entries, value, onChange, hint = '') {
    const wrap = h('div', 'sbstory-pop-field');
    const select = h('select', 'text_pole', '', { id, 'data-sbstory-focus': id });
    for (const entry of entries) {
        select.append(h('option', '', entry.name, { value: entry.id, selected: entry.id === value ? '' : null }));
    }
    select.value = value;
    select.addEventListener('change', () => onChange(select.value));
    wrap.append(h('label', '', label, { for: id }), select);
    if (hint) wrap.append(h('small', 'sbstory-muted', hint));
    return wrap;
}

function stockButton(paper, pressed, follows) {
    const node = h('button', 'menu_button sbstory-swatch', paper.name, {
        type: 'button', 'data-sbstory-stock': paper.id, 'data-sbstory-focus': `stock-${paper.id}`,
        'aria-pressed': String(pressed),
        title: follows && !pressed
            ? `${paper.name} (${paper.tone}). Auto shows it while the app is ${paper.tone}`
            : `${paper.name} (${paper.tone})`,
    });
    if (follows && !pressed) node.classList.add('sbstory-swatch-follows');
    const swatch = h('span', 'sbstory-swatch-chip', '', { 'aria-hidden': 'true' });
    swatch.style.setProperty('--sbst-swatch', paper.sheet);
    node.prepend(swatch);
    node.addEventListener('mousedown', (event) => event.preventDefault());
    return node;
}

/**
 * Choosing a stock changes the narrowest thing that decides what is shown: a
 * lock held by this chat, then the account's single stock, then one half of the
 * Auto pair. A stock picked for the other tone is saved for that tone, and the
 * popover says so, because the page keeps showing the stock for the current one.
 */
async function pickStock(stockId) {
    view.notice = null;
    const stock = Object.hasOwn(PAPERS, stockId) ? PAPERS[stockId] : null;
    if (!stock) return;
    if (chatPaper()) {
        await setChatPaper(stockId);
        refreshPaper();
        return;
    }
    const patch = pickPaper(api.getSettings(), stockId);
    const pairs = 'lightPaper' in patch || 'darkPaper' in patch;
    if (pairs && stock.tone !== currentTone()) {
        view.notice = stock.tone === 'dark'
            ? 'Saved as your dark paper. Auto shows it while the app is dark.'
            : 'Saved as your light paper. Auto shows it while the app is light.';
    }
    typographyChanged(patch);
}

function buildPopover() {
    const popover = h('div', 'sbstory-popover', '', { id: STUDIO_MOUNTS.popover, role: 'dialog', 'aria-label': 'Typography and paper', hidden: true });
    popover.addEventListener('click', async (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const stock = target?.closest('[data-sbstory-stock]') ?? null;
        if (stock) {
            await pickStock(stock.dataset.sbstoryStock);
            return;
        }
        if (target?.closest('[data-sbstory-auto]')) {
            view.notice = null;
            await setChatPaper(null);
            typographyChanged({ paper: 'auto' });
            return;
        }
        if (target?.closest('[data-sbstory-lock]')) {
            view.notice = null;
            const lock = chatPaper();
            await setChatPaper(lock ? null : resolvedPaper().id);
            refreshPaper();
        }
    });
    return popover;
}

function chatPaper() {
    return typeof api.getStoryMeta === 'function' ? api.getStoryMeta().paper : null;
}

function renderPopover() {
    const popover = document.getElementById(STUDIO_MOUNTS.popover);
    if (!popover || !view.popover) return;
    const settings = api.getSettings();
    const paper = resolvedPaper();
    const lock = chatPaper();
    const focused = document.activeElement;
    const focusedId = focused instanceof HTMLElement && popover.contains(focused) && focused.dataset.sbstoryFocus ? focused.dataset.sbstoryFocus : null;
    popover.replaceChildren();
    const head = h('div', 'sbstory-popover-head');
    head.append(h('h2', 'sbstory-pane-title', 'Typography & Paper'));
    const modes = h('div', 'sbstory-pop-row');
    modes.append(
        chip('Auto', {
            'data-sbstory-auto': '', 'data-sbstory-focus': 'auto', 'aria-pressed': String(settings.paper === 'auto' && !lock),
            title: 'Follow the light or dark tone of the app',
        }),
        chip('This chat only', {
            'data-sbstory-lock': '', 'data-sbstory-focus': 'lock', 'aria-pressed': String(Boolean(lock)),
            title: lock
                ? 'This chat keeps its own paper. Press to go back to your usual paper here'
                : 'Keep the paper shown now for this chat only',
        }),
    );
    const gallery = h('div', 'sbstory-pop-section');
    gallery.append(h('span', 'sbstory-pop-label', 'Paper stock'));
    for (const tone of PAPER_TONES) {
        const group = h('div', 'sbstory-stock-group', '', { role: 'group', 'aria-label': tone === 'dark' ? 'Dark papers' : 'Light papers' });
        for (const stock of Object.values(PAPERS).filter((item) => item.tone === tone)) {
            const follows = tone === 'dark' ? settings.darkPaper : settings.lightPaper;
            const pressed = stock.id === paper.id;
            const shown = pressed || (settings.paper === 'auto' && !lock && stock.id === follows);
            group.append(stockButton(stock, pressed, shown));
        }
        gallery.append(group);
    }
    // A field change clears the note a stock pick left behind.
    const change = (patch) => {
        view.notice = null;
        typographyChanged(patch);
    };
    const fields = h('div', 'sbstory-pop-fields');
    fields.append(
        selectControl('sbstory-pop-font', 'Font', Object.values(FONT_STACKS), settings.font, (font) => change({ font })),
        selectControl('sbstory-pop-width', 'Page width', Object.values(PAGE_WIDTHS), settings.width, (width) => change({ width })),
        selectControl('sbstory-pop-leading', 'Line height', Object.values(LINE_HEIGHTS), settings.lineHeight, (lineHeight) => change({ lineHeight })),
        selectControl('sbstory-pop-paragraph', 'Paragraphs', Object.values(PARAGRAPH_STYLES), settings.paragraph, (paragraph) => change({ paragraph })),
        fontSizeControl(settings, change),
    );
    const toggles = h('div', 'sbstory-pop-row');
    const grain = toggleChip('sbstory-pop-grain', 'Paper grain', settings.grain, 'A faint fibre texture behind the page');
    grain.addEventListener('click', () => change({ grain: !api.getSettings().grain }));
    const shade = toggleChip('sbstory-pop-shade', 'Shade the model\'s text', settings.shading, 'Tint passages written by the model');
    shade.addEventListener('click', () => change({ shading: !api.getSettings().shading }));
    toggles.append(grain, shade);
    popover.append(head, modes, gallery, fields, toggles);
    if (view.notice) popover.append(h('p', 'sbstory-pop-notice', view.notice, { role: 'status' }));
    if (focusedId) popover.querySelector(`[data-sbstory-focus="${focusedId}"]`)?.focus({ preventScroll: true });
}

function toggleChip(id, label, pressed, title, onClick) {
    const node = chip(label, { id, 'data-sbstory-focus': id, 'aria-pressed': String(Boolean(pressed)), title });
    node.addEventListener('click', onClick);
    return node;
}

/** Locks the shown stock to this chat, or clears the lock with null. Resolves to whether it saved. */
export async function setChatPaper(id) {
    if (typeof api.updateStoryMeta !== 'function') return false;
    try {
        return await api.updateStoryMeta({ paper: id });
    } catch (error) {
        console.error('[Story Mode] chat paper was not saved', error);
        api.toast('error', 'The paper for this chat could not be saved. Try again.');
        return false;
    }
}

/** Applies a settings change to the page at once, without waiting for the saved settings to come back. */
export function typographyChanged(patch) {
    const next = api.updateSettings(patch);
    applyTypography();
    refreshPaper();
    if (document.body.classList.contains(BODY_CLASS)) {
        document.body.classList.toggle('sbstory-serif', next.serif === true);
        document.body.classList.toggle('sbstory-shade', next.shading === true);
    }
    return next;
}

/** Light refresh on every stamp: keeps the header title and pane state in step with the chat. */
export function refreshStudio(context) {
    if (!nodes) return;
    const title = nodes.header.querySelector('.sbstory-title');
    if (title) {
        const who = context?.groupId
            ? context.groups?.find((group) => group?.id === context.groupId)?.name
            : context?.standaloneStory?.title ?? context?.name2;
        const text = savedStoryTitle(context) || (who ? `${who}` : 'Meownuscript');
        if (title.textContent !== text) title.textContent = text;
    }
}
