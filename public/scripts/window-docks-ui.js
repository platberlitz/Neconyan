import { t } from './i18n.js';
import { revealUi } from './ui-motion.js';
import {
    clampSidebarWidth,
    dockStorage,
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
    window.dispatchEvent(new CustomEvent(WINDOW_DOCKS_EVENT));
}

dockStorage.sync = syncWindowDocks;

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
        if (openMenu?.button === button) closeWindowMenu({ focus: true });
        else openWindowMenu(button, describe());
    });
    return button;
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
    syncWindowDocks();
}
