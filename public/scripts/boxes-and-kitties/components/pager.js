import { button, clear, h } from '../ui.js';

function isReducedMotion() {
    if (typeof document !== 'undefined' && document.body?.classList?.contains('reduced-motion')) return true;
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
}

function isEditableTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

/** Shared scroll-snap pager. */
export function createPager({
    label = 'Pages',
    items = [],
    startIndex = 0,
    lazy = false,
    showDots = true,
    prevLabel = 'Previous',
    nextLabel = 'Next',
    extraControls = [],
    onChange,
    className = '',
    bindKeys = false,
} = {}) {
    let entries = Array.isArray(items) ? items : [];
    let active = 0;
    let slides = [];
    let dots = [];
    let rafId = 0;
    let programmatic = false;
    let settleTimer = null;
    let touched = -1e9;
    const touch = (e, t = e.type, n = Date.now()) => { if (t === 'touchend' ? n - touched < 1500 : t !== 'keydown' || e.target === track) touched = n; };
    const inputs = ['touchmove', 'touchend', 'wheel', 'keydown'];

    const track = h('div', {
        class: 'bk-pages',
        role: 'region',
        'aria-label': label,
        tabindex: '0',
    });

    const prevBtn = button(prevLabel, {
        className: 'bk-pager-prev',
        iconName: 'fa-chevron-left',
        onclick: () => prev(),
    });
    const nextBtn = button(nextLabel, {
        className: 'bk-pager-next',
        iconName: 'fa-chevron-right',
        onclick: () => next(),
    });
    const counter = h('span', { class: 'bk-pager-counter bk-num', text: '1 / 1' });
    const dotsBox = h('div', { class: 'bk-pager-dots', 'aria-hidden': 'true' });
    const extrasBox = h('div', { class: 'bk-pager-extras' }, extraControls.filter(Boolean));
    const live = h('span', { class: 'sr-only', 'aria-live': 'polite' });

    const dock = h('div', { class: 'bk-working-dock', hidden: true });

    const nav = h('nav', { class: 'bk-pager-bar', 'aria-label': `${label} navigation` }, [
        prevBtn,
        h('div', { class: 'bk-pager-status' }, [counter, dotsBox]),
        extrasBox,
        nextBtn,
    ]);

    const element = h('div', { class: ['bk-pager', className].filter(Boolean).join(' ') }, [track, dock, nav, live]);

    function hydrateSlide(index) {
        const slide = slides[index];
        const entry = entries[index];
        if (!slide || !entry || slide.dataset.bkHydrated === 'true') return;
        const node = typeof entry.render === 'function' ? entry.render() : entry.node;
        clear(slide);
        if (node) slide.append(node);
        slide.dataset.bkHydrated = 'true';
    }

    function hydrateWindow(center) {
        if (!lazy) return;
        for (const offset of [-1, 0, 1]) {
            const target = center + offset;
            if (target >= 0 && target < slides.length) hydrateSlide(target);
        }
    }

    function syncUi(announce = false) {
        const total = slides.length;
        const safe = total ? Math.max(0, Math.min(active, total - 1)) : 0;
        active = safe;
        const lost = slides.some((slide, i) => i !== active && slide.contains?.(document.activeElement));

        for (let i = 0; i < slides.length; i += 1) {
            const open = i === active;
            slides[i].dataset.bkActive = String(open);
            slides[i].setAttribute('aria-hidden', String(!open));
            slides[i].inert = !open;
        }
        hydrateWindow(active);

        counter.textContent = total ? `${active + 1} / ${total}` : '0 / 0';
        // A page number with more digits takes no more room, so the buttons beside it stay where they are.
        counter.style.marginInline = active > 8 ? `${(1 - String(active + 1).length) / 2}ch` : '';
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        prevBtn.disabled = active <= 0;
        nextBtn.disabled = total <= 1 || active >= total - 1;
        if (lost || (prevBtn.disabled && activeEl === prevBtn) || (nextBtn.disabled && activeEl === nextBtn)) {
            track.focus({ preventScroll: true });
        }
        nav.hidden = total <= 1 && !extrasBox.childElementCount;
        if (element.dataset) element.dataset.bkPages = String(total);

        for (let i = 0; i < dots.length; i += 1) {
            dots[i].dataset.bkCurrent = i === active ? 'true' : 'false';
        }
        if (announce && total > 0) {
            const title = entries[active]?.label;
            live.textContent = title ? `Page ${active + 1} of ${total}: ${title}` : `Page ${active + 1} of ${total}`;
        }
    }

    function go(target, { instant = false, silent = false } = {}) {
        const total = slides.length;
        if (!total) return 0;
        const clamped = Math.max(0, Math.min(Number(target) || 0, total - 1));
        const changed = clamped !== active;
        active = clamped;
        syncUi(changed);

        scrollToPage(clamped, instant);
        if (changed && !silent) onChange?.(active, entries[active] ?? null);
        return active;
    }

    const pageWidth = () => track.getBoundingClientRect?.().width ?? track.clientWidth;

    function scrollToPage(index, instant) {
        const width = pageWidth();
        const behavior = instant || isReducedMotion() ? 'auto' : 'smooth';
        if (width > 0) {
            // A late snap from the previous layout must not reuse an earlier swipe.
            touched = -1e9;
            programmatic = true;
            if (settleTimer) clearTimeout(settleTimer);
            if (typeof track.scrollTo === 'function') {
                track.scrollTo({ left: index * width, behavior });
            } else {
                track.scrollLeft = index * width;
            }
            settleTimer = setTimeout(() => {
                programmatic = false;
                settleTimer = null;
            }, behavior === 'smooth' ? 420 : 60);
        }
    }

    /** A column that changes width leaves the track between two pages: line the open one up again, once no swipe is under way. */
    let laidWidth = 0;
    let finger = false;
    let restTimer = 0;
    function realign(checkPosition = false) {
        if (finger || restTimer) return;
        const width = pageWidth();
        if (!width || (!checkPosition && width === laidWidth)) return;
        laidWidth = width;
        if (Math.abs(track.scrollLeft - active * width) > 1) scrollToPage(active, true);
    }
    /** The page a swipe opens may narrow the column. The track keeps its width until the swipe rests, or the browser stops at another page. */
    function rest() {
        clearTimeout(restTimer);
        restTimer = 0;
        if (finger) return;
        track.style.width = '';
        const swiped = Date.now() - touched <= 1500;
        realign(swiped);
        if (swiped) touched = -1e9;
    }
    // Safari before 26.2 sends no scrollend.
    const awaitRest = () => { clearTimeout(restTimer); restTimer = setTimeout(rest, 160); };
    const hold = event => {
        finger = event.type === 'touchstart';
        if (!finger) awaitRest();
    };
    const holds = ['touchstart', 'touchend', 'touchcancel'];
    const widths = typeof ResizeObserver === 'function' ? new ResizeObserver(() => realign()) : null;
    widths?.observe(track);

    function next() {
        return go(active + 1);
    }

    function prev() {
        return go(active - 1);
    }

    function readScrollIndex() {
        if (programmatic || !slides.length) return;
        const width = pageWidth();
        if (!width) return;
        const nextIndex = Math.max(0, Math.min(slides.length - 1, Math.round(track.scrollLeft / width)));
        if (nextIndex === active) return;
        // Only a swipe turns the page: WebKit re-snaps after layout changes.
        if (Date.now() - touched > 1500) return void go(active, { instant: true, silent: true });
        active = nextIndex;
        track.style.width = `${width}px`;
        awaitRest();
        syncUi(true);
        onChange?.(active, entries[active] ?? null);
    }

    function onScroll() {
        if (restTimer) awaitRest();
        if (rafId) return;
        const schedule = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : cb => setTimeout(cb, 16);
        rafId = schedule(() => {
            rafId = 0;
            readScrollIndex();
        });
    }

    function onScrollEnd() {
        programmatic = false;
        if (settleTimer) {
            clearTimeout(settleTimer);
            settleTimer = null;
        }
        readScrollIndex();
        rest();
    }

    function onKeyDown(event) {
        if (!bindKeys || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        if (isEditableTarget(event.target)) return;
        if (event.key === 'ArrowRight') {
            if (active < slides.length - 1) {
                event.preventDefault();
                next();
            }
        } else if (event.key === 'ArrowLeft') {
            if (active > 0) {
                event.preventDefault();
                prev();
            }
        }
    }

    function setPages(nextItems, { jumpTo = 0, instant = true, silent = false } = {}) {
        // A page drawn from the same node stays in the document, with its focus and any press.
        const nodes = entries.map(entry => entry?.node);
        const old = slides;
        entries = Array.isArray(nextItems) ? nextItems : [];
        const keep = entries.map(entry => entry?.node && old[nodes.indexOf(entry.node)]);
        for (const slide of [...track.childNodes]) if (!keep.includes(slide)) slide.remove();
        clear(dotsBox);
        slides = [];
        dots = [];

        for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i];
            const slide = keep[i] || h('div', {
                class: ['bk-page', entry?.className].filter(Boolean).join(' '),
                dataset: {
                    bkPageIndex: String(i),
                    bkPageKind: entry?.kind || 'beat',
                    bkActive: 'false',
                    bkHydrated: 'false',
                },
            });
            if (keep[i]) {
                slide.dataset.bkPageIndex = String(i);
                slide.className = ['bk-page', entry.className].filter(Boolean).join(' ');
            } else if (!lazy) {
                const node = typeof entry?.render === 'function' ? entry.render() : entry?.node;
                if (node) slide.append(node);
                slide.dataset.bkHydrated = 'true';
            }
            slides.push(slide);
            const next = keep.slice(i).find(Boolean);
            if (!next) track.append(slide);
            else if (next !== slide) next.before(slide);
        }

        if (showDots && entries.length > 1 && entries.length <= 9) {
            for (let i = 0; i < entries.length; i += 1) {
                const dot = h('span', { class: 'bk-pager-dot', dataset: { bkCurrent: 'false' } });
                dots.push(dot);
                dotsBox.append(dot);
            }
            dotsBox.hidden = false;
        } else {
            dotsBox.hidden = true;
        }

        const clamped = entries.length ? Math.max(0, Math.min(Number(jumpTo) || 0, entries.length - 1)) : 0;
        active = clamped;
        syncUi(false);

        scrollToPage(clamped, instant);
        if (!silent) onChange?.(active, entries[active] ?? null);
    }

    track.addEventListener('scroll', onScroll, { passive: true });
    track.addEventListener('scrollend', onScrollEnd, { passive: true });
    for (const type of inputs) track.addEventListener(type, touch, { passive: true });
    for (const type of holds) track.addEventListener(type, hold, { passive: true });
    if (bindKeys) track.addEventListener('keydown', onKeyDown);

    setPages(entries, { jumpTo: startIndex, instant: true, silent: true });

    function destroy() {
        widths?.disconnect();
        track.removeEventListener('scroll', onScroll);
        track.removeEventListener('scrollend', onScrollEnd);
        for (const type of inputs) track.removeEventListener(type, touch);
        for (const type of holds) track.removeEventListener(type, hold);
        if (bindKeys) track.removeEventListener('keydown', onKeyDown);
        clearTimeout(restTimer);
        if (settleTimer) clearTimeout(settleTimer);
        if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    }

    function setDock(node) {
        if (!node) {
            if (dock.firstChild) clear(dock);
            dock.hidden = true;
            if (element.dataset) delete element.dataset.bkDocked;
            return;
        }
        if (dock.firstChild !== node || dock.childNodes.length !== 1) {
            clear(dock);
            dock.append(node);
        }
        dock.hidden = false;
        if (element.dataset) element.dataset.bkDocked = 'true';
    }

    return {
        element,
        track,
        nav,
        dock,
        prevButton: prevBtn,
        nextButton: nextBtn,
        go,
        next,
        prev,
        setPages,
        setDock,
        index: () => active,
        count: () => slides.length,
        current: () => entries[active] ?? null,
        destroy,
    };
}
