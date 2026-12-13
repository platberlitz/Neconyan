/* Safe HTML and CSS stage prop renderer (Boxes & Kitties V5 §2.4).
 * Uses an isolated DOMPurify(window) instance and recreates only five
 * text-only elements via createElement/createTextNode. Never touches
 * innerHTML, srcdoc, or cssText. Fails closed to plain text. */

import {
    STAGE_PROP_LIMITS,
    STAGE_PROP_SCHEMA,
    STAGE_PROP_TAGS,
    inspectLabelForProp,
    kindLabelForProp,
    stagePropPlainLines,
    stripStagePropMarkup,
} from '../shared/stage-prop.js';

const ALLOWED_TAG_SET = new Set(STAGE_PROP_TAGS);
const PURIFY_CONFIG = Object.freeze({
    ALLOWED_TAGS: [...STAGE_PROP_TAGS],
    ALLOWED_ATTR: [],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    SANITIZE_DOM: true,
    SANITIZE_NAMED_PROPS: true,
    RETURN_DOM_FRAGMENT: true,
});

let cachedPurify = null;

function createEl(tag, attrs = {}, children = [], doc = document) {
    const node = doc.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
        if (value == null || value === false) continue;
        if (key === 'onclick' && typeof value === 'function') {
            node.addEventListener('click', value);
        } else if (key === 'text') {
            node.textContent = String(value);
        } else {
            node.setAttribute(key, value === true ? '' : String(value));
        }
    }
    for (const child of Array.isArray(children) ? children : [children]) {
        if (child == null || child === false) continue;
        if (typeof child === 'string' || typeof child === 'number') {
            node.appendChild(doc.createTextNode(String(child)));
        } else {
            node.appendChild(child);
        }
    }
    return node;
}

function getIsolatedPurify(win = typeof window !== 'undefined' ? window : null) {
    if (!win) return null;
    if (cachedPurify && cachedPurify._win === win) return cachedPurify.instance;
    if (typeof win.DOMPurify !== 'function') return null;
    try {
        const instance = win.DOMPurify(win);
        if (instance && typeof instance.sanitize === 'function') {
            cachedPurify = { _win: win, instance };
            return instance;
        }
    } catch {
        return null;
    }
    return null;
}

function cloneSafeNodes(sourceNode, doc, budget, depth) {
    const out = doc.createDocumentFragment();
    if (!sourceNode || !sourceNode.childNodes) return out;
    for (const child of Array.from(sourceNode.childNodes)) {
        if (budget.nodes >= STAGE_PROP_LIMITS.maxNodes) break;
        if (child.nodeType === 3) {
            const text = String(child.nodeValue || '');
            if (text) {
                budget.nodes += 1;
                out.appendChild(doc.createTextNode(text));
            }
            continue;
        }
        if (child.nodeType !== 1) continue;
        const tag = String(child.tagName || '').toLowerCase();
        if (!ALLOWED_TAG_SET.has(tag)) {
            const text = String(child.textContent || '');
            if (text) {
                budget.nodes += 1;
                out.appendChild(doc.createTextNode(text));
            }
            continue;
        }
        if (depth >= STAGE_PROP_LIMITS.maxDepth) {
            const text = String(child.textContent || '');
            if (text) {
                budget.nodes += 1;
                out.appendChild(doc.createTextNode(text));
            }
            continue;
        }
        budget.nodes += 1;
        const node = doc.createElement(tag);
        if (tag !== 'br') {
            node.appendChild(cloneSafeNodes(child, doc, budget, depth + 1));
        }
        out.appendChild(node);
    }
    return out;
}

/**
 * Render one block's markup into safe DOM nodes using an isolated DOMPurify
 * instance, recreating only allowed tags via createElement + createTextNode.
 * Fails closed to plain text if DOMPurify is unavailable or throws.
 */
export function buildSafeBlockNodes(rawText, { plain = false, win = typeof window !== 'undefined' ? window : null, doc = typeof document !== 'undefined' ? document : null } = {}) {
    if (!doc) return null;
    const frag = doc.createDocumentFragment();
    const source = String(rawText || '');
    if (!source) return frag;
    if (plain) {
        const clean = stripStagePropMarkup(source);
        if (clean) frag.appendChild(doc.createTextNode(clean));
        return frag;
    }
    const purify = getIsolatedPurify(win);
    if (!purify) {
        const clean = stripStagePropMarkup(source);
        if (clean) frag.appendChild(doc.createTextNode(clean));
        return frag;
    }
    try {
        const sanitized = purify.sanitize(source, PURIFY_CONFIG);
        if (!sanitized || !sanitized.childNodes) {
            const clean = stripStagePropMarkup(source);
            if (clean) frag.appendChild(doc.createTextNode(clean));
            return frag;
        }
        return cloneSafeNodes(sanitized, doc, { nodes: 0 }, 0);
    } catch {
        const clean = stripStagePropMarkup(source);
        if (clean) frag.appendChild(doc.createTextNode(clean));
        return frag;
    }
}

function isValidClientProp(prop) {
    return Boolean(
        prop
        && typeof prop === 'object'
        && prop.schema === STAGE_PROP_SCHEMA
        && typeof prop.title === 'string'
        && prop.title.trim()
        && Array.isArray(prop.blocks)
        && prop.blocks.length > 0,
    );
}

export function renderStagePropSurface(prop, { plain = false, preview = false, compact = false, win = typeof window !== 'undefined' ? window : null, doc = typeof document !== 'undefined' ? document : null } = {}) {
    if (!doc || !isValidClientProp(prop)) return null;
    const kind = String(prop.kind || 'poster');
    const skin = String(prop.skin || 'paper');
    const kindLabel = kindLabelForProp(prop);
    const body = createEl('div', { class: 'bk-prop-body' }, [], doc);

    if (plain) {
        const lines = stagePropPlainLines(prop);
        const visibleLines = preview ? lines.slice(0, 2) : lines;
        for (const line of visibleLines) {
            body.appendChild(createEl('p', { class: 'bk-prop-line', text: line }, [], doc));
        }
    } else {
        const visibleBlocks = preview ? prop.blocks.slice(0, 2) : prop.blocks;
        for (const block of visibleBlocks) {
            const tag = ALLOWED_TAG_SET.has(block?.tag) ? block.tag : 'p';
            if (tag === 'br') {
                body.appendChild(doc.createElement('br'));
                continue;
            }
            const wrapper = doc.createElement('p');
            wrapper.className = 'bk-prop-line';
            const inner = tag === 'p' ? wrapper : doc.createElement(tag);
            const nodes = buildSafeBlockNodes(block?.text || '', { plain: false, win, doc });
            if (nodes) inner.appendChild(nodes);
            if (inner !== wrapper) wrapper.appendChild(inner);
            body.appendChild(wrapper);
        }
    }

    const classes = ['bk-prop'];
    if (preview) classes.push('bk-prop-preview');
    if (compact) classes.push('bk-prop-compact');
    if (plain) classes.push('bk-prop-plain');

    return createEl('section', {
        class: classes.join(' '),
        'data-bk-prop-id': String(prop.id || ''),
        'data-bk-prop-kind': kind,
        'data-bk-skin': skin,
        'data-bk-prop-mode': plain ? 'plain' : 'show',
        'aria-label': `${kindLabel}: ${prop.title}`,
    }, [
        createEl('header', { class: 'bk-prop-head' }, [
            createEl('span', { class: 'bk-prop-kind', text: kindLabel }, [], doc),
            createEl('div', { class: 'bk-prop-title', role: 'heading', 'aria-level': '4', text: prop.title }, [], doc),
        ], doc),
        body,
    ], doc);
}

function rectsOverlap(a, b, pad = 4) {
    if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
    return !(
        a.right + pad <= b.left
        || a.left - pad >= b.right
        || a.bottom + pad <= b.top
        || a.top - pad >= b.bottom
    );
}

function checkPreviewOverlap(previewNode, stageNode) {
    if (!previewNode || !stageNode || previewNode.hidden) return false;
    const pRect = previewNode.getBoundingClientRect();
    if (!pRect.width || !pRect.height) return false;
    const blockers = stageNode.querySelectorAll(
        '.bk-actor-slot:not([hidden]), .bk-ruling:not([hidden]), .bk-choices:not([hidden]), .bk-reply-bar:not([hidden])',
    );
    for (const blocker of blockers) {
        const bRect = blocker.getBoundingClientRect();
        if (!bRect.width || !bRect.height) continue;
        // For tall standing sprites, protect the upper face/torso band (~52%) so side props can share calm margins.
        const target = blocker.classList.contains('bk-actor-slot')
            ? { left: bRect.left, right: bRect.right, top: bRect.top, bottom: bRect.top + bRect.height * 0.52, width: bRect.width, height: bRect.height * 0.52 }
            : bRect;
        if (rectsOverlap(pRect, target, 2)) return true;
    }
    return false;
}

export function openStagePropDrawer({ root, prop, plain = false, dismissed = false, onToggleDismiss, triggerButton } = {}) {
    if (!root || !isValidClientProp(prop)) return null;
    root.querySelector('.bk-prop-drawer-overlay')?.remove();

    const kindLabel = kindLabelForProp(prop);
    let isDismissed = Boolean(dismissed);
    const close = () => {
        overlay.remove();
        document.removeEventListener('keydown', onKeyDown);
        if (triggerButton && typeof triggerButton.focus === 'function' && triggerButton.isConnected) {
            triggerButton.focus();
        }
    };
    const onKeyDown = (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
        }
    };

    const dismissBtn = createEl('button', {
        type: 'button',
        class: 'bk-btn bk-btn-ghost bk-prop-dismiss-btn',
        text: isDismissed ? 'Show on stage' : 'Hide from stage',
        onclick: () => {
            isDismissed = !isDismissed;
            dismissBtn.textContent = isDismissed ? 'Show on stage' : 'Hide from stage';
            onToggleDismiss?.(isDismissed);
        },
    });

    const closeBtn = createEl('button', {
        type: 'button',
        class: 'bk-btn bk-btn-primary bk-prop-close-btn',
        text: 'Close',
        onclick: close,
    });

    const card = renderStagePropSurface(prop, { plain, preview: false, compact: false });
    const dialog = createEl('div', {
        class: 'bk-prop-drawer',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': `${kindLabel}: ${prop.title}`,
        tabindex: '-1',
    }, [
        createEl('div', { class: 'bk-prop-drawer-head' }, [
            createEl('span', { class: 'bk-kicker', text: kindLabel }),
            createEl('div', { class: 'bk-prop-drawer-title', role: 'heading', 'aria-level': '3', text: prop.title }),
        ]),
        card || createEl('p', { class: 'bk-prop-line', text: prop.title }),
        createEl('div', { class: 'bk-prop-drawer-actions' }, [dismissBtn, closeBtn]),
    ]);

    const overlay = createEl('div', {
        class: 'bk-prop-drawer-overlay',
        onclick: (event) => {
            if (event.target === overlay) close();
        },
    }, [dialog]);

    root.appendChild(overlay);
    document.addEventListener('keydown', onKeyDown);
    closeBtn.focus();
    return { close, overlay };
}

export function mountStagePropDock({ root, dock, stage, prop, plain = false, dismissedIds = null } = {}) {
    if (!dock) return;
    dock.replaceChildren();
    if (!isValidClientProp(prop)) {
        dock.hidden = true;
        delete dock.dataset.bkPropId;
        return;
    }
    const id = String(prop.id || prop.title);
    const isDismissed = Boolean(dismissedIds && dismissedIds.has(id));
    dock.hidden = false;
    dock.dataset.bkPropId = id;
    dock.dataset.bkPropKind = String(prop.kind || 'poster');
    dock.dataset.bkPropMode = plain ? 'plain' : 'show';

    let previewNode = null;
    if (!isDismissed) {
        previewNode = renderStagePropSurface(prop, { plain, preview: true });
        if (previewNode) {
            previewNode.setAttribute('aria-hidden', 'false');
            dock.appendChild(previewNode);
        }
    }

    const inspectBtn = createEl('button', {
        type: 'button',
        class: 'bk-btn bk-btn-ghost bk-prop-inspect-btn',
        'data-bk-prop-inspect': id,
        text: isDismissed ? `Reopen ${kindLabelForProp(prop).toLowerCase()}` : inspectLabelForProp(prop),
        onclick: () => {
            openStagePropDrawer({
                root,
                prop,
                plain,
                dismissed: Boolean(dismissedIds && dismissedIds.has(id)),
                triggerButton: inspectBtn,
                onToggleDismiss: (nextDismissed) => {
                    if (dismissedIds) {
                        if (nextDismissed) dismissedIds.add(id);
                        else dismissedIds.delete(id);
                    }
                    mountStagePropDock({ root, dock, stage, prop, plain, dismissedIds });
                },
            });
        },
    });

    dock.appendChild(inspectBtn);

    if (previewNode && stage && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
            if (!previewNode.isConnected) return;
            const overlaps = checkPreviewOverlap(previewNode, stage);
            previewNode.hidden = overlaps;
            if (overlaps) previewNode.dataset.bkPropHidden = 'overlap';
            else delete previewNode.dataset.bkPropHidden;
        });
    }
}

export function renderChronicleProp(prop, { plain = false } = {}) {
    if (!isValidClientProp(prop)) return null;
    return renderStagePropSurface(prop, { plain, preview: false, compact: true });
}
