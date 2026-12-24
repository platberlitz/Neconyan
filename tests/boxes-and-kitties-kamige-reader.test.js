/* global globalThis */
import { beforeEach, describe, expect, it } from '@jest/globals';
import { installFakeDom } from './boxes-and-kitties-fake-dom.js';

installFakeDom();
const { h } = await import('../public/scripts/boxes-and-kitties/ui.js');
const { autoPause, createReader, shownAfter } = await import('../public/scripts/boxes-and-kitties/components/kamige-reader.js');

const LINE = 'The first loaf is always the one you learn from.';
const PREFS = 'neconyan-bk-kamige-reading';

/** A page with one line, and a clock the test moves by hand. */
function page({ highlights = true, reducedMotion = false, perf = 'full', prefs = null, tools = null } = {}) {
    const store = new Map(prefs ? [[PREFS, JSON.stringify(prefs)]] : []);
    globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
    const doc = installFakeDom();
    const frames = new Map();
    const timers = new Map();
    let id = 0;
    const view = {
        NodeFilter: { SHOW_TEXT: 4 },
        matchMedia: () => ({ matches: reducedMotion }),
        requestAnimationFrame: fn => { frames.set(++id, fn); return id; },
        cancelAnimationFrame: handle => frames.delete(handle),
        setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; },
        clearTimeout: handle => timers.delete(handle),
        getSelection: () => '',
    };
    if (highlights) {
        view.CSS = { highlights: new Map() };
        view.Highlight = class { constructor(range) { this.range = range; } };
    }
    doc.defaultView = view;
    doc.createTreeWalker = (target) => {
        const texts = [];
        const walk = node => { for (const child of node.childNodes) child.nodeType === 3 ? texts.push(child) : walk(child); };
        walk(target);
        const walker = { currentNode: null, nextNode() { const node = texts.shift(); walker.currentNode = node ? { length: node.nodeValue.length } : null; return Boolean(node); } };
        return walker;
    };
    doc.createRange = () => ({ selectNodeContents() {}, setStart(node, offset) { this.offset = offset; } });
    let heard = {};
    doc.addEventListener = (type, fn) => { heard[type] = fn; };

    const bubble = h('div', { class: 'bk-bubble-text' }, [LINE]);
    const slide = h('section', { 'data-bk-active': 'true' }, [bubble]);
    let turned = 0;
    const next = h('button', { type: 'button', class: 'bk-pager-next', onclick: () => { turned += 1; } });
    const host = h('div', { class: 'bk-story-pager' }, [slide, next]);
    host.ownerDocument = doc;
    const listeners = {};
    host.addEventListener = (type, fn) => { listeners[type] = fn; };
    slide.contains = node => node === slide || node === bubble;
    const root = h('div', { id: 'bk-root', dataset: { bkPerf: perf } }, [host]);
    doc.body.append(root);
    const reader = createReader({ host, root, tools });
    host.append(reader.element);
    return {
        bubble, doc, reader, root, slide, view,
        turned: () => turned,
        hiddenFrom: () => view.CSS?.highlights.get('bk-unread')?.range.offset ?? null,
        frame(now) { const due = [...frames.values()]; frames.clear(); for (const fn of due) fn(now); },
        waits: () => [...timers.values()].map(timer => timer.ms),
        ring() { const due = [...timers.values()]; timers.clear(); for (const timer of due) timer.fn(); },
        tap: (target = bubble) => listeners.click({ target }),
        seen: type => heard[type](),
        buttons: () => [...reader.element.querySelectorAll('button')].filter(button => !button.hidden),
        saved: () => JSON.parse(store.get(PREFS)),
    };
}

describe('Kamige reader row', () => {
    let table;
    beforeEach(() => { table = page(); });

    it('works out how much is shown and how long Auto waits', () => {
        expect(shownAfter(50, 1000, 200)).toBe(50);
        expect(shownAfter(50, 9000, 200)).toBe(200);
        expect(shownAfter(0, 0, 200)).toBe(200);
        expect(autoPause(200)).toBeGreaterThan(autoPause(20));
    });

    it('keeps the whole line in the page while it is revealed', () => {
        table.reader.sync();
        expect(table.hiddenFrom()).toBe(0);
        table.frame(0);
        table.frame(200);
        expect(table.hiddenFrom()).toBe(10);
        expect(table.bubble.textContent).toBe(LINE);
        table.frame(5000);
        expect(table.hiddenFrom()).toBeNull();
    });

    it('keeps its place when the same line is drawn again, and never replays a read one', () => {
        table.reader.sync();
        table.frame(0);
        table.frame(200);
        table.slide.replaceChildren(h('div', { class: 'bk-bubble-text' }, [LINE]));
        table.reader.sync();
        expect(table.hiddenFrom()).toBe(10);
        table.frame(0);
        table.frame(5000);
        table.slide.replaceChildren(h('div', { class: 'bk-bubble-text' }, [LINE]));
        table.reader.sync();
        expect(table.hiddenFrom()).toBeNull();
    });

    it('waits with the first line until the table is on screen', () => {
        table.root.remove();
        table.reader.sync();
        table.frame(0);
        table.frame(5000);
        expect(table.hiddenFrom()).toBe(0);
        table.doc.body.append(table.root);
        table.frame(6000);
        table.frame(6200);
        expect(table.hiddenFrom()).toBe(10);
    });

    it('shows the rest on the first tap and turns the page on the second', () => {
        table.reader.sync();
        table.tap();
        expect(table.hiddenFrom()).toBeNull();
        expect(table.turned()).toBe(0);
        table.tap();
        expect(table.turned()).toBe(1);
    });

    it.each([
        ['Instant', { prefs: { speed: 'instant', auto: false } }],
        ['Lite', { perf: 'lite' }],
        ['Reduce Motion', { reducedMotion: true }],
        ['a browser that cannot hide text', { highlights: false }],
    ])('shows the whole line at once under %s', (_name, options) => {
        const still = page(options);
        still.reader.sync();
        expect(still.hiddenFrom()).toBeNull();
        still.tap();
        expect(still.turned()).toBe(1);
    });

    it('goes round the speeds and remembers the choice', () => {
        const speed = table.buttons().at(-1);
        expect(speed.getAttribute('aria-label')).toBe('Speed: Normal');
        speed.click();
        expect(speed.getAttribute('aria-label')).toBe('Speed: Fast');
        expect(table.saved().speed).toBe('fast');
        speed.click();
        expect(speed.getAttribute('aria-label')).toBe('Speed: Instant');
    });

    it('has Auto off at first, and turns the page only once the line is shown', () => {
        table.reader.sync();
        expect(table.waits()).toEqual([]);
        const auto = table.buttons().at(-2);
        expect(auto.getAttribute('aria-pressed')).toBe('false');
        auto.click();
        expect(auto.getAttribute('aria-pressed')).toBe('true');
        expect(table.waits()).toEqual([]);
        table.frame(0);
        table.frame(5000);
        expect(table.waits()).toEqual([autoPause(LINE.length)]);
        table.ring();
        expect(table.turned()).toBe(1);
    });

    it('holds Auto for a dialog that shows, not for a closed one the app keeps in the page', () => {
        const reading = page({ prefs: { speed: 'instant', auto: true } });
        let shows = false;
        const dialog = h('div', { 'aria-modal': 'true' });
        dialog.getClientRects = () => (shows ? [{}] : []);
        reading.view.getComputedStyle = () => ({ visibility: 'visible' });
        reading.doc.body.append(dialog);
        reading.reader.sync();
        reading.ring();
        expect(reading.turned()).toBe(1);

        shows = true;
        reading.reader.sync();
        reading.ring();
        expect(reading.turned()).toBe(1);
        dialog.remove();
        reading.ring();
        expect(reading.turned()).toBe(2);
    });

    it('holds Auto while a voice speaks, while the tab is hidden and on the Choices page', () => {
        const reading = page({ prefs: { speed: 'instant', auto: true } });
        const voice = h('button', { type: 'button', 'data-bk-voice-state': 'speaking' });
        reading.root.append(voice);
        reading.reader.sync();
        reading.ring();
        expect(reading.turned()).toBe(0);
        voice.remove();
        reading.ring();
        expect(reading.turned()).toBe(1);

        reading.reader.sync();
        reading.doc.hidden = true;
        reading.ring();
        expect(reading.turned()).toBe(1);
        reading.doc.hidden = false;
        reading.seen('visibilitychange');
        reading.ring();
        expect(reading.turned()).toBe(2);

        reading.slide.replaceChildren(h('div', { class: 'bk-choices' }));
        reading.reader.sync();
        expect(reading.waits()).toEqual([]);
    });

    it('leaves nothing running after it is taken away', () => {
        table.reader.sync();
        table.reader.destroy();
        table.frame(5000);
        expect(table.hiddenFrom()).toBeNull();
        expect(table.waits()).toEqual([]);
    });

    /** A table whose latest page has these lines, each read before or not. */
    const skippable = (lines, marks, scene = false) => {
        const said = [];
        const sent = [];
        const tools = {
            now: { id: 'game', reading: { lines: marks, scene }, state: { seq: 4, turns: [{ lines: lines.map(text => ({ text })) }] } },
            view: () => tools.now,
            update: next => { tools.now = next; },
            intent: run => run(),
            say: text => said.push(text),
            api: { call: async (...args) => { sent.push(args); return { seq: 5, state: { seq: 5, turns: [{ lines: [{ text: 'In short.' }] }] } }; } },
        };
        const reading = page({ tools });
        return { ...reading, tools, said, sent, get skip() { return reading.reader.element.querySelector('.bk-reader-skip'); } };
    };

    it('turns the pages of a story written as you play, which has no lines of its own', () => {
        const reading = skippable([LINE], []);
        reading.tools.now.state.turns[0].lines = null;
        expect(() => reading.reader.sync()).not.toThrow();
        expect(reading.skip).toBeNull();
        reading.tools.now.reading.scene = true;
        reading.reader.sync();
        expect(reading.skip).not.toBeNull();
    });

    it('offers Skip over a line read before, and never over a new or unmarked one', () => {
        const offered = (lines, marks) => {
            const reading = skippable(lines, marks);
            const { reader } = reading;
            reader.sync();
            return Boolean(reading.skip);
        };
        expect(offered([LINE], [true])).toBe(true);
        expect(offered([`*${LINE}* And more after it.`], [true])).toBe(true);
        expect(offered([LINE], [false])).toBe(false);
        expect(offered([LINE], undefined)).toBe(false);
        expect(offered([LINE, 'Another.'], [true])).toBe(false);
        expect(offered([LINE, `He says: ${LINE}`], [true, false])).toBe(false);
        expect(offered(['Another.'], [true])).toBe(false);
    });

    it('skips without a reveal or a pause, and stops at the first new line', () => {
        const reading = skippable([LINE, 'A new line.'], [true, false]);
        reading.reader.sync();
        reading.skip.click();
        expect(reading.hiddenFrom()).toBeNull();
        expect(reading.waits()).toEqual([60]);
        reading.ring();
        expect(reading.turned()).toBe(1);
        reading.slide.replaceChildren(h('div', { class: 'bk-bubble-text' }, ['A new line.']));
        reading.reader.sync();
        expect(reading.said).toEqual(['Stopped at a new line.']);
        expect(reading.skip).toBeNull();
        expect(reading.waits()).toEqual([]);
    });

    it('stops at the Choices page, on a second press and on a tap, and presses nothing there', () => {
        const run = stop => {
            const reading = skippable([LINE], [true]);
            reading.reader.sync();
            reading.skip.click();
            stop(reading);
            expect(reading.waits()).toEqual([]);
            expect(reading.turned()).toBe(0);
            expect(reading.sent).toEqual([]);
            return reading.said;
        };
        expect(run(({ slide, reader }) => { slide.replaceChildren(h('div', { class: 'bk-choices' })); reader.sync(); })).toEqual(['Stopped at a choice.']);
        expect(run(({ skip }) => skip.click())).toEqual(['Skip stopped.']);
        expect(run(({ tap }) => tap())).toEqual(['Skip stopped.']);
    });

    it('asks the server for a scene written as you play that was read before', async () => {
        const reading = skippable(['Written afresh.'], [false], true);
        reading.reader.sync();
        expect(reading.skip).not.toBeNull();
        reading.skip.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(reading.sent).toEqual([['POST', '/campaigns/game/skip', { seq: 4 }]]);
        expect(reading.tools.now.state.seq).toBe(5);
        expect(reading.said).toEqual(['Stopped at a choice.']);
        reading.reader.sync();
        expect(reading.skip).toBeNull();
    });
});
