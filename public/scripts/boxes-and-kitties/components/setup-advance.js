/**
 * Smooth, non-intrusive auto-scroll for Setup and Scenario creation.
 * Only advances on explicit user activations (`origin: 'activate'`) for
 * not-yet-completed choices, cancels immediately on any user touch, wheel,
 * pointer or navigation key, honours reduced motion, and never scrolls the
 * document window outside `#bk-root`.
 */

const USER_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export function prefersReducedMotion() {
    if (globalThis.document?.body?.classList?.contains?.('reduced-motion')) return true;
    return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

function isScrollableY(node) {
    if (!node || typeof node.scrollHeight !== 'number' || typeof node.clientHeight !== 'number') return false;
    if (node.scrollHeight <= node.clientHeight + 1) return false;
    const style = globalThis.getComputedStyle?.(node);
    const overflowY = style?.overflowY || node.style?.overflowY || '';
    if (overflowY) return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
    return node.id === 'bk-root';
}

export function findScrollOwner(target, boundary = null) {
    const limit = boundary?.closest?.('#bk-root') || boundary || globalThis.document?.getElementById?.('bk-root') || null;
    let cursor = target?.parentElement || null;
    while (cursor) {
        if (isScrollableY(cursor)) return cursor;
        if (cursor === limit) break;
        if (cursor === globalThis.document?.body || cursor === globalThis.document?.documentElement) return null;
        cursor = cursor.parentElement;
    }
    if (limit && isScrollableY(limit)) return limit;
    return null;
}

function isHidden(node) {
    if (!node) return true;
    if (node.hidden) return true;
    if (typeof node.closest === 'function' && node.closest('[hidden]')) return true;
    return false;
}

function computeTargetTop(container, target, margin) {
    const containerRect = container.getBoundingClientRect?.();
    const targetRect = target.getBoundingClientRect?.();
    if (!containerRect || !targetRect) return null;
    const alreadyVisible = targetRect.top >= containerRect.top + margin
        && targetRect.bottom <= containerRect.bottom - margin;
    if (alreadyVisible) return null;
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const desired = container.scrollTop + (targetRect.top - containerRect.top) - Math.max(margin, 24);
    const clamped = Math.max(0, Math.min(maxTop, Math.round(desired)));
    return Math.abs(clamped - container.scrollTop) >= 4 ? clamped : null;
}

export function createSetupAdvance({ root = null, signal = null, reducedMotion = prefersReducedMotion } = {}) {
    const completed = new Set();
    let generation = 0;
    let pendingFrame = 0;
    let boundContainer = null;
    let lastAction = null;

    function cancel() {
        generation += 1;
        if (pendingFrame && typeof globalThis.cancelAnimationFrame === 'function') {
            globalThis.cancelAnimationFrame(pendingFrame);
        }
        pendingFrame = 0;
    }

    function onUserKey(event) {
        if (USER_KEYS.has(event?.key)) cancel();
    }

    function bindCancellation(container) {
        if (!container || container === boundContainer || typeof container.addEventListener !== 'function') return;
        boundContainer = container;
        const passive = signal ? { passive: true, signal } : { passive: true };
        container.addEventListener('wheel', cancel, passive);
        container.addEventListener('touchstart', cancel, passive);
        container.addEventListener('touchmove', cancel, passive);
        container.addEventListener('pointerdown', cancel, passive);
        container.addEventListener('keydown', onUserKey, signal ? { signal } : undefined);
    }

    if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', cancel, { once: true });
    }

    function resolveCandidates(target) {
        const list = Array.isArray(target) ? target : [target];
        const nodes = [];
        for (const item of list) {
            const node = typeof item === 'function' ? item() : item;
            if (node && !isHidden(node)) nodes.push(node);
        }
        return nodes;
    }

    function scrollContainerTo(container, top, instant) {
        const behavior = instant ? 'auto' : 'smooth';
        if (typeof container.scrollTo === 'function') {
            container.scrollTo({ top, behavior });
        } else {
            container.scrollTop = top;
        }
        lastAction = { top, behavior };
    }

    function reveal(target, { origin = 'programmatic', key = null, once = true, margin = 20 } = {}) {
        if (origin !== 'activate') return false;
        if (signal?.aborted) return false;
        if (key && once && completed.has(key)) return false;
        if (key) completed.add(key);

        const nodes = resolveCandidates(target);
        if (!nodes.length) return false;

        const boundary = typeof root === 'function' ? root() : root;
        let chosen = null;
        let container = null;
        let nextTop = null;
        for (const node of nodes) {
            const owner = findScrollOwner(node, boundary);
            if (!owner) continue;
            const top = computeTargetTop(owner, node, margin);
            if (top !== null) {
                chosen = node;
                container = owner;
                nextTop = top;
                break;
            }
        }
        if (!chosen || !container || nextTop === null) return false;
        bindCancellation(container);

        cancel();
        const token = generation;
        const instant = Boolean(reducedMotion());
        if (instant || typeof globalThis.requestAnimationFrame !== 'function') {
            scrollContainerTo(container, nextTop, true);
            return true;
        }

        pendingFrame = globalThis.requestAnimationFrame(() => {
            pendingFrame = 0;
            if (token !== generation || signal?.aborted) return;
            const liveTop = computeTargetTop(container, chosen, margin);
            if (liveTop === null) return;
            scrollContainerTo(container, liveTop, false);
        });
        return true;
    }

    function scrollStepTop(anchor) {
        if (signal?.aborted) return false;
        const node = resolveCandidates(anchor)[0] || null;
        if (!node) return false;
        const boundary = typeof root === 'function' ? root() : root;
        const container = findScrollOwner(node, boundary);
        if (!container || container.scrollTop <= 16) return false;
        bindCancellation(container);
        cancel();
        const containerRect = container.getBoundingClientRect?.();
        const nodeRect = node.getBoundingClientRect?.();
        const targetTop = containerRect && nodeRect
            ? Math.max(0, Math.round(container.scrollTop + (nodeRect.top - containerRect.top) - 12))
            : 0;
        if (targetTop >= container.scrollTop - 4) return false;
        scrollContainerTo(container, targetTop, Boolean(reducedMotion()));
        return true;
    }

    return Object.freeze({
        reveal,
        scrollStepTop,
        cancel,
        hasCompleted: key => completed.has(key),
        markCompleted: key => { if (key) completed.add(key); },
        reset: () => { cancel(); completed.clear(); lastAction = null; },
        lastAction: () => lastAction,
    });
}
