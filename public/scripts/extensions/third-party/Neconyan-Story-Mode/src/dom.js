// Shared helpers for the Studio's floating surfaces: the selection toolbar, its preview card,
// the header's connection popover and the entity quick-card. Everything here is positioned with
// top and left inside the visual viewport, so a phone keyboard or Safari's toolbar never clips it.

import { setUiVisibility } from '../../../../ui-motion.js';
import { BODY_CLASS } from './core.js';

/** Every floating surface carries this class. The host lists it among its exempt press targets. */
export const FLOAT_CLASS = 'sbstory-float';

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'TEXTAREA', 'INPUT', 'SELECT', 'BUTTON']);

export function isHomeVisible() {
    return document.body.classList.contains('neconyan-home-visible');
}

const STORY_KEY_TARGETS = [
    '#sheld > :is(#sbstory-studio-header, #sbstory-binder, #sbstory-inspector, [data-sbstory-resize], #sbstory-scrim)',
    '#sheld :is(#sbstory-bar, #sbstory-prewrite-tray, #sbstory-beat-draft, #send_form)',
    'body > .sbstory-float',
    '#chat .mes :is(.mes_text, .mes_edit, #curEditTextarea, .mes_edit_buttons, [class^="sbstory-"], [class*=" sbstory-"])',
].join(', ');

const INACTIVE_SURFACE = '[hidden], [inert], [aria-hidden="true"], [data-ui-closing="true"], dialog:not([open])';

/** Checks the event target, or current focus when opening a tool. A split workspace needs an explicit target. */
export function storyOwnsKey(event) {
    const body = document.body;
    if (!body.classList.contains(BODY_CLASS) || isHomeVisible() || document.querySelector('#sheld[inert], dialog[open]')) return false;
    if (body.classList.contains('neconyan-rail-drawer-open') && !document.querySelector('#neconyan-workspace-rail[data-ui-closing="true"]')) return false;

    let splitWorkspace = false;
    for (const panel of document.querySelectorAll('body > section[data-layout], .drawer-content.openDrawer, [aria-modal="true"]')) {
        if (panel.closest(INACTIVE_SURFACE)) continue;
        const visible = panel.checkVisibility?.({ visibilityProperty: true }) ?? (panel.getClientRects().length > 0);
        if (!visible) continue;
        const beside = panel.dataset.layout === 'beside' && panel.dataset.writingFullscreen !== 'true';
        const pinned = panel.classList.contains('pinnedOpen') && !panel.classList.contains('sb-character-editor-fullscreen');
        if (!beside && !pinned) return false;
        splitWorkspace = true;
    }
    const target = event?.target instanceof Element ? event.target : document.activeElement;
    if (!target || target === body || target === document.documentElement) return !splitWorkspace;
    return !target.closest(INACTIVE_SURFACE) && (target.matches('#chat, #chat > .mes') || Boolean(target.closest(STORY_KEY_TARGETS)));
}

// ---------------------------------------------------------------- element building

/** Matches the manifest version, so a release fetches the sheets this module loads itself. */
export const STYLE_VERSION = '0.4.0';

/** The URL of a stylesheet beside the manifest, tagged with this release. */
export function styleUrl(file) {
    const url = new URL(`../${file}`, import.meta.url);
    url.searchParams.set('v', STYLE_VERSION);
    return url.href;
}

/** Builds one element. `attrs` takes attributes plus `dataset`, `style` and `on*` listeners. */
export function h(tag, className = '', text = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = String(text);
    for (const [key, value] of Object.entries(attrs ?? {})) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'dataset') {
            Object.assign(node.dataset, value);
        } else if (key === 'style' && typeof value === 'object') {
            Object.assign(node.style, value);
        } else if (typeof value === 'function' && key.startsWith('on')) {
            node.addEventListener(key.slice(2).toLowerCase(), value);
        } else {
            node.setAttribute(key, value === true ? '' : String(value));
        }
    }
    return node;
}

/** `h()` writes `true` as an empty attribute and drops `false`; a toggle needs the words. */
export function pressedValue(pressed) {
    return pressed === null || pressed === undefined ? null : String(Boolean(pressed));
}

const BUTTON_VARIANTS = {
    primary: 'menu_button_primary sbstory-primary',
    secondary: '',
    quiet: 'sbstory-quiet',
};

/**
 * Every Story Mode button. It keeps the host's `menu_button` so shell styles and the accent palette apply.
 * `variant` is 'primary' (the one main action on a surface), 'secondary' or 'quiet'. `base` and `labelClass`
 * name the surface's own classes; `iconOnly` keeps the label for the tooltip and screen readers only.
 * `mousedown` is cancelled so pressing it never steals the selection it acts on.
 */
export function button(label, {
    icon = '', iconOnly = false, variant = 'secondary', base = 'sbstory-chip', labelClass = 'sbstory-chip-label',
    onClick, title = '', className = '', pressed = null, disabled = false, attrs = {},
} = {}) {
    const classes = ['menu_button', base, BUTTON_VARIANTS[variant] ?? '', className].filter(Boolean).join(' ');
    const node = h('button', classes, '', {
        type: 'button',
        title: title || label,
        'aria-label': title || label,
        'aria-pressed': pressedValue(pressed),
        disabled: disabled ? '' : null,
        onmousedown: (event) => event.preventDefault(),
        onclick: onClick,
        ...attrs,
    });
    if (icon) node.append(h('i', `fa-solid ${icon}`, '', { 'aria-hidden': 'true' }));
    if (!iconOnly) node.append(h('span', labelClass, label));
    return node;
}

/** An icon-only Studio button with an accessible name. */
export function iconButton(icon, label, { onClick, className = '', pressed = null, attrs = {} } = {}) {
    return button(label, { icon, iconOnly: true, base: 'sbstory-chip sbstory-icon-btn', onClick, className, pressed, attrs });
}

// ---------------------------------------------------------------- floating surfaces

/** Creates a hidden surface on `document.body`. */
export function floatRoot(className, attrs = {}) {
    const node = h('div', `${FLOAT_CLASS} ${className}`.trim(), '', { hidden: '', ...attrs });
    document.body.append(node);
    return node;
}

/** A surface that is fading out already counts as closed: it no longer listens for Escape or presses. */
export function isFloatOpen(node) {
    return Boolean(node) && !node.hidden && node.dataset?.uiClosing !== 'true';
}

/** Shows a surface with a plain fade (no travel), immediately under reduced motion. */
export function showFloat(node) {
    setUiVisibility(node, true, (open) => { node.hidden = !open; }, { distance: 0 });
}

/** Fades a surface out, then hides it. It stops taking presses at once. */
export function hideFloat(node) {
    setUiVisibility(node, false, (open) => { node.hidden = !open; }, { distance: 0 });
}

/** The part of the page the reader can see right now: follows the keyboard and pinch zoom on phones. */
export function viewportRect() {
    const view = globalThis.visualViewport;
    if (view && view.width > 0 && view.height > 0) {
        return {
            left: view.offsetLeft,
            top: view.offsetTop,
            right: view.offsetLeft + view.width,
            bottom: view.offsetTop + view.height,
            width: view.width,
            height: view.height,
        };
    }
    return { left: 0, top: 0, right: innerWidth, bottom: innerHeight, width: innerWidth, height: innerHeight };
}

function clamp(low, value, high) {
    return Math.min(high, Math.max(low, value));
}

/**
 * Places a fixed surface beside a rectangle (a selection or a button), inside the visual viewport.
 * It prefers the requested side and flips when that side is cut off by the keyboard or screen edge.
 * `minTop` keeps it below fixed chrome (such as the studio header) that it must not cover.
 */
export function placeFixed(node, anchor, { prefer = 'below', align = 'center', gap = 8, margin = 8, minTop = 0 } = {}) {
    const screen = viewportRect();
    const ceiling = Math.min(Math.max(screen.top, Number(minTop) || 0), screen.bottom - margin * 2);
    const view = { ...screen, top: ceiling, height: screen.bottom - ceiling };
    node.style.maxWidth = `${Math.max(160, Math.floor(view.width - margin * 2))}px`;
    node.style.maxHeight = `${Math.max(160, Math.floor(view.height - margin * 2))}px`;
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const room = Math.max(view.width - margin * 2 - width, 0);
    const wanted = align === 'start' ? anchor.left : align === 'end' ? anchor.right - width : anchor.left + (anchor.width - width) / 2;
    const left = clamp(view.left + margin, wanted, view.left + margin + room);
    const below = anchor.bottom + gap;
    const above = anchor.top - gap - height;
    let top;
    if (prefer === 'above' && above >= view.top + margin) {
        top = above;
    } else if (prefer === 'below' && below + height <= view.bottom - margin) {
        top = below;
    } else if (above >= view.top + margin) {
        top = above;
    } else {
        top = clamp(view.top + margin, below, Math.max(view.bottom - margin - height, view.top + margin));
    }
    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;
    return { left, top, width, height, view };
}

/**
 * Calls `dismiss` when the reader presses Escape, or presses outside the surface and its anchors.
 * Returns a function that stops listening.
 */
export function onDismiss(node, dismiss, { anchors = [], escape = true } = {}) {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const inside = (target) => target instanceof Node
        && (node.contains(target) || anchors.some((anchor) => anchor?.contains?.(target)));
    document.addEventListener('pointerdown', (event) => {
        if (inside(event.target)) return;
        dismiss('outside');
    }, options);
    if (escape) {
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !storyOwnsKey(event)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            dismiss('escape');
        }, { ...options, capture: true });
    }
    return () => controller.abort();
}

// ---------------------------------------------------------------- tree walking (no createTreeWalker)

/** Every text node under `root`, in document order, skipping controls and non-content. */
export function textNodes(root, out = []) {
    for (const node of root.childNodes ?? []) {
        if (node.nodeType === TEXT_NODE) {
            out.push(node);
        } else if (node.nodeType === ELEMENT_NODE && !SKIP_TAGS.has(node.tagName)) {
            textNodes(node, out);
        }
    }
    return out;
}

/** Every element under `root` (including root) that carries `className`, in document order. */
export function elementsWithClass(root, className, out = []) {
    if (root.nodeType !== ELEMENT_NODE) return out;
    if (root.classList?.contains(className)) out.push(root);
    for (const node of root.childNodes ?? []) {
        if (node.nodeType === ELEMENT_NODE) elementsWithClass(node, className, out);
    }
    return out;
}

/** The concatenated text of every text node under `root`. */
export function treeText(root) {
    return textNodes(root).map((node) => node.data).join('');
}

/** Replaces `node` with its own children, in place. */
export function unwrap(node) {
    const parent = node.parentNode;
    if (!parent) return;
    while (node.firstChild) {
        parent.insertBefore(node.firstChild, node);
    }
    parent.removeChild(node);
}

/** Removes `node` that sits inside `parent`. */
export function detach(node) {
    node.parentNode?.removeChild(node);
}
