/**
 * How far to move the chat for a block that resized while the reader scrolls:
 * the full change when the block sat wholly above the chat's top edge before
 * the change, nothing when the reader can see part of it.
 * @param {{ bottom: number, height: number }} rect The block's rectangle after the change.
 * @param {number} previousHeight The block's height before the change.
 * @param {number} chatTop The chat's top edge.
 * @returns {number}
 */
export function getResizeShiftAboveReader(rect, previousHeight, chatTop) {
    if (!rect || !Number.isFinite(previousHeight) || !Number.isFinite(chatTop)) return 0;
    const delta = rect.height - previousHeight;
    if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) return 0;
    const edge = chatTop + 0.5;
    if (rect.bottom <= edge) return delta;
    // A block that grew past the top edge was wholly above the reader before.
    if (delta > 0 && rect.bottom - delta <= edge) return delta;
    return 0;
}

/**
 * Holds scroll corrections and row pruning that must wait for a touch scroll
 * to stop, and drops them when the chat they were made for is gone.
 * @param {object} options
 * @param {() => boolean} options.isTouchScrollInMotion True while a touch drag or its momentum moves the chat.
 * @param {(callback: () => void) => void} options.runWhenTouchScrollStops Runs the callback once the touch scroll stops.
 * @param {() => (HTMLElement|null|undefined)} options.getScrollElement The chat scroller.
 * @param {() => (number|string)} [options.getGeneration] The current chat generation.
 * @param {() => void} [options.onProgrammaticScroll] Called just before writing scrollTop so app shifts are not treated as user scroll.
 * @param {() => void} [options.onShiftApplied] Called after a held correction is applied.
 */
export function createChatReaderChangeQueue({
    isTouchScrollInMotion,
    runWhenTouchScrollStops,
    getScrollElement,
    getGeneration = () => 0,
    onProgrammaticScroll = () => {},
    onShiftApplied = () => {},
}) {
    let pendingShift = 0;
    let shiftTicket = null;
    let pruneTicket = null;
    let fractionalRemainder = 0;
    let lastScrollTop = null;
    let lastGeneration = null;
    let shiftRetries = 0;

    const isCurrent = ticket => ticket.generation === getGeneration();

    function applyScrollDelta(element, delta) {
        const generation = getGeneration();
        const before = element.scrollTop;
        if (generation !== lastGeneration || lastScrollTop === null || Math.abs(before - lastScrollTop) > 1) {
            fractionalRemainder = 0;
        }
        const total = delta + fractionalRemainder;
        if (Math.abs(total) < 0.5) {
            fractionalRemainder = total;
            lastScrollTop = before;
            lastGeneration = generation;
            return true;
        }
        const target = before + total;
        onProgrammaticScroll();
        element.scrollTop = target;
        const actual = element.scrollTop;
        const remainder = target - actual;
        // Drop the carry when scrollTop clamped at the top or bottom edge.
        fractionalRemainder = Math.abs(remainder) <= 1 ? remainder : 0;
        lastScrollTop = actual;
        lastGeneration = generation;
        const clampedAtTop = target <= 0 && actual <= 0.5;
        const maxScroll = element.scrollHeight - element.clientHeight;
        const clampedAtBottom = Number.isFinite(maxScroll) && target >= maxScroll && actual >= maxScroll - 0.5;
        // iOS ignores scroll writes during a touch drag or its momentum. A write
        // that moved nothing (and was not already clamped at an edge) was dropped,
        // so keep the delta for another try instead of losing the reader's place.
        return clampedAtTop || clampedAtBottom || Math.abs(actual - before) >= 0.5 || Math.abs(remainder) <= 1;
    }

    /** Waits for the touch scroll to stop, then applies whatever was held. */
    function queuePendingShift() {
        if (shiftTicket) return;
        const ticket = { generation: getGeneration() };
        shiftTicket = ticket;
        runWhenTouchScrollStops(() => {
            if (shiftTicket !== ticket) return;
            shiftTicket = null;
            if (!isCurrent(ticket)) {
                pendingShift = 0;
                return;
            }
            const pending = pendingShift;
            const element = getScrollElement();
            const applied = !element || Math.abs(pending) < 0.01 ? true : applyScrollDelta(element, pending);
            if (!applied && shiftRetries < 2) {
                shiftRetries += 1;
                queuePendingShift();
                return;
            }
            pendingShift = 0;
            shiftRetries = 0;
            onShiftApplied();
        });
    }

    /**
     * Moves the chat by a height change above the reader: at once, or once a
     * touch scroll stops, since iOS drops scroll writes during a drag.
     * @param {number} delta
     * @param {object} [options]
     * @param {boolean} [options.immediate] Apply now: no drag or momentum is moving the chat, and the
     * delta was measured from the reader's place as it is, so held corrections are already in it.
     */
    function shift(delta, { immediate = false } = {}) {
        if (!Number.isFinite(delta)) return;
        if (immediate) pendingShift = 0;
        if (Math.abs(delta) < 0.01) return;
        if (immediate || !isTouchScrollInMotion()) {
            const element = getScrollElement();
            if (element) {
                const applied = applyScrollDelta(element, delta);
                // A resting finger can still make iOS ignore the write; hold the
                // correction for the end of the gesture rather than losing it.
                if (!applied && isTouchScrollInMotion()) {
                    pendingShift += delta;
                    shiftRetries = 0;
                    queuePendingShift();
                }
            }
            return;
        }
        pendingShift += delta;
        shiftRetries = 0;
        queuePendingShift();
    }

    /**
     * Runs a prune once the touch scroll stops; one at a time.
     * @param {() => void} prune
     */
    function deferPrune(prune) {
        if (pruneTicket) return;
        const ticket = { generation: getGeneration() };
        pruneTicket = ticket;
        runWhenTouchScrollStops(() => {
            if (pruneTicket !== ticket) return;
            pruneTicket = null;
            if (isCurrent(ticket)) prune();
        });
    }

    /** Forgets held work; the chat it was for has been cleared or replaced. */
    function cancel() {
        pendingShift = 0;
        shiftTicket = null;
        pruneTicket = null;
        shiftRetries = 0;
        fractionalRemainder = 0;
        lastScrollTop = null;
        lastGeneration = null;
    }

    return {
        shift,
        deferPrune,
        cancel,
        get pendingShift() {
            return pendingShift;
        },
    };
}
