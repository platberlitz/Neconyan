import { MOBILE_SWIPE_RAIL_SELECTOR, resolveMobileShellNavScrollIndicators } from './mobile-shell-lifecycle/index.js';

/** Rails that keep their arrows on desktop as well as on phones. */
const DESKTOP_RAIL_SELECTOR = '#sb_character_creator_panel .creator-sections, #HotSwapWrapper .hotswap, #neconyan-scratchpad .scratchpad-quick';

/** Add shared overflow cues without wrapping, moving or inserting children into a rail. */
export function initMobileSwipeRails({ leftLabel, rightLabel }) {
    const phone = window.matchMedia('(max-width: 768px)');
    const records = new Map();
    let frame = 0;
    const pendingRoots = new Set([document.body]);
    const selectedTabs = new Set();
    const schedule = () => {
        if (!frame) frame = requestAnimationFrame(update);
    };
    const resize = new ResizeObserver(schedule);
    // A growing sibling (such as an auto-sized composer) moves the rail without
    // resizing it, but it resizes a container between the rail and the chrome's
    // offset parent, so every container on that path is observed.
    const observedContainers = new Map();
    const watchContainers = (record, containers) => {
        for (const container of containers) {
            if (record.containers.includes(container)) continue;
            const count = observedContainers.get(container) || 0;
            if (!count) resize.observe(container);
            observedContainers.set(container, count + 1);
        }
        for (const container of record.containers) {
            if (containers.includes(container)) continue;
            const count = observedContainers.get(container) || 0;
            if (count > 1) {
                observedContainers.set(container, count - 1);
                continue;
            }
            observedContainers.delete(container);
            if (!records.has(container)) resize.unobserve(container);
        }
        record.containers = containers;
    };
    const containersFor = (rail, offsetParent) => {
        const containers = [];
        for (let container = rail.parentElement; container; container = container.parentElement) {
            containers.push(container);
            if (container === offsetParent || !offsetParent) break;
        }
        return containers;
    };
    const setStyle = (element, property, value) => {
        if (element.style.getPropertyValue(property) !== value) element.style.setProperty(property, value);
    };
    const toggle = (element, name, enabled) => {
        if (element.classList.contains(name) !== enabled) element.classList.toggle(name, enabled);
    };
    const scrolls = element => /auto|scroll/.test(`${getComputedStyle(element).overflowX} ${getComputedStyle(element).overflowY}`);
    const releaseAnchor = record => {
        if (!record.anchor) return;
        if (record.anchorStyle) record.anchor.style.setProperty('position', record.anchorStyle);
        else record.anchor.style.removeProperty('position');
        record.anchor = null;
    };
    // An offset parent outside a scrolling ancestor leaves the chrome behind
    // during native scrolling until the next frame repositions it (visible on
    // iOS), so the rail's own parent becomes the containing block instead.
    const needsAnchor = (rail, record) => {
        if (record.anchor) return false;
        const host = rail.parentElement;
        const parent = record.chrome.offsetParent;
        if (!parent || parent === host || getComputedStyle(host).position !== 'static') return false;
        return containersFor(rail, parent).filter(container => container !== parent).some(scrolls);
    };
    const anchorChrome = (rail, record) => {
        record.anchor = rail.parentElement;
        record.anchorStyle = record.anchor.style.getPropertyValue('position');
        record.anchor.style.setProperty('position', 'relative');
    };

    function revealTabInRail(rail, tab) {
        // scrollIntoView also scrolls vertical ancestors, pulling a scrolled
        // settings page back to its tab strip when that strip is refreshed.
        const box = rail.getBoundingClientRect();
        const tabBox = tab.getBoundingClientRect();
        const scale = box.width / rail.offsetWidth || 1;
        const left = box.left + rail.clientLeft * scale;
        const right = left + rail.clientWidth * scale;
        if (tabBox.left < left && tabBox.right > right) return;
        const delta = tabBox.left < left ? tabBox.left - left : Math.max(0, tabBox.right - right);
        if (delta) rail.scrollBy({ left: delta / scale, behavior: 'instant' });
    }

    function register(rail) {
        if (records.has(rail) || !(rail instanceof HTMLElement)) return;
        const chrome = document.createElement('div');
        chrome.className = 'sb-mobile-rail-chrome';
        const progressOnly = rail.id === 'leftSendForm';
        if (progressOnly) chrome.classList.add('sb-mobile-rail-progress-only');
        chrome.hidden = true;
        const buttons = (progressOnly ? [] : [-1, 1]).map(direction => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `sb-mobile-rail-arrow sb-mobile-rail-${direction < 0 ? 'left' : 'right'}`;
            button.setAttribute('aria-label', direction < 0 ? leftLabel : rightLabel);
            button.innerHTML = `<span aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${direction < 0 ? 'M10.5 3 5.5 8 10.5 13' : 'M5.5 3 10.5 8 5.5 13'}"/></svg></span>`;
            button.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                rail.scrollBy({
                    left: direction * rail.clientWidth * 0.68,
                    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
                });
                schedule();
            });
            chrome.append(button);
            return button;
        });
        const track = document.createElement('div');
        track.className = 'sb-mobile-rail-track';
        track.setAttribute('aria-hidden', 'true');
        track.innerHTML = '<div class="sb-mobile-rail-thumb"></div>';
        chrome.append(track);
        rail.parentElement.append(chrome);
        rail.addEventListener('scroll', schedule, { passive: true });
        const revealTab = event => {
            const tab = event.target.closest?.('[role="tab"]');
            if (phone.matches && tab && rail.contains(tab)) {
                revealTabInRail(rail, tab);
            }
        };
        rail.addEventListener('click', revealTab);
        rail.addEventListener('focusin', revealTab);
        resize.observe(rail);
        const record = { chrome, buttons, revealTab, progressOnly, containers: [], anchor: null, anchorStyle: '' };
        records.set(rail, record);
        watchContainers(record, containersFor(rail, null));
    }

    function update() {
        frame = 0;
        // Start-up keeps the top bar and composer hidden while most of the page arrives, so
        // measuring rails then forces a style pass each frame for nothing. Removing the class
        // is a body mutation with roots still pending, which schedules the first real update.
        if (document.body.classList.contains('neconyan-home-booting')) return;
        for (const root of pendingRoots.has(document.body) ? [document.body] : pendingRoots) {
            if (!root.isConnected) continue;
            if (root.matches?.(MOBILE_SWIPE_RAIL_SELECTOR)) register(root);
            root.querySelectorAll?.(MOBILE_SWIPE_RAIL_SELECTOR).forEach(register);
        }
        pendingRoots.clear();
        // Every rail is measured before any rail is written, step by step: a read after another
        // rail's write lays out the whole page again, once per rail and frame.
        const live = [];
        for (const [rail, record] of records) {
            const { chrome, revealTab } = record;
            if (!rail.isConnected) {
                chrome.remove();
                releaseAnchor(record);
                resize.unobserve(rail);
                watchContainers(record, []);
                rail.removeEventListener('scroll', schedule);
                rail.removeEventListener('click', revealTab);
                rail.removeEventListener('focusin', revealTab);
                records.delete(rail);
                continue;
            }
            if (record.containers[0] !== rail.parentElement) watchContainers(record, containersFor(rail, null));
            if (chrome.parentElement !== rail.parentElement) rail.parentElement.append(chrome);
            if (record.anchor && record.anchor !== rail.parentElement) releaseAnchor(record);
            live.push({ rail, record });
        }
        for (const item of live) {
            const { rail } = item;
            const style = getComputedStyle(rail);
            const visible = (phone.matches || rail.matches(DESKTOP_RAIL_SELECTOR)) && rail.getClientRects().length > 0
                && style.visibility !== 'hidden' && /auto|scroll/.test(style.overflowX);
            // Modern browsers use negative scrollLeft for RTL. Map to physical left/right.
            const scrollLeft = style.direction === 'rtl' ? rail.scrollWidth - rail.clientWidth + rail.scrollLeft : rail.scrollLeft;
            item.state = resolveMobileShellNavScrollIndicators({
                scrollLeft, clientWidth: visible ? rail.clientWidth : 0, scrollWidth: rail.scrollWidth,
            });
        }
        const overflowing = [];
        for (const item of live) {
            const { rail, record, state } = item;
            const { chrome, buttons, progressOnly } = record;
            toggle(rail, 'sb-mobile-swipe-rail', state.hasOverflow && !progressOnly);
            toggle(rail, 'sb-can-scroll-left', state.canScrollLeft);
            toggle(rail, 'sb-can-scroll-right', state.canScrollRight);
            if (chrome.hidden === state.hasOverflow) chrome.hidden = !state.hasOverflow;
            if (!state.hasOverflow) {
                releaseAnchor(record);
                continue;
            }
            buttons.forEach((button, index) => {
                const enabled = index === 0 ? state.canScrollLeft : state.canScrollRight;
                if (button.hidden === enabled) button.hidden = !enabled;
                if (button.disabled === enabled) button.disabled = !enabled;
            });
            setStyle(chrome, '--sb-rail-thumb-width', `${state.thumbWidthPercent}%`);
            setStyle(chrome, '--sb-rail-thumb-left', `${state.thumbOffsetPercent}%`);
            overflowing.push(item);
        }
        // The sibling inherits drawer stacking and clipping, including dialog top layers.
        // Offset-parent coordinates also follow scaled composer and theme containers.
        const unanchored = overflowing.filter(({ rail, record }) => needsAnchor(rail, record));
        const anchoredHosts = new Set();
        for (const { rail, record } of unanchored) {
            // Rails that share a parent share its anchor; only the first one restores it later.
            if (anchoredHosts.has(rail.parentElement)) continue;
            anchoredHosts.add(rail.parentElement);
            anchorChrome(rail, record);
        }
        for (const item of overflowing) {
            const { rail, record } = item;
            const parent = record.chrome.offsetParent;
            if (!(parent instanceof HTMLElement)) continue;
            const containers = containersFor(rail, parent);
            if (containers.at(-1) !== record.containers.at(-1) || containers.length !== record.containers.length) watchContainers(record, containers);
            const box = rail.getBoundingClientRect();
            const origin = parent.getBoundingClientRect();
            const scaleX = origin.width / parent.offsetWidth || 1;
            const scaleY = origin.height / parent.offsetHeight || 1;
            item.place = {
                left: `${(box.left - origin.left) / scaleX + parent.scrollLeft - parent.clientLeft}px`,
                top: `${(box.top - origin.top) / scaleY + parent.scrollTop - parent.clientTop}px`,
                width: `${box.width / scaleX}px`,
                height: `${box.height / scaleY}px`,
            };
        }
        for (const { record, place } of overflowing) {
            for (const [property, value] of Object.entries(place ?? {})) setStyle(record.chrome, property, value);
        }
        for (const tab of selectedTabs) {
            if (phone.matches && tab.isConnected && tab.getClientRects().length) {
                const rail = tab.closest(MOBILE_SWIPE_RAIL_SELECTOR);
                if (rail) revealTabInRail(rail, tab);
            }
        }
        selectedTabs.clear();
    }

    const observer = new MutationObserver(mutations => {
        let dirty = false;
        for (const mutation of mutations) {
            const target = mutation.target;
            if (!(target instanceof Element) || target.closest('.sb-mobile-rail-chrome')) continue;
            if (mutation.attributeName === 'aria-selected' && mutation.oldValue !== 'true' && target.matches('[role="tab"][aria-selected="true"]')
                && target.closest(MOBILE_SWIPE_RAIL_SELECTOR)) selectedTabs.add(target);
            if (mutation.type === 'childList') {
                for (const node of mutation.addedNodes) {
                    if (node instanceof Element && !node.matches('.sb-mobile-rail-chrome')) pendingRoots.add(node);
                }
            }
            // Ignore our own state classes, otherwise each scroll schedules another layout.
            if (mutation.attributeName === 'class') {
                const clean = value => (value || '').split(/\s+/).filter(name => !/^sb-(mobile-swipe-rail|can-scroll-left|can-scroll-right)$/.test(name)).join(' ');
                if (clean(mutation.oldValue) === clean(target.getAttribute('class'))) continue;
                if (target.matches(MOBILE_SWIPE_RAIL_SELECTOR)) pendingRoots.add(target);
            }
            if (dirty) continue;
            for (const rail of records.keys()) {
                if (rail.isConnected && !target.contains(rail) && !rail.contains(target)) continue;
                dirty = true;
                break;
            }
        }
        if (dirty || pendingRoots.size) schedule();
    });
    observer.observe(document.documentElement, {
        subtree: true, childList: true, attributes: true, attributeOldValue: true,
        attributeFilter: ['class', 'style', 'hidden', 'aria-selected', 'data-sb-compact-mode'],
    });
    // Scrolling an ancestor moves unpositioned siblings relative to their offset parent.
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    document.addEventListener('transitionend', schedule);
    document.addEventListener('animationend', schedule);
    document.addEventListener('load', event => {
        if (event.target instanceof Element && event.target.closest(MOBILE_SWIPE_RAIL_SELECTOR)) schedule();
    }, true);
    window.addEventListener('resize', schedule, { passive: true });
    window.visualViewport?.addEventListener('resize', schedule, { passive: true });
    phone.addEventListener('change', schedule);
    document.fonts?.ready.then(schedule);
    schedule();
}
