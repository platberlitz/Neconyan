/**
 * The Story Studio shell: the studio header, the Outline & Binder pane, the
 * Studio Inspector with its three mount points, the slide-over drawers and
 * phone sheets, Zen Focus Mode, and the paper and typography popover.
 *
 * With Story Mode on, `#sheld` itself becomes the studio: this module only adds
 * children to it (the header, the two panes and a scrim) and sets data
 * attributes on body, which style.css turns into the three layouts.
 *
 * Later phases plug into the inspector with registerInspectorPanel(); nothing
 * here needs to change for that.
 */
import * as api from './api.js';
import { BODY_CLASS } from './core.js';
import {
    FONT_STACKS, LINE_HEIGHTS, PAGE_WIDTHS, PAPERS, PARAGRAPH_STYLES, PAPER_TONES,
    paperCss, pickPaper, resolvePaper,
} from './papers.js';

export const STUDIO_CLASS = 'sbstory-studio';

/** Stable ids that later phases and tests can mount into or query. */
export const STUDIO_MOUNTS = Object.freeze({
    header: 'sbstory-studio-header',
    binder: 'sbstory-binder',
    inspector: 'sbstory-inspector',
    presetSlot: 'sbstory-preset-slot',
    codex: 'sbstory-inspector-codex',
    workshop: 'sbstory-inspector-workshop',
    memory: 'sbstory-inspector-memory',
    popover: 'sbstory-paper-popover',
});

export const INSPECTOR_TABS = Object.freeze([
    { id: 'codex', label: 'Codex' },
    { id: 'workshop', label: 'Workshop' },
    { id: 'memory', label: 'Memory' },
]);

/** What an inspector panel says until a later phase fills it through registerInspectorPanel(). */
const PANEL_PLACEHOLDERS = Object.freeze({
    codex: 'Nothing is in the Codex yet.',
    workshop: 'The Workshop has nothing to show yet.',
    memory: 'No memory notes yet.',
});

const media = {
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
// Panes start open in the three-pane layout and closed below it, where they are slide-overs.
const view = { binder: null, inspector: null, tab: 'codex', popover: false, notice: null };

function h(tag, className = '', text = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        node.setAttribute(key, value === true ? '' : String(value));
    }
    return node;
}

export function isDesktopLayout() {
    return window.matchMedia(media.desktop).matches;
}

function button(id, icon, label, attrs = {}) {
    const node = h('button', 'menu_button sbstory-chip', '', { type: 'button', id, 'aria-label': label, title: label, ...attrs });
    node.append(h('i', `fa-solid ${icon}`, '', { 'aria-hidden': 'true' }), h('span', 'sbstory-chip-label', label));
    node.addEventListener('mousedown', (event) => event.preventDefault());
    return node;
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
    const header = h('header', 'sbstory-header', '', { id: STUDIO_MOUNTS.header, 'aria-label': 'Story Studio' });
    const start = h('div', 'sbstory-header-group');
    const end = h('div', 'sbstory-header-group');
    const center = h('div', 'sbstory-header-center');
    const binderToggle = button('sbstory-binder-toggle', 'fa-list-ul', 'Outline', { 'aria-controls': STUDIO_MOUNTS.binder, 'aria-expanded': 'true' });
    binderToggle.addEventListener('click', () => togglePane('binder'));
    const inspectorToggle = button('sbstory-inspector-toggle', 'fa-sliders', 'Inspector', { 'aria-controls': STUDIO_MOUNTS.inspector, 'aria-expanded': 'true' });
    inspectorToggle.addEventListener('click', () => togglePane('inspector'));
    const zenToggle = button('sbstory-zen-toggle', 'fa-moon', 'Zen', { 'aria-pressed': 'false', title: 'Zen Focus Mode: hide both side panes' });
    zenToggle.addEventListener('click', () => setZen(!api.getSettings().zen));
    const paperToggle = button('sbstory-paper-toggle', 'fa-font', 'Paper & Type', { 'aria-controls': STUDIO_MOUNTS.popover, 'aria-expanded': 'false' });
    paperToggle.addEventListener('click', () => setPopover(!view.popover));
    start.append(binderToggle, inspectorToggle);
    end.append(zenToggle, paperToggle);
    center.append(h('div', 'sbstory-preset-slot', '', { id: STUDIO_MOUNTS.presetSlot }), h('span', 'sbstory-title', 'Story Studio'));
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
    const header = buildHeader();
    const binder = buildBinder();
    const inspector = buildInspector();
    const scrim = h('button', 'sbstory-scrim', '', { type: 'button', id: 'sbstory-scrim', 'aria-label': 'Close the open panel', tabindex: '-1', hidden: true });
    scrim.addEventListener('click', () => {
        view.binder = 'closed';
        view.inspector = 'closed';
        syncPanes();
    });
    const chat = document.getElementById('chat');
    sheld.prepend(header);
    sheld.insertBefore(binder, chat ?? null);
    sheld.append(inspector, scrim);
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && view.popover) {
            event.preventDefault();
            setPopover(false);
            document.getElementById('sbstory-paper-toggle')?.focus();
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
    // The panes change from columns to slide-overs at the studio width.
    window.matchMedia(media.desktop).addEventListener?.('change', syncPanes, { signal: controller.signal });
    nodes = { sheld, header, binder, inspector, scrim };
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
    nodes = null;
    view.popover = false;
    view.notice = null;
    const body = document.body;
    body.classList.remove(STUDIO_CLASS, 'sbstory-indent', 'sbstory-zen');
    for (const name of Object.keys(body.dataset)) {
        if (name.startsWith('sbstory')) delete body.dataset[name];
    }
}

/** Called by ui.applyState(): shows or hides the whole studio with Story Mode. */
export function applyStudio(enabled) {
    const body = document.body;
    if (!enabled) {
        setPopover(false);
        body.classList.remove(STUDIO_CLASS, 'sbstory-indent', 'sbstory-zen', 'sbstory-paper-dark');
        for (const name of Object.keys(body.dataset)) {
            if (name.startsWith('sbstory')) delete body.dataset[name];
        }
        // The nodes stay mounted for a quick return; nothing of the studio shows outside Story Mode.
        document.getElementById(STUDIO_MOUNTS.header)?.setAttribute('hidden', '');
        return;
    }
    mountStudio();
    document.getElementById(STUDIO_MOUNTS.header)?.removeAttribute('hidden');
    body.classList.add(STUDIO_CLASS);
    applyTypography();
    refreshPaper();
    syncPanes();
    syncZen();
    renderPopover();
}

// ---------------------------------------------------------------- panes, zen, tabs

function isOpen(side) {
    if (view[side] === 'open' || view[side] === 'closed') return view[side] === 'open';
    return isDesktopLayout();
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
        view[side] = 'open';
    } else {
        view[side] = isOpen(side) ? 'closed' : 'open';
    }
    if (!isDesktopLayout() && view[side] === 'open') {
        // Slide-overs are exclusive: one covers the manuscript at a time.
        view[side === 'binder' ? 'inspector' : 'binder'] = 'closed';
    }
    syncPanes();
}

export function openPane(side) {
    if (side !== 'binder' && side !== 'inspector') return;
    view[side] = 'open';
    syncPanes();
}

/** Closes one pane, as its own close chip does; below the three-pane width the scrim leaves with it. */
export function closePane(side) {
    if (side !== 'binder' && side !== 'inspector') return;
    view[side] = 'closed';
    syncPanes();
}

export function closePanes() {
    view.binder = 'closed';
    view.inspector = 'closed';
    syncPanes();
}

function syncPanes() {
    if (!nodes) return;
    measureHeader();
    const body = document.body;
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
    document.getElementById('sbstory-zen-toggle')?.setAttribute('aria-pressed', String(zen));
    // Below the three-pane width the panes are slide-overs; the scrim closes them.
    const overlay = !isDesktopLayout() && (binderOpen || inspectorOpen);
    nodes.scrim.hidden = !overlay;
}

export async function setZen(enabled) {
    document.body.classList.toggle('sbstory-zen', Boolean(enabled));
    syncPanes();
    try {
        await api.updateSettings({ zen: Boolean(enabled) });
    } catch (error) {
        console.warn('[Story Mode] Zen preference was not saved', error);
    }
}

function syncZen() {
    document.body.classList.toggle('sbstory-zen', api.getSettings().zen === true);
}

export function openInspectorTab(id) {
    if (!INSPECTOR_TABS.some((tab) => tab.id === id)) return;
    view.tab = id;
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
}

export function currentTab() {
    return view.tab;
}

/** A mount point by name: codex, workshop, memory, presetSlot, binder or header. */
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
    const toggle = document.getElementById('sbstory-paper-toggle');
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
    return next;
}

/** Light refresh on every stamp: keeps the header title and pane state in step with the chat. */
export function refreshStudio(context) {
    if (!nodes) return;
    const title = nodes.header.querySelector('.sbstory-title');
    if (title) {
        const who = context?.groupId
            ? context.groups?.find((group) => group?.id === context.groupId)?.name
            : context?.name2;
        const text = who ? `${who}` : 'Story Studio';
        if (title.textContent !== text) title.textContent = text;
    }
}
