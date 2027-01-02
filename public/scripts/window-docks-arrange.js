import { t } from './i18n.js';
import { revealUi } from './ui-motion.js';
import { dockSideOf, getSidebarSide, isFloating, isLoose, placeWindow, saveWindow, WINDOW_DOCKS_EVENT } from './window-docks-ui.js';
import { dockStorage, dockWindows, SIDEBAR_ID } from './window-docks.js';

const NOTICE_TIME = 10_000;

/** Scratchpad and Notebooks load on first use, so the panel cannot rely on them being registered. */
const ROWS = [
    { id: SIDEBAR_ID, icon: 'fa-bars', title: () => t`Sidebar` },
    { id: 'neconyan-scratchpad', icon: 'fa-clipboard-list', title: () => t`Scratchpad` },
    { id: 'neconyan-notes', icon: 'fa-note-sticky', title: () => t`Notebooks` },
    { id: 'ica--tracker-panel', icon: 'fa-cat', title: () => t`Companions` },
    { id: 'floatingPrompt', icon: 'fa-pencil', title: () => t`Author's Note`, popout: true },
];

let panel = null;
let notice = null;

const savedEntry = id => dockStorage.read()?.[id];
const sidebarToggle = () => document.getElementById('neconyan-sidebar-toggle');
const sidebarCollapsed = () => document.documentElement.dataset.neconyanSidebar === 'closed';

function placeOf(id) {
    if (id === SIDEBAR_ID) return getSidebarSide();
    if (isLoose(id)) return 'float';
    if (dockWindows.has(id)) return isFloating(id) ? 'float' : dockSideOf(id);
    const dock = savedEntry(id)?.dock;
    return dock === 'float' && !dockStorage.canFloat() ? 'right' : dock ?? 'right';
}

const isCollapsed = id => (id === SIDEBAR_ID ? sidebarCollapsed() : Boolean(savedEntry(id)?.collapsed));

function place(id, patch) {
    if (id === SIDEBAR_ID) saveWindow(id, patch);
    else if (dockWindows.get(id)?.isOpen()) placeWindow(id, patch);
    // A closed window takes its place beside the chat the next time it opens.
    else saveWindow(id, { dock: placeOf(id), opening: true, ...patch });
}

function toggleCollapsed(id) {
    if (id === SIDEBAR_ID) {
        sidebarToggle()?.click();
        renderPanel();
    } else {
        place(id, { collapsed: isCollapsed(id) ? undefined : true });
    }
}

function make(tag, className, text) {
    const element = document.createElement(tag);
    if (tag === 'button') element.type = 'button';
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

function makeIcon(name) {
    const icon = make('i', `fa-solid ${name}`);
    icon.setAttribute('aria-hidden', 'true');
    return icon;
}

function renderPreview() {
    const preview = panel.querySelector('.neco-arrange-preview');
    const box = (label, placed) => make('span', placed ? 'is-placed' : '', label);
    const shown = ROWS.filter(({ id }) => id === SIDEBAR_ID || (dockWindows.get(id)?.isOpen() && dockWindows.get(id).isBeside()));
    const on = side => shown.filter(({ id }) => placeOf(id) === side).map(({ title }) => box(title(), true));
    preview.replaceChildren(...on('left'), box(t`Chat`, false), ...on('right').reverse());
}

function renderRow({ id, icon, title }) {
    const row = make('div', 'neco-arrange-row');
    const sides = make('div', 'neco-arrange-sides');
    sides.setAttribute('role', 'group');
    sides.setAttribute('aria-label', t`Place for ${title()}`);
    const choices = [['left', t`Left`], ['right', t`Right`]];
    if (id !== SIDEBAR_ID && dockStorage.canFloat()) choices.push(['float', t`Float`]);
    for (const [dock, label] of choices) {
        const choice = make('button', '', label);
        choice.dataset.key = `${id}:${dock}`;
        choice.setAttribute('aria-pressed', String(placeOf(id) === dock));
        choice.addEventListener('click', () => place(id, { dock }));
        sides.append(choice);
    }
    const collapsed = isCollapsed(id);
    const collapse = make('button', 'neco-arrange-icon');
    const label = collapsed ? t`Expand ${title()}` : t`Collapse ${title()}`;
    collapse.dataset.key = `${id}:collapse`;
    collapse.title = label;
    collapse.setAttribute('aria-label', label);
    collapse.append(makeIcon(collapsed ? 'fa-expand' : 'fa-compress'));
    collapse.addEventListener('click', () => toggleCollapsed(id));
    row.append(makeIcon(`fa-fw ${icon}`), make('span', 'neco-arrange-name', title()), sides, collapse);
    return row;
}

function renderPanel() {
    if (!panel) return;
    const focused = panel.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    renderPreview();
    panel.querySelector('.neco-arrange-rows').replaceChildren(...ROWS.map(renderRow));
    const source = document.getElementById('movingUIPresets');
    const select = panel.querySelector('select');
    select.replaceChildren(...[...source?.options ?? []].map(option => option.cloneNode(true)));
    select.value = source?.value ?? '';
    panel.querySelector('.neco-arrange-saved').hidden = !dockStorage.canFloat();
    if (focused) panel.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

export function openArrangeWindows() {
    if (panel) return;
    panel = make('dialog', 'neco-arrange');
    panel.setAttribute('aria-labelledby', 'neco-arrange-title');
    const head = make('div', 'neco-arrange-head');
    const title = make('strong', 'neco-arrange-title', t`Arrange windows`);
    title.id = 'neco-arrange-title';
    const close = make('button', 'neco-arrange-icon');
    close.title = t`Close`;
    close.setAttribute('aria-label', t`Close`);
    close.append(makeIcon('fa-xmark'));
    head.append(title, close);

    const preview = make('div', 'neco-arrange-preview');
    preview.setAttribute('aria-hidden', 'true');
    const saved = make('div', 'neco-arrange-saved');
    const label = make('label', '', t`Saved layout`);
    label.htmlFor = 'neco-arrange-layout';
    const select = make('select', 'text_pole');
    select.id = 'neco-arrange-layout';
    select.addEventListener('change', () => {
        const source = document.getElementById('movingUIPresets');
        source.value = select.value;
        source.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const save = make('button', 'neco-arrange-button', t`Save as...`);
    save.addEventListener('click', () => document.getElementById('movingui-preset-save-button')?.click());
    saved.append(label, select, save);

    const foot = make('div', 'neco-arrange-foot');
    const reset = make('button', 'neco-arrange-button');
    reset.append(makeIcon('fa-rotate-left'), make('span', '', t`Reset layout`));
    const done = make('button', 'neco-arrange-button is-accent', t`Done`);
    foot.append(reset, done);
    panel.append(head, preview, make('div', 'neco-arrange-rows'), saved, foot);

    const controller = new AbortController();
    const { signal } = controller;
    const presets = new MutationObserver(renderPanel);
    const source = document.getElementById('movingUIPresets');
    if (source) presets.observe(source, { childList: true });
    window.addEventListener(WINDOW_DOCKS_EVENT, renderPanel, { signal });
    panel.addEventListener('close', () => {
        controller.abort();
        presets.disconnect();
        panel.remove();
        panel = null;
    });
    close.addEventListener('click', () => panel.close());
    done.addEventListener('click', () => panel.close());
    reset.addEventListener('click', () => {
        panel.close();
        void resetLayout();
    });
    document.body.append(panel);
    renderPanel();
    panel.showModal();
    done.focus({ preventScroll: true });
    revealUi(panel, { distance: 8 });
}

/** Puts every window back and offers to undo it. */
export async function resetLayout() {
    const items = [...dockWindows.values()];
    const widths = items.map(item => [item, item.getWidth()]);
    const open = items.filter(item => item.isOpen());
    const restore = await dockStorage.reset();
    for (const item of items) item.setWidth(item.normalWidth);
    showNotice(async () => {
        restore();
        for (const [item, width] of widths) item.setWidth(width);
        for (const item of open) if (!item.isOpen()) await item.open();
    });
}

function showNotice(undo) {
    notice?.remove();
    const current = make('div', 'neco-layout-notice');
    notice = current;
    current.setAttribute('role', 'status');
    const button = make('button', 'neco-arrange-button');
    button.append(makeIcon('fa-rotate-left'), make('span', '', t`Undo`));
    const dismiss = () => {
        clearTimeout(timer);
        current.remove();
        if (notice === current) notice = null;
    };
    const wait = () => setTimeout(dismiss, NOTICE_TIME);
    let timer = wait();
    // Stays while someone is reaching for Undo.
    current.addEventListener('pointerenter', () => clearTimeout(timer));
    current.addEventListener('focusin', () => clearTimeout(timer));
    for (const name of ['pointerleave', 'focusout']) {
        current.addEventListener(name, () => {
            clearTimeout(timer);
            timer = wait();
        });
    }
    button.addEventListener('click', () => {
        dismiss();
        void undo();
    });
    current.append(make('span', '', t`Layout reset. Everything is back in its usual place.`), button);
    document.body.append(current);
    revealUi(current, { distance: 8 });
}
