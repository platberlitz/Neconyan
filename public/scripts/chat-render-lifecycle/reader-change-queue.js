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
 * @param {() => number} [options.getGeneration] The current chat generation.
 * @param {() => void} [options.onShiftApplied] Called after a held correction is applied.
 */
export function createChatReaderChangeQueue({
    isTouchScrollInMotion,
    runWhenTouchScrollStops,
    getScrollElement,
    getGeneration = () => 0,
    onShiftApplied = () => {},
}) {
    let pendingShift = 0;
    let shiftTicket = null;
    let pruneTicket = null;

    const isCurrent = ticket => ticket.generation === getGeneration();

    /**
     * Moves the chat by a height change above the reader: at once, or once a
     * touch scroll stops, since iOS drops scroll writes during a drag.
     * @param {number} delta
     */
    function shift(delta) {
        if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) return;
        if (!isTouchScrollInMotion()) {
            const element = getScrollElement();
            if (element) element.scrollTop += delta;
            return;
        }
        pendingShift += delta;
        if (shiftTicket) return;
        const ticket = { generation: getGeneration() };
        shiftTicket = ticket;
        runWhenTouchScrollStops(() => {
            if (shiftTicket !== ticket) return;
            const pending = pendingShift;
            pendingShift = 0;
            shiftTicket = null;
            if (!isCurrent(ticket)) return;
            const element = getScrollElement();
            if (element && Math.abs(pending) >= 0.5) element.scrollTop += pending;
            onShiftApplied();
        });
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
