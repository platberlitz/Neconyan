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
    tape = () => false,
} = {}) {
    let entries = Array.isArray(items) ? items : [];
    let active = 0;
    let reach = 0;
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
        // Tape: one column of every page read so far, earlier ones still clickable.
        const t = tape();
        const open = i => (t ? i <= reach : i === active);
        const lost = slides.some((slide, i) => !open(i) && slide.contains?.(document.activeElement));
        if (element.dataset) element.dataset.bkTape = String(t);

        for (let i = 0; i < slides.length; i += 1) {
            slides[i].dataset.bkActive = String(i === active);
            slides[i].setAttribute('aria-hidden', String(!open(i)));
            slides[i].inert = !open(i);
            slides[i].hidden = t && i > reach;
            if (t && open(i)) slides[i].setAttribute('tabindex', '0');
            else slides[i].removeAttribute('tabindex');
        }
        if (lost) track.focus({ preventScroll: true });
        hydrateWindow(active);

        counter.textContent = total ? `${active + 1} / ${total}` : '0 / 0';
        prevBtn.disabled = active <= 0;
        nextBtn.disabled = total <= 1 || active >= total - 1;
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
        reach = Math.max(reach, clamped);
        syncUi(changed);

        const width = track.clientWidth;
        const behavior = instant || isReducedMotion() ? 'auto' : 'smooth';
        if (tape()) reveal(behavior);
        else if (width > 0) {
            programmatic = true;
            if (settleTimer) clearTimeout(settleTimer);
            if (typeof track.scrollTo === 'function') {
                track.scrollTo({ left: clamped * width, behavior });
            } else {
                track.scrollLeft = clamped * width;
            }
            settleTimer = setTimeout(() => {
                programmatic = false;
                settleTimer = null;
            }, behavior === 'smooth' ? 420 : 60);
        }
        if (changed && !silent) onChange?.(active, entries[active] ?? null);
        return active;
    }

    function reveal(behavior) {
        const s = slides[active];
        if (s) track.scrollTo({ top: Math.min(s.offsetTop, Math.max(track.scrollTop, s.offsetTop + s.offsetHeight - track.clientHeight)), behavior });
    }

    function pick(event) {
        const i = slides.indexOf(event.target.closest?.('.bk-page'));
        if (i >= 0 && i !== active && tape()) go(i);
    }

    function next() {
        return go(active + 1);
    }

    function prev() {
        return go(active - 1);
    }

    function readScrollIndex() {
        if (programmatic || !slides.length || tape()) return;
        const width = track.clientWidth;
        if (!width) return;
        const nextIndex = Math.max(0, Math.min(slides.length - 1, Math.round(track.scrollLeft / width)));
        if (nextIndex === active) return;
        // Only a swipe turns the page: WebKit re-snaps after layout changes.
        if (Date.now() - touched > 1500) return void go(active, { instant: true, silent: true });
        active = nextIndex;
        syncUi(true);
        onChange?.(active, entries[active] ?? null);
    }

    function onScroll() {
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

    function setPages(nextItems, { jumpTo = 0, instant = true, silent = false, keep = false } = {}) {
        const t = tape();
        const tail = list => list.length - 1 - (list.at(-1)?.kind === 'choices');
        const follow = keep && active >= tail(entries);
        const top = track.scrollTop;
        entries = Array.isArray(nextItems) ? nextItems : [];
        clear(track);
        clear(dotsBox);
        slides = [];
        dots = [];

        for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i];
            const slide = h('div', {
                class: ['bk-page', entry?.className].filter(Boolean).join(' '),
                dataset: {
                    bkPageIndex: String(i),
                    bkPageKind: entry?.kind || 'beat',
                    bkActive: 'false',
                    bkHydrated: 'false',
                },
            });
            if (!lazy) {
                const node = typeof entry?.render === 'function' ? entry.render() : entry?.node;
                if (node) slide.append(node);
                slide.dataset.bkHydrated = 'true';
            }
            slides.push(slide);
            track.append(slide);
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

        let clamped = entries.length ? Math.max(0, Math.min(Number(jumpTo) || 0, entries.length - 1)) : 0;
        // A reader at the latest line follows new lines as they stream in.
        if (t && follow) clamped = Math.max(clamped, tail(entries));
        active = clamped;
        reach = keep ? Math.max(reach, clamped) : clamped;
        syncUi(false);

        const width = track.clientWidth;
        if (t) {
            track.scrollTop = keep ? top : 0;
            reveal('auto');
        } else if (width > 0) {
            if (typeof track.scrollTo === 'function') {
                track.scrollTo({ left: clamped * width, behavior: instant ? 'auto' : 'smooth' });
            } else {
                track.scrollLeft = clamped * width;
            }
        }
        if (!silent) onChange?.(active, entries[active] ?? null);
    }

    track.addEventListener('scroll', onScroll, { passive: true });
    track.addEventListener('scrollend', onScrollEnd, { passive: true });
    for (const type of inputs) track.addEventListener(type, touch, { passive: true });
    if (bindKeys) track.addEventListener('keydown', onKeyDown);
    track.addEventListener('focusin', pick);

    setPages(entries, { jumpTo: startIndex, instant: true, silent: true });

    function destroy() {
        track.removeEventListener('scroll', onScroll);
        track.removeEventListener('scrollend', onScrollEnd);
        for (const type of inputs) track.removeEventListener(type, touch);
        if (bindKeys) track.removeEventListener('keydown', onKeyDown);
        track.removeEventListener('focusin', pick);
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
