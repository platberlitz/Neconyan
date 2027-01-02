import { t } from './i18n.js';
import { isUiClosing, revealUi } from './ui-motion.js';
import {
    clampDockWidth,
    clampSidebarWidth,
    DOCK_MIN_WIDTH,
    dockStorage,
    dockWindows,
    isDockLayoutArranged,
    layoutDocks,
    RESIZE_STEP,
    resolveSidebar,
    SIDEBAR_ID,
    SIDEBAR_MAX_WIDTH,
    SIDEBAR_MIN_WIDTH,
    SIDEBAR_WIDTH,
    updateDockEntry,
} from './window-docks.js';

export const WINDOW_DOCKS_EVENT = 'neconyan:window-docks';

let openMenu = null;

export function getSidebarSide() {
    return resolveSidebar(dockStorage.read(), window.innerWidth).side;
}

function saveWindow(id, patch) {
    dockStorage.write(updateDockEntry(dockStorage.read(), id, patch));
    syncWindowDocks();
}

function showSidebarWidth(width) {
    const root = document.documentElement;
    if (width === SIDEBAR_WIDTH) root.style.removeProperty('--neco-sidebar-open-width');
    else root.style.setProperty('--neco-sidebar-open-width', `${width}px`);
    const resizer = document.getElementById('neconyan-sidebar-resizer');
    resizer?.setAttribute('aria-valuenow', String(width));
    resizer?.setAttribute('aria-valuetext', t`${width} pixels`);
}

/** Puts every docked window where the saved layout says. */
export function syncWindowDocks() {
    const { side, width } = resolveSidebar(dockStorage.read(), window.innerWidth);
    const root = document.documentElement;
    if (side === 'right') root.dataset.neconyanSidebarSide = 'right';
    else delete root.dataset.neconyanSidebarSide;
    showSidebarWidth(width);
    syncSideWindows();
    window.dispatchEvent(new CustomEvent(WINDOW_DOCKS_EVENT));
}

const phoneLayout = window.matchMedia('(max-width: 768px)');
const SIDES = ['left', 'right'];
/** Side windows from the least to the most recently used. */
const recency = [];
/** Elements the docks add beside the windows: strips and width handles, by key. */
const dockParts = new Map();
let openWindows = new Set();
let stackedWindows = new Set();
let wasArranged = false;
let widthDraft = null;
let dockLayout = null;

function markUsed(id) {
    const index = recency.indexOf(id);
    if (index >= 0) recency.splice(index, 1);
    recency.push(id);
}

const besideWindows = () => [...dockWindows.values()].filter(item => item.isOpen() && item.isBeside());

function dockSideOf(id) {
    const dock = dockStorage.read()?.[id]?.dock;
    return SIDES.includes(dock) ? dock : dockWindows.get(id).defaultSide();
}

function measureDockArea() {
    const offsets = getComputedStyle(document.body);
    const offset = name => Number.parseFloat(offsets.getPropertyValue(name)) || 0;
    const rail = document.getElementById(SIDEBAR_ID)?.getBoundingClientRect().width ?? 0;
    const pinned = document.querySelector('#right-nav-panel.openDrawer.pinnedOpen:not(.sb-character-editor-fullscreen)');
    return {
        viewportWidth: window.innerWidth,
        sidebarWidth: offset('--neco-sidebar-offset') + offset('--neco-sidebar-offset-right') || rail,
        pinnedWidth: pinned ? Math.min(400, window.innerWidth * 0.38) : 0,
        areaHeight: window.innerHeight - Math.max(0, document.getElementById('sheld')?.getBoundingClientRect().top ?? 0),
    };
}

function setBox(element, { inset, y, width, height }) {
    element.style.setProperty('--dock-inset', `${inset}px`);
    element.style.setProperty('--dock-y', `${y}px`);
    element.style.setProperty('--dock-width', `${width}px`);
    element.style.setProperty('--dock-height', `${height}px`);
}

function releaseWindow(element) {
    if (!element?.dataset.necoDock) return;
    delete element.dataset.necoDock;
    delete element.dataset.necoDockHidden;
    element.inert = false;
    for (const name of ['--dock-inset', '--dock-y', '--dock-width', '--dock-height']) element.style.removeProperty(name);
}

function dockPart(key, used, create) {
    used.add(key);
    if (!dockParts.has(key)) {
        const element = create();
        dockParts.set(key, element);
        document.body.append(element);
    }
    return dockParts.get(key);
}

function createStrip(id) {
    const { title, icon } = dockWindows.get(id);
    const strip = document.createElement('button');
    strip.type = 'button';
    strip.className = 'neco-dock-part neco-dock-strip';
    strip.dataset.dockWindow = id;
    strip.innerHTML = '<span class="neco-dock-strip-arrow" aria-hidden="true"><i></i></span><i aria-hidden="true"></i><span class="neco-dock-strip-name"></span>';
    strip.children[1].className = `fa-solid ${icon}`;
    strip.children[2].textContent = title();
    const label = t`Expand ${title()}`;
    strip.title = label;
    strip.setAttribute('aria-label', label);
    strip.addEventListener('click', () => {
        markUsed(id);
        if (dockStorage.read()?.[id]?.collapsed) saveWindow(id, { collapsed: undefined });
        else syncWindowDocks();
        focusWindow(id);
    });
    return strip;
}

function focusWindow(id) {
    const element = dockWindows.get(id)?.getElement();
    element?.querySelector('.neco-window-menu-button')?.focus({ preventScroll: true });
}

function setSideWidth(side, width) {
    let state = dockStorage.read();
    for (const id of dockLayout?.sides[side].ids ?? []) state = updateDockEntry(state, id, { dock: side, size: width });
    widthDraft = null;
    dockStorage.write(state);
    syncWindowDocks();
}

function createSideResizer(side) {
    const resizer = document.createElement('div');
    resizer.className = 'neco-dock-part neco-dock-resizer neco-window-resizer';
    resizer.tabIndex = 0;
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    resizer.setAttribute('aria-label', side === 'left' ? t`Resize the left side` : t`Resize the right side`);
    resizer.setAttribute('aria-valuemin', String(DOCK_MIN_WIDTH));
    resizer.title = t`Drag to resize. Double-click for the normal width.`;
    bindResizeHandle(resizer, {
        getSide: () => side,
        getWidth: () => dockLayout.sides[side].width,
        clamp: width => clampSideWidth(side, width),
        preview: width => {
            widthDraft = { side, width };
            syncSideWindows();
            widthDraft = null;
        },
        commit: width => setSideWidth(side, width),
        reset: () => setSideWidth(side, Math.max(...dockLayout.sides[side].ids.map(id => dockWindows.get(id).normalWidth))),
    });
    return resizer;
}

function clampSideWidth(side, width) {
    const area = measureDockArea();
    const { sides } = dockLayout;
    const other = sides[side === 'left' ? 'right' : 'left'];
    return clampDockWidth(width, { ...area, taken: other.total + sides[side].total - sides[side].width });
}

/** Positions Scratchpad, Notebooks and Companions once the user has arranged them. */
function syncSideWindows() {
    const beside = besideWindows();
    for (const { id } of beside) {
        if (!openWindows.has(id)) markUsed(id);
    }
    openWindows = new Set(beside.map(({ id }) => id));
    const arranged = isDockLayoutArranged() && !phoneLayout.matches;
    const used = new Set();
    document.body.classList.toggle('neco-docks-on', arranged);

    if (!arranged) {
        dockLayout = null;
        stackedWindows = new Set();
        for (const item of dockWindows.values()) releaseWindow(item.getElement());
        document.body.style.removeProperty('--neco-dock-left');
        document.body.style.removeProperty('--neco-dock-right');
        if (wasArranged && !phoneLayout.matches) {
            wasArranged = false;
            const latest = recency.findLast(id => openWindows.has(id));
            for (const item of beside) if (item.id !== latest) item.close();
        }
    } else {
        wasArranged = true;
        const state = dockStorage.read();
        const area = measureDockArea();
        dockLayout = layoutDocks({
            ...area,
            recency,
            windows: beside.map(item => {
                const entry = state?.[item.id] ?? {};
                const side = dockSideOf(item.id);
                const size = widthDraft?.side === side ? widthDraft.width : entry.size ?? item.getWidth();
                return { id: item.id, side, order: entry.order, size, share: entry.share, collapsed: entry.collapsed };
            }),
        });
        const { boxes, sides } = dockLayout;
        document.body.style.setProperty('--neco-dock-left', `${sides.left.total}px`);
        document.body.style.setProperty('--neco-dock-right', `${sides.right.total}px`);

        for (const item of dockWindows.values()) {
            const element = item.getElement();
            const box = boxes[item.id];
            if (!element) continue;
            if (!box) {
                if (!isUiClosing(element)) releaseWindow(element);
                continue;
            }
            const hidden = box.mode !== 'open';
            element.dataset.necoDock = box.side;
            element.toggleAttribute('data-neco-dock-hidden', hidden);
            element.inert = hidden;
            if (box.mode !== 'strip') {
                setBox(element, box);
                continue;
            }
            const strip = dockPart(`strip:${item.id}`, used, () => createStrip(item.id));
            strip.dataset.side = box.side;
            strip.firstChild.firstChild.className = `fa-solid ${box.side === 'right' ? 'fa-angles-left' : 'fa-angles-right'}`;
            setBox(strip, box);
        }

        const stacked = new Set(SIDES.flatMap(side => (sides[side].ids.length > 1 ? sides[side].ids : [])));
        for (const id of stacked) if (!stackedWindows.has(id)) dockWindows.get(id).onStacked?.();
        stackedWindows = stacked;

        for (const side of SIDES) {
            if (!sides[side].ids.length) continue;
            const resizer = dockPart(`width:${side}`, used, () => createSideResizer(side));
            resizer.dataset.side = side;
            resizer.setAttribute('aria-valuenow', String(sides[side].width));
            resizer.setAttribute('aria-valuemax', String(clampSideWidth(side, Infinity)));
            setBox(resizer, { inset: sides[side].inset + sides[side].width - 4, y: 0, width: 8, height: area.areaHeight });
        }
    }

    for (const [key, element] of dockParts) {
        if (used.has(key)) continue;
        element.remove();
        dockParts.delete(key);
    }
}

function placeWindow(id, patch) {
    const item = dockWindows.get(id);
    if (!item.isBeside()) item.showBeside();
    markUsed(id);
    saveWindow(id, { dock: dockSideOf(id), ...patch });
}

/** The window menu for Scratchpad, Notebooks and Companions. */
export function describeDockWindow(id) {
    const item = dockWindows.get(id);
    const side = dockSideOf(id);
    const move = (dock, icon, label) => ({ action: dock, icon, label, run: () => placeWindow(id, { dock }) });
    return {
        title: item.title(),
        items: [
            {
                action: 'collapse',
                icon: side === 'right' ? 'fa-angles-right' : 'fa-angles-left',
                label: t`Collapse`,
                run: () => {
                    placeWindow(id, { collapsed: true });
                    dockParts.get(`strip:${id}`)?.focus({ preventScroll: true });
                },
            },
            side === 'right'
                ? move('left', 'fa-arrow-left', t`Move to left side`)
                : move('right', 'fa-arrow-right', t`Move to right side`),
            {
                action: 'normal-width',
                icon: 'fa-arrows-left-right',
                label: t`Normal width`,
                detail: `${item.normalWidth}px`,
                run: () => {
                    if (isDockLayoutArranged()) setSideWidth(side, item.normalWidth);
                    else item.setWidth(item.normalWidth);
                },
            },
            'separator',
            {
                action: 'reset',
                icon: 'fa-rotate-left',
                label: t`Reset this window`,
                run: () => {
                    item.setWidth(item.normalWidth);
                    saveWindow(id, null);
                },
            },
        ],
    };
}

function watchDockArea() {
    const sync = () => syncSideWindows();
    window.addEventListener('resize', sync);
    document.addEventListener('neconyan:scratchpad-visibility', sync);
    document.addEventListener('neconyan:notes-visibility', sync);
    new MutationObserver(sync).observe(document.documentElement, { attributeFilter: ['data-neconyan-sidebar'] });
    const characterPanel = document.getElementById('right-nav-panel');
    if (characterPanel) new MutationObserver(sync).observe(characterPanel, { attributeFilter: ['class'] });
    const chat = document.getElementById('sheld');
    let height = chat?.clientHeight;
    if (chat) {
        new ResizeObserver(() => {
            if (chat.clientHeight === height) return;
            height = chat.clientHeight;
            sync();
        }).observe(chat);
    }
    document.addEventListener('pointerdown', event => {
        for (const { id, getElement } of dockWindows.values()) {
            if (getElement()?.contains(event.target)) markUsed(id);
        }
    }, true);
}

dockStorage.sync = syncWindowDocks;
dockStorage.openMenu = (id, button) => toggleWindowMenu(button, describeDockWindow(id));

function closeWindowMenu({ focus = false } = {}) {
    if (!openMenu) return;
    const { menu, button, controller } = openMenu;
    openMenu = null;
    controller.abort();
    menu.remove();
    button.setAttribute('aria-expanded', 'false');
    if (focus) button.focus();
}

function placeMenu(menu, button) {
    const anchor = button.getBoundingClientRect();
    const left = Math.min(anchor.left, window.innerWidth - menu.offsetWidth - 8);
    const below = anchor.bottom + 4;
    const top = below + menu.offsetHeight > window.innerHeight - 8 ? anchor.top - menu.offsetHeight - 4 : below;
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
}

function openWindowMenu(button, { title, items }) {
    closeWindowMenu();
    const controller = new AbortController();
    const { signal } = controller;
    const menu = document.createElement('div');
    menu.className = 'neco-window-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', title);
    const heading = document.createElement('div');
    heading.className = 'neco-window-menu-title';
    heading.setAttribute('role', 'presentation');
    heading.textContent = title;
    menu.append(heading);

    for (const item of items.filter(Boolean)) {
        if (item === 'separator') {
            const line = document.createElement('div');
            line.className = 'neco-window-menu-line';
            line.setAttribute('role', 'separator');
            menu.append(line);
            continue;
        }
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'neco-window-menu-item';
        row.setAttribute('role', 'menuitem');
        row.tabIndex = -1;
        row.dataset.windowAction = item.action;
        const icon = document.createElement('i');
        icon.className = `fa-solid fa-fw ${item.icon}`;
        icon.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = item.label;
        row.append(icon, label);
        if (item.detail) {
            const detail = document.createElement('small');
            detail.textContent = item.detail;
            row.append(detail);
        }
        row.addEventListener('click', () => {
            closeWindowMenu({ focus: true });
            item.run();
        });
        menu.append(row);
    }

    const rows = [...menu.querySelectorAll('[role="menuitem"]')];
    menu.addEventListener('keydown', event => {
        const index = rows.indexOf(document.activeElement);
        const target = {
            ArrowDown: rows[(index + 1) % rows.length],
            ArrowUp: rows[(index - 1 + rows.length) % rows.length],
            Home: rows[0],
            End: rows.at(-1),
        }[event.key];
        if (target) {
            event.preventDefault();
            target.focus();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeWindowMenu({ focus: true });
        } else if (event.key === 'Tab') {
            closeWindowMenu({ focus: true });
        }
    });
    document.addEventListener('pointerdown', event => {
        if (!menu.contains(event.target) && !button.contains(event.target)) closeWindowMenu();
    }, { capture: true, signal });
    window.addEventListener('resize', () => closeWindowMenu(), { signal });

    document.body.append(menu);
    openMenu = { menu, button, controller };
    button.setAttribute('aria-expanded', 'true');
    placeMenu(menu, button);
    revealUi(menu, { distance: 6 });
    rows[0]?.focus({ preventScroll: true });
}

/** The three-dot button. `describe` returns `{ title, items }` each time the menu opens. */
export function createWindowMenuButton({ id, className, name, describe }) {
    const button = document.createElement('button');
    button.type = 'button';
    if (id) button.id = id;
    button.className = `${className} neco-window-menu-button`;
    const label = t`Window options for ${name}`;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = '<i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i>';
    button.addEventListener('click', event => {
        event.stopPropagation();
        toggleWindowMenu(button, describe());
    });
    return button;
}

function toggleWindowMenu(button, content) {
    if (openMenu?.button === button) closeWindowMenu({ focus: true });
    else openWindowMenu(button, content);
}

/** A width handle on a window's inner edge: pointer, arrow keys and double-click. */
export function bindResizeHandle(handle, { getSide, getWidth, clamp, preview, commit, reset }) {
    let drag = null;
    let chip = null;

    const finish = save => {
        if (!drag) return;
        const { pointerId, startWidth, width } = drag;
        drag = null;
        chip?.remove();
        chip = null;
        document.body.classList.remove('neco-window-resizing');
        handle.classList.remove('is-dragging');
        document.removeEventListener('keydown', cancel, true);
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
        if (save && width !== startWidth) commit(width);
        else preview(startWidth);
    };
    function cancel(event) {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        finish(false);
    }

    handle.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault();
        handle.focus({ preventScroll: true });
        handle.setPointerCapture(event.pointerId);
        const startWidth = getWidth();
        drag = { pointerId: event.pointerId, startX: event.clientX, startWidth, width: startWidth };
        handle.classList.add('is-dragging');
        document.body.classList.add('neco-window-resizing');
        document.addEventListener('keydown', cancel, true);
    });
    handle.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        const travelled = event.clientX - drag.startX;
        drag.width = clamp(drag.startWidth + (getSide() === 'right' ? -travelled : travelled));
        preview(drag.width);
        if (!chip) {
            chip = document.createElement('div');
            chip.className = 'neco-window-width';
            chip.setAttribute('aria-hidden', 'true');
            document.body.append(chip);
        }
        chip.textContent = `${drag.width}px`;
        const edge = handle.getBoundingClientRect();
        chip.style.top = `${Math.min(window.innerHeight - 40, Math.max(8, event.clientY - 14))}px`;
        chip.style.left = getSide() === 'right' ? `${edge.left - chip.offsetWidth - 8}px` : `${edge.right + 8}px`;
    });
    handle.addEventListener('pointerup', () => finish(true));
    handle.addEventListener('pointercancel', () => finish(false));
    handle.addEventListener('lostpointercapture', () => finish(false));
    handle.addEventListener('dblclick', reset);
    handle.addEventListener('keydown', event => {
        const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!direction) return;
        event.preventDefault();
        commit(clamp(getWidth() + RESIZE_STEP * (getSide() === 'right' ? -direction : direction)));
    });
}

/** Adds the window menu and the width handle to the desktop sidebar. */
export function mountSidebarControls(rail, { setCollapsed }) {
    const toggle = rail.querySelector('#neconyan-sidebar-toggle');
    const setSize = width => saveWindow(SIDEBAR_ID, {
        dock: getSidebarSide(),
        size: width === SIDEBAR_WIDTH ? undefined : width,
    });
    toggle.before(createWindowMenuButton({
        id: 'neconyan-sidebar-menu',
        className: 'neconyan-rail-icon-button',
        name: t`Sidebar`,
        describe: () => {
            const side = getSidebarSide();
            return {
                title: t`Sidebar`,
                items: [
                    {
                        action: 'collapse',
                        icon: side === 'right' ? 'fa-angles-right' : 'fa-angles-left',
                        label: t`Collapse`,
                        run: () => {
                            setCollapsed(true);
                            toggle.focus();
                        },
                    },
                    side === 'right'
                        ? { action: 'left', icon: 'fa-arrow-left', label: t`Move to left side`, run: () => saveWindow(SIDEBAR_ID, { dock: 'left' }) }
                        : { action: 'right', icon: 'fa-arrow-right', label: t`Move to right side`, run: () => saveWindow(SIDEBAR_ID, { dock: 'right' }) },
                    { action: 'normal-width', icon: 'fa-arrows-left-right', label: t`Normal width`, detail: `${SIDEBAR_WIDTH}px`, run: () => setSize(SIDEBAR_WIDTH) },
                    'separator',
                    { action: 'reset', icon: 'fa-rotate-left', label: t`Reset this window`, run: () => saveWindow(SIDEBAR_ID, null) },
                ],
            };
        },
    }));

    const resizer = document.createElement('div');
    resizer.id = 'neconyan-sidebar-resizer';
    resizer.className = 'neco-window-resizer';
    resizer.tabIndex = 0;
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    resizer.setAttribute('aria-label', t`Resize sidebar`);
    resizer.setAttribute('aria-controls', rail.id);
    resizer.setAttribute('aria-valuemin', String(SIDEBAR_MIN_WIDTH));
    resizer.setAttribute('aria-valuemax', String(SIDEBAR_MAX_WIDTH));
    resizer.title = t`Drag to resize. Double-click for the normal width.`;
    bindResizeHandle(resizer, {
        getSide: getSidebarSide,
        getWidth: () => resolveSidebar(dockStorage.read(), window.innerWidth).width,
        clamp: width => clampSidebarWidth(width, window.innerWidth),
        preview: showSidebarWidth,
        commit: setSize,
        reset: () => setSize(SIDEBAR_WIDTH),
    });
    rail.append(resizer);
    watchDockArea();
    syncWindowDocks();
}
