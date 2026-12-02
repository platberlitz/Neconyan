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
