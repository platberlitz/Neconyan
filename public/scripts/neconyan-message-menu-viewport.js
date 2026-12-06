/**
 * Keeps an inline message menu (the More actions under a chat message) inside
 * the chat scroller. The menu is not a floating popover: it grows in flow under
 * the message, so a menu near the top or the bottom of a short chat area can
 * start or end outside the visible chat. These helpers decide the height limit
 * for a menu taller than the chat area and the smallest scroll that shows all
 * of it. DOM work stays in `revealMessageMenu`; the maths are pure for tests.
 */

export const MESSAGE_MENU_EDGE_INSET_PX = 8;
export const MESSAGE_MENU_CLAMPED_CLASS = 'neconyan-menu-clamped';
export const MESSAGE_MENU_MAX_HEIGHT_PROPERTY = '--neconyan-menu-max-height';

/**
 * Decide whether a menu of `menuHeight` needs an internal scroll limit to fit a
 * chat area `viewportHeight` tall, leaving `inset` free above and below it.
 * @param {object} parts
 * @param {number} parts.menuHeight Full height of the menu as laid out.
 * @param {number} parts.viewportHeight Visible height of the chat area.
 * @param {number} [parts.inset] Free space to keep above and below the menu.
 * @returns {{ clamped: boolean, maxHeight: number | null }} `maxHeight` is the
 * height limit to apply, or null when the menu already fits.
 */
export function resolveMessageMenuFit({ menuHeight, viewportHeight, inset = MESSAGE_MENU_EDGE_INSET_PX }) {
    const available = Math.max(0, Math.floor(viewportHeight - inset * 2));
    if (!Number.isFinite(menuHeight) || !Number.isFinite(viewportHeight) || menuHeight <= available) {
        return { clamped: false, maxHeight: null };
    }

    return { clamped: true, maxHeight: available };
}

/**
 * Smallest `scrollTop` that brings a menu box fully inside the visible chat
 * box, keeping `inset` free at each edge. The chat cannot scroll past
 * `maxScrollTop`, so a menu that ends at the content's end sits flush there.
 * All boxes share one coordinate frame (for example `getBoundingClientRect`).
 * @param {object} parts
 * @param {number} parts.scrollTop The chat scroller's current scrollTop.
 * @param {number} parts.menuTop Top edge of the menu box.
 * @param {number} parts.menuBottom Bottom edge of the menu box.
 * @param {number} parts.viewportTop Top edge of the visible chat box.
 * @param {number} parts.viewportBottom Bottom edge of the visible chat box.
 * @param {number} parts.maxScrollTop Largest scrollTop the chat allows.
 * @param {number} [parts.inset] Free space to keep above and below the menu.
 * @returns {number} The scrollTop to apply; unchanged when the menu is already visible.
 */
export function resolveMessageMenuRevealScroll({
    scrollTop,
    menuTop,
    menuBottom,
    viewportTop,
    viewportBottom,
    maxScrollTop,
    inset = MESSAGE_MENU_EDGE_INSET_PX,
}) {
    let next = scrollTop;
    if (menuBottom > viewportBottom - inset) {
        next = scrollTop + (menuBottom - (viewportBottom - inset));
    }

    if (menuTop < viewportTop + inset) {
        next = Math.min(next, scrollTop - ((viewportTop + inset) - menuTop));
    }

    return Math.min(Math.max(0, next), Math.max(0, maxScrollTop));
}

/**
 * Reset a menu's scroll limit. Safe on a menu that was never limited.
 * @param {Element} menu The inline menu element.
 */
export function resetMessageMenuViewport(menu) {
    if (!menu?.classList || !menu.style) {
        return;
    }

    menu.classList.remove(MESSAGE_MENU_CLAMPED_CLASS);
    menu.style.removeProperty(MESSAGE_MENU_MAX_HEIGHT_PROPERTY);
}

/**
 * Limit a menu taller than the chat area and scroll the chat the smallest
 * amount that shows the menu. Nothing changes when the menu already fits and
 * is fully visible.
 * @param {Element} menu The inline menu element, already displayed.
 * @param {Element} scroller The chat scroller (`#chat`).
 * @param {object} [options]
 * @param {number} [options.inset] Free space to keep above and below the menu.
 * @param {(nextScrollTop: number) => void} [options.onScroll] Called with the
 * new scrollTop before it is written, so the caller can mark the scroll as
 * programmatic.
 * @returns {{ clamped: boolean, scrolled: boolean, scrollTop: number }} What changed.
 */
export function revealMessageMenu(menu, scroller, { inset = MESSAGE_MENU_EDGE_INSET_PX, onScroll } = {}) {
    if (!menu?.isConnected || !scroller?.isConnected || typeof menu.getBoundingClientRect !== 'function') {
        return { clamped: false, scrolled: false, scrollTop: 0 };
    }

    resetMessageMenuViewport(menu);
    const fit = resolveMessageMenuFit({ menuHeight: menu.getBoundingClientRect().height, viewportHeight: scroller.clientHeight, inset });
    if (fit.clamped) {
        menu.style.setProperty(MESSAGE_MENU_MAX_HEIGHT_PROPERTY, `${fit.maxHeight}px`);
        menu.classList.add(MESSAGE_MENU_CLAMPED_CLASS);
    }

    /* The limit changes the menu's box, so measure after applying it. */
    const menuRect = menu.getBoundingClientRect();
    const scrollTop = scroller.scrollTop;
    const maxScrollTop = scroller.scrollHeight - scroller.clientHeight;
    const viewportTop = scroller.getBoundingClientRect().top + scroller.clientTop;
    const nextScrollTop = resolveMessageMenuRevealScroll({
        scrollTop,
        menuTop: menuRect.top,
        menuBottom: menuRect.bottom,
        viewportTop,
        viewportBottom: viewportTop + scroller.clientHeight,
        maxScrollTop,
        inset,
    });

    const scrolled = Math.abs(nextScrollTop - scrollTop) > 0.5;
    if (scrolled) {
        onScroll?.(nextScrollTop);
        scroller.scrollTop = nextScrollTop;
    }

    return { clamped: fit.clamped, scrolled, scrollTop: scroller.scrollTop };
}
