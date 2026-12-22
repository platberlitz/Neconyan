/* global globalThis */
/**
 * Story Studio Workshop (Story Mode, src/workshop.js): the pure helpers that
 * shape the manuscript, the Writers' Room turn and the handoffs, and the
 * install contract on the inspector panel, driven through a small fake DOM.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const genders = { miso: 'female', taro: 'male', nori: 'neutral' };
jest.unstable_mockModule('../public/scripts/neconyan-assistant-art.js', () => ({
    getAssistantGender: id => genders[id] ?? 'neutral',
    getAssistantIconSrc: id => `img/neconyan/assistant-icons/${id}-${genders[id] ?? 'neutral'}.png`,
}));
jest.unstable_mockModule('../public/scripts/scratchpad/context.js', () => ({
    currentSource: () => null,
    wireSource: source => ({ kind: source.kind, key: source.key }),
    sourceUserName: () => 'Nova',
}));
const api = { readBucket: jest.fn(), createSession: jest.fn(), updateSession: jest.fn(), clearSession: jest.fn(), sendReply: jest.fn(), cancelReply: jest.fn(), watchReply: jest.fn(), newSubmissionKey: () => 'submission-1' };
jest.unstable_mockModule('../public/scripts/scratchpad/api.js', () => api);

const workshop = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/workshop.js');
const {
    MANUSCRIPT_BUDGET_BYTES, WORKSHOP_CHIPS, WORKSHOP_MODES, WORKSHOP_PERSONAS, buildRoomStep, buildStoryManuscriptContext, buildWorkshopPrompt, buildWorkshopRequest,
    byteLength, clipBytes, effectiveConnection, excerpt, extractWorkshopBeats, fitBeat, fitStoryManuscript, foldThread, installWorkshop, isWorkshopThread, markdownToBlocks,
    normaliseConnectionOverride, normaliseWorkshopMode, parseInline, personaName, planRoomTurn, planSpeakerChanges, resolveReplyOutcome, resolveStoryManuscript, revisionPreview,
    roomStepInfo, stripInline, workshopHandoffs, workshopThreadName,
} = workshop;
const { composedAuthorsNote, createWorkshopDeps } = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/workshop-host.js');
const { ROLE_WORKSHOP } = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/routing.js');
const { buildManuscript, planManuscriptRevisions } = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js');
const { mergeBeatText } = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/beats.js');
const { applyStoryStudioRevisions } = await import('../public/scripts/scratchpad/story-studio.js');

const source = { kind: 'roleplay', key: 'story-1', label: 'The Open Gate - Chapter 1' };
const prose = 'The gate stood open.\n\nA cold wind came through it.\n\nEdda pulled her coat tighter.';
const revision = '{"action":"replace","find":"cold wind","replace":"warm wind","reason":"It is summer in this scene."}';

// ---------------------------------------------------------------------------
// A small fake DOM: enough of the element API the panel uses.
// ---------------------------------------------------------------------------
class FakeNode {
    constructor(tag) {
        this.tagName = tag;
        this.childNodes = [];
        this.parentNode = null;
        this.attributes = {};
        this.listeners = new Map();
        this.dataset = {};
        this.style = {};
        this.classListValue = '';
        this.ownText = '';
        this.hidden = false;
        this.disabled = false;
        this.value = '';
        this.scrollTop = 0;
        this.scrollHeight = 200;
        this.clientHeight = 200;
    }
    get className() { return this.classListValue; }
    set className(value) { this.classListValue = String(value); }
    get classList() {
        const self = this;
        const tokens = () => self.classListValue.split(/\s+/).filter(Boolean);
        return {
            add: (...names) => { self.classListValue = [...new Set([...tokens(), ...names])].join(' '); },
            remove: (...names) => { self.classListValue = tokens().filter(name => !names.includes(name)).join(' '); },
            contains: name => tokens().includes(name),
            toggle(name, force) {
                const wanted = force === undefined ? !tokens().includes(name) : Boolean(force);
                this[wanted ? 'add' : 'remove'](name);
                return wanted;
            },
        };
    }
    get children() { return this.childNodes; }
    get isConnected() {
        let node = this;
        while (node.parentNode) node = node.parentNode;
        return node === document.head || node === document.body;
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') this.id = String(value);
    }
    getAttribute(name) { return this.attributes[name] ?? null; }
    append(...nodes) {
        for (const node of nodes) {
            if (node.tagName === '#fragment') {
                for (const child of [...node.childNodes]) this.append(child);
                continue;
            }
            node.remove();
            node.parentNode = this;
            this.childNodes.push(node);
        }
    }
    replaceChildren(...nodes) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        this.append(...nodes);
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.childNodes = this.parentNode.childNodes.filter(node => node !== this);
        this.parentNode = null;
    }
    addEventListener(type, listener) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    dispatchEvent(event) {
        let prevented = false;
        event.preventDefault = () => { prevented = true; };
        for (const listener of this.listeners.get(event.type) ?? []) listener(event);
        return !prevented;
    }
    get textContent() { return this.ownText + this.childNodes.map(child => child.textContent).join(''); }
    set textContent(value) {
        this.childNodes = [];
        this.ownText = String(value);
    }
    querySelectorAll(className) {
        const found = [];
        const visit = node => {
            if (node.classList?.contains(className)) found.push(node);
            node.childNodes?.forEach(visit);
        };
        visit(this);
        return found;
    }
}

function makeDocument() {
    const head = new FakeNode('head');
    const body = new FakeNode('body');
    return {
        head,
        body,
        documentElement: new FakeNode('html'),
        createElement: tag => new FakeNode(tag),
        createTextNode: text => Object.assign(new FakeNode('#text'), { ownText: String(text) }),
        createDocumentFragment: () => new FakeNode('#fragment'),
        getElementById(id) {
            const found = [];
            const visit = node => {
                if (node.id === id) found.push(node);
                node.childNodes?.forEach(visit);
            };
            visit(head);
            visit(body);
            return found[0] ?? null;
        },
    };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
async function until(predicate, limit = 40) {
    for (let attempt = 0; attempt < limit && !predicate(); attempt += 1) await flush();
    expect(predicate()).toBe(true);
}

let document;
let handle;
let container;
const registered = [];
const unregister = jest.fn();

function mount(deps = {}) {
    container = Object.assign(new FakeNode('section'), { id: 'sbstory-inspector-workshop' });
    document.body.append(container);
    handle = installWorkshop({
        registerInspectorPanel: (name, entry) => { registered.push({ name, entry }); return unregister; },
        getScratchpadSource: () => source,
        getManuscriptContext: () => ({ prose }),
        getWorkshopConnection: () => 'profile-1',
        acknowledgeConnection: () => ({ revision: 1 }),
        ...deps,
    });
    /* The Studio renders its registered panels itself; stand in for that here. */
    if (!deps.getMountPoint && registered.length) registered.at(-1).entry.render(container);
}

function bucketWith(messages, extra = {}) {
    const session = { id: 'thread-1', name: 'Workshop: Miso', assistant: 'miso', settings: { roundTable: false }, messages, ...extra };
    return { sessions: [session, { id: 'other', name: 'Planning', assistant: 'nori', messages: [] }], activeSessionId: 'thread-1' };
}

beforeEach(() => {
    jest.clearAllMocks();
    document = makeDocument();
    globalThis.document = document;
    globalThis.window = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
    delete globalThis.requestAnimationFrame;
    registered.length = 0;
    const done = () => [{ id: 'u1', role: 'user', text: 'Plot twists?' }, { id: 'm2', role: 'assistant', assistant: 'miso', jobId: 'job-1', text: 'Twist: the gate opens only for Edda.', state: 'done' }];
    api.readBucket.mockImplementation(async () => ({ bucket: bucketWith(api.sendReply.mock.calls.length ? done() : []) }));
    api.createSession.mockImplementation(async (_source, input) => ({ bucket: { sessions: [{ id: 'thread-1', ...input, messages: [] }], activeSessionId: 'thread-1' } }));
    api.updateSession.mockResolvedValue({ bucket: null });
    api.sendReply.mockImplementation(async body => ({ job: { id: 'job-1' }, bucket: bucketWith(done().map(message => ({ ...message, state: 'pending', text: message.role === 'user' ? message.text : '' }))) }));
    api.watchReply.mockImplementation((_jobId, { onPreview, onDone }) => {
        onPreview({ stage: 'generating', text: 'Twist: the gate' });
        onDone({ state: 'done' });
        return () => {};
    });
});

afterEach(() => {
    handle?.stop();
    handle = null;
    delete globalThis.window;
});

// ---------------------------------------------------------------------------
// Manuscript
// ---------------------------------------------------------------------------
describe('the manuscript the Workshop shares', () => {
    test('is prose first, then the planning sections', () => {
        const text = compose({ prose, outline: [{ id: 'c1', kind: 'chapter', title: 'The Gate' }], beats: [{ id: 'b1', text: 'Edda arrives', status: 'pending' }], rules: 'Past tense.', direction: 'Slow burn.', authorsNote: 'Keep it cold.' });
        expect(text.indexOf('The gate stood open.')).toBe(0);
        expect(text).toContain('The Gate');
        expect(text).toContain('Edda arrives');
        expect(text).toContain('Past tense.');
        expect(text).toContain('Slow burn.');
        expect(text).toContain('Keep it cold.');
    });

    test('stays within the sharing budget and says when the middle was left out', () => {
        const long = 'A line of the manuscript.\n'.repeat(60000);
        const fitted = fitStoryManuscript({ prose: long });
        expect(byteLength(fitted.text)).toBeLessThanOrEqual(MANUSCRIPT_BUDGET_BYTES);
        expect(MANUSCRIPT_BUDGET_BYTES).toBeLessThan(1536 * 1024);
        expect(fitted.truncated).toBe(true);
        expect(fitted.omittedBytes).toBeGreaterThan(0);
        expect(fitted.text.startsWith('A line of the manuscript.')).toBe(true);
        expect(fitted.text.endsWith('A line of the manuscript.')).toBe(true);
        expect(fitted.text).toContain('in the middle of the manuscript were left out');
        const short = fitStoryManuscript({ prose });
        expect(short.truncated).toBe(false);
        expect(short.text).toBe(prose);
    });

    test('keeps every UTF-8 byte of a manuscript that fits, in any script', () => {
        const text = '猫は門の所に座っていた。'.repeat(3000);
        const fitted = fitStoryManuscript({ prose: text }, byteLength(text) + 8);
        expect(fitted.text).toBe(text);
        expect(byteLength(clipBytes('猫は門', 7))).toBe(6);
    });

    test('buildStoryManuscriptContext prefers the host reader and falls back to the Story Mode reader', async () => {
        expect(await buildStoryManuscriptContext({ getManuscriptContext: () => 'Host prose.' })).toBe('Host prose.');
        expect(await buildStoryManuscriptContext({ getManuscriptContext: async () => ({ prose: 'Async prose.', rules: 'Rule.' }) })).toBe('Async prose.\n\n[Story rules]\nRule.');
        const fitted = await resolveStoryManuscript({ getManuscriptContext: () => 'Short.' });
        expect(fitted).toEqual({ text: 'Short.', truncated: false, omittedBytes: 0 });
        // A reader that fails or gives nothing hands over to the Story Mode reader, which is absent under Node.
        expect(await buildStoryManuscriptContext({ getManuscriptContext: () => { throw new Error('offline'); } })).toBe('');
        expect(await buildStoryManuscriptContext({ getManuscriptContext: () => '' })).toBe('');
    });
});

function compose(parts) {
    return fitStoryManuscript(parts).text;
}

// ---------------------------------------------------------------------------
// Modes, threads and requests
// ---------------------------------------------------------------------------
describe('who answers', () => {
    test('offers Miso, Taro, Nori and the Writers\' Room', () => {
        expect(WORKSHOP_PERSONAS.map(persona => persona.id)).toEqual(['miso', 'taro', 'nori']);
        expect(WORKSHOP_MODES.map(mode => mode.id)).toEqual(['miso', 'taro', 'nori', 'room']);
        expect(WORKSHOP_MODES.find(mode => mode.id === 'room').name).toBe('Writers\' Room');
        expect(planRoomTurn('room')).toEqual(['miso', 'taro', 'nori']);
        expect(planRoomTurn('taro')).toEqual(['taro']);
        expect(planRoomTurn('nonsense')).toEqual(['miso']);
        expect(normaliseWorkshopMode('nori')).toBe('nori');
        expect(normaliseWorkshopMode('nope')).toBe('miso');
        expect(personaName('taro')).toBe(WORKSHOP_PERSONAS.find(persona => persona.id === 'taro').name);
    });

    test('keeps each assistant\'s gender on the thread it creates', async () => {
        const empty = { sessions: [{ id: 'other', name: 'Planning', assistant: 'nori', messages: [] }], activeSessionId: null };
        const done = () => [{ id: 'u1', role: 'user', text: 'Continuity check?' }, { id: 'm2', role: 'assistant', assistant: 'nori', jobId: 'job-1', text: 'The gate stays shut.', state: 'done' }];
        api.readBucket.mockImplementation(async () => ({ bucket: api.sendReply.mock.calls.length ? bucketWith(done()) : empty }));
        mount();
        await handle.refresh();
        handle.setMode('nori');
        document.getElementById('sbstory-inspector-workshop').querySelectorAll('sbstory-workshop-input')[0].value = 'Continuity check?';
        document.getElementById('sbstory-inspector-workshop').querySelectorAll('sbstory-workshop-composer')[0].dispatchEvent(new Event('submit'));
        await until(() => api.createSession.mock.calls.length > 0);
        const [sent, input] = api.createSession.mock.calls[0];
        expect(sent).toEqual({ kind: 'roleplay', key: 'story-1', label: 'The Open Gate - Chapter 1' });
        expect(input).toEqual(expect.objectContaining({ assistant: 'nori', gender: 'neutral', name: 'Workshop: Nori', settings: { roundTable: false, randomReply: false } }));
        await until(() => api.sendReply.mock.calls.length > 0);
        await flush();
        await until(() => !document.getElementById('sbstory-inspector-workshop').querySelectorAll('is-stop').length);
        expect(document.getElementById('sbstory-inspector-workshop').querySelectorAll('sbstory-workshop-note')).toHaveLength(1);
        expect(document.getElementById('sbstory-inspector-workshop').querySelectorAll('sbstory-workshop-status')[0].textContent).toBe('');
        const body = api.sendReply.mock.calls[0][0];
        expect(body).toEqual(expect.objectContaining({ storyStudio: true, manuscript: expect.stringContaining('The gate stood open.'), sessionId: 'thread-1', submissionKey: 'submission-1', context: '', help: '', capabilities: {} }));
        expect(body.source).toEqual(expect.objectContaining({ kind: 'roleplay', key: 'story-1' }));
        expect(body.names).toEqual({ user: 'Nova', character: 'The Open Gate' });
        expect(body.genders).toEqual({ miso: 'female', taro: 'male', nori: 'neutral' });
        expect(body.acknowledgement).toBeUndefined();
        expect(body.studioSpeaker).toMatchObject({ assistant: 'nori', connectionProfileId: 'profile-1' });
        expect(api.updateSession).not.toHaveBeenCalled();
    });
});

describe('Writers\' Room', () => {
    test('a delayed acknowledgement cannot submit across an owner switch', async () => {
        const context = { chatId: 'Same', chat: [], currentUserHandle: 'one' };
        let acknowledge;
        mount({ getContext: () => context, getWorkshopConnection: () => null,
            acknowledgeConnection: () => new Promise(resolve => { acknowledge = resolve; }) });
        await handle.refresh();
        handle.setMode('room');
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-input')[0].value = 'Private manuscript';
        panel.querySelectorAll('sbstory-workshop-composer')[0].dispatchEvent(new Event('submit'));
        await until(() => Boolean(acknowledge));
        context.currentUserHandle = 'two';
        await handle.refresh();
        acknowledge({ settingsRevision: 1 });
        await flush();
        expect(api.sendReply).not.toHaveBeenCalled();
        expect(api.watchReply).not.toHaveBeenCalled();
    });

    test.each(['success', 'failure'])('navigation after the first room send stops later speakers on %s', async result => {
        const context = { chatId: 'A', chat: [], currentUserHandle: 'owner' };
        const getManuscriptContext = jest.fn(() => ({ prose: context.chatId + ' only' }));
        let finish;
        api.sendReply.mockImplementationOnce(() => new Promise((resolve, reject) => { finish = () => result === 'success' ? resolve({ job: { id: 'old' } }) : reject(new Error('HTTP 400')); }));
        mount({ getContext: () => context, getManuscriptContext });
        await handle.refresh();
        handle.setMode('room');
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-input')[0].value = 'Read this draft';
        panel.querySelectorAll('sbstory-workshop-composer')[0].dispatchEvent(new Event('submit'));
        await until(() => Boolean(finish));
        context.chatId = 'B';
        context.chat = [];
        await handle.refresh();
        finish();
        await flush();
        expect(api.sendReply).toHaveBeenCalledTimes(1);
        expect(api.sendReply.mock.calls[0][0].manuscript).toBe('A only');
        expect(getManuscriptContext).toHaveBeenCalledTimes(1);
        expect(api.watchReply).not.toHaveBeenCalled();
    });

    test('the first speaker gets the brainstorm and each later speaker quotes the notes before theirs', () => {
        const step = buildRoomStep({ prompt: 'Plot twists?', index: 0, name: 'Miso' });
        expect(step).toBe('Plot twists?');
        const later = buildRoomStep({ prompt: 'Plot twists?', index: 2, total: 3, name: 'Nori', notes: [{ name: 'Miso', text: 'A twin.' }, { name: 'Taro', text: 'A flood.' }] });
        expect(roomStepInfo(later)).toEqual({ index: 2, total: 3, name: 'Nori' });
        expect(later).toContain('after Miso, Taro');
        expect(later).toContain('Earlier note from Taro in this round:\nA flood.');
        expect(later).toContain('Plot twists?');
        expect(roomStepInfo('Plot twists?')).toBeNull();
    });

    test('a long note is quoted within the input budget', () => {
        const later = buildRoomStep({ prompt: 'Plot twists?', index: 1, notes: ['Note. '.repeat(40000)] });
        expect(byteLength(later)).toBeLessThanOrEqual(60 * 1024);
    });

    test('folds a three-note round into one turn and keeps single replies apart', () => {
        const marker = name => buildRoomStep({ prompt: 'Plot twists?', index: 1, name });
        const round = [
            { id: 'u1', role: 'user', text: 'Plot twists?' },
            { id: 'a1', role: 'assistant', assistant: 'miso', text: 'A twin.' },
            { id: 'u2', role: 'user', text: marker('Taro') },
            { id: 'a2', role: 'assistant', assistant: 'taro', text: 'A flood.' },
            { id: 'u3', role: 'user', text: marker('Nori') },
            { id: 'a3', role: 'assistant', assistant: 'nori', text: 'A traitor.' },
            { id: 'u4', role: 'user', text: 'More?' },
            { id: 'a4', role: 'assistant', assistant: 'miso', text: 'No.' },
        ];
        const blocks = foldThread(round, { chips: new Map([['Plot twists?', 'twists']]) });
        expect(blocks).toHaveLength(3);
        expect(blocks[0]).toEqual(expect.objectContaining({ kind: 'turn', prompt: 'Plot twists?', chip: 'twists' }));
        expect(blocks[0].notes.map(note => [note.persona, note.text, note.chip])).toEqual([['miso', 'A twin.', 'twists'], ['taro', 'A flood.', 'twists'], ['nori', 'A traitor.', 'twists']]);
        expect(blocks[1]).toEqual(expect.objectContaining({ kind: 'user', text: 'More?' }));
        expect(blocks[2]).toEqual(expect.objectContaining({ kind: 'note', persona: 'miso', text: 'No.' }));
        const live = { jobId: 'j9', persona: 'taro', text: 'Flo', stage: 'generating' };
        const streaming = foldThread([...round.slice(0, 3), { id: 'a2', role: 'assistant', assistant: 'taro', state: 'pending', jobId: 'j9', text: 'Fl' }], { live });
        expect(streaming[0].notes[1]).toEqual(expect.objectContaining({ live: true, text: 'Flo', stage: 'generating' }));
        expect(foldThread([{ id: 'u1', role: 'user', text: 'Hi' }], { live }).at(-1)).toEqual(expect.objectContaining({ kind: 'note', live: true, text: 'Flo' }));
    });

    test('the session is told to answer with one speaker at a time, never as a round table', () => {
        const session = { assistant: 'nori', settings: { roundTable: true, connection: { kind: 'current' } } };
        expect(planSpeakerChanges(session, 'miso')).toEqual({ assistant: 'miso', settings: { roundTable: false, randomReply: false } });
        expect(planSpeakerChanges({ assistant: 'miso', settings: { roundTable: false } }, 'miso')).toBeNull();
        const override = normaliseConnectionOverride({ profileId: 'profile-1' });
        const changes = planSpeakerChanges({ assistant: 'miso', settings: {} }, 'miso', override);
        expect(changes).toBeNull();
        expect(effectiveConnection(session, 'taro')).toEqual({ kind: 'current' });
        expect(effectiveConnection({ settings: { assistantConnections: { taro: { kind: 'profile', profileId: 'p' } } } }, 'taro')).toEqual({ kind: 'profile', profileId: 'p' });
        expect(effectiveConnection(session, 'taro', override)).toBe(override);
    });

    test('thread names and recognition', () => {
        expect(workshopThreadName('room')).toBe('Workshop: Writers\' Room');
        expect(workshopThreadName('miso', ['Workshop: Miso', 'Workshop: Miso [2]'])).toBe('Workshop: Miso [3]');
        expect(isWorkshopThread({ name: 'Workshop: Taro' })).toBe(true);
        expect(isWorkshopThread({ name: 'Planning', messages: [{ storyStudio: true }] })).toBe(true);
        expect(isWorkshopThread({ name: 'Planning', messages: [{ role: 'assistant' }] })).toBe(false);
        expect(normaliseConnectionOverride('p1')).toEqual({ kind: 'profile', profileId: 'p1' });
        expect(normaliseConnectionOverride({ id: 'p2' })).toEqual({ kind: 'profile', profileId: 'p2' });
        for (const value of ['', ' ', { kind: 'current' }, 7, {}]) expect(normaliseConnectionOverride(value)).toBeNull();
    });

    test('the request body carries the Studio flag and only the three known genders', () => {
        const body = buildWorkshopRequest({ source, sessionId: 's', text: 'Hi', manuscript: prose, names: {}, genders: { miso: 'female', extra: 'male' }, submissionKey: 'k' });
        expect(body).toEqual({ submissionKey: 'k', source, sessionId: 's', text: 'Hi', storyStudio: true, manuscript: prose, context: '', help: '', capabilities: {}, names: { user: 'User', character: '' }, genders: { miso: 'female', taro: 'neutral', nori: 'neutral' } });
        expect(buildWorkshopRequest({ acknowledgement: { revision: 1 } }).acknowledgement).toEqual({ revision: 1 });
    });

    test('maps a watch result to what the send loop does next', () => {
        expect(resolveReplyOutcome({ state: 'done' })).toBe('done');
        expect(resolveReplyOutcome({ state: 'failed', error: 'Boom.' }, 'completed')).toBe('failed');
        expect(resolveReplyOutcome({ state: 'failed', error: 'Stopped.' }, 'cancelled')).toBe('cancelled');
        expect(resolveReplyOutcome(null, 'completed')).toBe('pending');
        expect(resolveReplyOutcome(null, 'closed')).toBe('unknown');
        expect(resolveReplyOutcome({ state: 'pending' }, 'cancelled')).toBe('cancelled');
    });
});

describe('the brainstorm text', () => {
    test('the six quick chips are offered and each has a prompt', () => {
        expect(WORKSHOP_CHIPS.map(chip => chip.label)).toEqual(['Plot twists', 'Next scene beats', 'Character motivation', 'Continuity check', 'Dialogue punch-up', 'Ask about selection']);
        expect(WORKSHOP_CHIPS.every(chip => chip.prompt.length > 10)).toBe(true);
        expect(WORKSHOP_CHIPS.find(chip => chip.selection).id).toBe('selection');
        expect(buildWorkshopPrompt({ chip: 'twists' })).toBe(WORKSHOP_CHIPS[0].prompt);
    });

    test('quotes the selected passage ahead of the question', () => {
        const prompt = buildWorkshopPrompt({ chip: 'selection', selection: 'A cold wind came through it.' });
        expect(prompt.startsWith('[Selected passage from the manuscript]\nA cold wind came through it.\n[/Selected passage]\n\n')).toBe(true);
        expect(buildWorkshopPrompt({ text: '  Who is Edda?  ' })).toBe('Who is Edda?');
        expect(buildWorkshopPrompt({})).toBe('');
        expect(byteLength(buildWorkshopPrompt({ text: 'x'.repeat(200 * 1024) }))).toBeLessThanOrEqual(16 * 1024);
    });
});

// ---------------------------------------------------------------------------
// Markdown and handoffs
// ---------------------------------------------------------------------------
describe('reply markdown', () => {
    test('splits fenced code, lists, headings, quotes and an open fence', () => {
        const blocks = markdownToBlocks('## Twists\n\n1. A twin.\n2. A flood.\n\n> Quote\n\n---\n\n```beats\n- Edda lies.\n```\n\n```story-studio-revision\n{"a":1}');
        expect(blocks.map(block => block.kind)).toEqual(['heading', 'list', 'quote', 'hr', 'code', 'code']);
        expect(blocks[0]).toEqual({ kind: 'heading', level: 2, text: 'Twists' });
        expect(blocks[1]).toEqual(expect.objectContaining({ ordered: true, items: ['A twin.', 'A flood.'] }));
        expect(blocks[4]).toEqual({ kind: 'code', lang: 'beats', code: '- Edda lies.', open: false });
        expect(blocks[5]).toEqual(expect.objectContaining({ lang: 'story-studio-revision', open: true }));
    });

    test('inline marks become the right segments', () => {
        expect(parseInline('**bold** and *italic* and ~~gone~~ and `code`')).toEqual([
            { text: 'bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: ' and ' }, { text: 'gone', strike: true }, { text: ' and ' }, { text: 'code', code: true },
        ]);
        expect(parseInline('snake_case_name')).toEqual([{ text: 'snake_case_name' }]);
        expect(parseInline('[Handbook](https://example.org/a) and https://example.org/b.')).toEqual([
            { text: 'Handbook', href: 'https://example.org/a' }, { text: ' and ' }, { text: 'https://example.org/b', href: 'https://example.org/b' }, { text: '.' },
        ]);
        expect(stripInline('**bold** and \\*escaped\\*')).toBe('bold and *escaped*');
    });

    test('reads beats from a fence, a headed list or the first list when asked', () => {
        const fenced = 'Text\n```beats\n- Edda lies.\n2. Taro agrees.\n```';
        expect(extractWorkshopBeats(fenced).map(beat => beat.text)).toEqual(['Edda lies.', 'Taro agrees.']);
        const headed = 'Intro\n\nNext scene beats:\n- A flood.\n- A fire.\n\nOther:\n- Not a beat.';
        expect(extractWorkshopBeats(headed).map(beat => beat.text)).toEqual(['A flood.', 'A fire.']);
        expect(extractWorkshopBeats(headed).map(beat => beat.text)).toEqual(['A flood.', 'A fire.']);
        expect(extractWorkshopBeats('Some list:\n- Not a beat.')).toEqual([]);
        expect(extractWorkshopBeats('Some list:\n- First.', { anyList: true }).map(beat => beat.text)).toEqual(['First.']);
        expect(extractWorkshopBeats('- Sentence. '.repeat(10))).toEqual([]);
        const long = extractWorkshopBeats('- ' + 'Sentence. '.repeat(200), { anyList: true })[0].text;
        expect(long.length).toBeLessThanOrEqual(600);
        expect(long.endsWith('Sentence.')).toBe(true);
        const unbroken = extractWorkshopBeats(`- ${'x'.repeat(900)}`, { anyList: true })[0].text;
        expect(unbroken.length).toBe(600);
        expect(unbroken.endsWith('...')).toBe(true);
        expect(extractWorkshopBeats('Twists:\n- A twin.')).toEqual([]);
        expect(fitBeat('  Hello   world  ').text).toBe('Hello world');
    });

    test('hands back beats and valid revisions, and previews them against the manuscript', () => {
        const reply = `Next scene beats:\n- A twin.\n\`\`\`story-studio-revision\n${revision}\n\`\`\`\n\`\`\`story-studio-revision\n{"action":"nope"}\n\`\`\``;
        const hands = workshopHandoffs(reply);
        expect(hands.beats.map(beat => beat.text)).toEqual(['A twin.']);
        expect(hands.revisions).toEqual([expect.objectContaining({ action: 'replace', find: 'cold wind', replace: 'warm wind' })]);
        const preview = revisionPreview(prose, hands.revisions);
        expect(preview.text).toBe('The gate stood open.\n\nA warm wind came through it.\n\nEdda pulled her coat tighter.');
        expect(preview.results).toEqual([expect.objectContaining({ applied: true })]);
        expect(preview.applicable).toHaveLength(1);
        expect(revisionPreview(prose, parseFences('{"action":"replace","find":"no such text","replace":"x","reason":"r"}')).applicable).toEqual([]);
        expect(excerpt(' a  b c d ', 6)).toBe('a b...');
        expect(excerpt(' a  b\n c ', 5)).toBe('a b c');
    });
});

function parseFences(json) {
    return workshopHandoffs(`\`\`\`story-studio-revision\n${json}\n\`\`\``).revisions;
}

// ---------------------------------------------------------------------------
// installWorkshop
// ---------------------------------------------------------------------------
describe('installWorkshop', () => {
    test('registers on the inspector, loads its stylesheet once and stops cleanly', async () => {
        mount();
        expect(registered).toHaveLength(1);
        expect(registered[0].name).toBe('workshop');
        expect(typeof registered[0].entry.render).toBe('function');
        const link = document.head.childNodes.find(node => node.id === 'sbstory-workshop-style');
        expect(link.getAttribute('rel')).toBe('stylesheet');
        expect(new URL(link.href).pathname.endsWith('/Neconyan-Story-Mode/workshop.css')).toBe(true);
        const manifest = JSON.parse(readFileSync(new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/manifest.json', import.meta.url), 'utf8'));
        expect(new URL(link.href).searchParams.get('v')).toBe(manifest.version);
        expect(globalThis.window.addEventListener).toHaveBeenCalledWith('neconyan:assistant-gender-changed', expect.any(Function));

        registered[0].entry.render(container);
        await handle.refresh();
        await flush();
        handle.setMode('miso');
        await flush();
        const root = container.querySelectorAll('sbstory-workshop')[0];
        expect(root).toBeTruthy();
        expect(container.querySelectorAll('sbstory-workshop-persona').map(chip => chip.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
        container.querySelectorAll('sbstory-workshop-persona')[3].dispatchEvent(new Event('click'));
        await flush();
        expect(container.querySelectorAll('sbstory-workshop-persona').map(chip => chip.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true']);
        expect(container.querySelectorAll('sbstory-workshop-room-portrait').length).toBeGreaterThanOrEqual(3);
        expect(container.querySelectorAll('sbstory-workshop-portrait')[0].getAttribute('src')).toContain('miso-female.png');
        expect(container.querySelectorAll('sbstory-workshop-quick').map(chip => chip.getAttribute('data-chip'))).toEqual(['twists', 'beats', 'motivation', 'continuity', 'dialogue', 'selection']);
        expect(container.querySelectorAll('sbstory-workshop-thread-select')[0].value).toBe('thread-1');
        expect(container.querySelectorAll('sbstory-workshop-empty')).toHaveLength(1);
        expect(container.querySelectorAll('sbstory-workshop-empty')[0].textContent).toBe('Ask for plot twists, next scene beats or a continuity check.');

        handle.stop();
        handle = null;
        expect(unregister).toHaveBeenCalledTimes(1);
        expect(globalThis.window.removeEventListener).toHaveBeenCalledWith('neconyan:assistant-gender-changed', expect.any(Function));
    });

    test('mounts on the panel element by id when the Studio registers nothing', async () => {
        container = Object.assign(new FakeNode('section'), { id: 'sbstory-inspector-workshop' });
        document.body.append(container);
        const byId = installWorkshop({ getScratchpadSource: () => ({ kind: 'general', key: 'notes', label: 'Notes' }) });
        const panel = document.getElementById('sbstory-inspector-workshop');
        expect(panel.querySelectorAll('sbstory-workshop')).toHaveLength(1);
        expect(panel.querySelectorAll('sbstory-workshop-empty')[0].textContent).toBe('Open a story to start a Workshop.');
        expect(panel.querySelectorAll('sbstory-workshop-send')[0].disabled).toBe(true);
        byId.stop();
        const fallback = installWorkshop({ getMountPoint: name => (name === 'workshop' ? container : null), getScratchpadSource: () => ({ kind: 'general', key: 'notes' }) });
        fallback.stop();
        expect(container.querySelectorAll('sbstory-workshop')).toHaveLength(1);
    });

    test('shows saved notes with a copy button on every fenced block and handoffs for beats and revisions', async () => {
        const reply = 'Next scene beats:\n- A twin.\n- A flood.\n\n```text\nDraft line.\n```\n\n```story-studio-revision\n' + revision + '\n```';
        api.readBucket.mockResolvedValue({ bucket: bucketWith([{ id: 'u1', role: 'user', text: 'Plot twists?' }, { id: 'a1', role: 'assistant', assistant: 'miso', assistantName: 'Miso', text: reply, state: 'done' }]) });
        mount();
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        expect(panel.querySelectorAll('sbstory-workshop-note')).toHaveLength(1);
        const code = panel.querySelectorAll('sbstory-workshop-code');
        expect(code).toHaveLength(2);
        for (const block of code) {
            const copy = block.querySelectorAll('sbstory-workshop-copy')[0];
            expect(copy.tagName.toLowerCase()).toBe('button');
            expect(copy.getAttribute('aria-label')).toBe('Copy code');
            expect(block.childNodes[0]).toBe(copy);
        }
        expect(panel.querySelectorAll('sbstory-workshop-beat-all').map(button => button.getAttribute('aria-label'))).toEqual(['Send 2 beats to Scene Beat']);
        expect(panel.querySelectorAll('sbstory-workshop-beat-one')).toHaveLength(2);
        expect(panel.querySelectorAll('sbstory-workshop-revise').map(button => button.getAttribute('aria-label'))).toEqual(['Preview & Apply', 'Preview & Apply Revision']);
        expect(panel.querySelectorAll('sbstory-workshop-revision-card')).toHaveLength(1);
        expect(panel.querySelectorAll('sbstory-workshop-actions')[0].querySelectorAll('sbstory-workshop-copy')[0].getAttribute('aria-label')).toBe('Copy note');
    });

    test('previews and applies a revision through the host', async () => {
        const applyManuscriptRevision = jest.fn();
        const insertIntoBeat = jest.fn();
        api.readBucket.mockResolvedValue({ bucket: bucketWith([{ id: 'a1', role: 'assistant', assistant: 'miso', text: '```story-studio-revision\n' + revision + '\n```', state: 'done' }]) });
        mount({ applyManuscriptRevision, insertIntoBeat });
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-revision-card')[0].querySelectorAll('sbstory-workshop-revise')[0].dispatchEvent(new Event('click'));
        await flush();
        await flush();
        const preview = panel.querySelectorAll('sbstory-workshop-revision')[0];
        expect(preview.hidden).toBe(false);
        expect(preview.querySelectorAll('sbstory-workshop-preview-item')[0].classList.contains('is-applied')).toBe(true);
        preview.querySelectorAll('sbstory-workshop-apply')[0].dispatchEvent(new Event('click'));
        await flush();
        expect(applyManuscriptRevision).toHaveBeenCalledTimes(1);
        const [applied] = applyManuscriptRevision.mock.calls[0];
        expect(applied.text).toBe('The gate stood open.\n\nA warm wind came through it.\n\nEdda pulled her coat tighter.');
        expect(applied.results).toEqual([expect.objectContaining({ applied: true })]);
        expect(applied.revisions).toEqual([expect.objectContaining({ action: 'replace' })]);
    });

    test('a delayed Apply cannot edit an identical passage in a different story', async () => {
        const context = { chatId: 'Original', currentUserHandle: 'reader', chat: [] };
        const getManuscriptContext = jest.fn(async () => ({ prose }));
        const applyManuscriptRevision = jest.fn();
        api.readBucket.mockResolvedValue({ bucket: bucketWith([{ id: 'a1', role: 'assistant', assistant: 'miso',
            text: '```story-studio-revision\n' + revision + '\n```', state: 'done' }]) });
        mount({ getContext: () => context, getManuscriptContext, applyManuscriptRevision });
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-revision-card')[0].querySelectorAll('sbstory-workshop-revise')[0].dispatchEvent(new Event('click'));
        await until(() => panel.querySelectorAll('sbstory-workshop-apply').length === 1);
        let release;
        getManuscriptContext.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ prose }); }));
        panel.querySelectorAll('sbstory-workshop-apply')[0].dispatchEvent(new Event('click'));
        await until(() => Boolean(release));
        context.chatId = 'Different';
        context.chat = [];
        await handle.refresh();
        release();
        await flush();
        expect(applyManuscriptRevision).not.toHaveBeenCalled();
        expect(panel.querySelectorAll('sbstory-workshop-undo')).toHaveLength(0);
    });

    test('an applied revision offers a one-click Undo that restores the text before it', async () => {
        const applyManuscriptRevision = jest.fn(async () => ({ applied: 1 }));
        const undoManuscriptRevision = jest.fn(async () => ({ reverted: true }));
        api.readBucket.mockResolvedValue({ bucket: bucketWith([{ id: 'a1', role: 'assistant', assistant: 'miso', text: '```story-studio-revision\n' + revision + '\n```', state: 'done' }]) });
        mount({ applyManuscriptRevision, undoManuscriptRevision });
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-revision-card')[0].querySelectorAll('sbstory-workshop-revise')[0].dispatchEvent(new Event('click'));
        await flush();
        await flush();
        panel.querySelectorAll('sbstory-workshop-revision')[0].querySelectorAll('sbstory-workshop-apply')[0].dispatchEvent(new Event('click'));
        await until(() => panel.querySelectorAll('sbstory-workshop-undo').length === 1);
        const status = panel.querySelectorAll('sbstory-workshop-status')[0];
        expect(status.classList.contains('has-undo')).toBe(true);
        expect(status.textContent).toContain('Applied 1 change to the manuscript.');
        panel.querySelectorAll('sbstory-workshop-undo')[0].dispatchEvent(new Event('click'));
        await until(() => undoManuscriptRevision.mock.calls.length === 1);
        expect(undoManuscriptRevision).toHaveBeenCalledWith({ text: prose, revised: 'The gate stood open.\n\nA warm wind came through it.\n\nEdda pulled her coat tighter.' });
        await until(() => panel.querySelectorAll('sbstory-workshop-undo').length === 0);
        expect(panel.querySelectorAll('sbstory-workshop-status')[0].textContent).toBe('Undid the revision. The manuscript is back as it was.');
    });

    test('a finished note hands off to the Codex and to the Author\'s Note after a confirm', async () => {
        const saveToCodex = jest.fn(async () => ({ world: 'Gate', uid: 4 }));
        const sendToAuthorsNote = jest.fn(async () => true);
        const getAuthorsNote = jest.fn(async () => 'Keep it wintry.');
        const note = '**The brass key**\n\nEdda keeps a brass key from her mother. It opens the north gate.';
        api.readBucket.mockResolvedValue({ bucket: bucketWith([{ id: 'a1', role: 'assistant', assistant: 'miso', text: note, state: 'done' }]) });
        mount({ saveToCodex, sendToAuthorsNote, getAuthorsNote });
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-codex')[0].dispatchEvent(new Event('click'));
        await until(() => saveToCodex.mock.calls.length === 1);
        expect(saveToCodex).toHaveBeenCalledWith(expect.objectContaining({ title: 'The brass key', keys: ['The brass key'], content: expect.stringContaining('Edda keeps a brass key') }));
        await until(() => panel.querySelectorAll('sbstory-workshop-status')[0].textContent.includes('Saved "The brass key" to the Codex.'));

        panel.querySelectorAll('sbstory-workshop-note-handoff')[0].dispatchEvent(new Event('click'));
        await until(() => panel.querySelectorAll('sbstory-workshop-note-replace').length === 1);
        expect(sendToAuthorsNote).not.toHaveBeenCalled();
        expect(panel.querySelectorAll('sbstory-workshop-note-append')[0].textContent).toBe('Append');
        panel.querySelectorAll('sbstory-workshop-note-replace')[0].dispatchEvent(new Event('click'));
        await until(() => sendToAuthorsNote.mock.calls.length === 1);
        expect(sendToAuthorsNote).toHaveBeenCalledWith(expect.stringContaining('Edda keeps a brass key'), { mode: 'replace' });
        await until(() => panel.querySelectorAll('sbstory-workshop-handoff')[0].hidden === true);
    });

    test('a Codex save completed after navigation cannot publish the former title in the new Workshop', async () => {
        const context = { chatId: 'A', chat: [], currentUserHandle: 'reader' };
        let complete;
        const saveToCodex = () => new Promise(resolve => { complete = resolve; });
        api.readBucket.mockResolvedValue({ bucket: bucketWith([{ id: 'a1', role: 'assistant', assistant: 'miso', text: 'A private title. A private idea.', state: 'done' }]) });
        mount({ getContext: () => context, saveToCodex });
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-codex')[0].dispatchEvent(new Event('click'));
        await until(() => Boolean(complete));
        context.chatId = 'B';
        context.chat = [];
        await handle.refresh();
        complete();
        await flush();
        expect(panel.querySelectorAll('sbstory-workshop-status')[0].textContent).not.toContain('A private');
    });

    test('switches between Editorial and Character Chat without leaving the pane', async () => {
        mount({ getStoryPassages: () => [{ mesId: 0, text: 'The gate stood open.' }], getStoryCharacters: () => [{ name: 'Edda', traits: 'Stubborn.' }] });
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        const root = panel.querySelectorAll('sbstory-workshop')[0];
        const views = panel.querySelectorAll('sbstory-workshop-view');
        expect(views.map(view => view.textContent)).toEqual(['Editorial', 'Character Chat']);
        expect(root.dataset.sbstoryView).toBe('editorial');
        views[1].dispatchEvent(new Event('click'));
        await until(() => panel.querySelectorAll('sbstory-charchat').length === 1);
        expect(root.dataset.sbstoryView).toBe('character');
        expect(panel.querySelectorAll('sbstory-workshop-character')[0].hidden).toBe(false);
        expect(api.createSession).not.toHaveBeenCalled();
        panel.querySelectorAll('sbstory-workshop-view')[0].dispatchEvent(new Event('click'));
        await until(() => root.dataset.sbstoryView === 'editorial');
        expect(panel.querySelectorAll('sbstory-workshop-character')[0].hidden).toBe(true);
    });

    test('a per-assistant connection profile wins over the Workshop connection for that speaker', async () => {
        const getAssistantProfile = jest.fn(async persona => (persona === 'miso' ? 'miso-profile' : null));
        mount({ getAssistantProfile });
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-input')[0].value = 'Plot twists?';
        panel.querySelectorAll('sbstory-workshop-composer')[0].dispatchEvent(new Event('submit'));
        await until(() => api.sendReply.mock.calls.length > 0);
        expect(getAssistantProfile).toHaveBeenCalledWith('miso');
        expect(api.sendReply.mock.calls[0][0].studioSpeaker).toMatchObject({ assistant: 'miso', connectionProfileId: 'miso-profile' });
        expect(workshop.speakerConnection({ kind: 'profile', profileId: 'workshop' }, '')).toEqual({ kind: 'profile', profileId: 'workshop' });
        expect(workshop.speakerConnection(null, 'taro-profile')).toEqual({ kind: 'profile', profileId: 'taro-profile' });
    });

    test('shares active Codex entries and Mewmory after the prose, within the budget', () => {
        const text = fitStoryManuscript({ prose, codex: 'Brass key (key): opens the north gate.', memory: 'Edda (pinned): stubborn.' }).text;
        expect(text.indexOf(prose)).toBe(0);
        expect(text).toContain('[Active Codex entries]\nBrass key (key): opens the north gate.');
        expect(text).toContain('[Mewmory: what the story remembers]\nEdda (pinned): stubborn.');
        const huge = fitStoryManuscript({ prose, codex: 'x'.repeat(400 * 1024), memory: 'y'.repeat(400 * 1024) });
        expect(byteLength(huge.text)).toBeLessThanOrEqual(MANUSCRIPT_BUDGET_BYTES);
    });
});

// ---------------------------------------------------------------------------
// Story Mode wiring (src/workshop-host.js, index.js, api.js)
// ---------------------------------------------------------------------------
describe('the Workshop wired into Story Mode', () => {
    const storyRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
    const read = file => readFileSync(new URL(file, storyRoot), 'utf8');

    function storyHost(overrides = {}) {
        const host = {
            api: {
                getStoryMeta: () => ({ outline: '- Act one: the gate', beats: [{ id: 'b1', text: 'Edda finds the key.', status: 'pending' }, { id: 'b0', text: 'Old beat.', status: 'written' }] }),
                getSettings: () => ({ rules: 'Past tense.' }),
                getCardConfig: () => ({ instruction: '' }),
                manuscript: () => ({ text: prose }),
                ctx: () => ({ extensionSettings: { connectionManager: { profiles: [{ id: 'workshop-profile' }] } }, extensionPrompts: { '2_floating_prompt': { value: 'Keep it wintry. Edda is stubborn.' } }, chatMetadata: { note_prompt: 'Keep it wintry.' } }),
                isBusy: jest.fn(() => false),
                applyManuscriptRevisions: jest.fn(async revisions => ({ applied: revisions.length, results: revisions.map(item => ({ index: item.index, applied: true })) })),
                getRoleBinding: jest.fn(role => (role === ROLE_WORKSHOP ? { connectionProfileId: 'workshop-profile', connectionRole: role } : {})),
            },
            ui: { getDirectionText: () => 'Raise the stakes.' },
            selection: { getActiveSelection: jest.fn(() => null), getLastSelection: jest.fn(() => ({ surface: 'manuscript', index: 1, start: 2, end: 11, text: 'A brass key glints.' })) },
            manuscript: { insertIntoBeat: jest.fn(() => true) },
            studio: {
                registerInspectorPanel: jest.fn((name, entry) => { registered.push({ name, entry }); return unregister; }),
                getMountPoint: jest.fn(() => null),
            },
        };
        for (const [name, value] of Object.entries(overrides)) Object.assign(host[name], value);
        return host;
    }

    function mountWired(host) {
        mount(createWorkshopDeps(host));
        if (!container.querySelectorAll('sbstory-workshop').length) registered.at(-1).entry.render(container);
    }

    test('reads the open story: prose, outline, pending beats, rules, direction and the composed Author\'s Note', async () => {
        const deps = createWorkshopDeps(storyHost());
        expect(await deps.getManuscriptContext()).toEqual({
            prose,
            outline: '- Act one: the gate',
            beats: [expect.objectContaining({ id: 'b1', status: 'pending' })],
            rules: 'Past tense.',
            direction: 'Raise the stakes.',
            authorsNote: 'Keep it wintry. Edda is stubborn.',
        });
        expect(composedAuthorsNote({ chatMetadata: { note_prompt: ' Raw note ' } })).toBe('Raw note');
        const shared = fitStoryManuscript(await deps.getManuscriptContext()).text;
        expect(shared).toEqual(expect.stringContaining('Edda finds the key.'));
        expect(shared).not.toContain('Old beat.');
        expect(shared).toEqual(expect.stringContaining('Keep it wintry. Edda is stubborn.'));
    });

    test('the selection comes from getActiveSelection, then the last one read', () => {
        const host = storyHost();
        const deps = createWorkshopDeps(host);
        expect(deps.getSelectedText()).toBe('A brass key glints.');
        host.selection.getActiveSelection.mockReturnValue({ text: 'cold wind' });
        expect(deps.getSelectedText()).toBe('cold wind');
        host.selection.getActiveSelection.mockReturnValue(null);
        host.selection.getLastSelection.mockReturnValue(null);
        expect(deps.getSelectedText()).toBe('');
    });

    test('uses the Workshop Brainstorming binding and follows the active connection when unbound', () => {
        const host = storyHost();
        expect(createWorkshopDeps(host).getWorkshopConnection()).toBe('workshop-profile');
        expect(host.api.getRoleBinding).toHaveBeenCalledWith(ROLE_WORKSHOP);
        host.api.getRoleBinding.mockReturnValue({});
        expect(createWorkshopDeps(host).getWorkshopConnection()).toBeNull();
    });

    test('a Workshop send quotes the selection and runs on the Workshop connection', async () => {
        const host = storyHost();
        mountWired(host);
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-quick').find(chip => chip.getAttribute('data-chip') === 'selection').dispatchEvent(new Event('click'));
        await until(() => panel.querySelectorAll('sbstory-workshop-input')[0].dataset.chip === 'selection');
        panel.querySelectorAll('sbstory-workshop-composer')[0].dispatchEvent(new Event('submit'));
        await until(() => api.sendReply.mock.calls.length > 0);
        expect(host.selection.getActiveSelection).toHaveBeenCalled();
        const body = api.sendReply.mock.calls[0][0];
        expect(JSON.stringify(body)).toContain('A brass key glints.');
        expect(body.manuscript).toEqual(expect.stringContaining('Raise the stakes.'));
        expect(api.sendReply.mock.calls[0][0].studioSpeaker).toMatchObject({ assistant: 'miso', connectionProfileId: 'workshop-profile' });
    });

    test('beats go to the Scene Beat draft and revisions to the manuscript blocks', async () => {
        const host = storyHost();
        const reply = 'Next scene beats:\n- A twin.\n- A flood.\n\n```story-studio-revision\n' + revision + '\n```';
        api.readBucket.mockResolvedValue({ bucket: bucketWith([{ id: 'a1', role: 'assistant', assistant: 'miso', text: reply, state: 'done' }]) });
        mountWired(host);
        await handle.refresh();
        await flush();
        const panel = document.getElementById('sbstory-inspector-workshop');
        panel.querySelectorAll('sbstory-workshop-beat-one')[0].dispatchEvent(new Event('click'));
        await until(() => host.manuscript.insertIntoBeat.mock.calls.length > 0);
        expect(host.manuscript.insertIntoBeat).toHaveBeenCalledWith('A twin.');

        panel.querySelectorAll('sbstory-workshop-revision-card')[0].querySelectorAll('sbstory-workshop-revise')[0].dispatchEvent(new Event('click'));
        await flush();
        await flush();
        panel.querySelectorAll('sbstory-workshop-revision')[0].querySelectorAll('sbstory-workshop-apply')[0].dispatchEvent(new Event('click'));
        await until(() => host.api.applyManuscriptRevisions.mock.calls.length > 0);
        expect(host.api.applyManuscriptRevisions).toHaveBeenCalledWith([expect.objectContaining({ action: 'replace', find: 'cold wind', replace: 'warm wind' })]);
    });

    test('a busy story, a refused save and a stale preview each report instead of applying', async () => {
        const host = storyHost();
        const deps = createWorkshopDeps(host);
        const revisions = [{ index: 0, action: 'replace', find: 'cold wind', replace: 'warm wind' }];
        await expect(deps.applyManuscriptRevision({ revisions })).resolves.toEqual({ applied: 1, results: [{ index: 0, applied: true }] });
        host.api.applyManuscriptRevisions.mockResolvedValueOnce(false);
        await expect(deps.applyManuscriptRevision({ revisions })).resolves.toBe(false);
        host.api.applyManuscriptRevisions.mockResolvedValueOnce({ applied: 0, results: [{ index: 0, applied: false }] });
        await expect(deps.applyManuscriptRevision({ revisions })).rejects.toThrow('The manuscript changed since the preview. Open the preview again.');
        host.api.isBusy.mockReturnValue(true);
        await expect(deps.applyManuscriptRevision({ revisions })).rejects.toThrow('Wait for the story to finish writing');
        expect(host.api.applyManuscriptRevisions).toHaveBeenCalledTimes(3);
    });

    test('revisions written against the manuscript land in the blocks that hold the text', () => {
        const chat = [
            { is_system: true, mes: 'System note' },
            { mes: 'The gate stood open.' },
            { mes: '  A cold wind came through it.' },
            { mes: 'Edda pulled her coat tighter.\n' },
        ];
        const revisions = [
            { index: 0, action: 'replace', find: 'cold wind', replace: 'warm wind' },
            { index: 1, action: 'append', replace: 'The lamp went out.' },
        ];
        const plan = planManuscriptRevisions(chat, revisions);
        expect(plan.results).toEqual([{ index: 0, applied: true }, { index: 1, applied: true }]);
        expect(plan.edits).toEqual([
            { index: 2, from: 4, to: 13, text: 'warm wind', removed: 'cold wind' },
            { index: 3, from: 29, to: 29, text: '\nThe lamp went out.', removed: '' },
        ]);
        // The blocks read back as exactly the text the Workshop previewed.
        const preview = applyStoryStudioRevisions(buildManuscript(chat), revisions);
        expect(plan.text).toBe(preview.text);
        expect(chat[2].mes).toBe('  A cold wind came through it.');

        const refused = planManuscriptRevisions(chat, [
            { index: 0, action: 'replace', find: 'open.\n\nA cold', replace: 'shut. A warm' },
            { index: 1, action: 'replace', find: 'missing line', replace: 'x' },
            { index: 2, action: 'replace', find: 'e', replace: 'E' },
        ]);
        expect(refused.edits).toEqual([]);
        expect(refused.results.map(result => result.applied)).toEqual([false, false, false]);
        expect(refused.results[0].error).toContain('runs across two blocks');
        expect(refused.results[2].matches).toBeGreaterThan(1);
    });

    test('Scene Beat text merges without repeating a beat already in the draft', () => {
        expect(mergeBeatText('', '  A twin.  ')).toBe('A twin.');
        expect(mergeBeatText('A twin.', 'A flood.')).toBe('A twin.\nA flood.');
        expect(mergeBeatText('A twin.\nA flood.', 'A flood.')).toBe('A twin.\nA flood.');
        expect(mergeBeatText('x'.repeat(590), 'y'.repeat(40))).toHaveLength(600);
    });

    test('the writing tools install the Workshop with the Story Mode modules and stop it with Story Mode', () => {
        // index.js loads these tools on first use; the wiring lives in src/main.js.
        const tools = read('src/main.js');
        expect(tools).toContain('import { createWorkshopDeps } from \'./workshop-host.js\';');
        expect(tools).toMatch(/import\('\.\/workshop\.js'\)/);
        expect(tools).toMatch(/installWorkshop\(createWorkshopDeps\(\{ api, ui, selection, manuscript, studio(?:, buildRoleSystem: [^}]+)? \}\)\)/);
        expect(tools).toMatch(/codex\.mount\(\);\s*mountWorkshop\(\);/);
        expect(tools.match(/unmountWorkshop\(\);/g)).toHaveLength(2);
        expect(read('src/workshop-host.js')).toContain('selection.getActiveSelection()');
        const apiSource = read('src/api.js');
        expect(apiSource).toMatch(/export async function applyManuscriptRevisions\(revisions\)/);
        // One acknowledged save for the whole set, undone together through the selection Undo.
        const applyBlocks = apiSource.slice(apiSource.indexOf('async function applyBlockEditsUnlocked'), apiSource.indexOf('export async function applyManuscriptRevisions'));
        expect(applyBlocks.match(/await saveChat\(action\)/g)).toHaveLength(1);
        expect(apiSource).toMatch(/rememberSelectionChange\(changes\[0\]\.key, \{ key: changes\[0\]\.key, group: changes \}\)/);
        expect(read('src/manuscript.js')).toMatch(/export function insertIntoBeat\(text\)/);
    });
});

describe('the Workshop stylesheet', () => {
    const css = readFileSync(new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/workshop.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
    const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({ selector: match[1].trim(), body: match[2] }));
    const moving = rules.filter(rule => /transition:(?!\s*none)|animation:(?!\s*none)/.test(rule.body)).map(rule => rule.selector);
    const rests = selector => css.includes(`${selector} { transition: none; }`);

    test('loads on demand and stays out of the blocking sheets', () => {
        expect(index.includes('workshop.css')).toBe(false);
        expect(css).not.toMatch(/!important/);
        expect(css).not.toMatch(/(^|[^:])\/\//);
        expect(css).not.toMatch(/:has\(/);
    });

    test('every moving selector rests under both reduced-motion switches', () => {
        expect(moving.length).toBeGreaterThan(0);
        for (const selector of moving) {
            const reduced = selector.split(', ').map(part => `body.reduced-motion ${part}`).join(', ');
            expect(rests(selector)).toBe(true);
            expect(rests(reduced)).toBe(true);
        }
    });

    test('keeps phone targets at 44px and stacks the composer', () => {
        expect(css).toMatch(/\.sbstory-workshop-composer \{\s*display: flex;\s*flex-direction: column;/);
        expect(css).toMatch(/@media \(pointer: coarse\), \(max-width: 768px\)[\s\S]*\.sbstory-workshop-send[\s\S]*\{\s*min-height: 44px;/);
    });

    test('wraps quick prompts and personas as compact pills and keeps the transcript visible', () => {
        expect(css).toContain(':is(.sbstory-workshop-personas, .sbstory-workshop-chips) .menu_button.sbstory-chip { flex: 0 1 auto; width: auto;');
        expect(css).toMatch(/\.sbstory-workshop-messages \{[^}]*flex: 1 1 auto;[^}]*min-height: 160px;[^}]*overflow-y: auto;/);
        expect(css).toContain('.sbstory-workshop-messages > .sbstory-workshop-empty:only-child {');
    });
});

