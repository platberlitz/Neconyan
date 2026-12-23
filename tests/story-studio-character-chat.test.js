import { describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

const extensionRoot = path.resolve('../public/scripts/extensions/third-party/Neconyan-Story-Mode');
const chatPath = path.join(extensionRoot, 'src/character-chat.js');
const {
    CHARACTER_CHAT_LIMITS,
    PERSONA_MODES,
    ROLE_CHARACTER_CHAT,
    appendMessage,
    buildCharacterChatMessages,
    createCharacterChat,
    createThread,
    cutoffOptions,
    normaliseCharacterChats,
    normalisePersona,
    normaliseThread,
    openCharacterChatAtCutoff,
    setCharacterChatOpener,
    slicePassagesAtCutoff,
    sliceSummariesAtCutoff,
    upsertThread,
} = await import(chatPath);

class FakeNode {
    constructor(tagName) {
        this.tagName = String(tagName).toUpperCase();
        this.childNodes = [];
        this.attributes = {};
        this.listeners = {};
        this.dataset = {};
        this.className = '';
        this.ownText = '';
        this.ownValue = undefined;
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
    get value() {
        if (this.ownValue !== undefined) return this.ownValue;
        if (this.tagName === 'SELECT') {
            const options = this.childNodes.filter(node => node.tagName === 'OPTION');
            const chosen = options.find(node => 'selected' in node.attributes) ?? options[0];
            return chosen ? chosen.getAttribute('value') ?? chosen.textContent : '';
        }
        return this.getAttribute('value') ?? '';
    }
    set value(next) {
        this.ownValue = String(next);
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
    }
    getAttribute(name) {
        return name in this.attributes ? this.attributes[name] : null;
    }
    append(...nodes) {
        for (const node of nodes) {
            const child = typeof node === 'string' ? Object.assign(new FakeNode('#text'), { ownText: node }) : node;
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
    dispatch(type, extra = {}) {
        for (const fn of this.listeners[type] ?? []) fn({ type, target: this, preventDefault() {}, ...extra });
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
    return { body: new FakeNode('body'), createElement: tag => new FakeNode(tag) };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

const PASSAGES = [
    { mesId: 0, text: 'Edda leaves the farm at dawn.' },
    { mesId: 1, text: 'She meets the ferryman, who lies about the tide.' },
    { mesId: 2, text: 'SPOILER: the ferryman is her brother.' },
];
const CHAPTERS = [
    { title: 'The farm', text: 'Edda grows up on the farm.', mesId: 0 },
    { title: 'The river', text: 'SPOILER chapter: the brother is revealed.', mesId: 2 },
];

describe('Character Chat story-point cutoff', () => {
    test('slices prose and chapter summaries at the cutoff, inclusive', () => {
        expect(slicePassagesAtCutoff(PASSAGES, 1).map(item => item.mesId)).toEqual([0, 1]);
        expect(slicePassagesAtCutoff(PASSAGES, null).map(item => item.mesId)).toEqual([0, 1, 2]);
        expect(slicePassagesAtCutoff([...PASSAGES, { text: 'no position' }], null)).toHaveLength(3);
        expect(sliceSummariesAtCutoff(CHAPTERS, 1)).toEqual([{ title: 'The farm', text: 'Edda grows up on the farm.' }]);
        expect(sliceSummariesAtCutoff(CHAPTERS, null)).toHaveLength(2);
        expect(sliceSummariesAtCutoff(['Unplaced summary'], 1)).toEqual([]);
        expect(sliceSummariesAtCutoff('Free text summary', null)).toEqual([{ title: '', text: 'Free text summary' }]);
    });

    test('offers the latest passage, chapter anchors and single passages', () => {
        const options = cutoffOptions(PASSAGES, CHAPTERS);
        expect(options[0]).toEqual({ value: 'latest', label: 'Latest passage' });
        expect(options.slice(1, 3)).toEqual([
            { value: '0', label: 'Up to The farm (Passage #0)', chapter: true },
            { value: '2', label: 'Up to The river (Passage #2)', chapter: true },
        ]);
        expect(options.slice(3)).toEqual([{ value: '1', label: 'Up to Passage #1' }]);
    });

    test('the character cannot see anything after the cutoff', () => {
        const thread = createThread({
            character: { name: 'Edda', traits: 'Stubborn and kind.' },
            persona: { mode: 'stranger' },
            cutoffMesId: 1,
            now: 1,
        });
        const request = buildCharacterChatMessages({ thread, passages: PASSAGES, summaries: CHAPTERS, userText: 'Who is the ferryman?' });
        expect(request.system).toContain('You are Edda');
        expect(request.system).toContain('[Who you are]\nStubborn and kind.');
        expect(request.system).toContain('A stranger you have just met.');
        expect(request.system).toContain('[The story so far, up to Passage #1]');
        expect(request.system).toContain('Passage #1:\nShe meets the ferryman');
        expect(request.system).toContain('Edda grows up on the farm.');
        expect(request.system).toContain('Events after this point have not happened yet');
        expect(request.system).not.toContain('SPOILER');
        expect(request.messages).toEqual([{ role: 'user', content: 'Who is the ferryman?' }]);
    });

    test('keeps the thread as alternating user and character turns', () => {
        let thread = createThread({ character: { name: 'Edda' }, persona: { mode: 'custom', name: 'Marta', traits: 'Her aunt.' }, now: 1 });
        thread = appendMessage(thread, 'user', 'Hello.', 2);
        thread = appendMessage(thread, 'character', 'Hello, aunt.', 3);
        const request = buildCharacterChatMessages({ thread, passages: PASSAGES, userText: 'How was the river?' });
        expect(request.system).toContain('Marta. Her aunt.');
        expect(request.system).toContain('You live at the latest passage (Passage #2).');
        expect(request.messages.map(item => item.role)).toEqual(['user', 'assistant', 'user']);
    });
});

describe('Character Chat threads', () => {
    test('personas are Stranger, Story Character or Custom', () => {
        expect(PERSONA_MODES.map(item => item.label)).toEqual(['Stranger', 'Story Character', 'Custom']);
        expect(normalisePersona({ mode: 'stranger', name: 'X' })).toEqual({ mode: 'stranger', name: '', traits: '' });
        expect(normalisePersona({ mode: 'nonsense' }).mode).toBe('stranger');
    });

    test('bounds the store to 20 threads of 80 messages', () => {
        expect(CHARACTER_CHAT_LIMITS).toMatchObject({ threads: 20, messages: 80 });
        let thread = createThread({ character: { name: 'Edda' }, now: 1 });
        for (let i = 0; i < 100; i++) thread = appendMessage(thread, i % 2 ? 'character' : 'user', `Line ${i}`, i + 2);
        expect(thread.messages).toHaveLength(80);
        expect(thread.messages.at(-1).text).toBe('Line 99');
        const threads = Array.from({ length: 30 }, (_, index) => ({ ...createThread({ character: { name: `C${index}` }, now: index }), id: `t${index}` }));
        const chats = normaliseCharacterChats({ threads, activeId: 'missing' });
        expect(chats.threads).toHaveLength(20);
        expect(chats.threads[0].id).toBe('t29');
        expect(chats.activeId).toBe('t29');
        expect(normaliseThread({ cutoffMesId: 'latest', character: { name: 'Edda' } }).cutoffMesId).toBeNull();
        expect(normaliseThread({ character: null })).toBeNull();
        expect(upsertThread(chats, thread).activeId).toBe(thread.id);
    });

    test('a passage can open Character Chat locked at itself, even before the pane is ready', () => {
        const opened = [];
        expect(openCharacterChatAtCutoff(4)).toBe(false);
        const stop = setCharacterChatOpener(mesId => opened.push(mesId));
        expect(opened).toEqual([4]);
        expect(openCharacterChatAtCutoff('7')).toBe(true);
        expect(opened).toEqual([4, 7]);
        stop();
        expect(openCharacterChatAtCutoff(9)).toBe(false);
        setCharacterChatOpener(null);
    });
});

describe('createCharacterChat', () => {
    function setup(overrides = {}) {
        const doc = fakeDocument();
        const saved = [];
        let state = { version: 1, chatId: 'chat-1', librarian: {}, archive: [], characterChats: { version: 1, activeId: null, threads: [], ...overrides.stored?.characterChats }, revisions: { archive: 'a', librarian: 'l', characterChats: 'c' } };
        const fetchImpl = jest.fn(async (url, init) => {
            const body = JSON.parse(init.body);
            if (url.endsWith('/save')) {
                expect(body.expectedRevisions.characterChats).toBe(state.revisions.characterChats);
                saved.push(body.patch);
                state = { ...state, ...body.patch, revisions: { ...state.revisions, characterChats: String(saved.length) } };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, state }) };
        });
        const sendRequest = jest.fn(async () => overrides.reply ?? 'I have never heard of a brother.');
        const deps = {
            document: doc,
            getContext: () => ({ currentUserHandle: 'reader', chatId: 'chat-1', characterId: 0, characters: [{ name: 'Edda', avatar: 'edda.png', description: 'A farm girl.' }] }),
            getStateIdentity: () => ({ scope: 'character', chatId: 'chat-1', characterAvatar: 'edda.png', groupId: null }),
            fetch: fetchImpl,
            getRequestHeaders: () => ({ 'X-CSRF-Token': 'token' }),
            getPassages: () => PASSAGES,
            getChapters: () => CHAPTERS,
            getSummariesBefore: jest.fn(() => CHAPTERS),
            getCharacters: async () => [{ name: 'The ferryman', traits: 'Gruff.' }],
            getRoleBinding: jest.fn(() => ({ connectionProfileId: 'workshop-profile', presetName: '' })),
            getRoleTemperature: () => 0.8,
            loadConnectionService: async () => ({ sendRequest }),
            isBusy: () => false,
            ...overrides.deps,
        };
        const chat = createCharacterChat(deps);
        const container = new FakeNode('div');
        return { doc, chat, container, deps, saved, fetchImpl, sendRequest };
    }

    test('renders the setup with characters, personas and the story-point selector', async () => {
        const { chat, container } = setup();
        await chat.render(container);
        const names = container.find('sbstory-charchat-character').childNodes.map(node => node.textContent);
        expect(names).toEqual(['The ferryman', 'Edda', 'Someone else']);
        expect(container.findAll('sbstory-charchat-persona').map(node => node.textContent)).toEqual(['Stranger', 'Story Character', 'Custom']);
        const cutoff = container.find('sbstory-charchat-cutoff').childNodes.map(node => node.textContent);
        expect(cutoff[0]).toBe('Latest passage');
        expect(cutoff).toContain('Up to Passage #1');
        expect(container.find('sbstory-charchat-cutoff-note').textContent).toBe('The character knows the story up to the latest passage.');
    });

    test('opening at a passage locks the thread there and the reply never sees later prose', async () => {
        const { chat, container, sendRequest, saved, deps } = setup();
        await chat.render(container);
        chat.setDraft({ character: { name: 'Edda', traits: 'A farm girl.' } });
        expect(chat.openAtCutoff(1)).toBe(1);
        expect(chat.active().cutoffMesId).toBe(1);
        expect(chat.notice).toBe('Locked to Passage #1. Later passages stay hidden.');
        expect(container.find('sbstory-charchat-cutoff-note').textContent).toBe('Edda knows the story up to Passage #1 and nothing after it.');

        await chat.send('Who is the ferryman?');
        expect(deps.getSummariesBefore).toHaveBeenCalledWith(1);
        expect(deps.getRoleBinding).toHaveBeenCalledWith(ROLE_CHARACTER_CHAT);
        const [profileId, messages, , options, overridePayload] = sendRequest.mock.calls[0];
        expect(profileId).toBe('workshop-profile');
        expect(overridePayload).toEqual({ temperature: 0.8 });
        expect(options).toMatchObject({ extractData: true, includePreset: true });
        expect(messages[0].role).toBe('system');
        expect(messages.map(item => item.content).join('\n')).not.toContain('SPOILER');
        expect(messages.at(-1)).toEqual({ role: 'user', content: 'Who is the ferryman?' });

        const log = container.find('sbstory-charchat-log');
        expect(log.findAll('sbstory-charchat-message').map(node => node.find('sbstory-charchat-speaker').textContent)).toEqual(['You', 'Edda']);
        expect(container.find('sbstory-charchat-cutoff').disabled).toBe(true);
        const stored = saved.at(-1).characterChats;
        expect(stored.threads[0].messages.map(item => item.role)).toEqual(['user', 'character']);
        expect(stored.threads[0].cutoffMesId).toBe(1);
        expect(stored.threads[0].messages.map(message => message.knownThroughMesId)).toEqual([1, 1]);
    });

    test('latest-passage turns record the actual bounds of the captured story on each send', async () => {
        let passages = PASSAGES.slice(0, 1);
        const { chat, container, saved } = setup({ deps: { getPassages: () => passages, getSummariesBefore: () => [] } });
        await chat.render(container);
        await chat.send('First question');
        passages = PASSAGES;
        await chat.send('Later question');
        const messages = saved.at(-1).characterChats.threads[0].messages;
        expect(messages.map(item => item.knownThroughMesId)).toEqual([PASSAGES[0].mesId, PASSAGES[0].mesId, PASSAGES.at(-1).mesId, PASSAGES.at(-1).mesId]);
    });

    test('asks who a saved thread is about before every send', async () => {
        const thread = { ...createThread({ character: { name: 'Tom', traits: 'STALE-SENTINEL' }, cutoffMesId: 0, now: 5 }), id: 'saved' };
        const checkPerson = jest.fn(async person => ({ ...person, traits: 'A changed man.' }));
        const { chat, container, sendRequest } = setup({ stored: { characterChats: { activeId: 'saved', threads: [thread] } }, deps: { checkPerson } });
        await chat.render(container);
        const send = async text => {
            container.find('sbstory-charchat-input').value = text;
            container.find('sbstory-charchat-form').dispatch('submit');
            await flush();
        };
        await send('Hello there.');
        expect(sendRequest).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(sendRequest.mock.calls[0])).toContain('A changed man.');
        expect(JSON.stringify(sendRequest.mock.calls[0])).not.toContain('STALE-SENTINEL');
        checkPerson.mockResolvedValue(null);
        await send('Are you there?');
        expect(sendRequest).toHaveBeenCalledTimes(1);
        expect(container.find('sbstory-charchat-status').textContent).toContain('Tom is Off in the Cast.');
    });

    test('loads saved threads for this chat and sends through the composer form', async () => {
        const thread = { ...createThread({ character: { name: 'Edda' }, cutoffMesId: 0, now: 5 }), id: 'saved' };
        const { chat, container, fetchImpl, sendRequest } = setup({ stored: { characterChats: { activeId: 'saved', threads: [thread] } } });
        await chat.render(container);
        expect(fetchImpl.mock.calls[0][0]).toBe('/api/story-studio/state/get');
        expect(fetchImpl.mock.calls[0][1].headers).toMatchObject({ 'x-csrf-token': 'token', 'x-neconyan-account': 'reader' });
        expect(chat.active().id).toBe('saved');
        expect(container.find('sbstory-charchat-thread').textContent).toContain('Edda (#0, 0)');
        const input = container.find('sbstory-charchat-input');
        input.value = 'Hello there.';
        container.find('sbstory-charchat-form').dispatch('submit');
        await flush();
        expect(sendRequest).toHaveBeenCalledTimes(1);
        expect(chat.active().messages.map(item => item.text)).toEqual(['Hello there.', 'I have never heard of a brother.']);
    });

    test('waits for the story reply when it would share the story connection', async () => {
        const { chat, container, doc, sendRequest } = setup({ deps: { getRoleBinding: () => null } });
        await chat.render(container);
        doc.body.dataset.generating = 'true';
        expect(await chat.send('Hello?')).toBeNull();
        expect(chat.notice).toBe('Wait for the story reply to finish, then send.');
        expect(sendRequest).not.toHaveBeenCalled();
    });

    test('switching thread during a pending reply preserves the newly selected thread', async () => {
        let finish;
        const original = createThread({ character: { name: 'Edda' } });
        const other = createThread({ character: { name: 'Taro' } });
        const { chat, container, saved } = setup({ stored: { characterChats: { activeId: original.id, threads: [original, other] } },
            deps: { loadConnectionService: async () => ({ sendRequest: () => new Promise(resolve => { finish = resolve; }) }) } });
        await chat.render(container);
        const sending = chat.send('Question for Edda');
        await flush();
        chat.selectThread(other.id);
        finish('A late answer');
        expect(await sending).toBeNull();
        await flush();
        expect(chat.active().id).toBe(other.id);
        expect(saved.at(-1).characterChats.activeId).toBe(other.id);
        expect(JSON.stringify(saved)).not.toContain('A late answer');
    });

    test('reopens the saved branch thread even when its optional character catalogue changes during navigation', async () => {
        const thread = appendMessage(createThread({ character: { name: 'Edda' }, now: 1 }), 'character', 'At the ferry.', 2, 0);
        const { chat, container, saved } = setup({
            stored: { characterChats: { activeId: thread.id, threads: [thread] } },
            deps: { getCharacters: async () => { throw new Error('The active chat changed.'); } },
        });
        await chat.render(container);
        expect(chat.active().id).toBe(thread.id);
        expect(container.find('sbstory-charchat-message').textContent).toContain('At the ferry.');
        expect(chat.error).toBe('');
        await chat.send('What next?');
        expect(saved.at(-1).characterChats.threads[0].messages).toHaveLength(3);
    });

    test('a damaged read cannot be replaced by an empty chat', async () => {
        const fetch = jest.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }));
        const { chat, container } = setup({ deps: { fetch } });
        await chat.render(container);
        chat.setDraft({ character: { name: 'Edda' } });
        expect(chat.startThread()).toBeNull();
        expect(await chat.send('Question')).toBeNull();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(chat.error).toContain('could not load');
    });

    test('asks for a character when there is none to talk to', async () => {
        const { chat, container } = setup({ deps: { getCharacters: () => [], getContext: () => ({}) } });
        await chat.render(container);
        expect(chat.startThread()).toBeNull();
        expect(chat.error).toBe('Pick a character or type a name first.');
        expect(container.find('sbstory-charchat-custom-name')).not.toBeNull();
    });

    test('never switches the active chat and keeps threads out of settings', () => {
        const source = fs.readFileSync(chatPath, 'utf8');
        expect(source).not.toMatch(/openCharacterChat\(|selectCharacterById|\/api\/chats\/|saveSettings|accountStorage|extra\.story_mode/);
        expect(source).toContain('patch');
        expect(source).toContain('characterChats');
    });
});
