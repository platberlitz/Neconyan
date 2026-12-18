/* Safe stage props: text-only nodes, never innerHTML; fails closed to plain text. */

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
    if (!sourceNode?.childNodes) return out;
    const appendText = (raw) => {
        const text = String(raw || '');
        if (!text) return;
        budget.nodes += 1;
        out.appendChild(doc.createTextNode(text));
    };
    for (const child of Array.from(sourceNode.childNodes)) {
        if (budget.nodes >= STAGE_PROP_LIMITS.maxNodes) break;
        if (child.nodeType === 3) {
            appendText(child.nodeValue);
            continue;
        }
        if (child.nodeType !== 1) continue;
        const tag = String(child.tagName || '').toLowerCase();
        if (!ALLOWED_TAG_SET.has(tag) || depth >= STAGE_PROP_LIMITS.maxDepth) {
            appendText(child.textContent);
            continue;
        }
        budget.nodes += 1;
        const node = doc.createElement(tag);
        if (tag !== 'br') node.appendChild(cloneSafeNodes(child, doc, budget, depth + 1));
        out.appendChild(node);
    }
    return out;
}

export function buildSafeBlockNodes(rawText, { plain = false, win = typeof window !== 'undefined' ? window : null, doc = typeof document !== 'undefined' ? document : null } = {}) {
    if (!doc) return null;
    const frag = doc.createDocumentFragment();
    const source = String(rawText || '');
    if (!source) return frag;
    const purify = plain ? null : getIsolatedPurify(win);
    if (purify) {
        try {
            const sanitized = purify.sanitize(source, PURIFY_CONFIG);
            if (sanitized?.childNodes) return cloneSafeNodes(sanitized, doc, { nodes: 0 }, 0);
        } catch {
            // Fall through to plain text.
        }
    }
    const clean = stripStagePropMarkup(source);
    if (clean) frag.appendChild(doc.createTextNode(clean));
    return frag;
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

const dockObservers = new WeakMap();
const BLOCKER_SEL = '.bk-stage-plate,.bk-actor-slot,.bk-ruling,.bk-choices,.bk-bubble,.bk-reply-bar,.bk-pager-bar';

function checkPreviewOverlap(previewNode, stageNode) {
    if (!previewNode || !stageNode || previewNode.hidden) return false;
    const pRect = previewNode.getBoundingClientRect();
    if (!pRect.width || !pRect.height) return false;
    const sRect = stageNode.getBoundingClientRect();
    if (sRect.height > 0 && pRect.bottom > sRect.bottom - 2) return true;
    const scope = stageNode.closest?.('.bk-left') || stageNode.parentElement || stageNode;
    for (const el of scope.querySelectorAll(BLOCKER_SEL)) {
        if (el.hidden || el.closest('.bk-prop-dock')) continue;
        const page = el.closest?.('.bk-page');
        if (page && page.dataset?.bkActive !== 'true') continue;
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height) continue;
        if (sRect.width > 0 && (b.right <= sRect.left || b.left >= sRect.right)) continue;
        const target = el.classList.contains('bk-actor-slot')
            ? { left: b.left, right: b.right, top: b.top, bottom: b.top + b.height * 0.52, width: b.width, height: b.height * 0.52 }
            : b;
        if (rectsOverlap(pRect, target, 4)) return true;
    }
    return false;
}

function layoutDock(dock, previewNode, inspectBtn, stage) {
    if (!dock?.isConnected || !stage) return;
    dock.style.removeProperty('inset-block-start');
    const sRect = stage.getBoundingClientRect();
    const plate = stage.querySelector('.bk-stage-plate:not([hidden])');
    if (plate && sRect.height > 0) {
        const pr = plate.getBoundingClientRect();
        const dr = dock.getBoundingClientRect();
        const br = inspectBtn?.getBoundingClientRect?.() || dr;
        if (pr.width > 0 && pr.height > 0 && (rectsOverlap(dr, pr, 4) || rectsOverlap(br, pr, 4))) {
            const top = Math.ceil(pr.bottom - sRect.top + 8);
            if (top > 0) dock.style.insetBlockStart = `${top}px`;
        }
    }
    if (previewNode?.isConnected) {
        previewNode.hidden = false;
        const hit = checkPreviewOverlap(previewNode, stage)
            || Boolean(inspectBtn?.isConnected && checkPreviewOverlap(inspectBtn, stage));
        previewNode.hidden = hit;
        if (hit) previewNode.dataset.bkPropHidden = 'overlap';
        else delete previewNode.dataset.bkPropHidden;
    }
}

export function openStagePropDrawer({ root, prop, plain = false, dismissed = false, onToggleDismiss, triggerButton, onLead = null } = {}) {
    if (!root || !isValidClientProp(prop)) return null;
    root.querySelector('.bk-prop-drawer-overlay')?.remove();

    const kindLabel = kindLabelForProp(prop);
    let isDismissed = Boolean(dismissed);
    const close = () => {
        watcher?.disconnect();
        frameApi?.destroy();
        frameApi = null;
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
        hidden: typeof onToggleDismiss !== 'function',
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
    // A clue tied to a lead (sourceId) opens that lead in the Journal's Leads list.
    const leadBtn = typeof onLead === 'function' && prop.sourceId
        ? createEl('button', {
            type: 'button',
            class: 'bk-btn bk-btn-ghost bk-prop-lead-btn',
            text: 'Open lead',
            onclick: () => {
                triggerButton = null;
                close();
                onLead(prop.sourceId);
            },
        })
        : null;

    const card = renderStagePropSurface(prop, { plain, preview: false, compact: false })
        || createEl('p', { class: 'bk-prop-line', text: prop.title });
    const body = createEl('div', { class: 'bk-prop-drawer-body' }, [card]);
    const canStyle = () => Boolean(prop.design) && root.dataset.bkStyledObjects !== 'off';
    let styledView = !plain;
    let frameApi = null;
    const viewBtn = createEl('button', {
        type: 'button',
        class: 'bk-btn bk-btn-ghost bk-prop-view-btn',
        onclick: () => {
            styledView = !styledView;
            drawView();
        },
    });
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
        body,
        createEl('div', { class: 'bk-prop-drawer-actions' }, [leadBtn, viewBtn, dismissBtn, closeBtn].filter(Boolean)),
    ]);

    function drawView() {
        const styled = styledView && canStyle();
        viewBtn.hidden = !canStyle();
        viewBtn.textContent = styled ? 'Plain text' : 'Styled view';
        dialog.dataset.bkPropView = styled ? 'styled' : 'plain';
        if (!styled) {
            frameApi?.destroy();
            frameApi = null;
            card.hidden = false;
            return;
        }
        if (frameApi) return;
        import('./prop-frame.js').then((mod) => {
            if (!overlay.isConnected || frameApi || !(styledView && canStyle())) return;
            const reducedMotion = root.dataset.bkMotion === 'off'
                || document.body.classList.contains('reduced-motion')
                || Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
            frameApi = mod.createPropFrame({ prop, design: prop.design, kindLabel, reducedMotion });
            if (!frameApi) {
                viewBtn.hidden = true;
                dialog.dataset.bkPropView = 'plain';
                return;
            }
            card.hidden = true;
            body.append(frameApi.frame);
        }).catch(() => {
            viewBtn.hidden = true;
            dialog.dataset.bkPropView = 'plain';
        });
    }

    const watcher = typeof MutationObserver === 'function'
        ? new MutationObserver(() => drawView())
        : null;

    const overlay = createEl('div', {
        class: 'bk-prop-drawer-overlay',
        onclick: (event) => {
            if (event.target === overlay) close();
        },
    }, [dialog]);

    root.appendChild(overlay);
    watcher?.observe(root, { attributes: true, attributeFilter: ['data-bk-styled-objects'] });
    drawView();
    document.addEventListener('keydown', onKeyDown);
    closeBtn.focus();
    return { close, overlay };
}

export function mountStagePropDock({ root, dock, stage, prop, plain = false, dismissedIds = null, onLead = null } = {}) {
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
                onLead,
                onToggleDismiss: (nextDismissed) => {
                    if (dismissedIds) {
                        if (nextDismissed) dismissedIds.add(id);
                        else dismissedIds.delete(id);
                    }
                    mountStagePropDock({ root, dock, stage, prop, plain, dismissedIds, onLead });
                },
            });
        },
    });

    dock.appendChild(inspectBtn);

    dockObservers.get(dock)?.();
    dockObservers.delete(dock);

    if (stage && typeof requestAnimationFrame === 'function') {
        let raf = 0;
        const schedule = () => {
            if (raf) return;
            raf = requestAnimationFrame(() => {
                raf = 0;
                layoutDock(dock, previewNode, inspectBtn, stage);
            });
        };
        schedule();
        const scope = stage.closest?.('.bk-left') || stage.parentElement || stage;
        const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
        if (ro) {
            ro.observe(stage);
            if (scope && scope !== stage) ro.observe(scope);
            const ms = scope?.querySelector('.bk-manuscript');
            if (ms) ro.observe(ms);
        }
        dockObservers.set(dock, () => {
            if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
            ro?.disconnect();
        });
    }
}

export function renderChronicleProp(prop, { plain = false } = {}) {
    if (!isValidClientProp(prop)) return null;
    return renderStagePropSurface(prop, { plain, preview: false, compact: true });
}
