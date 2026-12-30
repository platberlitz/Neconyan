/* global globalThis */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, test } from '@jest/globals';
import {
    PERF_LEVELS,
    PERF_MODES,
    PERF_STORAGE_KEY,
    autoPerf,
    imagePreloadStrategy,
    normalisePerf,
    normalisePerfChoice,
} from '../public/scripts/boxes-and-kitties/shared/craft.js';
import {
    PERF_CHANGE_EVENT,
    describePerf,
    perfSummaryText,
    readLowMemorySignals,
    setPerfChoice,
    subscribePerfChanges,
} from '../public/scripts/boxes-and-kitties/perf.js';
import {
    LOW_MEMORY_MODE_STORAGE_KEY,
    resetLowMemoryRuntimeForTests,
    setLowMemoryMode,
} from '../public/scripts/low-memory-mode.js';
import { BACKGROUND_MEMORY_SAVER_KEY, createBackgroundMemorySaver } from '../public/scripts/background-memory-saver.js';

function memoryStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => { map.set(key, String(value)); },
        removeItem: key => { map.delete(key); },
    };
}

class FakeNode {
    constructor(nodeType = 1) {
        this.nodeType = nodeType;
        this.parentNode = null;
        this.parentElement = null;
    }
    contains(node) {
        for (let parent = node; parent; parent = parent.parentNode) {
            if (parent === this) return true;
        }
        return false;
    }
    remove() {
        if (this.parentNode) {
            const idx = this.parentNode.childNodes.indexOf(this);
            if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
            this.parentNode = null;
            this.parentElement = null;
        }
    }
}

function makeFakeElement(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const classSet = new Set();
    const el = new FakeNode(1);
    Object.defineProperty(el, 'children', { get: () => el.childNodes.filter(node => node.nodeType === 1) });
    Object.assign(el, {
        tagName: String(tag).toUpperCase(),
        childNodes: [],
        dataset: {},
        style: {},
        hidden: false,
        textContent: '',
        className: '',
        classList: {
            add: (...names) => {
                for (const n of names) classSet.add(n);
                el.className = [...classSet].join(' ');
            },
            remove: (...names) => {
                for (const n of names) classSet.delete(n);
                el.className = [...classSet].join(' ');
            },
            contains: name => classSet.has(name) || String(el.className).split(/\s+/).includes(name),
            toggle: (name, force) => {
                const on = force === undefined ? !classSet.has(name) : Boolean(force);
                if (on) classSet.add(name);
                else classSet.delete(name);
                el.className = [...classSet].join(' ');
            },
        },
        setAttribute: (k, v) => {
            attrs.set(k, String(v));
            if (k === 'class') {
                classSet.clear();
                for (const part of String(v).split(/\s+/).filter(Boolean)) classSet.add(part);
                el.className = String(v);
            }
            if (k === 'src') el.src = String(v);
        },
        getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
        removeAttribute: k => {
            attrs.delete(k);
            if (k === 'src') el.src = '';
        },
        append: (...items) => {
            for (const item of items) {
                if (item == null || item === false) continue;
                const node = typeof item === 'string'
                    ? Object.assign(new FakeNode(3), { textContent: item })
                    : item;
                node.parentNode = el;
                node.parentElement = el;
                el.childNodes.push(node);
            }
        },
        appendChild: item => { el.append(item); return item; },
        replaceChildren: (...items) => { el.childNodes = []; el.append(...items); },
        addEventListener: (t, fn) => {
            if (!listeners.has(t)) listeners.set(t, new Set());
            listeners.get(t).add(fn);
        },
        removeEventListener: (t, fn) => listeners.get(t)?.delete(fn),
        querySelectorAll: selector => {
            const cls = selector.startsWith('.') ? selector.slice(1) : null;
            const out = [];
            const walk = node => {
                for (const child of node.childNodes || []) {
                    if (cls && child.classList?.contains(cls)) out.push(child);
                    walk(child);
                }
            };
            walk(el);
            return out;
        },
        querySelector: selector => el.querySelectorAll(selector)[0] ?? null,
    });
    return el;
}

function makeEnv({
    storage = {},
    reducedMotion = false,
    touch = false,
    narrow = false,
    deviceMemory = 8,
    cores = 8,
    iosDevice = null,
    nativeMemory = null,
    bodyClasses = [],
    lowMemoryAttr = null,
} = {}) {
    const classSet = new Set(bodyClasses);
    const listeners = new Map();
    const doc = {
        hidden: false,
        visibilityState: 'visible',
        body: { classList: { contains: name => classSet.has(name) } },
        documentElement: { dataset: lowMemoryAttr ? { sbLowMemory: lowMemoryAttr } : {} },
        addEventListener: (t, fn) => {
            if (!listeners.has(`doc:${t}`)) listeners.set(`doc:${t}`, new Set());
            listeners.get(`doc:${t}`).add(fn);
        },
        removeEventListener: (t, fn) => listeners.get(`doc:${t}`)?.delete(fn),
        dispatchDoc: type => {
            for (const fn of listeners.get(`doc:${type}`) || []) fn({ type });
        },
    };
    const win = {
        matchMedia: query => ({
            matches: query.includes('prefers-reduced-motion')
                ? reducedMotion
                : query.includes('pointer: coarse')
                    ? touch
                    : query.includes('max-width: 768px')
                        ? narrow
                        : false,
            addEventListener: () => {},
            removeEventListener: () => {},
        }),
        addEventListener: (type, fn) => {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
        dispatchEvent: event => {
            for (const fn of listeners.get(event.type) || []) fn(event);
        },
    };
    return {
        storage: memoryStorage(storage),
        doc,
        win,
        nav: { deviceMemory, hardwareConcurrency: cores },
        deviceMemory,
        cores,
        iosDevice,
        nativeMemory,
        lowMemoryState: { mode: 'auto', active: false, nativeMemory: null },
    };
}

globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
globalThis.matchMedia ??= query => globalThis.window.matchMedia(query);

describe('Boxes & Kitties performance tiers & memory hooks (M5.1)', () => {
    afterEach(() => {
        resetLowMemoryRuntimeForTests({ deviceMemory: 8, nativeMemory: null });
    });

    test('normalises Auto, Lite, Balanced, Rich and maps legacy full to rich', () => {
        expect(PERF_LEVELS).toEqual(['lite', 'balanced', 'rich']);
        expect(PERF_MODES).toEqual(['auto', 'lite', 'balanced', 'rich']);
        expect(normalisePerf('lite')).toBe('lite');
        expect(normalisePerf('balanced')).toBe('balanced');
        expect(normalisePerf('rich')).toBe('rich');
        expect(normalisePerf('full')).toBe('rich');
        expect(normalisePerf('unknown')).toBeNull();
        expect(normalisePerfChoice('')).toBe('auto');
        expect(normalisePerfChoice('auto')).toBe('auto');
        expect(normalisePerfChoice('full')).toBe('rich');
        expect(imagePreloadStrategy('lite')).toBe('active-only');
        expect(imagePreloadStrategy('balanced')).toBe('on-demand');
        expect(imagePreloadStrategy('rich')).toBe('eager');
    });

    test('autoPerf resolves Lite for low-memory, reduced motion, or <= 2 GiB RAM; Balanced on touch phones; Rich on capable desktops', () => {
        expect(autoPerf({ lowMemory: true, deviceMemory: 16, cores: 16 })).toBe('lite');
        expect(autoPerf({ reducedMotion: true, deviceMemory: 16, cores: 16 })).toBe('lite');
        expect(autoPerf({ deviceMemory: 2, cores: 8 })).toBe('lite');
        expect(autoPerf({ touch: true, narrow: true, deviceMemory: 4, cores: 6 })).toBe('balanced');
        expect(autoPerf({ touch: true, narrow: true, deviceMemory: 8, cores: 8 })).toBe('balanced');
        expect(autoPerf({ deviceMemory: 8, cores: 8 })).toBe('rich');
        expect(autoPerf({ deviceMemory: 6, cores: 4 })).toBe('balanced');
    });

    test('integrates neconyan:low-memory-mode:v1, classifyDeviceMemory, and iosMemoryProfile under Auto', () => {
        const forcedOn = describePerf(makeEnv({ storage: { [LOW_MEMORY_MODE_STORAGE_KEY]: 'on' }, deviceMemory: 16, cores: 12 }));
        expect(forcedOn.choice).toBe('auto');
        expect(forcedOn.resolved).toBe('lite');
        expect(forcedOn.lowMemory).toBe(true);
        expect(perfSummaryText(forcedOn)).toContain('low-memory mode');

        const iosLow = describePerf(makeEnv({
            deviceMemory: 0,
            cores: 6,
            iosDevice: { platform: 'ios', memoryBytes: 3 * 1024 * 1024 * 1024 },
        }));
        expect(iosLow.lowMemory).toBe(true);
        expect(iosLow.resolved).toBe('lite');

        const iosHigh = readLowMemorySignals(makeEnv({
            deviceMemory: 0,
            cores: 6,
            iosDevice: { platform: 'ios', memoryBytes: 6 * 1024 * 1024 * 1024 },
        }));
        expect(iosHigh.lowMemory).toBe(false);

        const androidLow = describePerf(makeEnv({
            deviceMemory: 0,
            nativeMemory: { schema: 1, totalMemoryMiB: 3072, isLowRamDevice: true },
        }));
        expect(androidLow.lowMemory).toBe(true);
        expect(androidLow.resolved).toBe('lite');
    });

    test('switches Auto to Lite for both prefers-reduced-motion and body.reduced-motion', () => {
        expect(describePerf(makeEnv({ reducedMotion: true, deviceMemory: 16, cores: 12 })).resolved).toBe('lite');
        expect(describePerf(makeEnv({ bodyClasses: ['reduced-motion'], deviceMemory: 16, cores: 12 })).resolved).toBe('lite');
        expect(describePerf(makeEnv({ deviceMemory: 16, cores: 12 })).resolved).toBe('rich');
    });

    test('persists manual tier choices and notifies subscribers on perf and low-memory-mode changes', () => {
        const env = makeEnv({ deviceMemory: 16, cores: 12 });
        const prevStorage = global.localStorage;
        const prevWin = global.window;
        const prevDoc = global.document;
        global.localStorage = env.storage;
        global.window = env.win;
        global.document = env.doc;
        try {
            resetLowMemoryRuntimeForTests({
                storage: env.storage,
                win: env.win,
                doc: env.doc,
                deviceMemory: 16,
                nativeMemory: null,
            });
            const events = [];
            const unsub = subscribePerfChanges(state => events.push(state), { doc: env.doc, win: env.win });

            const lite = setPerfChoice('lite', { storage: env.storage, win: env.win });
            expect(lite.choice).toBe('lite');
            expect(lite.resolved).toBe('lite');
            expect(env.storage.getItem(PERF_STORAGE_KEY)).toBe('lite');

            const rich = setPerfChoice('rich', { storage: env.storage, win: env.win });
            expect(rich.choice).toBe('rich');
            expect(rich.resolved).toBe('rich');
            expect(env.storage.getItem(PERF_STORAGE_KEY)).toBe('rich');

            const auto = setPerfChoice('auto', { storage: env.storage, win: env.win });
            expect(auto.choice).toBe('auto');
            expect(env.storage.getItem(PERF_STORAGE_KEY)).toBeNull();

            setLowMemoryMode('on');
            expect(events.some(entry => entry.choice === 'auto' && entry.resolved === 'lite')).toBe(true);
            expect(PERF_CHANGE_EVENT).toBe('neconyan:bk:perf-change');
            unsub();
        } finally {
            global.localStorage = prevStorage;
            global.window = prevWin;
            global.document = prevDoc;
        }
    });

    test('releases off-screen portrait and stage resources in Lite mode and via background-memory-saver', async () => {
        const env = makeEnv({ deviceMemory: 16, cores: 12 });
        const rootEl = makeFakeElement('div');
        rootEl.id = 'bk-root';
        const fakeDoc = {
            ...env.doc,
            createElement: tag => makeFakeElement(tag),
            createElementNS: (_ns, tag) => makeFakeElement(tag),
            createTextNode: text => Object.assign(new FakeNode(3), { textContent: String(text) }),
            getElementById: id => (id === 'bk-root' ? rootEl : null),
        };
        const prevDoc = global.document;
        const prevWin = global.window;
        const prevStorage = global.localStorage;
        const prevNode = global.Node;
        global.document = fakeDoc;
        global.window = env.win;
        global.localStorage = env.storage;
        global.Node = FakeNode;
        try {
            const { createTable } = await import('../public/scripts/boxes-and-kitties/views/table.js');
            const view = {
                id: 'bk-perf-test',
                title: 'Candlelit Hall',
                frozen: {
                    tier: 'alley-cat',
                    genre: 'cosy-mystery',
                    limits: { rerollsPerTurn: 1 },
                    gm: {
                        id: 'beau',
                        name: 'Beau',
                        frame: 'sprite',
                        sprites: {
                            neutral: 'img/boxes-and-kitties/beau/neutral.webp',
                            worried: 'img/boxes-and-kitties/beau/worried.webp',
                            pleased: 'img/boxes-and-kitties/beau/pleased.webp',
                        },
                    },
                },
                world: { title: 'Candlelit Hall', setting: 'Library' },
                art: { sceneBg: 'img/boxes-and-kitties/scenes/library.webp' },
                state: {
                    act: 1,
                    turn: 1,
                    phase: 'awaiting-choice',
                    sheet: { hp: 10, maxHp: 10, energy: 4, maxEnergy: 4, secondWinds: 1, statuses: [] },
                    clocks: { doom: { value: 0, max: 6 } },
                    turns: [],
                    choices: { items: [], rerollsUsed: 0 },
                    scene: { title: 'The Hearth', locationName: 'Library' },
                },
            };
            const api = {
                eventsUrl: () => '/api/boxes-and-kitties/campaigns/bk-perf-test/events',
                campaign: async () => view,
            };
            const table = createTable({
                api,
                view,
                perf: 'rich',
                setBusy: () => {},
                actions: { back: () => {}, sealed: () => {}, confirm: async () => true, studio: () => {} },
            });

            // Rich preloads all 3 distinct GM sprites up front
            expect(table.element.querySelectorAll('.bk-gm-face').length).toBe(3);

            // Switching to Lite drops off-screen cached portraits, keeping only the active face
            table.setPerf('lite');
            expect(table.element.querySelectorAll('.bk-gm-face').length).toBe(1);
            expect(table.element.querySelector('.bk-stage-bg').loading).toBe('lazy');

            // Background-memory-saver pressure event clears both portrait cache and stage art cleanly
            let released = null;
            env.storage.setItem(BACKGROUND_MEMORY_SAVER_KEY, 'on');
            const clients = new Set([{
                release: () => undefined,
                releaseCache: () => {
                    released = table.releaseCache({ aggressive: true });
                },
            }]);
            const saver = createBackgroundMemorySaver({
                document: fakeDoc,
                host: env.win,
                handlers: clients,
                storage: env.storage,
            });

            env.win.dispatchEvent({ type: 'neconyan:memory-lifecycle', detail: { state: 'pressure' } });
            expect(released).toEqual({ releasedFaces: 1, releasedStage: true });
            expect(table.element.querySelectorAll('.bk-gm-face').length).toBe(0);
            expect(table.element.querySelector('.bk-stage-bg').getAttribute('src')).toBeNull();

            saver.dispose();
            table.destroy();
        } finally {
            global.document = prevDoc;
            global.window = prevWin;
            global.localStorage = prevStorage;
            global.Node = prevNode;
        }
    });

    test('CSS reduced-motion guards cover both prefers-reduced-motion and body.reduced-motion without 0.01ms', () => {
        const css = readFileSync(resolve(process.cwd(), '../public/css/neconyan-boxes-and-kitties.css'), 'utf8');
        expect(css).not.toContain('0.01ms');
        expect(css).toContain('@media (prefers-reduced-motion: reduce)');
        expect(css).toContain('body.reduced-motion #bk-root');
        expect(css).toContain('#bk-root[data-bk-perf=\'lite\']');
    });
});
