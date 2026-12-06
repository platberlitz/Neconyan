import { describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

const librarianPath = path.resolve('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/librarian.js');
const librarian = await import(librarianPath);
const {
    LIBRARIAN_LIMITS,
    LIBRARIAN_TABS,
    ROLE_LIBRARIAN,
    STATE_GET_URL,
    STATE_SAVE_URL,
    applyLoreSuggestion,
    buildLibrarianPrompt,
    createLibrarianScheduler,
    emptyLibrarianState,
    fetchStudioState,
    hostIsIdle,
    installLibrarian,
    librarianCounts,
    mergeAnalysis,
    mewmoryRecordFromSuggestion,
    normaliseLibrarianState,
    parseLibrarianReply,
    passagesToAnalyse,
    saveStudioState,
    sendRoleRequest,
    setItemStatus,
    suggestionDiff,
    syncCountsToMetadata,
} = librarian;

class FakeNode {
    constructor(tagName) {
        this.tagName = String(tagName).toUpperCase();
        this.childNodes = [];
        this.attributes = {};
        this.listeners = {};
        this.dataset = {};
        this.className = '';
        this.ownText = '';
        this.checked = false;
        this.parentNode = null;
    }
    get textContent() {
        return this.ownText + this.childNodes.map(node => node.textContent).join('');
    }
    set textContent(value) {
        this.ownText = String(value);
        this.childNodes = [];
    }
    get disabled() {
        return 'disabled' in this.attributes;
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') this.id = String(value);
    }
    getAttribute(name) {
        return name in this.attributes ? this.attributes[name] : null;
    }
    append(...nodes) {
        for (const node of nodes) {
            const child = typeof node === 'string' ? Object.assign(new FakeNode('#text'), { ownText: node }) : node;
            child.parentNode = this;
            this.childNodes.push(child);
        }
    }
    replaceChildren(...nodes) {
        this.childNodes = [];
        this.append(...nodes);
    }
    addEventListener(type, fn) {
        (this.listeners[type] ??= []).push(fn);
    }
    dispatch(type) {
        for (const fn of this.listeners[type] ?? []) fn({ type, target: this, preventDefault() {} });
    }
    click() {
        this.dispatch('click');
    }
    findAll(className) {
        const out = [];
        const walk = (node) => {
            for (const child of node.childNodes) {
                if (String(child.className).split(/\s+/).includes(className)) out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }
    find(className) {
        return this.findAll(className)[0] ?? null;
    }
}

function fakeDocument() {
    const head = new FakeNode('head');
    const body = new FakeNode('body');
    return {
        head,
        body,
        createElement: tag => new FakeNode(tag),
        getElementById: id => head.childNodes.find(node => node.id === id) ?? null,
        querySelector: () => null,
    };
}

function fakeEvents() {
    const handlers = new Map();
    return {
        on(type, fn) {
            handlers.set(type, [...(handlers.get(type) ?? []), fn]);
        },
        removeListener(type, fn) {
            handlers.set(type, (handlers.get(type) ?? []).filter(item => item !== fn));
        },
        emit(type) {
            return (handlers.get(type) ?? []).map(fn => fn());
        },
        count: type => (handlers.get(type) ?? []).length,
    };
}

function manualTimers() {
    const queue = [];
    return {
        setTimer: (fn, ms) => {
            const timer = { fn, ms, cleared: false };
            queue.push(timer);
            return timer;
        },
        clearTimer: (timer) => {
            if (timer) timer.cleared = true;
        },
        runNext() {
            while (queue.length && queue[0].cleared) queue.shift();
            const timer = queue.shift();
            if (timer) timer.fn();
            return timer;
        },
        get size() {
            return queue.filter(timer => !timer.cleared).length;
        },
    };
}

const flush = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
};

const REPLY = [
    'Here is what I found.',
    '```json',
    JSON.stringify({
        contradictions: [
            { mesId: 3, excerpt: 'Her eyes were green as moss.', description: 'Edda had grey eyes in Passage #1.', suggestedFix: 'Make her eyes grey.' },
            { mesId: 3, description: '' },
        ],
        suggestions: [
            { target: 'world-info', name: 'Harrowsgate', keywords: ['the Gate'], content: 'A walled port city with a brass gate that only opens at dusk.' },
            { target: 'mewmory', name: 'Edda', keywords: ['Edda', 'the courier'], content: 'Courier with grey eyes who carries the brass key.' },
        ],
        timeline: [
            { mesId: 2, when: 'Dusk, day one', event: 'Edda reaches the gate.' },
            { mesId: 3, event: 'The gate refuses her.' },
        ],
    }),
    '```',
].join('\n');

describe('Librarian state', () => {
    test('starts empty and counts only open contradictions and pending suggestions', () => {
        const state = emptyLibrarianState();
        expect(state).toMatchObject({ contradictions: [], suggestions: [], timelineEvents: [], activity: [], lastAnalyzedMesId: null });
        expect(librarianCounts(state)).toEqual({ openContradictions: 0, pendingSuggestions: 0 });
        const analysis = parseLibrarianReply(REPLY, 1000);
        const merged = mergeAnalysis(state, analysis, { mesId: 3, passages: 2, durationMs: 900, now: 1000 });
        expect(librarianCounts(merged)).toEqual({ openContradictions: 1, pendingSuggestions: 2 });
        const dismissed = setItemStatus(merged, 'contradiction', merged.contradictions[0].id, 'dismissed');
        expect(librarianCounts(dismissed)).toEqual({ openContradictions: 0, pendingSuggestions: 2 });
        expect(setItemStatus(merged, 'suggestion', merged.suggestions[0].id, 'bogus')).toEqual(merged);
    });

    test('bounds every list and keeps the timeline in story order', () => {
        const many = Array.from({ length: 300 }, (_, index) => ({ id: `e${index}`, mesId: 300 - index, event: `Event ${index}` }));
        const state = normaliseLibrarianState({
            contradictions: Array.from({ length: 100 }, (_, index) => ({ id: `c${index}`, mesId: index, description: `Problem ${index}` })),
            timelineEvents: many,
            activity: Array.from({ length: 40 }, (_, index) => ({ at: index, mesId: index })),
        });
        expect(state.contradictions.length).toBeLessThanOrEqual(LIBRARIAN_LIMITS.contradictions);
        expect(state.timelineEvents.length).toBeLessThanOrEqual(LIBRARIAN_LIMITS.timeline);
        expect(state.activity.length).toBeLessThanOrEqual(LIBRARIAN_LIMITS.activity);
        const order = state.timelineEvents.map(item => item.mesId);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(normaliseLibrarianState('nonsense')).toEqual(emptyLibrarianState());
    });

    test('reads a fenced JSON reply and refuses an unreadable one', () => {
        const analysis = parseLibrarianReply(REPLY, 5);
        expect(analysis.contradictions).toHaveLength(1);
        expect(analysis.contradictions[0]).toMatchObject({ mesId: 3, excerpt: 'Her eyes were green as moss.', suggestedFix: 'Make her eyes grey.', status: 'open' });
        expect(analysis.suggestions.map(item => item.target)).toEqual(['world-info', 'mewmory']);
        expect(analysis.timelineEvents.map(item => item.event)).toEqual(['Edda reaches the gate.', 'The gate refuses her.']);
        expect(() => parseLibrarianReply('I could not find anything.')).toThrow('The Librarian reply was not readable. Try the check again.');
    });

    test('ties a lore suggestion to the entry it updates and drops repeats', () => {
        const lore = [{ world: 'Harbour', uid: 7, comment: 'Harrowsgate', key: ['Harrowsgate'], content: 'A port city.' }];
        const first = mergeAnalysis(emptyLibrarianState(), parseLibrarianReply(REPLY, 1), { lore, mesId: 3, passages: 2, durationMs: 1200, now: 1 });
        const lorebook = first.suggestions.find(item => item.target === 'world-info');
        expect(lorebook).toMatchObject({ world: 'Harbour', uid: 7, previousContent: 'A port city.', keywords: ['Harrowsgate', 'the Gate'] });
        expect(first.lastAnalyzedMesId).toBe(3);
        expect(first.activity.at(-1)).toMatchObject({ mesId: 3, passages: 2, contradictions: 1, suggestions: 2, events: 2, durationMs: 1200 });

        const again = mergeAnalysis(first, parseLibrarianReply(REPLY, 2), { lore, mesId: 3, now: 2 });
        expect(again.contradictions).toHaveLength(1);
        expect(again.suggestions).toHaveLength(2);
        expect(again.suggestions.find(item => item.target === 'world-info').id).toBe(lorebook.id);
        expect(again.timelineEvents).toHaveLength(2);

        const same = [{ ...lore[0], content: 'A walled port city with a brass gate that only opens at dusk.' }];
        const unchanged = mergeAnalysis(emptyLibrarianState(), parseLibrarianReply(REPLY, 3), { lore: same, mesId: 3, now: 3 });
        expect(unchanged.suggestions.map(item => item.target)).toEqual(['mewmory']);
    });

    test('previews a suggestion as a word diff and builds a Mewmory record from it', () => {
        const diff = suggestionDiff({ previousContent: 'A port city.', content: 'A walled port city.' });
        expect(diff.isNew).toBe(false);
        expect(diff.segments.some(segment => segment.type === 'ins' && segment.text.includes('walled'))).toBe(true);
        expect(suggestionDiff({ previousContent: null, content: 'New.' }).isNew).toBe(true);
        expect(mewmoryRecordFromSuggestion({ name: 'Edda Vane', keywords: ['Edda Vane', 'the courier'], content: 'Courier.' })).toEqual({
            id: 'entity:edda-vane', kind: 'entity', entityId: 'edda-vane', name: 'Edda Vane', aliases: ['the courier'], text: 'Courier.', significance: 'low', refs: [],
        });
    });

    test('checks only passages after the last one it read and builds a prompt with every section', () => {
        const passages = [{ mesId: 1, text: 'One' }, { mesId: 2, text: '' }, { mesId: 3, text: 'Three' }];
        expect(passagesToAnalyse(passages, { after: 1 }).map(item => item.mesId)).toEqual([3]);
        expect(passagesToAnalyse(passages, { after: 3 })).toEqual([]);
        expect(passagesToAnalyse(passages, { after: 3, all: true }).map(item => item.mesId)).toEqual([1, 3]);
        const prompt = buildLibrarianPrompt({
            passages: [{ mesId: 3, text: 'Her eyes were green as moss.' }],
            lore: [{ comment: 'Edda', key: ['Edda'], content: 'Grey eyes.' }],
            memory: 'Edda: courier.',
            summaries: 'Chapter one: Edda sets out.',
            state: mergeAnalysis(emptyLibrarianState(), parseLibrarianReply(REPLY, 1), { mesId: 3 }),
        });
        for (const section of ['[Lore]', '[Memory]', '[Earlier chapters]', '[Already reported, do not repeat]', '[New passages]', 'Passage #3:']) {
            expect(prompt.user).toContain(section);
        }
        expect(prompt.system.length).toBeGreaterThan(40);
    });

    test('writes integer badge counts into chat metadata', () => {
        const metadata = {};
        expect(syncCountsToMetadata(metadata, { openContradictions: 2.7, pendingSuggestions: '3' })).toBe(true);
        expect(metadata.story_mode.counts).toEqual({ openContradictions: 2, pendingSuggestions: 3 });
        expect(syncCountsToMetadata(metadata, { openContradictions: 2, pendingSuggestions: 3 })).toBe(false);
    });

    test('leaves a chat the Librarian never checked untouched', () => {
        const metadata = { tainted: true };
        expect(syncCountsToMetadata(metadata, { openContradictions: 0, pendingSuggestions: 0 })).toBe(false);
        expect(metadata).toEqual({ tainted: true });
        expect(syncCountsToMetadata(metadata, { openContradictions: 1, pendingSuggestions: 0 })).toBe(true);
        expect(syncCountsToMetadata(metadata, { openContradictions: 0, pendingSuggestions: 0 })).toBe(true);
        expect(metadata.story_mode.counts).toEqual({ openContradictions: 0, pendingSuggestions: 0 });
    });
});

describe('the Librarian waits for the Send lock', () => {
    test('the host is busy while a reply generates or the send mutex is held', () => {
        const doc = fakeDocument();
        expect(hostIsIdle({ doc })).toBe(true);
        doc.body.dataset.generating = 'true';
        expect(hostIsIdle({ doc })).toBe(false);
        doc.body.dataset.generating = 'false';
        expect(hostIsIdle({ doc, isBusy: () => true })).toBe(false);
        expect(hostIsIdle({ doc, isBusy: () => {
            throw new Error('no');
        } })).toBe(false);
    });

    test('schedule returns at once, waits for idle, and a new generation aborts the check', async () => {
        const timers = manualTimers();
        let idle = false;
        const runs = [];
        const scheduler = createLibrarianScheduler({
            run: ({ signal }) => {
                runs.push(signal);
                return new Promise(() => {});
            },
            isIdle: () => idle,
            delayMs: 4000,
            retryMs: 100,
            retries: 3,
            ...timers,
        });
        expect(scheduler.schedule()).toBeUndefined();
        expect(scheduler.pending).toBe(true);
        timers.runNext();
        expect(runs).toHaveLength(0);
        expect(timers.size).toBe(1);
        idle = true;
        timers.runNext();
        await flush();
        expect(runs).toHaveLength(1);
        expect(runs[0].aborted).toBe(false);
        scheduler.abort();
        expect(runs[0].aborted).toBe(true);
        expect(scheduler.pending).toBe(false);
    });

    test('gives up quietly when the host stays busy', () => {
        const timers = manualTimers();
        const run = jest.fn();
        const scheduler = createLibrarianScheduler({ run, isIdle: () => false, retries: 2, ...timers });
        scheduler.schedule();
        while (timers.size) timers.runNext();
        expect(run).not.toHaveBeenCalled();
        expect(scheduler.pending).toBe(false);
    });

    test('a GENERATION_ENDED listener never awaits the Librarian', () => {
        const source = fs.readFileSync(librarianPath, 'utf8');
        const ended = source.slice(source.indexOf('on(types.GENERATION_ENDED'), source.indexOf('on(types.CHAT_CHANGED'));
        expect(ended).toContain('scheduler.schedule()');
        expect(ended).not.toMatch(/\bawait\b|async/);
        expect(source).toContain('librarianAutoRun');
    });
});

describe('Librarian requests and storage', () => {
    test('uses the role profile through Connection Manager with the role temperature', async () => {
        const sendRequest = jest.fn(async () => ({ content: 'ok' }));
        const signal = new AbortController().signal;
        const reply = await sendRoleRequest({
            context: { ConnectionManagerRequestService: { sendRequest } },
            role: ROLE_LIBRARIAN,
            system: 'System',
            user: 'User',
            signal,
            binding: { connectionProfileId: 'lib-profile', presetName: 'Careful' },
            temperature: 0.3,
        });
        expect(reply).toBe('ok');
        expect(sendRequest).toHaveBeenCalledWith('lib-profile', [{ role: 'system', content: 'System' }, { role: 'user', content: 'User' }], expect.any(Number),
            { signal, extractData: true, includePreset: true, presetName: 'Careful' }, { temperature: 0.3 });
    });

    test('falls back to generateRaw with the reasoning budget kept', async () => {
        const generateRaw = jest.fn(async () => 'fallback');
        const sendRequest = jest.fn(async () => {
            throw new Error('Connection Manager is not available');
        });
        await expect(sendRoleRequest({ context: { generateRaw, ConnectionManagerRequestService: { sendRequest } }, role: 'librarian', system: 'S', user: 'U', binding: { connectionProfileId: 'x' } })).resolves.toBe('fallback');
        expect(generateRaw).toHaveBeenCalledWith(expect.objectContaining({ systemPrompt: 'S', prompt: 'U', preserveReasoningBudget: true, temperature: null }));
        await sendRoleRequest({ context: { generateRaw }, role: 'librarian', system: 'S', user: 'U', binding: { temperature: 0.4 } });
        expect(generateRaw).toHaveBeenLastCalledWith(expect.objectContaining({ preserveReasoningBudget: true, temperature: 0.4 }));
        await expect(sendRoleRequest({ context: { ConnectionManagerRequestService: { sendRequest: async () => {
            throw new Error('Profile not found: x');
        } } }, role: 'librarian', system: 'S', user: 'U', binding: { connectionProfileId: 'x' } })).rejects.toThrow('The connection profile saved for the librarian role is gone.');
        await expect(sendRoleRequest({ context: {}, role: 'librarian', system: 'S', user: 'U' })).rejects.toThrow('No connection is ready for this request.');
    });

    test('loads and saves through the Story Studio state routes with the request headers', async () => {
        const calls = [];
        const fetchImpl = async (url, init) => {
            calls.push({ url, init });
            return { ok: true, status: 200, json: async () => ({ state: { librarian: { contradictions: [] } } }) };
        };
        const headers = { 'X-CSRF-Token': 'abc' };
        const identity = { scope: 'character', chatId: 'Edda - 1', characterAvatar: 'edda.png', groupId: null };
        await expect(fetchStudioState({ fetchImpl, headers, identity })).resolves.toEqual({ librarian: { contradictions: [] } });
        await expect(saveStudioState({ librarian: emptyLibrarianState() }, { fetchImpl, headers, identity })).resolves.toBe(true);
        expect(calls.map(call => call.url)).toEqual([STATE_GET_URL, STATE_SAVE_URL]);
        expect(calls[0].init).toMatchObject({ method: 'POST', headers });
        expect(JSON.parse(calls[1].init.body)).toEqual({ ...identity, patch: { librarian: emptyLibrarianState() } });
        await expect(fetchStudioState({ fetchImpl, headers, identity: { chatId: '' } })).resolves.toBeNull();
        expect(calls).toHaveLength(2);
        await expect(fetchStudioState({ fetchImpl: async () => ({ ok: false, status: 404 }), identity })).resolves.toBeNull();
    });

    test('applies a lore suggestion only when the entry and the book revision are unchanged', async () => {
        const books = { Harbour: { entries: { 7: { uid: 7, key: ['Harrowsgate'], content: 'A port city.' } } } };
        const worldInfo = {
            loadWorldInfo: jest.fn(async name => structuredClone(books[name])),
            saveWorldInfo: jest.fn(async (name, data) => {
                books[name] = data;
                return true;
            }),
            createWorldInfoEntry: jest.fn((name, data) => {
                const uid = Object.keys(data.entries).length + 100;
                data.entries[uid] = { uid, key: [], content: '' };
                return data.entries[uid];
            }),
        };
        const update = { target: 'world-info', name: 'Harrowsgate', keywords: ['the Gate'], content: 'A walled port.', world: 'Harbour', uid: 7, previousContent: 'A port city.' };
        await expect(applyLoreSuggestion(update, { worldInfo })).resolves.toEqual({ world: 'Harbour', uid: 7 });
        expect(books.Harbour.entries[7]).toMatchObject({ content: 'A walled port.', key: ['Harrowsgate', 'the Gate'] });
        expect(worldInfo.saveWorldInfo).toHaveBeenCalledWith('Harbour', expect.any(Object), true);

        await expect(applyLoreSuggestion(update, { worldInfo })).rejects.toThrow('That entry changed after the Librarian read it.');
        const created = await applyLoreSuggestion({ target: 'world-info', name: 'Edda', keywords: ['Edda'], content: 'Courier.', uid: null, previousContent: null }, { worldInfo, book: 'Harbour' });
        expect(books.Harbour.entries[created.uid]).toMatchObject({ comment: 'Edda', key: ['Edda'], content: 'Courier.' });

        worldInfo.saveWorldInfo.mockResolvedValueOnce(null);
        await expect(applyLoreSuggestion({ ...update, previousContent: 'A walled port.' }, { worldInfo })).rejects.toThrow('The book revision changed.');
        await expect(applyLoreSuggestion({ ...update, world: '' }, { worldInfo })).rejects.toThrow('Choose a lorebook');
    });
});

describe('installLibrarian', () => {
    function setup(overrides = {}) {
        const doc = fakeDocument();
        const events = fakeEvents();
        const timers = manualTimers();
        const chatMetadata = {};
        const saved = [];
        const settings = { librarianAutoRun: false, librarianAutoApplyLore: false, ...overrides.settings };
        const context = {
            eventSource: events,
            eventTypes: { GENERATION_STARTED: 'generation_started', GENERATION_ENDED: 'generation_ended', CHAT_CHANGED: 'chat_id_changed' },
            chatMetadata,
            saveMetadataDebounced: jest.fn(),
            getCurrentChatId: () => 'Edda - 1',
            characterId: 0,
            characters: [{ name: 'Edda', avatar: 'edda.png' }],
            getRequestHeaders: () => ({ 'X-CSRF-Token': 'abc' }),
        };
        const fetchImpl = jest.fn(async (url, init) => {
            if (url === STATE_SAVE_URL) saved.push(JSON.parse(init.body).patch);
            return { ok: true, status: 200, json: async () => ({ state: overrides.stored ?? {} }) };
        });
        const sendRequest = jest.fn(async () => REPLY);
        const books = { Harbour: { entries: { 7: { uid: 7, key: ['Harrowsgate'], comment: 'Harrowsgate', content: 'A port city.' } } } };
        let panel = null;
        const deps = {
            document: doc,
            getContext: () => context,
            fetch: fetchImpl,
            getSettings: () => settings,
            updateSettings: jest.fn(patch => Object.assign(settings, patch)),
            getRoleBinding: role => (role === ROLE_LIBRARIAN ? { connectionProfileId: 'lib' } : null),
            loadConnectionService: async () => ({ sendRequest }),
            getPassages: () => [{ mesId: 1, text: 'Edda had grey eyes.' }, { mesId: 3, text: 'Her eyes were green as moss.' }],
            getLoreEntries: async () => [{ world: 'Harbour', uid: 7, comment: 'Harrowsgate', key: ['Harrowsgate'], content: 'A port city.' }],
            getSummariesBefore: jest.fn(() => [{ text: 'Chapter one.' }]),
            loadWorldInfo: async () => ({
                loadWorldInfo: async name => structuredClone(books[name]),
                saveWorldInfo: async (name, data) => {
                    books[name] = data;
                    return true;
                },
                createWorldInfoEntry: () => null,
            }),
            saveToMewmory: jest.fn(async () => true),
            onFixPassage: jest.fn(),
            renderMemory: jest.fn(host => host.append(doc.createElement('section'))),
            getChapterSummaries: () => [{ title: 'Chapter one', text: 'Edda sets out.', mesId: 2 }],
            registerInspectorPanel: jest.fn((name, entry) => {
                panel = { name, entry };
                return jest.fn();
            }),
            toast: jest.fn(),
            delayMs: 50,
            ...timers,
            ...overrides.deps,
        };
        const handle = installLibrarian(deps);
        const container = new FakeNode('div');
        return { doc, events, timers, chatMetadata, saved, settings, context, fetchImpl, sendRequest, books, deps, handle, container, panel: () => panel };
    }

    test('registers the Inspector panel with Continuity, Memory and Timeline tabs, both automations off', async () => {
        const { handle, container, panel, doc } = setup();
        await flush();
        expect(panel().name).toBe('librarian');
        panel().entry.render(container);
        expect(LIBRARIAN_TABS.map(tab => tab.label)).toEqual(['Continuity', 'Memory', 'Timeline']);
        expect(container.findAll('sbstory-librarian-tab').map(tab => tab.textContent)).toEqual(['Continuity', 'Memory', 'Timeline']);
        expect(handle.librarian.settings()).toMatchObject({ librarianAutoRun: false, librarianAutoApplyLore: false });
        expect(container.find('sbstory-librarian-autorun').textContent).toContain('Check after each reply');
        expect(container.find('sbstory-librarian-autoapply').textContent).toContain('Apply lore suggestions automatically');
        expect(doc.getElementById('sbstory-workshop-style')).not.toBeNull();
        handle.stop();
    });

    test('a manual check renders contradiction cards that open Passage refine in one click', async () => {
        const { handle, container, panel, deps, saved, chatMetadata, sendRequest } = setup();
        await flush();
        panel().entry.render(container);
        container.find('sbstory-librarian-run').click();
        await flush();
        await flush();
        expect(sendRequest).toHaveBeenCalledTimes(1);
        expect(deps.getSummariesBefore).toHaveBeenCalledWith(1);
        const card = container.find('sbstory-librarian-contradiction');
        expect(card.find('sbstory-librarian-excerpt').textContent).toBe('Her eyes were green as moss.');
        expect(card.find('sbstory-librarian-description').textContent).toBe('Edda had grey eyes in Passage #1.');
        expect(card.find('sbstory-librarian-status').textContent).toBe('Open');
        card.find('sbstory-librarian-fix-passage').click();
        expect(deps.onFixPassage).toHaveBeenCalledWith(3, 'Make her eyes grey.');
        expect(chatMetadata.story_mode.counts).toEqual({ openContradictions: 1, pendingSuggestions: 2 });
        expect(saved.at(-1).librarian.contradictions).toHaveLength(1);
        expect(container.find('sbstory-librarian-status-line').textContent).toBe('Checked 2 passages: 1 open, 2 to review.');
        expect(container.find('sbstory-librarian-activity-list').childNodes).toHaveLength(1);
        handle.stop();
    });

    test('suggestions show a diff and apply to World Info or Mewmory, and the timeline jumps to passages', async () => {
        const { handle, container, panel, deps, books, saved, chatMetadata } = setup();
        await flush();
        panel().entry.render(container);
        await handle.librarian.check();
        const cards = container.findAll('sbstory-librarian-suggestion');
        const lore = cards.find(card => card.find('sbstory-librarian-name').textContent === 'Harrowsgate');
        expect(lore.find('sbstory-librarian-target').textContent).toBe('World Info update');
        expect(lore.find('sbstory-librarian-diff-ins')).not.toBeNull();
        expect(lore.find('sbstory-librarian-apply').textContent).toBe('Apply to World Info');
        lore.find('sbstory-librarian-apply').click();
        await flush();
        expect(books.Harbour.entries[7].content).toBe('A walled port city with a brass gate that only opens at dusk.');
        const memory = container.findAll('sbstory-librarian-suggestion').find(card => card.find('sbstory-librarian-name').textContent === 'Edda');
        expect(memory.find('sbstory-librarian-apply').textContent).toBe('Save to Mewmory');
        memory.find('sbstory-librarian-apply').click();
        await flush();
        expect(deps.saveToMewmory).toHaveBeenCalledWith(expect.objectContaining({ kind: 'entity', name: 'Edda' }));
        expect(chatMetadata.story_mode.counts.pendingSuggestions).toBe(0);
        expect(saved.at(-1).librarian.suggestions.every(item => item.status === 'applied')).toBe(true);

        const onJump = jest.fn();
        deps.onJumpToPassage = onJump;
        handle.librarian.setTab('timeline');
        const events = container.findAll('sbstory-librarian-event');
        expect(events.map(row => row.find('sbstory-librarian-event-text').textContent)).toEqual(['Edda reaches the gate.', 'The gate refuses her.']);
        handle.librarian.setTab('memory');
        expect(deps.renderMemory).toHaveBeenCalled();
        expect(container.find('sbstory-librarian-summaries').textContent).toContain('Edda sets out.');
        handle.stop();
    });

    test('auto check is scheduled after a reply only when switched on, and a new send aborts it', async () => {
        const off = setup();
        await flush();
        expect(off.events.emit('generation_ended')).toEqual([undefined]);
        expect(off.timers.size).toBe(0);
        off.handle.stop();
        expect(off.events.count('generation_ended')).toBe(0);

        const on = setup({ settings: { librarianAutoRun: true } });
        await flush();
        on.doc.body.dataset.generating = 'true';
        expect(on.events.emit('generation_ended')).toEqual([undefined]);
        expect(on.handle.scheduler.pending).toBe(true);
        on.timers.runNext();
        expect(on.sendRequest).not.toHaveBeenCalled();
        on.events.emit('generation_started');
        expect(on.handle.scheduler.pending).toBe(false);
        on.doc.body.dataset.generating = 'false';
        on.events.emit('generation_ended');
        on.timers.runNext();
        await flush();
        await flush();
        expect(on.sendRequest).toHaveBeenCalledTimes(1);
        on.handle.stop();
    });

    test('a manual check refuses to run while the story is generating', async () => {
        const { handle, container, panel, doc, sendRequest } = setup();
        await flush();
        panel().entry.render(container);
        doc.body.dataset.generating = 'true';
        await expect(handle.librarian.check()).resolves.toBeNull();
        expect(sendRequest).not.toHaveBeenCalled();
        expect(container.find('sbstory-librarian-status-line').textContent).toBe('The Librarian waits until the reply finishes.');
        handle.stop();
    });

    test('keeps its growing state out of settings and message extras', () => {
        const source = fs.readFileSync(librarianPath, 'utf8');
        expect(source).not.toMatch(/accountStorage|extra\.story_mode|saveSettings/);
        expect(source).toContain('from \'./state-contract.js\'');
        expect(STATE_SAVE_URL).toBe('/api/story-studio/state/save');
    });
});
