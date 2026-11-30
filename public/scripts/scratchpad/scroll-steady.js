// Keeps the Scratchpad message list steady while replies stream and the list redraws.

export const SCROLL_QUIET_MS = 180;
export const SCROLL_INPUT_WINDOW_MS = 3000;
export const SCROLL_SETTLE_MAX_WAIT_MS = 6000;

const trackers = new WeakMap();
const INPUT_EVENTS = ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'wheel'];

/**
 * Watches touch and wheel input on a scroller so automatic scrolling can wait for the reader.
 * A finger on the list, or scroll events still arriving within a moment of recent input (momentum), counts as moving.
 * @param {HTMLElement} element Scroll container.
 * @param {{ now?: () => number }} [options]
 */
export function trackScrollMotion(element, { now = () => Date.now() } = {}) {
    if (trackers.has(element)) return trackers.get(element);
    let touchActive = false;
    let lastInputAt = -Infinity;
    let lastScrollAt = -Infinity;
    let ownScrollTop = null;
    const onInput = event => {
        lastInputAt = now();
        if (event.type === 'touchstart') touchActive = true;
        if (event.type === 'touchend' || event.type === 'touchcancel') touchActive = (event.touches?.length ?? 0) > 0;
    };
    const onScroll = () => {
        // The scroll event that follows our own pin or correction is not the reader moving.
        if (ownScrollTop !== null && Math.abs(element.scrollTop - ownScrollTop) < 1) {
            ownScrollTop = null;
            return;
        }
        ownScrollTop = null;
        lastScrollAt = now();
    };
    for (const type of INPUT_EVENTS) element.addEventListener(type, onInput, { passive: true, capture: true });
    element.addEventListener('scroll', onScroll, { passive: true });
    const tracker = {
        inMotion(at = now()) {
            if (touchActive) return true;
            return at - lastInputAt < SCROLL_INPUT_WINDOW_MS && at - lastScrollAt < SCROLL_QUIET_MS;
        },
        noteOwnScroll() {
            ownScrollTop = element.scrollTop;
        },
    };
    trackers.set(element, tracker);
    return tracker;
}

/** Whether the reader is touching or flinging this scroller. */
export function isScrollInMotion(element) {
    return Boolean(element && trackers.get(element)?.inMotion());
}

/** Sets scrollTop without the resulting scroll event counting as reader movement. */
export function setOwnScrollTop(element, top) {
    element.scrollTop = top;
    trackers.get(element)?.noteOwnScroll();
}

function anchorRows(list) {
    return [...list.children].filter(child => child.dataset?.messageId);
}

/**
 * Records the first message row the reader can see and how far its top sits from the top of the list.
 * @param {HTMLElement} list Scroll container whose children carry data-message-id.
 * @returns {{ id: string, offset: number } | null}
 */
export function captureScrollAnchor(list) {
    if (!list) return null;
    const top = list.getBoundingClientRect().top;
    for (const row of anchorRows(list)) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom > top) return { id: row.dataset.messageId, offset: rect.top - top };
    }
    return null;
}

/**
 * Puts the anchored message back where the reader saw it, after the list was redrawn or content above it changed.
 * Measures after layout, so a browser that already anchored natively gets no second correction.
 * @returns {boolean} False when the anchored message is gone and the caller should fall back.
 */
export function restoreScrollAnchor(list, anchor) {
    if (!list || !anchor) return false;
    const row = anchorRows(list).find(child => child.dataset.messageId === anchor.id);
    if (!row) return false;
    const delta = row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(delta) >= 0.5) setOwnScrollTop(list, list.scrollTop + delta);
    return true;
}
