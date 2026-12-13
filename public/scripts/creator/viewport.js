/** A same-section redraw must not move the drawer or close the user's disclosures. */
export function rememberCreatorViewport(host) {
    const positions = [];
    for (let node = host; node; node = node.parentElement) positions.push([node, node.scrollTop, node.scrollLeft]);
    const details = [...host.querySelectorAll('details')].map(node => node.open);
    const navLeft = host.querySelector('.creator-sections')?.scrollLeft ?? 0;
    let applied = null;
    const restore = () => {
        host.querySelectorAll('details').forEach((node, index) => { if (details[index] !== undefined) node.open = details[index]; });
        const nav = host.querySelector('.creator-sections');
        if (nav) nav.scrollLeft = navLeft;
        for (const [node, top, left] of positions) { node.scrollTop = top; node.scrollLeft = left; }
        applied = positions.map(([node]) => [node.scrollTop, node.scrollLeft]);
    };
    /** Content that arrives later restores the place only while the reader has not scrolled in the meantime. */
    restore.settle = () => {
        // Chromium can return a clamped box to the remembered place by itself once content grows, which is not the reader.
        const moved = (now, [top, left], wanted) => (now[0] !== top && now[0] !== wanted[0]) || (now[1] !== left && now[1] !== wanted[1]);
        if (applied && positions.some(([node, top, left], index) => moved([node.scrollTop, node.scrollLeft], applied[index], [top, left]))) return false;
        restore();
        return true;
    };
    return restore;
}

const SCROLLING = new Set(['auto', 'scroll', 'overlay']);
// Scroll positions are whole pixels (WebKit rounds down), so what a correction could not scroll joins the next one,
// whichever part of the page made it: the header and the live output move the same reader.
const unscrolled = new WeakMap();

/**
 * Output that appears, grows or goes away at the top of `container` leaves the text below it where the reader sees it.
 * Safari before 27 has no scroll anchoring, and other browsers skip it when the view starts above `container`.
 */
export function keepCreatorPlace(container, skip, change) {
    const anchor = [...container.children].find(node => !node.matches(skip) && node.getClientRects().length);
    const before = anchor?.getBoundingClientRect().top;
    const doc = container.ownerDocument;
    // Checked before the change, which can clamp the scroll position when the page gets shorter.
    const carried = unscrolled.get(doc);
    const rest = carried && carried.node.scrollTop === carried.top ? carried.rest : 0;
    change();
    if (before === undefined || !anchor.isConnected) return;
    let shift = anchor.getBoundingClientRect().top - before;
    // Browser scroll anchoring may already have kept the place.
    if (Math.abs(shift) < 1) return;
    const scrollers = [];
    let bottom = doc.defaultView.innerHeight;
    for (let node = container.parentElement; node; node = node.parentElement) {
        if (node !== doc.scrollingElement && !SCROLLING.has(getComputedStyle(node).overflowY)) continue;
        scrollers.push(node);
        if (node !== doc.scrollingElement) bottom = Math.min(bottom, node.getBoundingClientRect().bottom);
    }
    // A change below the view moves nothing the reader can see.
    if (before >= bottom) return;
    shift += rest;
    unscrolled.delete(doc);
    for (const node of scrollers) {
        const top = node.scrollTop;
        node.scrollTop = top + shift;
        shift -= node.scrollTop - top;
        if (Math.abs(shift) < 1) {
            unscrolled.set(doc, { node, top: node.scrollTop, rest: shift });
            return;
        }
    }
}

const FOCUSABLE = 'button, input, textarea, select, summary, a[href], [tabindex]:not([tabindex="-1"])';

function focusName(node) {
    // Catelier data attributes name a control even when its caption changes, such as Lock for AI.
    const data = Object.entries(node.dataset).filter(([key]) => key.startsWith('creator') && key !== 'creatorText').map(([key, value]) => `${key}=${value}`).join('&');
    if (data) return `${node.tagName}|${data}`;
    const label = node.labels?.[0]?.textContent || node.getAttribute('aria-label') || (node.matches('button, summary, a') ? node.textContent : '') || '';
    return `${node.tagName}||${label.trim()}`;
}

/** A redraw replaces every control, so keyboard focus returns to the matching control instead of the page. */
export function rememberCreatorFocus(host, { samePlace = false } = {}) {
    const doc = host.ownerDocument;
    const active = doc.activeElement;
    if (!(active instanceof HTMLElement) || active === host || !host.contains(active)) return () => false;
    const name = focusName(active);
    const all = [...host.querySelectorAll(FOCUSABLE)];
    const occurrence = all.filter(node => focusName(node) === name).indexOf(active);
    const position = all.indexOf(active);
    const selection = typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
    return () => {
        const current = doc.activeElement;
        if (current && current !== doc.body && current !== doc.documentElement && current.isConnected) return current !== active && host.contains(current);
        const nodes = [...host.querySelectorAll(FOCUSABLE)];
        const peers = nodes.filter(node => focusName(node) === name);
        // An unchanged section keeps its order, so the same place wins; otherwise the same name does.
        const placed = samePlace && nodes[position] && focusName(nodes[position]) === name ? nodes[position] : undefined;
        const target = placed ?? peers[occurrence] ?? (samePlace ? nodes[position] : undefined);
        if (!target || target.disabled || target.hidden || !target.getClientRects().length) return false;
        target.focus({ preventScroll: true });
        if (selection && typeof target.selectionStart === 'number' && target.value.length >= selection[1]) {
            try { target.setSelectionRange(...selection); } catch { /* Some input types have no caret. */ }
        }
        return doc.activeElement === target;
    };
}

/**
 * Computes logical placement and max width for a `.creator-info-tip` so it stays
 * inside both its bounding card and the viewport, with the pointer arrow on `center`.
 */
export function computeCreatorTipPlacement({ bounds, anchor, center, tipWidth, viewportWidth, rtl = false, pad = 8, preferredLead = 24, arrowInset = 12 }) {
    const safeViewportWidth = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : bounds.right;
    const viewportMin = pad;
    const viewportMax = Math.max(viewportMin, safeViewportWidth - pad);
    const rawMinLeft = Math.max(bounds.left + pad, viewportMin);
    const rawMaxRight = Math.min(bounds.right - pad, viewportMax);
    const degenerate = rawMaxRight <= rawMinLeft;
    const minLeft = degenerate ? viewportMin : rawMinLeft;
    const maxRight = degenerate ? viewportMax : rawMaxRight;
    const available = Math.max(0, Math.floor(maxRight - minLeft));
    const maxInlineSize = available > 0 && tipWidth > available ? available : null;
    const width = maxInlineSize ?? tipWidth;
    const preferredLeft = rtl ? center + preferredLead - width : center - preferredLead;
    const left = Math.max(minLeft, Math.min(preferredLeft, Math.max(minLeft, maxRight - width)));
    const insetInlineStart = Math.round(rtl ? anchor.right - (left + width) : left - anchor.left);
    const rawArrow = Math.round(rtl ? (left + width) - center : center - left);
    const arrow = Math.max(arrowInset, Math.min(rawArrow, Math.max(arrowInset, Math.round(width) - arrowInset)));
    return { insetInlineStart, arrow, maxInlineSize };
}

/** Positions an open `.creator-info-tip` relative to its `.creator-format-info` wrapper. */
export function positionCreatorInfoTip(wrap, toggle, tip) {
    if (!wrap || !toggle || !tip) return;
    const doc = wrap.ownerDocument;
    const view = doc?.defaultView;
    tip.style.removeProperty('max-inline-size');
    const container = wrap.closest('fieldset, .creator-reference-lore, .creator-content') ?? wrap.parentElement ?? wrap;
    const bounds = container.getBoundingClientRect();
    const anchor = wrap.getBoundingClientRect();
    const toggleRect = toggle.getBoundingClientRect();
    const center = toggleRect.left + toggleRect.width / 2;
    const viewportWidth = doc?.documentElement?.clientWidth || view?.innerWidth || bounds.right;
    const rtl = view?.getComputedStyle?.(wrap)?.direction === 'rtl';
    let placement = computeCreatorTipPlacement({ bounds, anchor, center, tipWidth: tip.offsetWidth, viewportWidth, rtl });
    if (placement.maxInlineSize !== null) {
        tip.style.maxInlineSize = `${placement.maxInlineSize}px`;
        placement = computeCreatorTipPlacement({ bounds, anchor, center, tipWidth: tip.offsetWidth, viewportWidth, rtl });
    }
    tip.style.insetInlineStart = `${placement.insetInlineStart}px`;
    tip.style.setProperty('--creator-tip-arrow', `${placement.arrow}px`);
}
