import { button, h } from '../ui.js';
import { isReducedMotionActive } from '../perf.js';
import { readingPrefs, saveReadingPrefs, SPEEDS } from './kamige-prefs.js';

const HIGHLIGHT = 'bk-unread';
const AUTO_BASE_MS = 1200;
const AUTO_PER_CHARACTER_MS = 35;
const AUTO_RETRY_MS = 500;
const SEEN_MAX = 400;
const PRESSABLE = 'a, button, input, select, textarea, summary, [role="button"], [contenteditable="true"]';

/** How long Auto leaves a shown line on the page. */
export function autoPause(length) {
    return AUTO_BASE_MS + Math.max(0, length) * AUTO_PER_CHARACTER_MS;
}

/** How many characters a speed has shown after a time; the whole line at Instant. */
export function shownAfter(rate, elapsedMs, length) {
    return rate > 0 ? Math.min(length, Math.floor(elapsedMs * rate / 1000)) : length;
}

/**
 * The reader row of a kamige: Log, Auto and Speed. The whole line is in the
 * page from the start; only a highlight hides the part not reached yet, so
 * screen readers and copying always have all of it.
 * @param {{host: HTMLElement, root: HTMLElement, logButton?: HTMLElement|null}} options
 *   host is the story pager's element
 */
export function createReader({ host, root, logButton = null }) {
    const doc = host.ownerDocument;
    const view = doc.defaultView;
    const registry = view.CSS?.highlights;
    const canHide = Boolean(registry && view.Highlight);
    const seen = new Set();
    let prefs = readingPrefs();
    let line = null;
    let frame = 0;
    let timer = 0;
    let destroyed = false;

    const auto = button('Auto', { iconName: 'fa-play', className: 'bk-reader-btn', onclick: () => setPrefs({ auto: !prefs.auto }) });
    const speed = button('Speed', { iconName: 'fa-forward', className: 'bk-reader-btn', onclick: () => {
        const at = SPEEDS.findIndex(entry => entry.id === prefs.speed);
        setPrefs({ speed: SPEEDS[(at + 1) % SPEEDS.length].id });
    } });
    const speedText = h('span', { class: 'bk-reader-speed' });
    speed.replaceChildren(...[speed.querySelector('i'), speedText].filter(Boolean));
    const element = h('div', { class: 'bk-reader', role: 'group', 'aria-label': 'Reading' }, [logButton, auto, speed].filter(Boolean));

    const isSpeaking = () => Boolean(root.querySelector('[data-bk-voice-state="speaking"], [data-bk-voice-state="loading"]'));
    // The app keeps closed dialogs in the page, so only one that shows holds Auto back.
    const isCovered = () => [...doc.querySelectorAll('dialog[open], [aria-modal="true"]')]
        .some(node => node.getClientRects().length > 0 && view.getComputedStyle(node).visibility !== 'hidden');
    const activePage = () => host.querySelector('[data-bk-active="true"]');
    const rate = () => (!canHide || root.dataset.bkPerf === 'lite' || isReducedMotionActive({ doc, win: view })
        ? 0
        : SPEEDS.find(entry => entry.id === prefs.speed).rate);

    function drawRow() {
        auto.setAttribute('aria-pressed', String(prefs.auto));
        const { label } = SPEEDS.find(entry => entry.id === prefs.speed);
        speedText.textContent = `Speed: ${label}`;
        speed.setAttribute('aria-label', `Speed: ${label}`);
    }

    function setPrefs(change) {
        prefs = saveReadingPrefs(change);
        drawRow();
        if (change.speed && line && !line.done) {
            line.from = line.shown;
            line.start = null;
            if (!rate()) finish();
        }
        planTurn();
    }

    function nodesOf(target) {
        const walker = doc.createTreeWalker(target, view.NodeFilter.SHOW_TEXT);
        const nodes = [];
        let end = 0;
        while (walker.nextNode()) {
            end += walker.currentNode.length;
            nodes.push({ node: walker.currentNode, end });
        }
        return nodes;
    }

    function hideRest() {
        while (line.at < line.nodes.length - 1 && line.nodes[line.at].end <= line.shown) line.at += 1;
        const { node, end } = line.nodes[line.at];
        line.range.setStart(node, line.shown - (end - node.length));
    }

    function finish() {
        view.cancelAnimationFrame(frame);
        registry?.delete(HIGHLIGHT);
        if (!line) return;
        line.done = true;
        line.shown = line.text.length;
        if (seen.size >= SEEN_MAX) seen.clear();
        seen.add(line.text);
    }

    function step(now) {
        if (destroyed || !line || line.done) return;
        if (!line.target.isConnected) {
            // The first page is drawn just before the table is put on screen: its line waits for that.
            if (line.start !== null) return void finish();
            frame = view.requestAnimationFrame(step);
            return;
        }
        line.start ??= now;
        const shown = Math.min(line.text.length, line.from + shownAfter(rate(), now - line.start, line.text.length));
        if (shown >= line.text.length) {
            finish();
            planTurn();
            return;
        }
        if (shown !== line.shown) {
            line.shown = shown;
            hideRest();
        }
        frame = view.requestAnimationFrame(step);
    }

    function begin(target) {
        const text = target.textContent;
        const same = line?.text === text;
        if (same && line.target === target) return;
        const from = same ? line.shown : 0;
        const done = !text || (same && line.done) || seen.has(text) || !rate();
        view.cancelAnimationFrame(frame);
        line = { target, text, from, shown: from, start: null, at: 0, nodes: nodesOf(target), done };
        if (done) return void finish();
        line.range = doc.createRange();
        line.range.selectNodeContents(target);
        hideRest();
        registry.set(HIGHLIGHT, new view.Highlight(line.range));
        frame = view.requestAnimationFrame(step);
    }

    function planTurn() {
        view.clearTimeout(timer);
        if (destroyed || !prefs.auto || !line?.done) return;
        timer = view.setTimeout(turn, autoPause(line.text.length));
    }

    function turn() {
        if (destroyed || !prefs.auto || !line?.done) return;
        // A hidden tab starts the pause again when it is shown (onVisibility).
        if (doc.hidden) return;
        if (isSpeaking() || isCovered()) {
            timer = view.setTimeout(turn, AUTO_RETRY_MS);
            return;
        }
        const next = host.querySelector('.bk-pager-next');
        if (next && !next.disabled) next.click();
    }

    /** Called after every page turn and redraw, before the browser paints. */
    function sync() {
        if (destroyed) return;
        const target = activePage()?.querySelector('.bk-bubble-text');
        if (target) {
            begin(target);
        } else {
            // The Choices page, or one still being written: nothing to reveal, and Auto stops here.
            finish();
            line = null;
        }
        planTurn();
    }

    function onTap(event) {
        if (!activePage()?.contains(event.target) || event.target.closest(PRESSABLE)) return;
        if (!line || String(view.getSelection?.() ?? '')) return;
        if (!line.done) {
            finish();
            planTurn();
            return;
        }
        const next = host.querySelector('.bk-pager-next');
        if (next && !next.disabled) next.click();
    }

    const onVisibility = () => planTurn();
    host.addEventListener('click', onTap);
    doc.addEventListener('visibilitychange', onVisibility);
    drawRow();

    return {
        element,
        sync,
        destroy() {
            destroyed = true;
            view.clearTimeout(timer);
            finish();
            host.removeEventListener('click', onTap);
            doc.removeEventListener('visibilitychange', onVisibility);
            element.remove();
        },
    };
}
