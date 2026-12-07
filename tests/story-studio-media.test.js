/* global globalThis */
/**
 * Story Studio media (Story Mode, src/media.js): Read Aloud through the TTS capability,
 * Illustrate passage through the Quick Image Gen capability, the stored illustrations
 * and their figures, driven through a small fake DOM.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { registerExtensionCapability } from '../public/scripts/neconyan-conversation/extension-capabilities.js';
import { buildManuscript } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';
import {
    DISTILLED_PROMPT_LENGTH,
    MAX_ILLUSTRATIONS,
    addIllustration,
    distilVisualPrompt,
    getIllustrations,
    illustratePassage,
    isReadingAloud,
    isSafeIllustrationUrl,
    mountMedia,
    onReadAloudChange,
    openIllustrateSheet,
    readAloud,
    renderIllustrations,
    spokenPassageText,
    stopIllustration,
    stopReadAloud,
    unmountMedia,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/media.js';

// ---------------------------------------------------------------- a small fake DOM

function parseCompound(text) {
    const parts = { tag: null, id: null, classes: [], attrs: [] };
    const pattern = /([a-z][a-z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/giy;
    let match;
    let consumed = 0;
    while (consumed < text.length && (match = pattern.exec(text))) {
        consumed = pattern.lastIndex;
        if (match[1]) parts.tag = match[1].toUpperCase();
        else if (match[2]) parts.id = match[2];
        else if (match[3]) parts.classes.push(match[3]);
        else parts.attrs.push({ name: match[4], value: match[5] ?? match[6] ?? match[7] ?? null });
    }
    if (consumed !== text.length) throw new Error(`Unsupported selector: ${text}`);
    return parts;
}

function matchesCompound(node, compound) {
    if (!(node instanceof FakeElement)) return false;
    if (compound.tag && node.tagName !== compound.tag) return false;
    if (compound.id && node.getAttribute('id') !== compound.id) return false;
    if (compound.classes.some(name => !node.classList.contains(name))) return false;
    return compound.attrs.every(({ name, value }) => node.hasAttribute(name) && (value === null || node.getAttribute(name) === value));
}

function matchesSelector(node, selector) {
    return selector.split(',').some(part => {
        const chain = part.trim().split(/\s+/).map(parseCompound);
        if (!matchesCompound(node, chain.at(-1))) return false;
        let cursor = node.parentNode;
        for (let i = chain.length - 2; i >= 0; i--) {
            while (cursor && !matchesCompound(cursor, chain[i])) cursor = cursor.parentNode;
            if (!cursor) return false;
            cursor = cursor.parentNode;
        }
        return true;
    });
}

class FakeElement {
    constructor(tag, doc) {
        this.tagName = tag.toUpperCase();
        this.ownerDocument = doc;
        this.attributes = new Map();
        this.children = [];
        this.parentNode = null;
        this.listeners = new Map();
        this.style = {};
        this.ownText = '';
        const toAttr = key => `data-${key.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`)}`;
        this.dataset = new Proxy({}, {
            get: (_, key) => (typeof key === 'string' ? this.getAttribute(toAttr(key)) ?? undefined : undefined),
            set: (_, key, value) => { this.setAttribute(toAttr(key), value); return true; },
            deleteProperty: (_, key) => { this.removeAttribute(toAttr(key)); return true; },
            has: (_, key) => this.hasAttribute(toAttr(key)),
        });
        const classes = () => (this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
        this.classList = {
            contains: name => classes().includes(name),
            add: (...names) => this.setAttribute('class', [...new Set([...classes(), ...names])].join(' ')),
            remove: (...names) => this.setAttribute('class', classes().filter(name => !names.includes(name)).join(' ')),
            toggle: (name, force) => {
                const on = force ?? !classes().includes(name);
                if (on) this.classList.add(name); else this.classList.remove(name);
                return on;
            },
        };
    }
    get className() { return this.getAttribute('class') ?? ''; }
    set className(value) { this.setAttribute('class', value); }
    get id() { return this.getAttribute('id') ?? ''; }
    set id(value) { this.setAttribute('id', value); }
    get parentElement() { return this.parentNode instanceof FakeElement ? this.parentNode : null; }
    get childNodes() { return this.children; }
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] ?? null; }
    get lastElementChild() { return this.children.at(-1) ?? null; }
    get nextElementSibling() {
        const siblings = this.parentNode?.children ?? [];
        return siblings[siblings.indexOf(this) + 1] ?? null;
    }
    get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
    set textContent(value) {
        this.children.forEach(child => { child.parentNode = null; });
        this.children = [];
        this.ownText = String(value ?? '');
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    hasAttribute(name) { return this.attributes.has(name); }
    removeAttribute(name) { this.attributes.delete(name); }
    append(...nodes) {
        for (const node of nodes) {
            if (typeof node === 'string') {
                const text = new FakeElement('#text', this.ownerDocument);
                text.ownText = node;
                this.insertBefore(text, null);
            } else {
                this.insertBefore(node, null);
            }
        }
    }
    insertBefore(node, reference) {
        node.remove();
        const at = reference ? this.children.indexOf(reference) : -1;
        if (at < 0) this.children.push(node);
        else this.children.splice(at, 0, node);
        node.parentNode = this;
        return node;
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
    }
    matches(selector) { return matchesSelector(this, selector); }
    closest(selector) {
        for (let cursor = this; cursor instanceof FakeElement; cursor = cursor.parentNode) if (cursor.matches(selector)) return cursor;
        return null;
    }
    querySelectorAll(selector) {
        const out = [];
        const walk = node => {
            for (const child of node.children) {
                if (child.tagName !== '#TEXT' && matchesSelector(child, selector)) out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(listener);
    }
    removeEventListener(type, listener) {
        this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== listener));
    }
    click() {
        const event = { type: 'click', target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} };
        for (const listener of [...(this.listeners.get('click') ?? [])]) listener.call(this, event);
    }
}

function fakeDocument() {
    const doc = {};
    doc.createElement = tag => new FakeElement(tag, doc);
    doc.documentElement = doc.createElement('html');
    doc.body = doc.createElement('body');
    doc.documentElement.append(doc.body);
    doc.getElementById = id => doc.documentElement.querySelector(`#${id}`);
    doc.querySelectorAll = selector => doc.documentElement.querySelectorAll(selector);
    doc.querySelector = selector => doc.documentElement.querySelector(selector);
    return doc;
}

function renderChat(doc, chat) {
    const root = doc.createElement('div');
    root.id = 'chat';
    chat.forEach((message, index) => {
        const mes = doc.createElement('div');
        mes.className = 'mes';
        mes.setAttribute('mesid', String(index));
        const block = doc.createElement('div');
        block.className = 'mes_block';
        const name = doc.createElement('div');
        name.className = 'ch_name';
        const text = doc.createElement('div');
        text.className = 'mes_text';
        text.textContent = message.mes;
        block.append(name, text);
        mes.append(block);
        root.append(mes);
    });
    doc.body.append(root);
    return root;
}

// ---------------------------------------------------------------- fixtures

const PASSAGE = [
    '“We have to go now,” Mara whispered.',
    'The harbour lay under a grey rain, lanterns swinging above the wet stone quay.',
    'She pulled her *crimson* cloak tighter and watched the fishing boats rock against the pier.',
    '\'Not yet,\' said Tom.',
    'Somewhere a bell rang.',
].join(' ');

let doc;
let context;
let unregister;
let toastr;

const mesEl = index => doc.querySelector(`#chat .mes[mesid="${index}"]`);
const textEl = index => mesEl(index).querySelector('.mes_text');
const blockEl = index => mesEl(index).querySelector('.mes_block');

function story(mes, extra = {}) {
    return { name: 'Mara', is_user: false, mes, extra };
}

beforeEach(() => {
    doc = fakeDocument();
    doc.body.classList.add('sbstory');
    globalThis.document = doc;
    toastr = { info: jest.fn(), warning: jest.fn(), error: jest.fn(), success: jest.fn() };
    globalThis.toastr = toastr;
    context = {
        chat: [
            story('It began at the harbour.'),
            story(`<p>The <b>lantern</b> swung.</p>\n\n${PASSAGE}`, { story_mode: { cuts: [], keep: true } }),
            { name: 'You', is_user: true, mes: 'A note.', is_system: true },
        ],
        name2: 'Mara',
        extensionSettings: { tts: { enabled: true } },
        saveChat: jest.fn(async () => true),
        getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'token' }),
        eventTypes: {},
        eventSource: { on: jest.fn(), removeListener: jest.fn() },
    };
    globalThis.SillyTavern = { getContext: () => context };
    renderChat(doc, context.chat);
    unregister = [];
});

afterEach(() => {
    unmountMedia();
    unregister.forEach(off => off());
    jest.useRealTimers();
    delete globalThis.SillyTavern;
    delete globalThis.document;
    delete globalThis.toastr;
});

function installTts(overrides = {}) {
    const tts = {
        narrateTtsMessage: jest.fn(async () => true),
        stopPlayback: jest.fn(),
        isPlaying: jest.fn(() => true),
        ...overrides,
    };
    unregister.push(registerExtensionCapability('tts', tts));
    return tts;
}

function installQig(generateImage = jest.fn(async () => ({ url: '/user/images/QuickImageGen/harbour.png' }))) {
    const qig = { generateImage, ensureReady: jest.fn(async () => {}) };
    unregister.push(registerExtensionCapability('quick-image-gen', qig));
    return qig;
}

// ---------------------------------------------------------------- tests

describe('distilVisualPrompt', () => {
    it('keeps the concrete scene, setting and mood without the dialogue', () => {
        const prompt = distilVisualPrompt(PASSAGE, { characterName: 'Mara' });
        expect(prompt.startsWith('Mara, ')).toBe(true);
        expect(prompt).toContain('harbour');
        expect(prompt).toContain('crimson cloak');
        expect(prompt).toMatch(/mood$/);
        expect(prompt).not.toContain('We have to go');
        expect(prompt).not.toContain('Not yet');
        expect(prompt).not.toMatch(/["“”‘’]/);
        expect(prompt.length).toBeLessThanOrEqual(DISTILLED_PROMPT_LENGTH);
    });

    it('stays within the length it is given and copes with empty text', () => {
        const long = Array.from({ length: 40 }, (_, i) => `The tower ${i} stood over the misty valley in golden evening light.`).join(' ');
        expect(distilVisualPrompt(long, { maxLength: 120 }).length).toBeLessThanOrEqual(120);
        expect(distilVisualPrompt('')).toBe('');
        expect(distilVisualPrompt('', { characterName: 'Mara' })).toBe('Mara');
        expect(distilVisualPrompt('He went away from them all.')).toBe('He went away from them all');
    });
});

describe('spokenPassageText', () => {
    it('reads the prose only: no markup, thinking or code', () => {
        const text = spokenPassageText('<think>plan the scene</think><p>The <b>lantern</b> &amp; the *rain*.</p>\n```js\ncode()\n```\n# Heading\n[a link](https://example.com)');
        expect(text).toBe('The lantern & the rain.\n\nHeading\na link');
    });
});

describe('Read Aloud', () => {
    it('explains how to turn text to speech on when it is unavailable', async () => {
        context.extensionSettings = { disabledExtensions: ['tts'] };
        expect(await readAloud(1)).toBe(false);
        expect(toastr.warning).toHaveBeenLastCalledWith(expect.stringContaining('Manage extensions'));

        const tts = installTts();
        context.extensionSettings = { tts: { enabled: false } };
        expect(await readAloud(1)).toBe(false);
        expect(toastr.warning).toHaveBeenLastCalledWith('Read Aloud needs text to speech. Tick Enabled in Extensions > Built-in > TTS, then try again.');
        expect(tts.narrateTtsMessage).not.toHaveBeenCalled();
        expect(mesEl(1).hasAttribute('data-sbstory-reading')).toBe(false);
    });

    it('speaks the clean passage and marks it while it plays, until the voice runs out', async () => {
        jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
        const tts = installTts();
        const changes = [];
        const off = onReadAloudChange(state => changes.push(state));

        expect(await readAloud(1)).toBe(true);
        const [spoken, options] = tts.narrateTtsMessage.mock.calls[0];
        expect(spoken.mes).toBe(spokenPassageText(context.chat[1].mes));
        expect(spoken.mes).not.toMatch(/[<>*]/);
        expect(spoken.mes).toContain('The lantern swung.');
        expect(spoken).toMatchObject({ name: 'Mara', is_user: false, extra: {} });
        expect(options).toMatchObject({ manual: true, force: true });

        expect(isReadingAloud()).toBe(true);
        expect(isReadingAloud(1)).toBe(true);
        expect(isReadingAloud(0)).toBe(false);
        expect(mesEl(1).getAttribute('data-sbstory-reading')).toBe('true');
        const bar = blockEl(1).querySelector('[data-sbstory-reading-bar]');
        expect(bar.nextElementSibling).toBe(textEl(1));
        expect(textEl(1).querySelector('[data-sbstory-reading-bar]')).toBeNull();
        expect(changes.at(-1)).toEqual({ mesId: 1, active: true, state: 'playing' });

        tts.isPlaying.mockReturnValue(false);
        jest.advanceTimersByTime(1000);
        expect(isReadingAloud()).toBe(false);
        expect(mesEl(1).hasAttribute('data-sbstory-reading')).toBe(false);
        expect(doc.querySelector('[data-sbstory-reading-bar]')).toBeNull();
        expect(changes.at(-1)).toEqual({ mesId: null, active: false, state: null });
        expect(tts.stopPlayback).not.toHaveBeenCalled();
        off();
    });

    it('stops from the Stop button, stopReadAloud or a second press', async () => {
        const tts = installTts();
        const listener = jest.fn();
        const off = onReadAloudChange(listener);

        await readAloud(1);
        blockEl(1).querySelector('.sbstory-reading-stop').click();
        expect(tts.stopPlayback).toHaveBeenCalledTimes(1);
        expect(isReadingAloud()).toBe(false);
        expect(mesEl(1).hasAttribute('data-sbstory-reading')).toBe(false);

        await readAloud(1);
        expect(stopReadAloud()).toBe(true);
        expect(stopReadAloud()).toBe(false);
        expect(tts.stopPlayback).toHaveBeenCalledTimes(2);

        await readAloud(1);
        expect(await readAloud(1)).toBe(false);
        expect(isReadingAloud()).toBe(false);
        expect(tts.stopPlayback).toHaveBeenCalledTimes(3);

        off();
        listener.mockClear();
        await readAloud(1);
        expect(listener).not.toHaveBeenCalled();
    });

    it('lets the TTS extension explain a refusal and clears the marker', async () => {
        installTts({ narrateTtsMessage: jest.fn(async () => false) });
        expect(await readAloud(1)).toBe(false);
        expect(isReadingAloud()).toBe(false);
        expect(mesEl(1).hasAttribute('data-sbstory-reading')).toBe(false);
        expect(await readAloud(2)).toBe(false);
    });
});

describe('Illustrate passage', () => {
    it('explains that Quick Image Gen is needed when it is missing', async () => {
        context.Popup = jest.fn();
        expect(await illustratePassage(1, { prompt: 'A harbour at night' })).toBeNull();
        expect(await openIllustrateSheet(1)).toBeNull();
        expect(toastr.warning).toHaveBeenCalledTimes(2);
        expect(toastr.warning).toHaveBeenLastCalledWith(expect.stringContaining('Quick Image Gen'));
        expect(context.Popup).not.toHaveBeenCalled();
        expect(getIllustrations(context.chat[1])).toEqual([]);
    });

    it('stores a bounded list of illustrations beside the Story Mode state and saves the chat', async () => {
        let n = 0;
        const qig = installQig(jest.fn(async () => ({ url: `/user/images/QuickImageGen/scene-${n++}.png` })));
        const message = context.chat[1];
        const prose = message.mes;
        message.swipes = [message.mes];
        message.swipe_id = 0;
        message.swipe_info = [{ extra: {} }];

        const stored = await illustratePassage(1, { prompt: '  A rain-soaked harbour,\n lanterns  ' });
        expect(stored).toMatchObject({ url: '/user/images/QuickImageGen/scene-0.png', prompt: 'A rain-soaked harbour, lanterns' });
        expect(qig.generateImage).toHaveBeenCalledWith('A rain-soaked harbour, lanterns', '', expect.objectContaining({ signal: expect.any(AbortSignal) }));
        expect(context.saveChat).toHaveBeenCalledTimes(1);
        expect(message.extra.story_mode.cuts).toEqual([]);
        expect(message.extra.story_mode.keep).toBe(true);
        expect(message.swipe_info[0].extra.story_mode.illustrations).toHaveLength(1);

        for (let i = 0; i < MAX_ILLUSTRATIONS + 2; i++) await illustratePassage(1, { prompt: `Take ${i}` });
        const list = getIllustrations(message);
        expect(list).toHaveLength(MAX_ILLUSTRATIONS);
        expect(list.at(-1).prompt).toBe(`Take ${MAX_ILLUSTRATIONS + 1}`);
        expect(message.extra.story_mode.illustrations).toHaveLength(MAX_ILLUSTRATIONS);
        expect(message.mes).toBe(prose);
        expect(JSON.stringify(message.extra)).not.toContain('lantern swung');
    });

    it('saves an inline image to user images instead of keeping its bytes in the chat', async () => {
        installQig(jest.fn(async () => ({ url: 'data:image/png;base64,iVBORw0KGgo=' })));
        const realFetch = globalThis.fetch;
        globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ path: 'user/images/StoryStudio/story-1.png' }) }));
        try {
            const stored = await illustratePassage(1, { prompt: 'A harbour' });
            expect(stored.url).toBe('/user/images/StoryStudio/story-1.png');
            const [address, request] = globalThis.fetch.mock.calls[0];
            expect(address).toBe('/api/images/upload');
            expect(JSON.parse(request.body)).toMatchObject({ image: 'iVBORw0KGgo=', format: 'png', ch_name: 'StoryStudio' });
            expect(request.headers['X-CSRF-Token']).toBe('token');
            expect(JSON.stringify(context.chat[1].extra)).not.toContain('base64');
        } finally {
            globalThis.fetch = realFetch;
        }
    });

    it('can be stopped, and reports a failure without storing anything', async () => {
        installQig(jest.fn((prompt, negative, { signal }) => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })));
        const pending = illustratePassage(1, { prompt: 'A harbour' });
        expect(stopIllustration()).toBe(true);
        expect(await pending).toBeNull();
        expect(toastr.error).not.toHaveBeenCalled();

        unregister.splice(0).forEach(off => off());
        installQig(jest.fn(async () => { throw new Error('Provider is offline.'); }));
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await illustratePassage(1, { prompt: 'A harbour' })).toBeNull();
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
        expect(toastr.error).toHaveBeenCalledWith('The illustration could not be made. Provider is offline.');
        expect(getIllustrations(context.chat[1])).toEqual([]);
        expect(context.saveChat).not.toHaveBeenCalled();
    });

    it('opens an editable sheet prefilled with the distilled prompt', async () => {
        const qig = installQig();
        const shown = [];
        let answer = 'The quay at dusk, in my own words';
        context.POPUP_TYPE = { INPUT: 3 };
        context.Popup = class {
            constructor(content, type, value, options) {
                shown.push({ content, type, value, options });
                this.dlg = doc.createElement('dialog');
                this.mainInput = doc.createElement('textarea');
            }
            async show() { return answer; }
        };
        await openIllustrateSheet(1);
        expect(shown[0].value).toBe(distilVisualPrompt(context.chat[1].mes, { characterName: 'Mara' }));
        expect(shown[0].type).toBe(3);
        expect(shown[0].options).toMatchObject({ okButton: 'Generate', cancelButton: 'Cancel' });
        expect(shown[0].content.textContent).toContain('Illustrate passage');
        expect(qig.generateImage).toHaveBeenCalledWith('The quay at dusk, in my own words', '', expect.any(Object));

        answer = null;
        await openIllustrateSheet(1);
        expect(qig.generateImage).toHaveBeenCalledTimes(1);
    });

    it('accepts only saved user images or https addresses', () => {
        expect(isSafeIllustrationUrl('/user/images/QuickImageGen/a%20b.png')).toBe(true);
        expect(isSafeIllustrationUrl('user/images/Story/a.webp')).toBe(true);
        expect(isSafeIllustrationUrl('https://cdn.example/a.png')).toBe(true);
        expect(isSafeIllustrationUrl('javascript:alert(1)')).toBe(false);
        expect(isSafeIllustrationUrl('/user/images/../secrets.png')).toBe(false);
        expect(isSafeIllustrationUrl('data:image/png;base64,AAAA')).toBe(false);
        expect(addIllustration(context.chat[1], { url: 'javascript:alert(1)' })).toBeNull();
    });
});

describe('renderIllustrations', () => {
    beforeEach(() => {
        addIllustration(context.chat[1], { url: '/user/images/QuickImageGen/one.png', prompt: 'ILLUSTRATION-PROMPT one', at: 1 });
        addIllustration(context.chat[1], { url: '/user/images/QuickImageGen/two.png', prompt: 'ILLUSTRATION-PROMPT two', at: 2 });
    });

    it('places figures above the prose, inside the block and never inside .mes_text', () => {
        const prose = textEl(1).textContent;
        renderIllustrations();
        const figures = blockEl(1).querySelectorAll('figure[data-sbstory-illustration]');
        expect(figures).toHaveLength(2);
        expect(figures.every(figure => figure.parentElement === blockEl(1))).toBe(true);
        expect(figures[0].nextElementSibling).toBe(figures[1]);
        expect(figures[1].nextElementSibling).toBe(textEl(1));
        expect(figures[0].classList.contains('sbstory-illustration')).toBe(true);
        expect(figures[0].querySelector('img').getAttribute('src')).toBe('/user/images/QuickImageGen/one.png');
        expect(textEl(1).querySelector('[data-sbstory-illustration]')).toBeNull();
        expect(textEl(1).textContent).toBe(prose);
        expect(blockEl(0).querySelector('[data-sbstory-illustration]')).toBeNull();
        expect(blockEl(2).querySelector('[data-sbstory-illustration]')).toBeNull();

        renderIllustrations();
        renderIllustrations(doc);
        const again = blockEl(1).querySelectorAll('[data-sbstory-illustration]');
        expect(again).toEqual(figures);
        expect(again[0]).toBe(figures[0]);
    });

    it('puts figures back after the passage is rebuilt, and takes them away outside Story Mode', () => {
        renderIllustrations();
        const fresh = doc.createElement('div');
        fresh.className = 'mes_text';
        fresh.textContent = 'Rebuilt.';
        textEl(1).remove();
        blockEl(1).querySelectorAll('[data-sbstory-illustration]').forEach(node => node.remove());
        blockEl(1).append(fresh);
        renderIllustrations(mesEl(1));
        const figures = blockEl(1).querySelectorAll('[data-sbstory-illustration]');
        expect(figures).toHaveLength(2);
        expect(figures.at(-1).nextElementSibling).toBe(fresh);

        doc.body.classList.remove('sbstory');
        renderIllustrations();
        expect(doc.querySelector('[data-sbstory-illustration]')).toBeNull();
    });

    it('removes one illustration from its Remove button', async () => {
        renderIllustrations();
        blockEl(1).querySelector('.sbstory-illustration-remove').click();
        await Promise.resolve();
        expect(getIllustrations(context.chat[1]).map(item => item.at)).toEqual([2]);
        expect(blockEl(1).querySelectorAll('[data-sbstory-illustration]')).toHaveLength(1);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
    });

    it('never puts illustration text into the manuscript', async () => {
        const before = buildManuscript(context.chat);
        installQig(jest.fn(async () => ({ url: '/user/images/QuickImageGen/three.png' })));
        await illustratePassage(1, { prompt: 'ILLUSTRATION-PROMPT three' });
        renderIllustrations();
        const manuscript = buildManuscript(context.chat);
        expect(manuscript).toBe(before);
        expect(manuscript).not.toContain('ILLUSTRATION-PROMPT');
        expect(manuscript).not.toContain('user/images');
        expect(spokenPassageText(context.chat[1].mes)).not.toContain('ILLUSTRATION-PROMPT');
    });

    it('cleans up every figure and marker on unmount', async () => {
        installTts();
        mountMedia();
        renderIllustrations();
        await readAloud(1);
        unmountMedia();
        expect(doc.querySelector('[data-sbstory-illustration]')).toBeNull();
        expect(doc.querySelector('[data-sbstory-reading-bar]')).toBeNull();
        expect(mesEl(1).hasAttribute('data-sbstory-reading')).toBe(false);
        expect(isReadingAloud()).toBe(false);
    });
});
