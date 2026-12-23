/** What a prompt list row is called before and after a redraw. */
function rowKey(row) {
    const { sectionId, pmIdentifier } = row.dataset ?? {};
    if (row.classList?.contains('bpt-section-row')) return sectionId ? `section:${sectionId}` : '';
    return pmIdentifier ? `prompt:${pmIdentifier}` : '';
}

function isScroller(element) {
    return element.scrollHeight > element.clientHeight && /auto|scroll|overlay/.test(getComputedStyle(element).overflowY);
}

function ancestorsOf(element) {
    const ancestors = [];
    for (let node = element?.parentElement; node; node = node.parentElement) ancestors.push(node);
    return ancestors;
}

/** The rows on screen with their positions: the one in use first, then from top to bottom. */
function visibleRows(list, used) {
    let top = 0;
    let bottom = window.innerHeight;
    for (const scroller of [list, ...ancestorsOf(list)].filter(isScroller)) {
        const rect = scroller.getBoundingClientRect();
        top = Math.max(top, rect.top);
        bottom = Math.min(bottom, rect.bottom);
    }
    const rows = [];
    for (const row of list.children) {
        const key = rowKey(row);
        const rect = key && row.getBoundingClientRect();
        if (!rect || !rect.height || rect.bottom <= top || rect.top >= bottom) continue;
        const rank = key === used ? 0 : row.contains(document.activeElement) ? 1 : 2;
        rows.push({ key, top: rect.top, rank });
    }
    return rows.sort((a, b) => a.rank - b.rank || a.top - b.top);
}

/**
 * Remembers where a prompt list is on screen, just before its rows are redrawn.
 * Call the result straight after the redraw, before the browser paints.
 * @param {HTMLElement | null | undefined} list
 * @param {{ rows?: boolean, used?: string }} [options] rows: false when the new rows are not the same ones.
 * used: the row pressed last, as 'prompt:<id>' or 'section:<id>'. It is the first choice to keep still.
 * @returns {(newList?: HTMLElement | null) => void}
 */
export function holdScrollPlace(list, { rows = true, used = '' } = {}) {
    if (!list?.isConnected) return () => {};
    const listScroll = list.scrollTop;
    const scrolls = ancestorsOf(list).map(element => ({ element, scrollTop: element.scrollTop }));
    const places = rows ? visibleRows(list, used) : [];

    return (newList = list) => {
        if (!newList?.isConnected) return;
        for (const { element, scrollTop } of [{ element: newList, scrollTop: listScroll }, ...scrolls]) {
            // Setting even the same value stops a phone's momentum scroll.
            if (element.scrollTop !== scrollTop) element.scrollTop = scrollTop;
        }
        const newRows = new Map([...newList.children].map(row => [rowKey(row), row]));
        const place = places.find(({ key }) => newRows.get(key)?.getClientRects().length);
        if (!place) return;
        const moved = newRows.get(place.key).getBoundingClientRect().top - place.top;
        if (Math.abs(moved) < 1) return;
        const scroller = [newList, ...ancestorsOf(newList)].find(isScroller);
        if (scroller) scroller.scrollTop += moved;
    };
}

/**
 * Runs a change that may show, hide or resize things above a control, and keeps that control where it is on screen.
 * @param {Element} control
 * @param {() => void} change
 */
export function keepInPlace(control, change) {
    const top = control.getBoundingClientRect().top;
    change();
    const moved = control.getBoundingClientRect().top - top;
    if (Math.abs(moved) < 1) return;
    const scroller = ancestorsOf(control).find(isScroller);
    if (scroller) scroller.scrollTop += moved;
}
