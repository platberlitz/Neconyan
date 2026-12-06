/* global globalThis */
import { describe, expect, test } from '@jest/globals';

import {
    captureVisibleMessageAnchor,
    changeRowsForReader,
    measureVisibleMessageAnchorShift,
    noteAnchorCorrection,
    restoreVisibleMessageAnchor,
    setAnchorCorrectionListener,
    setReaderChangeRunner,
} from '../public/scripts/chat-render-lifecycle/anchor.js';

/**
 * A tiny laid-out tree: every node stacks its children vertically, so growing
 * one block moves everything after it, as in the chat.
 */
class FakeNode {
    constructor(tagName, { height = 0, text = '', mesid = null, children = [], absoluteTop = null } = {}) {
        this.tagName = tagName.toUpperCase();
        this.ownHeight = height;
        this.absoluteTop = absoluteTop;
        this.text = text;
        this.mesid = mesid;
        this.children = [];
        this.parent = null;
        this.top = 0;
        this.classList = { contains: className => className === 'mes' && this.mesid !== null };
        children.forEach(child => this.append(child));
    }

    append(child) {
        child.parent = this;
        this.children.push(child);
        return child;
    }

    prepend(child) {
        child.parent = this;
        this.children.unshift(child);
        return child;
    }

    remove() {
        if (!this.parent) return;
        this.parent.children = this.parent.children.filter(child => child !== this);
        this.parent = null;
    }

    get textContent() {
        return this.children.length ? this.children.map(child => child.textContent).join(' ') : this.text;
    }

    get height() {
        return this.children.length ? this.children.reduce((sum, child) => sum + (child.absoluteTop === null ? child.height : 0), 0) : this.ownHeight;
    }

    get isConnected() {
        return this.root() instanceof FakeScroller;
    }

    layout(top) {
        this.top = top;
        let next = top;
        for (const child of this.children) {
            if (child.absoluteTop !== null) {
                child.layout(top + child.absoluteTop);
                continue;
            }
            child.layout(next);
            next += child.height;
        }
    }

    getBoundingClientRect() {
        const root = this.root();
        if (root instanceof FakeScroller) root.layout();
        return { top: this.top, bottom: this.top + this.height, height: this.height, left: 0, right: 100, width: 100 };
    }

    root() {
        let node = this;
        while (node.parent) node = node.parent;
        return node;
    }

    contains(node) {
        for (let current = node; current; current = current.parent) {
            if (current === this) return true;
        }
        return false;
    }

    descendants() {
        return this.children.flatMap(child => [child, ...child.descendants()]);
    }

    querySelectorAll(tag) {
        return this.descendants().filter(node => node.tagName === String(tag).toUpperCase());
    }

    hasAttribute(name) {
        return name === 'mesid' && this.mesid !== null;
    }

    getAttribute(name) {
        return name === 'mesid' ? this.mesid : null;
    }
}

class FakeScroller extends FakeNode {
    constructor(rows, viewportHeight = 400) {
        super('div', { children: rows });
        this.viewportHeight = viewportHeight;
        this.scrollTop = 0;
    }

    layout() {
        let next = -this.scrollTop;
        for (const child of this.children) {
            child.layout(next);
            next += child.height;
        }
    }

    get scrollHeight() {
        return this.height;
    }

    get clientHeight() {
        return this.viewportHeight;
    }

    getBoundingClientRect() {
        return { top: 0, bottom: this.viewportHeight, height: this.viewportHeight, left: 0, right: 100, width: 100 };
    }

    getElementsByClassName(className) {
        return className === 'mes' ? this.children.filter(child => child.mesid !== null) : [];
    }
}

const paragraph = (number, height = 60) => new FakeNode('p', { height, text: `Paragraph ${number} of the reply.` });
const row = (mesid, children) => new FakeNode('div', { mesid: String(mesid), children });

function buildLongReply() {
    const text = new FakeNode('div', { children: Array.from({ length: 12 }, (_, index) => paragraph(index + 1)) });
    const earlierCard = new FakeNode('section', { height: 40, text: 'Pending note' });
    const readerCard = new FakeNode('section', { children: [paragraph('card A'), paragraph('card B'), paragraph('card C')] });
    const ledger = new FakeNode('div', { children: [earlierCard, readerCard] });
    const reply = row(1, [text, ledger]);
    const scroller = new FakeScroller([row(0, [paragraph('older', 300)]), reply]);
    return { scroller, reply, text, earlierCard, readerCard, ledger };
}

describe('content-aware message anchors', () => {
    test('without the inner option the row-top anchor is unchanged', () => {
        const { scroller } = buildLongReply();
        scroller.scrollTop = 700;
        expect(captureVisibleMessageAnchor(scroller)).toEqual({ messageId: '1', offsetTop: -400 });
    });

    test('a note growing above the paragraph being read inside the same reply is compensated', () => {
        const { scroller, earlierCard } = buildLongReply();
        // Reply starts at 300; the reader card starts at 300 + 720 + 40 = 1060.
        scroller.scrollTop = 1080;
        const anchor = captureVisibleMessageAnchor(scroller, { inner: true });
        expect(anchor.messageId).toBe('1');
        expect(anchor.inner).toMatchObject({ tag: 'p', offsetTop: 40 });

        earlierCard.ownHeight = 640;
        expect(measureVisibleMessageAnchorShift(scroller, anchor)).toBe(600);
        expect(restoreVisibleMessageAnchor(scroller, anchor)).toBe(true);
        expect(scroller.scrollTop).toBe(1680);
        expect(anchor.inner.element.getBoundingClientRect().top).toBe(40);
    });

    test('a reasoning block opening above the line being read keeps that line in place', () => {
        const { scroller, text } = buildLongReply();
        scroller.scrollTop = 300 + 6 * 60 + 10;
        const anchor = captureVisibleMessageAnchor(scroller, { inner: true });
        const reading = anchor.inner.element;
        const before = reading.getBoundingClientRect().top;

        text.prepend(new FakeNode('details', { height: 250, text: 'Thinking' }));
        restoreVisibleMessageAnchor(scroller, anchor);
        expect(reading.getBoundingClientRect().top).toBe(before);
    });

    test('a redrawn block is found again by its words and position among repeats', () => {
        const { scroller, text } = buildLongReply();
        scroller.scrollTop = 300 + 3 * 60 + 20;
        const anchor = captureVisibleMessageAnchor(scroller, { inner: true });
        const key = anchor.inner.key;

        // Fresh nodes with the same words, plus a new paragraph on top.
        const fresh = text.children.map(child => new FakeNode('p', { height: child.ownHeight, text: child.text }));
        text.children.slice().forEach(child => child.remove());
        text.append(new FakeNode('p', { height: 120, text: 'A new opening paragraph.' }));
        fresh.forEach(child => text.append(child));

        restoreVisibleMessageAnchor(scroller, anchor);
        const match = text.children.find(child => `p\n${child.text}` === key);
        expect(match.getBoundingClientRect().top).toBe(anchor.inner.offsetTop);
    });

    test('a row whose top is on screen keeps the row-top anchor', () => {
        const { scroller } = buildLongReply();
        scroller.scrollTop = 290;
        expect(captureVisibleMessageAnchor(scroller, { inner: true })).toEqual({ messageId: '1', offsetTop: 10 });
    });

    test('when only a sliver of a row is left on screen the next row anchors the reader', () => {
        const older = row(0, [new FakeNode('p', { height: 500, text: 'One long block.' })]);
        const next = row(1, [paragraph(1)]);
        const scroller = new FakeScroller([older, next]);
        scroller.scrollTop = 480;
        expect(captureVisibleMessageAnchor(scroller, { inner: true })).toEqual({ messageId: '1', offsetTop: 20 });
    });

    test('a tall paragraph across the top edge stays anchored while a note below it finishes', () => {
        const long = new FakeNode('p', { height: 400, text: 'One long paragraph being read.' });
        const note = new FakeNode('section', { height: 40, text: 'Pending note' });
        const reply = row(0, [long, new FakeNode('div', { children: [note] })]);
        const scroller = new FakeScroller([reply, row(1, [paragraph(1)])]);
        scroller.scrollTop = 150;
        const anchor = captureVisibleMessageAnchor(scroller, { inner: true });
        expect(anchor.messageId).toBe('0');
        expect(anchor.inner).toMatchObject({ tag: 'p', key: 'p\nOne long paragraph being read.', offsetTop: -150 });

        note.ownHeight = 300;
        expect(measureVisibleMessageAnchorShift(scroller, anchor)).toBe(0);
        expect(long.getBoundingClientRect().top).toBe(-150);
    });

    test('positioned swipe chrome below the screen does not stop the search before the reply body', () => {
        const previous = globalThis.getComputedStyle;
        globalThis.getComputedStyle = node => ({ position: node.absoluteTop === null ? 'static' : 'absolute' });
        try {
            const text = new FakeNode('div', { children: Array.from({ length: 12 }, (_, index) => paragraph(index + 1)) });
            const arrow = new FakeNode('div', { height: 24, text: 'Swipe', absoluteTop: 5000 });
            const reply = row(1, [arrow, text]);
            const scroller = new FakeScroller([row(0, [paragraph('older', 300)]), reply]);
            scroller.scrollTop = 300 + 4 * 60 + 15;
            const anchor = captureVisibleMessageAnchor(scroller, { inner: true });
            expect(anchor.inner).toMatchObject({ tag: 'p', key: 'p\nParagraph 6 of the reply.' });

            text.prepend(new FakeNode('details', { height: 180, text: 'Thinking' }));
            expect(measureVisibleMessageAnchorShift(scroller, anchor)).toBe(180);
        } finally {
            globalThis.getComputedStyle = previous;
        }
    });

    test('falls back to the row top when the inner block is gone', () => {
        const { scroller, text } = buildLongReply();
        scroller.scrollTop = 300 + 2 * 60 + 10;
        const anchor = captureVisibleMessageAnchor(scroller, { inner: true });
        text.children.slice().forEach(child => child.remove());
        text.append(new FakeNode('p', { height: 60, text: 'Rewritten.' }));
        expect(measureVisibleMessageAnchorShift(scroller, anchor)).toBe(0);
    });

    test('a correction made outside the chat core is reported once to its listener', () => {
        const scroller = { id: 'chat' };
        const seen = [];
        setAnchorCorrectionListener(element => seen.push(element));
        try {
            noteAnchorCorrection(scroller);
            expect(seen).toEqual([scroller]);
            setAnchorCorrectionListener(null);
            noteAnchorCorrection(scroller);
            expect(seen).toHaveLength(1);
        } finally {
            setAnchorCorrectionListener(null);
        }
    });

    test('row changes from outside the chat core go through the registered runner once', () => {
        const { scroller, reply, earlierCard } = buildLongReply();
        const calls = [];
        setReaderChangeRunner((element, rows, mutate) => {
            calls.push({ element, rows });
            return { result: mutate() };
        });
        try {
            scroller.scrollTop = 1080;
            const result = changeRowsForReader(scroller, [reply], () => {
                earlierCard.ownHeight = 640;
                return 'done';
            });
            expect(result).toBe('done');
            expect(calls).toEqual([{ element: scroller, rows: [reply] }]);
            // The runner owns the correction; nothing is applied twice here.
            expect(scroller.scrollTop).toBe(1080);
        } finally {
            setReaderChangeRunner(null);
        }
    });

    test('without a runner a row change keeps the line being read and reports the correction', () => {
        const { scroller, reply, earlierCard } = buildLongReply();
        const seen = [];
        setAnchorCorrectionListener(element => seen.push(element));
        try {
            scroller.scrollTop = 1080;
            changeRowsForReader(scroller, [reply], () => { earlierCard.ownHeight = 640; });
            expect(scroller.scrollTop).toBe(1680);
            expect(seen).toEqual([scroller]);
        } finally {
            setAnchorCorrectionListener(null);
        }
    });

    test('a runner that declines falls back to the local correction', () => {
        const { scroller, reply, earlierCard } = buildLongReply();
        setReaderChangeRunner(() => undefined);
        try {
            scroller.scrollTop = 1080;
            changeRowsForReader(scroller, [reply], () => { earlierCard.ownHeight = 640; });
            expect(scroller.scrollTop).toBe(1680);
        } finally {
            setReaderChangeRunner(null);
        }
    });

    test('row chrome tells the runner to keep a reader resting at the bottom there', () => {
        const { scroller, reply } = buildLongReply();
        const calls = [];
        setReaderChangeRunner((element, rows, mutate, options) => {
            calls.push(options);
            return { result: mutate() };
        });
        try {
            changeRowsForReader(scroller, [reply], () => {}, { keepBottom: true });
            changeRowsForReader(scroller, [reply], () => {});
            expect(calls).toEqual([{ keepBottom: true }, { keepBottom: false }]);
        } finally {
            setReaderChangeRunner(null);
        }
    });

    test('response controls added under the last reply keep a reader resting at the bottom there', () => {
        const { scroller, reply, ledger } = buildLongReply();
        const seen = [];
        setAnchorCorrectionListener(element => seen.push(element));
        try {
            // 300 + 720 + 40 + 180 = 1240 tall in a 400 viewport.
            scroller.scrollTop = 840;
            changeRowsForReader(scroller, [reply], () => { ledger.append(new FakeNode('div', { height: 32, text: 'Response controls' })); }, { keepBottom: true });
            expect(scroller.scrollTop).toBe(872);
            expect(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop).toBe(0);
            expect(seen).toEqual([scroller]);
        } finally {
            setAnchorCorrectionListener(null);
        }
    });

    test('a plain row change at the bottom still keeps the line being read', () => {
        const { scroller, reply, ledger } = buildLongReply();
        scroller.scrollTop = 840;
        changeRowsForReader(scroller, [reply], () => { ledger.append(new FakeNode('div', { height: 32, text: 'Late note' })); });
        expect(scroller.scrollTop).toBe(840);
    });

    test('row chrome keeps the line being read for a reader scrolled up', () => {
        const { scroller, reply, text } = buildLongReply();
        scroller.scrollTop = 500;
        changeRowsForReader(scroller, [reply], () => { text.prepend(new FakeNode('details', { height: 250, text: 'Thinking' })); }, { keepBottom: true });
        expect(scroller.scrollTop).toBe(750);
    });
});
