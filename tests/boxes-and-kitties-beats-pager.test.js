/* global globalThis */
import { beforeAll, describe, expect, it } from '@jest/globals';

import {
    beatsForOpening,
    beatsForTurn,
    collectPortraitUrls,
    safePortraitUrl,
    speakerOf,
} from '../public/scripts/boxes-and-kitties/shared/beats.js';
import { partyChatBeats } from '../public/scripts/boxes-and-kitties/shared/party-chat-beats.js';

function kebab(name) {
    return name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
}

class FakeNode {
    constructor() {
        this.childNodes = [];
        this.parentNode = null;
    }

    append(...nodes) {
        for (const item of nodes) {
            const node = item instanceof FakeNode ? item : new FakeText(String(item));
            node.parentNode?.removeChild(node);
            node.parentNode = this;
            this.childNodes.push(node);
        }
    }

    get firstChild() {
        return this.childNodes[0] ?? null;
    }

    removeChild(node) {
        this.childNodes = this.childNodes.filter(child => child !== node);
        node.parentNode = null;
    }

    remove() {
        this.parentNode?.removeChild(this);
    }

    replaceChildren(...nodes) {
        for (const child of [...this.childNodes]) child.remove();
        this.append(...nodes);
    }

    get textContent() {
        return this.childNodes.map(child => child.textContent).join('');
    }

    set textContent(value) {
        this.replaceChildren();
        if (value !== '' && value !== null && value !== undefined) this.append(new FakeText(String(value)));
    }
}

class FakeText extends FakeNode {
    constructor(data) {
        super();
        this.data = data;
    }

    get textContent() {
        return this.data;
    }
}

class FakeElement extends FakeNode {
    constructor(tagName) {
        super();
        this.style = {};
        this.tagName = tagName.toUpperCase();
        this.localName = tagName.toLowerCase();
        this.attributes = new Map();
        this.listeners = new Map();
        this.scrollLeft = 0;
        this.clientWidth = 360;
        this.offsetLeft = 0;
        const element = this;
        this.dataset = new Proxy({}, {
            set(_target, key, value) {
                element.setAttribute(`data-${kebab(String(key))}`, String(value));
                return true;
            },
            get(_target, key) {
                return element.getAttribute(`data-${kebab(String(key))}`) ?? undefined;
            },
        });
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    removeAttribute(name) {
        this.attributes.delete(name);
    }

    get className() {
        return this.getAttribute('class') ?? '';
    }

    set className(value) {
        this.setAttribute('class', value);
    }

    get hidden() {
        return this.hasAttribute('hidden');
    }

    set hidden(value) {
        if (value) this.setAttribute('hidden', '');
        else this.removeAttribute('hidden');
    }

    addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
    }

    removeEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(type, list.filter(item => item !== fn));
    }

    click() {
        for (const fn of this.listeners.get('click') ?? []) fn({ target: this, preventDefault() {} });
    }

    scrollTo({ left = this.scrollLeft, top = this.scrollTop ?? 0 }) {
        this.scrollLeft = left;
        this.scrollTop = top;
    }
}

function makeView() {
    return {
        gm: {
            id: 'miso',
            displayName: 'Miso',
            title: 'The Lantern Keeper',
            sprites: {
                neutral: 'img/boxes-and-kitties/gms/miso/neutral.webp',
                pleased: 'img/boxes-and-kitties/gms/miso/pleased.webp',
                shocked: 'img/boxes-and-kitties/gms/miso/shocked.webp',
            },
        },
        persona: {
            name: 'Wren',
            portraitUrl: '/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait?v=abc123',
        },
        state: {
            character: { name: 'Wren' },
            avatar: {
                name: 'Miso',
                role: 'Game Master',
                sprites: { neutral: '/img/boxes-and-kitties/gms/miso/neutral.webp' },
            },
            party: [
                { id: 'ally-pip', name: 'Pip', role: 'Scout', portrait: '/api/boxes-and-kitties/art/asset/pip-portrait' },
            ],
            npcs: [
                { id: 'npc-mira', name: 'Mira', role: 'Harbourmaster', portrait: '/api/boxes-and-kitties/art/asset/mira-portrait' },
            ],
            cast: [
                { id: 'npc-mira', name: 'Mira', role: 'Harbourmaster' },
            ],
            opening: {
                narration: 'Rain on the dock.',
                lines: [
                    { tag: 'narrate', text: 'Rain on the dock.' },
                    { tag: 'say', speaker: 'npc-mira', expression: 'grim', text: '"Keep your lamp low."' },
                ],
            },
            epilogue: {
                narration: 'Morning breaks.',
                lines: [{ tag: 'narrate', text: 'Morning breaks.' }],
            },
        },
    };
}

let createPager;

beforeAll(async () => {
    globalThis.Node = FakeNode;
    globalThis.document = {
        createElement: tag => new FakeElement(tag),
        createElementNS: (_ns, tag) => new FakeElement(tag),
        createTextNode: text => new FakeText(text),
        body: new FakeElement('body'),
    };
    globalThis.window = {
        matchMedia: () => ({ matches: true }),
        requestAnimationFrame: fn => { fn(); return 1; },
        cancelAnimationFrame: () => {},
    };
    ({ createPager } = await import('../public/scripts/boxes-and-kitties/components/pager.js'));
});

describe('shared/beats', () => {
    it('translates preset party dialogue and leaves player and model writing verbatim', () => {
        const view = makeView();
        const translate = text => `Localised: ${text}`;
        const exchange = {
            person: 'ally-pip', name: 'Pip', prompt: 'wellbeing', player: 'How are you?', reply: 'I hear you.', status: 'quick',
        };
        expect(partyChatBeats(exchange, view, translate).map(beat => beat.text))
            .toEqual(['Localised: How are you?', 'Localised: I hear you.']);
        expect(partyChatBeats({ ...exchange, spoken: 'Did you see the rain?', status: 'written' }, view, translate).map(beat => beat.text))
            .toEqual(['Did you see the rain?', 'I hear you.']);
    });

    it('allows only local asset and campaign portrait paths', () => {
        expect(safePortraitUrl('/img/boxes-and-kitties/gms/miso/neutral.webp')).toBe('/img/boxes-and-kitties/gms/miso/neutral.webp');
        expect(safePortraitUrl('/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait?v=abc123')).toBe('/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait?v=abc123');
        expect(safePortraitUrl('https://evil.example/a.png')).toBe('');
        expect(safePortraitUrl('javascript:alert(1)')).toBe('');
    });

    it('resolves GM, NPC, party, avatar, and player speakers with portraits and roles', () => {
        const view = makeView();
        expect(speakerOf({ tag: 'narrate', text: 'Hello.' }, view)).toMatchObject({ role: 'gm', name: 'Miso' });
        expect(speakerOf({ tag: 'say', speaker: 'npc-mira', expression: 'grim', text: 'Wait.' }, view)).toMatchObject({
            role: 'npc',
            name: 'Mira',
            roleLabel: 'Harbourmaster',
            portraitUrl: '/api/boxes-and-kitties/art/asset/mira-portrait',
        });
        expect(speakerOf({ tag: 'say', speaker: 'ally-pip', expression: 'pleased', text: 'Ready.' }, view)).toMatchObject({
            role: 'party',
            name: 'Pip',
            roleLabel: 'Scout',
        });
        expect(speakerOf({ tag: 'say', speaker: 'gm-avatar', expression: 'pleased', text: 'Careful.' }, view)).toMatchObject({
            role: 'gm',
            id: 'gm',
            name: 'Miso',
            roleLabel: 'Companion',
            portraitUrl: '/img/boxes-and-kitties/gms/miso/pleased.webp',
        });
        expect(speakerOf({ tag: 'player', speaker: 'pc', expression: 'grim', text: '"Not yet."' }, view)).toMatchObject({
            role: 'player',
            name: 'Wren',
            portraitUrl: '/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait?v=abc123',
        });
    });

    it('builds opening, turn, and epilogue beats including player spoken line and portrait pool', () => {
        const view = makeView();
        expect(beatsForOpening(view)).toHaveLength(2);
        const turnBeats = beatsForTurn({
            number: 1,
            spoken: 'Hold the gate!',
            narration: 'Rain.',
            lines: [
                { tag: 'narrate', text: 'The hinges groan.' },
                { tag: 'say', speaker: 'npc-mira', expression: 'shocked', text: '"Brace it!"' },
                { tag: 'player', speaker: 'pc', expression: 'grim', text: '"I have it!"' },
            ],
        }, view);
        expect(turnBeats.map(b => `${b.role}:${b.kind}:${b.tag}:${b.badge ?? ''}`)).toEqual([
            'player:spoken:player:You said',
            'gm:line:narrate:',
            'npc:line:say:',
            'player:line:player:Written by the Game Master',
        ]);
        expect(collectPortraitUrls(turnBeats, view)).toEqual(expect.arrayContaining([
            '/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait?v=abc123',
            '/img/boxes-and-kitties/gms/miso/neutral.webp',
            '/api/boxes-and-kitties/art/asset/mira-portrait',
        ]));
    });
});

describe('components/pager', () => {
    it('turns pages with Next/Previous and lazily hydrates only neighbouring pages', () => {
        const rendered = [];
        const changed = [];
        const items = [0, 1, 2, 3, 4].map(i => ({
            key: `p-${i}`,
            label: `Page ${i + 1}`,
            render() {
                rendered.push(i);
                const div = new FakeElement('div');
                div.textContent = `Body ${i}`;
                return div;
            },
        }));
        const pager = createPager({
            label: 'Test pager',
            items,
            lazy: true,
            onChange: (idx, item) => changed.push([idx, item.key]),
        });
        expect(pager.count()).toBe(5);
        expect(pager.index()).toBe(0);
        // Only index 0 and its immediate neighbour 1 are hydrated initially
        expect(rendered).toEqual([0, 1]);
        pager.next();
        expect(pager.index()).toBe(1);
        expect(rendered).toEqual([0, 1, 2]);
        pager.go(4, { announce: false });
        expect(pager.index()).toBe(4);
        expect(rendered).toEqual([0, 1, 2, 3, 4]);
        expect(changed.map(c => c[0])).toEqual([1, 4]);
        pager.destroy();
    });

    it('lines the open page up again when its column changes width, without turning a page', () => {
        const original = globalThis.ResizeObserver;
        let resized;
        globalThis.ResizeObserver = class {
            constructor(callback) { resized = callback; }
            observe() {}
            disconnect() { resized = null; }
        };
        try {
            const changed = [];
            const pager = createPager({ label: 'Casebook', items: [0, 1, 2].map(i => ({ key: `p-${i}`, node: new FakeElement('p') })), onChange: idx => changed.push(idx) });
            let width = 572;
            Object.defineProperty(pager.track, 'clientWidth', { get: () => width });
            pager.track.scrollTo = ({ left }) => { pager.track.scrollLeft = left; };
            pager.next();
            expect(pager.track.scrollLeft).toBe(572);
            width = 518;
            resized();
            expect(pager.track.scrollLeft).toBe(518);
            expect(pager.index()).toBe(1);
            expect(changed).toEqual([1]);
            pager.destroy();
            expect(resized).toBeNull();
        } finally {
            if (original) globalThis.ResizeObserver = original;
            else delete globalThis.ResizeObserver;
        }
    });

    it('holds the width of the pages while a swipe turns them, and lines up the open page once it rests', () => {
        const changed = [];
        let width = 572;
        const pager = createPager({
            label: 'Casebook',
            items: [0, 1, 2, 3].map(i => ({ key: `p-${i}`, node: new FakeElement('p') })),
            onChange: index => {
                changed.push([index, pager.track.style.width]);
                // The first page of choices narrows the column.
                width = 518.5;
            },
        });
        const { track } = pager;
        track.getBoundingClientRect = () => ({ width: parseFloat(track.style.width) || width });
        Object.defineProperty(track, 'clientWidth', { get: () => Math.round(track.getBoundingClientRect().width) });
        track.scrollTo = ({ left }) => { track.scrollLeft = left; };
        const fire = type => track.listeners.get(type)?.forEach(listener => listener({ type, target: track }));
        const swipeTo = left => {
            fire('touchstart');
            fire('touchmove');
            track.scrollLeft = left;
            fire('touchend');
            fire('scrollend');
        };
        swipeTo(572);
        expect(changed).toEqual([[1, '572px']]);
        expect(track.style.width).toBe('');
        expect(track.scrollLeft).toBe(518.5);
        expect(pager.index()).toBe(1);

        // The second swipe can stop between pages even though the column kept its width.
        swipeTo(1045);
        expect(changed).toEqual([[1, '572px'], [2, '518.5px']]);
        expect(track.scrollLeft).toBe(1037);
        expect(pager.index()).toBe(2);
        pager.destroy();
    });

    it('shows one active page at a time and never auto-advances when new lines arrive', () => {
        const changed = [];
        const lines = (count, choices = false) => [
            ...Array.from({ length: count }, (_, i) => ({ key: `l-${i}`, kind: 'beat', node: new FakeElement('p') })),
            ...(choices ? [{ key: 'choices', kind: 'choices', node: new FakeElement('div') }] : []),
        ];
        const pager = createPager({ label: 'Casebook', items: lines(3), onChange: idx => changed.push(idx) });
        const slides = () => pager.track.childNodes;
        const open = () => slides().map(slide => !slide.inert && slide.getAttribute('aria-hidden') === 'false');
        expect(pager.element.dataset.bkTape).toBeUndefined();
        expect(open()).toEqual([true, false, false]);

        // Arriving streamed lines or choices must not jump ahead or expose future pages.
        pager.setPages(lines(5, true), { jumpTo: pager.index(), silent: true });
        expect(pager.index()).toBe(0);
        expect(open()).toEqual([true, false, false, false, false, false]);

        // Deliberate manual stepping opens exactly one page at a time.
        pager.next();
        expect(pager.index()).toBe(1);
        expect(open()).toEqual([false, true, false, false, false, false]);
        expect(slides().some(slide => slide.hidden || slide.hasAttribute('tabindex'))).toBe(false);

        // Even while reading an earlier passage, finalisation with more beats stays on the active page.
        pager.setPages(lines(6, true), { jumpTo: pager.index(), silent: true });
        expect(pager.index()).toBe(1);
        expect(open()).toEqual([false, true, false, false, false, false, false]);

        pager.prev();
        expect(pager.index()).toBe(0);
        expect(open()).toEqual([true, false, false, false, false, false, false]);
        expect(changed).toEqual([1, 0]);
        pager.destroy();
    });
});
