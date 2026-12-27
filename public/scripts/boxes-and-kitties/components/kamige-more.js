import { button } from '../ui.js';
import { isReducedMotionActive } from '../perf.js';

/** Rounding. */
const SLACK = 4;

/**
 * Says when the open page goes on below its edge.
 * @param {object} host the story pager
 * @param {object} root the mode's root, which knows whether motion is wanted
 * @param {object} [scroller] what scrolls, when that is not the open page itself
 */
export function mountMore(host, root, scroller = null) {
    const doc = host.ownerDocument;
    const view = doc?.defaultView;
    const page = () => scroller ?? host.querySelector('[data-bk-active="true"]');
    let frame = 0;
    let watched = [];

    const element = button('More below', {
        iconName: 'fa-arrow-down',
        className: 'bk-more-below',
        onclick: () => {
            const open = page();
            const still = root?.dataset.bkPerf === 'lite' || isReducedMotionActive({ doc, win: view });
            open?.scrollBy({ top: Math.max(120, open.clientHeight * 0.7), behavior: still ? 'auto' : 'smooth' });
        },
    });
    element.hidden = true;

    function sync() {
        frame = 0;
        if (scroller && !host.isConnected) return void destroy();
        const open = page();
        if (!open) return;
        watch(open);
        // A bubble sliding in reaches past the page's edge, so measure at rest.
        const moving = open.getAnimations({ subtree: true })
            .filter(item => item.playState === 'running' && Number.isFinite(item.effect?.getComputedTiming().endTime));
        if (moving.length) return void Promise.allSettled(moving.map(item => item.finished)).then(soon);
        const above = open.scrollTop > SLACK;
        const goesOn = () => open.scrollHeight - open.clientHeight - open.scrollTop > SLACK;
        let below = goesOn();
        // The button can take the words' room. Hiding it to measure would lose the focus.
        if (below && !above && !element.hidden) {
            element.style.position = 'absolute';
            below = goesOn();
            element.style.position = '';
        }
        const more = above && below ? 'both' : below ? 'below' : above ? 'above' : '';
        if ((open.dataset.bkMore ?? '') !== more) {
            if (more) open.dataset.bkMore = more;
            else delete open.dataset.bkMore;
        }
        if (element.hidden === below) element.hidden = !below;
    }

    /** The page can settle its size after its content is in place. */
    function watch(open) {
        const parts = [open, ...open.children];
        if (parts.length === watched.length && parts.every((part, index) => part === watched[index])) return;
        sizes?.disconnect();
        watched = parts;
        for (const part of parts) sizes?.observe(part);
    }

    const soon = () => { frame ||= view.requestAnimationFrame(sync); };
    const changes = view?.MutationObserver ? new view.MutationObserver(soon) : null;
    const sizes = view?.ResizeObserver ? new view.ResizeObserver(soon) : null;
    host.querySelector('.bk-pager-bar')?.append(element);
    if (changes) {
        changes.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-bk-active'] });
        (scroller ?? host).addEventListener('scroll', soon, true);
        view.addEventListener('resize', soon);
        soon();
    }

    function destroy() {
        changes?.disconnect();
        sizes?.disconnect();
        (scroller ?? host).removeEventListener('scroll', soon, true);
        view?.removeEventListener('resize', soon);
        if (frame) view.cancelAnimationFrame(frame);
        if (scroller) delete scroller.dataset.bkMore;
    }

    return { destroy };
}
