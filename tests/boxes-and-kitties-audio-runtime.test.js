/* global globalThis, document */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync(new URL('../src/boxes-and-kitties/audio/manifest-v1.json', import.meta.url), 'utf8'));
const coreTracks = manifest.assets.filter(asset => asset.chapter === 'core').map(asset => ({
    ...asset,
    url: `/api/boxes-and-kitties/audio/core/${asset.kind}/${asset.file}`,
}));

class FakeParam {
    constructor(value) {
        this.value = value;
    }
    cancelScheduledValues() {}
    setValueAtTime(value) {
        this.value = value;
    }
    linearRampToValueAtTime(value) {
        this.value = value;
    }
}

class FakeNode {
    constructor() {
        this.targets = [];
    }
    connect(node) {
        this.targets.push(node);
        return node;
    }
    disconnect() {}
}

class FakeGain extends FakeNode {
    constructor() {
        super();
        this.gain = new FakeParam(1);
    }
}

class FakeContext {
    static instances = [];
    constructor() {
        this.state = 'suspended';
        this.currentTime = 0;
        this.destination = new FakeNode();
        this.started = [];
        this.closed = false;
        FakeContext.instances.push(this);
    }
    createGain() {
        return new FakeGain();
    }
    createMediaElementSource(el) {
        const node = new FakeNode();
        node.el = el;
        return node;
    }
    createBiquadFilter() {
        const node = new FakeNode();
        node.frequency = new FakeParam(20000);
        return node;
    }
    createBufferSource() {
        const node = new FakeNode();
        node.start = when => this.started.push({ node, when });
        return node;
    }
    decodeAudioData(bytes) {
        return Promise.resolve({ bytes });
    }
    resume() {
        this.state = 'running';
        this.onstatechange?.();
        return Promise.resolve();
    }
    suspend() {
        this.state = 'suspended';
        this.onstatechange?.();
        return Promise.resolve();
    }
    close() {
        this.closed = true;
        this.state = 'closed';
        return Promise.resolve();
    }
}

class FakeAudio {
    static instances = [];
    static playResult = () => Promise.resolve();
    constructor() {
        this.paused = true;
        this.src = '';
        this.plays = 0;
        this.listeners = {};
        FakeAudio.instances.push(this);
    }
    addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
    }
    dispatch(type) {
        for (const fn of this.listeners[type] || []) fn({ type });
    }
    play() {
        this.plays += 1;
        const result = FakeAudio.playResult(this);
        return result.then(() => {
            this.paused = false;
        });
    }
    pause() {
        this.paused = true;
    }
    removeAttribute(name) {
        if (name === 'src') this.src = '';
    }
}

function makeTarget() {
    const listeners = new Map();
    return {
        listeners,
        addEventListener(type, fn, options) {
            listeners.set(type, { fn, options });
        },
        removeEventListener(type, fn) {
            if (listeners.get(type)?.fn === fn) listeners.delete(type);
        },
        fire(type) {
            listeners.get(type)?.fn({ type });
        },
    };
}

function makeButton() {
    const attributes = {};
    const glyph = { className: 'fa-solid fa-volume-high' };
    const target = makeTarget();
    return {
        ...target,
        attributes,
        glyph,
        title: '',
        isConnected: true,
        setAttribute(name, value) {
            attributes[name] = String(value);
        },
        querySelector: selector => (selector === 'i' ? glyph : null),
    };
}

const flush = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

let storage;
let fetchCalls;
let catalogueOk;
let runtime;
let audio;
let session;

function makeSession(extra = {}) {
    return {
        root: { ...makeTarget(), dataset: {} },
        signal: new AbortController().signal,
        look: { revision: 3, values: {} },
        current: { view: 'setup' },
        api: { putSettings: jest.fn(async revision => ({ revision: revision + 1 })) },
        ...extra,
    };
}

const liveDeck = () => FakeAudio.instances.find(el => el.src && !el.paused) || null;
const context = () => FakeContext.instances.at(-1);

beforeEach(async () => {
    storage = new Map();
    fetchCalls = [];
    catalogueOk = true;
    FakeAudio.instances = [];
    FakeAudio.playResult = () => Promise.resolve();
    FakeContext.instances = [];
    globalThis.window = globalThis;
    globalThis.AudioContext = FakeContext;
    globalThis.Audio = FakeAudio;
    globalThis.localStorage = {
        getItem: key => (storage.has(key) ? storage.get(key) : null),
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: key => storage.delete(key),
    };
    globalThis.document = { visibilityState: 'visible', ...makeTarget() };
    globalThis.fetch = async url => {
        fetchCalls.push(url);
        if (url.endsWith('/audio/catalogue')) {
            return { ok: catalogueOk, json: async () => ({ tracks: coreTracks, genreFamilies: manifest.genreFamilies }) };
        }
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
    };
    runtime = await import('../public/scripts/boxes-and-kitties/audio/runtime.js');
    session = makeSession();
});

afterEach(() => {
    audio?.dispose();
    audio = null;
    jest.useRealTimers();
    for (const key of ['AudioContext', 'Audio', 'localStorage', 'document', 'fetch', 'window']) delete globalThis[key];
});

async function start(extra = {}) {
    session = makeSession(extra);
    audio = runtime.createAudio(session);
    audio.view(session.current.view);
    await flush();
    return audio;
}

async function unlock() {
    session.root.fire('pointerdown');
    await flush(20);
}

describe('Boxes & Kitties sound runtime', () => {
    test('turns music and sound effects on by default but stays silent until the first tap', async () => {
        await start();
        expect(audio.settings()).toEqual(runtime.AUDIO_DEFAULTS);
        expect(audio.settings().musicEnabled).toBe(true);
        expect(audio.settings().sfxEnabled).toBe(true);
        expect(session.root.dataset.bkAudio).toBe('locked');
        for (const type of ['pointerdown', 'keydown', 'touchend']) {
            expect(session.root.listeners.get(type)?.options).toEqual({ capture: true, passive: true });
        }
        expect(FakeContext.instances).toHaveLength(0);
        expect(FakeAudio.instances.every(el => el.plays === 0)).toBe(true);
        expect(audio.snapshot()).toMatchObject({ unlocked: false, mood: 'hall', playing: false, trackCount: coreTracks.length });
    });

    test('the first tap unlocks sound invisibly and starts the hall loop', async () => {
        await start();
        await unlock();
        expect(context().state).toBe('running');
        expect(session.root.listeners.size).toBe(0);
        expect(liveDeck()?.src).toBe('/api/boxes-and-kitties/audio/core/music/hall-v1.mp3');
        expect(session.root.dataset).toMatchObject({ bkAudio: 'on', bkAudioTrack: 'music-core-hall-v1', bkAudioMood: 'hall' });
        const snapshot = audio.snapshot();
        expect(snapshot.playing).toBe(true);
        expect(snapshot.track).toMatchObject({ id: 'music-core-hall-v1', title: expect.any(String) });
        await wait(30);
        expect(fetchCalls.some(url => url.includes('/audio/core/sfx/'))).toBe(true);
    });

    test('a blocked play() relocks quietly and waits for the next tap', async () => {
        const unhandled = [];
        const onUnhandled = reason => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            FakeAudio.playResult = () => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
            await start();
            await unlock();
            await wait(10);
            expect(session.root.dataset.bkAudio).toBe('locked');
            expect(session.root.listeners.has('pointerdown')).toBe(true);
            expect(audio.snapshot().unlocked).toBe(false);
            FakeAudio.playResult = () => Promise.resolve();
            await unlock();
            expect(session.root.dataset.bkAudio).toBe('on');
            expect(liveDeck()).not.toBeNull();
            await wait(10);
            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    });

    test('stays silent when the catalogue or a music file is missing', async () => {
        catalogueOk = false;
        await start();
        await unlock();
        expect(audio.snapshot()).toMatchObject({ trackCount: 0, track: null, playing: false });
        expect(FakeAudio.instances.every(el => el.plays === 0)).toBe(true);
        audio.dispose();

        catalogueOk = true;
        FakeAudio.instances = [];
        await start();
        await unlock();
        const deck = liveDeck();
        deck.dispatch('error');
        expect(audio.snapshot().track).toBeNull();
        expect(session.root.dataset.bkAudioTrack).toBeUndefined();
        await expect(audio.test('no-such-cue')).resolves.toBe(false);
    });

    test('pauses when the page is hidden and resumes when it comes back', async () => {
        await start();
        await unlock();
        const deck = liveDeck();
        document.visibilityState = 'hidden';
        document.fire('visibilitychange');
        await wait(320);
        expect(context().state).toBe('suspended');
        expect(deck.paused).toBe(true);
        expect(session.root.dataset.bkAudio).toBe('on');
        document.visibilityState = 'visible';
        document.fire('visibilitychange');
        await flush(20);
        expect(context().state).toBe('running');
        expect(deck.paused).toBe(false);
        expect(audio.snapshot().unlocked).toBe(true);
    });

    test('keeps volumes in steps of 5, remembers them on the device and saves them to the account', async () => {
        const conflict = Object.assign(new Error('conflict'), { code: 'settings_conflict', data: { settings: { revision: 7 } } });
        await start();
        session.api.putSettings
            .mockImplementationOnce(async () => {
                throw conflict;
            })
            .mockImplementationOnce(async () => ({ revision: 8, values: { audio: { ...runtime.AUDIO_DEFAULTS, music: 35, master: 100 } } }));
        expect(audio.update({ music: 33 }, { save: false }).music).toBe(35);
        expect(audio.update({ master: 140 }).master).toBe(100);
        expect(runtime.normaliseAudio({ sfx: -10, voice: 52, muted: 'yes' })).toMatchObject({ sfx: 0, voice: 50, muted: false });
        expect(JSON.parse(storage.get(runtime.AUDIO_DEVICE_KEY))).toMatchObject({ music: 35, master: 100, muted: false });
        expect(session.api.putSettings).not.toHaveBeenCalled();
        await wait(360);
        await flush(20);
        expect(session.api.putSettings).toHaveBeenNthCalledWith(1, 3, { audio: { master: 100 } });
        expect(session.api.putSettings).toHaveBeenNthCalledWith(2, 7, { audio: { master: 100 } });
        expect(session.look.revision).toBe(8);
    });

    test('the one-tap mute button silences everything and says what it will do next', async () => {
        await start();
        await unlock();
        const deck = liveDeck();
        const muteButton = makeButton();
        audio.bindMute(muteButton);
        expect(muteButton.attributes).toMatchObject({ 'aria-pressed': 'false', 'aria-label': 'Mute sound' });
        muteButton.fire('click');
        expect(muteButton.attributes).toMatchObject({ 'aria-pressed': 'true', 'aria-label': 'Unmute sound' });
        expect(muteButton.title).toBe('Unmute sound');
        expect(muteButton.glyph.className).toBe('fa-solid fa-volume-xmark');
        expect(session.root.dataset.bkAudio).toBe('muted');
        expect(deck.paused).toBe(true);
        await expect(audio.test()).resolves.toBe(false);
        muteButton.fire('click');
        await flush(10);
        expect(session.root.dataset.bkAudio).toBe('on');
        expect(muteButton.glyph.className).toBe('fa-solid fa-volume-high');
        expect(liveDeck()).not.toBeNull();
    });

    test('follows the table into battle and plays cue sounds after the first tap', async () => {
        await start({ current: { view: 'table' } });
        await unlock();
        const table = state => ({ id: 'camp-1', frozen: { genre: 'high-fantasy' }, state: { phase: 'awaiting-choice', status: 'active', turns: [], ...state } });
        audio.cue('view', table());
        expect(audio.snapshot().mood).toBe('story');
        expect(liveDeck()?.src).toContain('story-v1.mp3');
        audio.cue('view', table({ mode: 'battle', battle: { frame: 'fight', round: 1, actors: [{ id: 'f', side: 'foe', role: 'boss', hp: 5, hpMax: 5 }] } }));
        expect(audio.snapshot()).toMatchObject({ mood: 'boss', track: { id: 'music-core-battle-v1' } });
        await wait(30);
        const before = context().started.length;
        audio.cue('roll', { roll: 9, outcome: 'SUCCESS' });
        await wait(30);
        expect(context().started.length).toBe(before + 2);
        audio.update({ fewerSounds: true }, { save: false });
        audio.cue('tap');
        await wait(30);
        expect(context().started.length).toBe(before + 2);
    });

    test('holds story music for a while before switching to tension', async () => {
        await start({ current: { view: 'table' } });
        await unlock();
        jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
        const table = state => ({ id: 'camp-1', frozen: { genre: '' }, state: { phase: 'awaiting-choice', status: 'active', turns: [], ...state } });
        audio.cue('view', table());
        expect(audio.snapshot().mood).toBe('story');
        audio.cue('view', table({ clocks: { doom: { now: 7, max: 8 } } }));
        expect(audio.snapshot().mood).toBe('story');
        jest.advanceTimersByTime(8000);
        expect(audio.snapshot().mood).toBe('tension');
        expect(audio.snapshot().track.id).toBe('music-core-story-v1');
    });

    test('dispose stops sound, closes the audio context and clears its marks', async () => {
        await start();
        await unlock();
        const ctx = context();
        audio.dispose();
        expect(session.root.dataset).toEqual({});
        expect(document.listeners.size).toBe(0);
        await wait(260);
        expect(ctx.closed).toBe(true);
        expect(FakeAudio.instances.every(el => el.paused && el.src === '')).toBe(true);
        audio = null;
    });
});
