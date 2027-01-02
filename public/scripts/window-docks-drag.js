import { t } from './i18n.js';
import {
    besideWindows,
    dockSideOf,
    floatBox,
    getSidebarSide,
    isFloating,
    isLoose,
    measureDockArea,
    placeWindow,
    startDrag,
    syncWindowDocks,
    WINDOW_HEADERS,
} from './window-docks-ui.js';
import { clampFloat, dockOnSide, dockStorage, SIDEBAR_ID, updateDockEntry } from './window-docks.js';

const CONTROLS = 'button, a, input, select, textarea, label, summary, [contenteditable], [role="button"], [role="tab"]';
const THRESHOLD = 6;
const ZONE_GAP = 7;

const windowsOnSide = side => besideWindows()
    .filter(({ id }) => !isFloating(id) && !isLoose(id) && dockSideOf(id) === side)
    .map(({ id }) => id)
    .sort((a, b) => (dockStorage.read()[a]?.order ?? 0) - (dockStorage.read()[b]?.order ?? 0));

function createZones(width, hint) {
    const { viewportWidth, areaHeight, pinnedWidth } = measureDockArea();
    const offsets = getComputedStyle(document.body);
    const offset = name => Number.parseFloat(offsets.getPropertyValue(name)) || 0;
    const top = window.innerHeight - areaHeight;
    const from = offset('--neco-sidebar-offset');
    const to = viewportWidth - offset('--neco-sidebar-offset-right') - pinnedWidth;
    const zoneWidth = Math.min(width, (to - from) * 0.4);
    const layer = document.createElement('div');
    layer.className = 'neco-dock-zones';
    layer.setAttribute('aria-hidden', 'true');
    layer.innerHTML = '<div data-side="left"><span><i class="fa-solid fa-arrow-left"></i> <b></b></span></div><p></p><div data-side="right"><span><b></b> <i class="fa-solid fa-arrow-right"></i></span></div>';
    const [left, note, right] = layer.children;
    left.querySelector('b').textContent = t`Dock on the left`;
    right.querySelector('b').textContent = t`Dock on the right`;
    note.textContent = hint;
    note.style.left = `${(from + to) / 2}px`;
    note.style.top = `${top + 44}px`;
    note.style.maxWidth = `${to - from - (zoneWidth + ZONE_GAP * 2) * 2}px`;
    for (const [zone, x] of [[left, from + ZONE_GAP], [right, to - zoneWidth - ZONE_GAP]]) {
        Object.assign(zone.style, {
            left: `${x}px`,
            top: `${top + ZONE_GAP}px`,
            width: `${zoneWidth}px`,
            height: `${areaHeight - ZONE_GAP * 2}px`,
        });
    }
    document.body.append(layer);
    return {
        top,
        height: areaHeight,
        remove: () => layer.remove(),
        /** Lights the zone under the pointer and returns its side. */
        aim: x => {
            const side = x <= from + ZONE_GAP + zoneWidth ? 'left' : x >= to - zoneWidth - ZONE_GAP ? 'right' : null;
            left.classList.toggle('is-active', side === 'left');
            right.classList.toggle('is-active', side === 'right');
            return side;
        },
    };
}

/** Runs one drag. Nothing changes until the pointer has clearly moved, so a click stays a click. */
function dragToSide(event, handle, { width, hint, start, move, drop }) {
    let zones = null;
    let side = null;
    let last = null;
    startDrag(event, handle, {
        focus: false,
        move: (x, y, pointer) => {
            if (!zones && Math.hypot(x, y) < THRESHOLD) return;
            if (!zones) {
                zones = createZones(width, hint);
                document.body.classList.add('neco-window-dragging');
                start?.();
            }
            last = { x, y, pointer };
            side = zones.aim(pointer.clientX);
            move?.(x, y);
        },
        end: save => {
            if (!zones) return;
            const upperHalf = last.pointer.clientY < zones.top + zones.height / 2;
            zones.remove();
            document.body.classList.remove('neco-window-dragging');
            drop({ save, side, upperHalf, x: last.x, y: last.y });
        },
    });
}

function dragWindow(event, item, header) {
    const element = item.getElement();
    const rect = element.getBoundingClientRect();
    const floating = isFloating(item.id);
    const size = floating ? floatBox(item.id) : isLoose(item.id) && !item.page ? { width: rect.width, height: rect.height } : { width: isLoose(item.id) ? item.normalWidth : rect.width, height: Math.min(rect.height, 560) };
    // A full page is far wider than the window it becomes, so the header comes to the pointer.
    const shift = Math.max(0, event.clientX - rect.left - size.width * 0.6);
    // A tall docked window shrinks as it lifts off, so the header stays under the pointer.
    const place = (x, y) => clampFloat(
        { ...size, left: rect.left + shift + x, top: rect.top + y },
        { viewportWidth: window.innerWidth, viewportHeight: window.innerHeight },
    );
    const collapsed = floating && Boolean(dockStorage.read()[item.id]?.collapsed);
    const names = ['left', 'top', 'width', 'height'];
    dragToSide(event, header, {
        width: size.width,
        hint: t`Let go here to float. Esc cancels.`,
        start: () => element.classList.add('neco-window-dragged'),
        move: (x, y) => {
            const box = place(x, y);
            if (collapsed) box.height = rect.height;
            for (const name of names) element.style.setProperty(`--drag-${name}`, `${box[name]}px`);
        },
        drop: ({ save, side, upperHalf, x, y }) => {
            element.classList.remove('neco-window-dragged');
            for (const name of names) element.style.removeProperty(`--drag-${name}`);
            if (!save) return;
            if (!side) {
                placeWindow(item.id, { dock: 'float', ...place(x, y), ...(collapsed ? {} : { collapsed: undefined }) });
                return;
            }
            dockStorage.write(dockOnSide(dockStorage.read(), item.id, side, windowsOnSide(side), { first: upperHalf }));
            syncWindowDocks();
        },
    });
}

/** Lets a mouse, finger or pen drag windows by their headers. The window menu does the same without dragging. */
export function enableWindowDragging(rail) {
    document.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !dockStorage.canFloat() || event.target.closest?.(CONTROLS)) return;
        const header = event.target.closest?.(WINDOW_HEADERS);
        const item = header && besideWindows().find(({ getElement }) => getElement()?.contains(header));
        if (item) dragWindow(event, item, header);
    });
    const brand = rail.querySelector('.neconyan-rail-brand');
    brand?.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !dockStorage.canFloat() || event.target.closest(CONTROLS)) return;
        dragToSide(event, brand, {
            width: rail.getBoundingClientRect().width,
            hint: t`Let go on a side. Esc cancels.`,
            drop: ({ save, side }) => {
                if (!save || !side || side === getSidebarSide()) return;
                dockStorage.write(updateDockEntry(dockStorage.read(), SIDEBAR_ID, { dock: side }));
                syncWindowDocks();
            },
        });
    });
}
