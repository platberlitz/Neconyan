/* global globalThis */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';

import { decisionPresetOptions } from '../src/boxes-and-kitties/decision.js';

class FakeText {
    constructor(text) {
        this.textContent = String(text);
        this.parentNode = null;
    }
    remove() {
        this.parentNode?.removeChild(this);
    }
}

class FakeElement {
    constructor(tagName) {
        this.tagName = tagName.toUpperCase();
        this.childNodes = [];
        this.parentNode = null;
        this.attrs = new Map();
        this.dataset = {};
        this.listeners = new Map();
        this.value = '';
        this.disabled = false;
        this.checked = false;
        this.selected = false;
        this.id = '';
        this.className = '';
        this.style = {};
    }

    append(...nodes) {
        for (const item of nodes) {
            if (item === null || item === undefined || item === false) continue;
            const node = (item instanceof FakeElement || item instanceof FakeText) ? item : new FakeText(item);
            node.parentNode?.removeChild(node);
            node.parentNode = this;
            this.childNodes.push(node);
        }
    }

    appendChild(node) {
        this.append(node);
        return node;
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

    setAttribute(name, value) {
        const str = String(value);
        this.attrs.set(name, str);
        if (name === 'id') this.id = str;
        if (name === 'class') this.className = str;
        if (name === 'value') this.value = str;
        if (name.startsWith('data-')) {
            const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            this.dataset[camel] = str;
        }
    }

    getAttribute(name) {
        return this.attrs.get(name) ?? null;
    }

    addEventListener(type, fn) {
        const list = this.listeners.get(type) || [];
        list.push(fn);
        this.listeners.set(type, list);
    }

    dispatchEvent(event) {
        for (const fn of this.listeners.get(event.type) || []) {
            fn(event);
        }
        return true;
    }

    click() {
        if (typeof this.onclick === 'function') this.onclick({ type: 'click', target: this });
        this.dispatchEvent({ type: 'click', target: this });
    }

    get textContent() {
        return this.childNodes.map(child => child.textContent).join('');
    }

    set textContent(value) {
        this.replaceChildren();
        if (value !== '' && value !== null && value !== undefined) this.append(new FakeText(value));
    }

    walk(fn) {
        fn(this);
        for (const child of this.childNodes) {
            if (child instanceof FakeElement) child.walk(fn);
        }
    }

    findAll(pred) {
        const out = [];
        this.walk(el => {
            if (pred(el)) out.push(el);
        });
        return out;
    }

    querySelectorAll(selector) {
        if (selector === 'button') return this.findAll(el => el.tagName === 'BUTTON');
        if (selector === 'optgroup option') {
            return this.findAll(el => el.tagName === 'OPTION' && el.parentNode?.tagName === 'OPTGROUP');
        }
        return [];
    }
}

let prevDocument;
let prevNode;
let decisionPickerField;
let storytellerField;
let createPowersPanel;
let putSettingsPatch;

beforeAll(async () => {
    prevDocument = globalThis.document;
    prevNode = globalThis.Node;
    globalThis.Node = FakeElement;
    globalThis.document = {
        createElement: tag => new FakeElement(tag),
        createTextNode: text => new FakeText(text),
        createDocumentFragment: () => new FakeElement('fragment'),
    };
    ({ decisionPickerField } = await import('../public/scripts/boxes-and-kitties/components/decision-picker.js'));
    ({ storytellerField } = await import('../public/scripts/boxes-and-kitties/components/storyteller.js'));
    ({ createPowersPanel } = await import('../public/scripts/boxes-and-kitties/views/powers-panel.js'));
    ({ putSettingsPatch } = await import('../public/scripts/boxes-and-kitties/components/settings-patch.js'));
});

afterAll(() => {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevNode === undefined) delete globalThis.Node;
    else globalThis.Node = prevNode;
});

describe('Boxes & Kitties Wave 1C: Decisions (Jev) picker and per-role routing UI', () => {
    test('renders all 37 curated Decision presets grouped by family and saves one-tap quick picks', async () => {
        const presets = decisionPresetOptions();
        expect(presets).toHaveLength(37);

        let savedSettings = {
            revision: 4,
            values: {
                decision: { source: 'off', presetId: '', endpoint: '', model: '', threshold: null, profileId: '' },
                decisionFallbacks: [],
            },
            storyteller: {
                profiles: [{ id: 'p-nano', name: 'Nano Fast', model: 'glm-5' }],
            },
            decisionStatus: {
                mewmory: { ready: true, model: 'typesafe/jev-latest' },
                providers: { nanogpt: true, openrouter: false },
                active: { ready: false, reason: 'off', model: '', threshold: null },
                presetCount: 37,
            },
        };

        const patches = [];
        const api = {
            putSettings: async (revision, patch) => {
                patches.push({ revision, patch });
                savedSettings = {
                    ...savedSettings,
                    revision: revision + 1,
                    values: {
                        ...savedSettings.values,
                        ...patch,
                    },
                    decisionStatus: {
                        ...savedSettings.decisionStatus,
                        active: {
                            ready: patch.decision?.source !== 'off',
                            reason: patch.decision?.source === 'off' ? 'off' : 'ready',
                            model: patch.decision?.presetId || '',
                            threshold: patch.decision?.threshold ?? 0.5,
                        },
                    },
                };
                return savedSettings;
            },
        };

        const notices = [];
        const picker = decisionPickerField({
            api,
            read: () => savedSettings,
            adopt: next => { savedSettings = next; },
            decisionRules: { presets },
            say: text => notices.push(text),
            id: 'bk-test-decision',
        });

        const select = picker.element.findAll(el => el.dataset.bkDecisionSelect === 'primary')[0];
        const presetOptions = select.querySelectorAll('optgroup option');
        expect(presetOptions).toHaveLength(37);

        const quickNano = picker.element.findAll(el => el.dataset.bkDecisionQuickPick === 'preset:nanogpt-jev-latest')[0];
        expect(quickNano).toBeDefined();
        expect(quickNano.dataset.bkDecisionReady).toBe('true');

        quickNano.click();
        await Promise.resolve();
        await Promise.resolve();

        expect(patches).toHaveLength(1);
        expect(patches[0].patch.decision).toMatchObject({
            source: 'preset',
            presetId: 'nanogpt-jev-latest',
        });
        const statusEl = picker.element.findAll(el => el.dataset.bkDecisionStatus !== undefined)[0];
        expect(statusEl.dataset.bkDecisionStatus).toBe('ready');
        expect(notices[0]).toMatch(/Jev Latest/i);
    });

    test('exposes per-role selects for Roll and action checks and specialist roles in storytellerField', async () => {
        let savedSettings = {
            revision: 1,
            values: {
                narrator: { kind: 'active' },
                narratorFallbacks: [],
                adjudicator: { primary: { kind: 'story' }, fallbacks: [] },
                turnChecks: { primary: { kind: 'story' }, fallbacks: [] },
                proofreader: { primary: { kind: 'story' }, fallbacks: [] },
                humaniser: { primary: { kind: 'story' }, fallbacks: [] },
                preparation: { primary: { kind: 'story' }, fallbacks: [] },
                tropeGuardRoute: { primary: { kind: 'story' }, fallbacks: [] },
                streamStory: true,
                storyCalls: 'single',
            },
            storyteller: {
                active: { label: 'Main Model', available: true },
                profiles: [
                    { id: 'prof-fast', name: 'Fast Judge', model: 'qwen-3' },
                    { id: 'prof-backup', name: 'Backup Judge', model: 'llama-4' },
                ],
            },
        };

        const patches = [];
        const api = {
            putSettings: async (revision, patch) => {
                patches.push(patch);
                savedSettings = {
                    ...savedSettings,
                    revision: revision + 1,
                    values: { ...savedSettings.values, ...patch },
                };
                return savedSettings;
            },
        };

        const field = storytellerField({
            api,
            read: () => savedSettings,
            adopt: next => { savedSettings = next; },
            id: 'bk-test-storyteller',
        });

        for (const roleKey of ['adjudicator', 'turnChecks', 'proofreader', 'humaniser', 'preparation', 'tropeGuardRoute', 'chatroom']) {
            expect(field.element.findAll(el => el.dataset.bkRoleSelect === `${roleKey}-primary`)).toHaveLength(1);
            expect(field.element.findAll(el => el.dataset.bkRoleSelect === `${roleKey}-fb1`)).toHaveLength(1);
            expect(field.element.findAll(el => el.dataset.bkRoleSelect === `${roleKey}-fb2`)).toHaveLength(1);
        }

        const adjSelect = field.element.findAll(el => el.dataset.bkRoleSelect === 'adjudicator-primary')[0];
        adjSelect.value = 'profile:prof-fast';
        adjSelect.dispatchEvent({ type: 'change', target: adjSelect });
        await Promise.resolve();
        await Promise.resolve();

        expect(patches).toHaveLength(1);
        expect(patches[0]).toEqual({
            adjudicator: {
                primary: { kind: 'profile', profileId: 'prof-fast' },
                fallbacks: [],
            },
        });
    });
});

describe('Boxes & Kitties Wave 3B: Setup powers and preference saves', () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const names = panel => panel.element.findAll(el => el.dataset.bkPower).map(el => el.dataset.bkPower);
    const button = (panel, className) => panel.element.findAll(el => el.tagName === 'BUTTON' && el.className.includes(className))[0];

    function powersApi() {
        const sheets = new Map();
        const gates = new Map();
        const sent = [];
        const sheet = (draftId, revision, status, cards) => ({ draftId, revision, status, cards, compiles: 1, compileLimit: 8, tier: 'alley-cat', budget: null, stock: [] });
        return {
            sent,
            gates,
            sheets,
            api: {
                createDraft: async ({ scenarioId }) => ({ draft: { id: `draft-${scenarioId}` } }),
                compilePowers: async (id, body) => {
                    sent.push({ id, body });
                    const revision = (sheets.get(id)?.revision ?? 0) + 1;
                    sheets.set(id, sheet(id, revision, 'compiling', []));
                    if (gates.has(id)) await gates.get(id).promise;
                    return { powers: sheets.get(id) };
                },
                powers: async id => sheets.get(id) ?? { draftId: id, status: 'none' },
                putPowers: async (id, body) => {
                    if (gates.has(`put-${id}`)) await gates.get(`put-${id}`).promise;
                    const current = sheets.get(id);
                    const next = { ...current, revision: current.revision + 1, tier: body.tier ?? current.tier };
                    sheets.set(id, next);
                    return next;
                },
                settings: async () => null,
            },
            finish(id, cards) {
                sheets.set(id, sheet(id, sheets.get(id).revision, 'ready', cards.map(name => ({ id: name, name, kind: 'attack', clampNotes: [] }))));
            },
            gate(key) {
                let open;
                const promise = new Promise(resolve => { open = resolve; });
                gates.set(key, { promise, open: () => { gates.delete(key); open(); } });
                return gates.get(key);
            },
        };
    }

    test('a late reply for the previous scenario never lands on the next one, and returning restores the latest sheet', async () => {
        const server = powersApi();
        let card = { id: 'a', source: 'bundled' };
        const panel = createPowersPanel({ api: server.api, context: () => ({ card, tier: 'alley-cat', persona: null, lore: { books: ['Harbour Lore'], pathfinder: false } }) });
        panel.reset();
        const gateA = server.gate('draft-a');
        button(panel, 'bk-powers-fit').click();
        await sleep(0);
        expect(server.sent[0].body.lore).toEqual({ books: ['Harbour Lore'], pathfinder: false });
        card = { id: 'b', source: 'bundled' };
        panel.reset();
        server.finish('draft-a', ['Harpoon Cast']);
        gateA.open();
        await sleep(500);
        expect(names(panel)).toEqual([]);
        expect(panel.draftId()).toBe('');

        card = { id: 'a', source: 'bundled' };
        panel.reset();
        await sleep(50);
        expect(names(panel)).toEqual(['Harpoon Cast']);
        expect(panel.draftId()).toBe('draft-a');
        expect(panel.revision()).toBe(server.sheets.get('draft-a').revision);

        const putGate = server.gate('put-draft-a');
        panel.setTier('feral');
        card = { id: 'b', source: 'bundled' };
        panel.reset();
        putGate.open();
        await sleep(20);
        expect(panel.draftId()).toBe('');
    });

    test('a failed compile offers Retry after a restart, sends the saved description and clears the old error', async () => {
        const server = powersApi();
        const card = { id: 'd', source: 'bundled', draftId: 'draft-d' };
        const typed = 'A harpoon and a lantern';
        server.sheets.set('draft-d', { draftId: 'draft-d', revision: 3, status: 'ready', cards: [], compiles: 0, compileLimit: 8, tier: 'alley-cat', stock: [], source: 'code', typed, reason: 'model_error', reasonDetail: 'HTTP 400: no' });
        const panel = createPowersPanel({ api: server.api, context: () => ({ card, tier: 'alley-cat', persona: null }) });
        panel.reset();
        await sleep(20);
        const retry = button(panel, 'bk-storyteller-retry');
        expect(retry).toBeTruthy();
        retry.click();
        await sleep(10);
        expect(server.sent).toHaveLength(1);
        expect(server.sent[0].body).toMatchObject({ revision: 3, typed });
        expect(server.sent[0].body.fit).toBeUndefined();
        expect(button(panel, 'bk-storyteller-retry')).toBeUndefined();
        server.finish('draft-d', ['Harpoon Cast']);
        await sleep(500);
        expect(names(panel)).toEqual(['Harpoon Cast']);
        expect(button(panel, 'bk-storyteller-retry')).toBeUndefined();
    });

    test('Retry on a sheet picked to fit the setting asks for another fit', async () => {
        const server = powersApi();
        const card = { id: 'e', source: 'bundled', draftId: 'draft-e' };
        server.sheets.set('draft-e', { draftId: 'draft-e', revision: 2, status: 'ready', cards: [], compiles: 0, compileLimit: 8, tier: 'alley-cat', stock: [], source: 'fit', typed: '', reason: 'model_error' });
        const panel = createPowersPanel({ api: server.api, context: () => ({ card, tier: 'alley-cat', persona: null }) });
        panel.reset();
        await sleep(20);
        button(panel, 'bk-storyteller-retry').click();
        await sleep(10);
        expect(server.sent[0].body.fit).toBe(true);
        server.finish('draft-e', ['Saltglass Ward']);
        await sleep(500);
        expect(names(panel)).toEqual(['Saltglass Ward']);
    });

    test('Begin waits for a requested sheet and reports one still compiling', async () => {
        const server = powersApi();
        const card = { id: 'c', source: 'bundled' };
        const panel = createPowersPanel({ api: server.api, context: () => ({ card, tier: 'alley-cat', persona: null }) });
        panel.reset();
        button(panel, 'bk-powers-fit').click();
        await sleep(10);
        const waiting = panel.settle();
        await sleep(100);
        server.finish('draft-c', ['Saltglass Ward']);
        expect(await waiting).toBe(true);
        expect(panel.draftId()).toBe('draft-c');
    });

    test('a preference save retries over an unrelated change and refuses to overwrite the same field', async () => {
        const conflict = values => Object.assign(new Error('conflict'), { code: 'settings_conflict', data: { settings: { revision: 9, values } } });
        const calls = [];
        const api = {
            putSettings: async (revision, patch) => {
                calls.push(revision);
                if (calls.length === 1) throw conflict({ customPrompt: 'old', webSearch: 'auto' });
                return { revision: revision + 1, values: { customPrompt: 'old', ...patch } };
            },
        };
        const saved = await putSettingsPatch(api, { revision: 4, values: { customPrompt: 'old', webSearch: 'off' } }, { customPrompt: 'new' });
        expect(saved.values.customPrompt).toBe('new');
        expect(calls).toEqual([4, 9]);

        const clash = { putSettings: async () => { throw conflict({ customPrompt: 'from the phone' }); } };
        await expect(putSettingsPatch(clash, { revision: 4, values: { customPrompt: 'old' } }, { customPrompt: 'new' })).rejects.toMatchObject({ data: { settings: { revision: 9 } } });

        const offline = { putSettings: async () => { throw new Error('offline'); } };
        await expect(putSettingsPatch(offline, { revision: 4, values: {} }, { customPrompt: 'new' })).rejects.toThrow('offline');

        // Global chatroomEnabled and chatroomStyle also retry over unrelated settings changes and refuse same-field clobbering.
        const chatCalls = [];
        const chatApi = {
            putSettings: async (revision, patch) => {
                chatCalls.push(revision);
                if (chatCalls.length === 1) throw conflict({ chatroomEnabled: false, chatroomStyle: 'in-world', webSearch: 'always' });
                return { revision: revision + 1, values: { chatroomEnabled: false, chatroomStyle: 'in-world', webSearch: 'always', ...patch } };
            },
        };
        const savedChat = await putSettingsPatch(chatApi, { revision: 5, values: { chatroomEnabled: false, chatroomStyle: 'in-world', webSearch: 'off' } }, { chatroomEnabled: true, chatroomStyle: 'reddit' });
        expect(savedChat.values).toMatchObject({ chatroomEnabled: true, chatroomStyle: 'reddit' });
        expect(chatCalls).toEqual([5, 9]);

        const chatClash = { putSettings: async () => { throw conflict({ chatroomEnabled: true, chatroomStyle: 'newsroom' }); } };
        await expect(putSettingsPatch(chatClash, { revision: 5, values: { chatroomEnabled: false, chatroomStyle: 'in-world' } }, { chatroomStyle: 'reddit' })).rejects.toMatchObject({ data: { settings: { revision: 9 } } });
    });
});
