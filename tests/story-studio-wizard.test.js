'use strict';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';

const apiPath = '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js';
const wizardUrl = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/wizard.js', import.meta.url);

const state = {
    settings: { roleBindings: {} },
    chat: [],
    metadata: {},
    replies: [],
    requests: [],
    saveResult: true,
};

const context = {
    get chat() {
        return state.chat;
    },
    get chatMetadata() {
        return state.metadata;
    },
    saveMetadata: jest.fn(async () => state.saveResult),
};

jest.unstable_mockModule(apiPath, () => ({
    ctx: () => context,
    toast: jest.fn(),
    hasChat: () => true,
    chatKey: () => 'character:1:chat',
    isBusy: () => false,
    getSettings: () => state.settings,
    getStudioMeta: (key) => state.studio?.[key],
    getStoryMeta: () => ({ outline: [], beats: [], paper: null }),
    runRoleRequest: jest.fn(async (role, request) => {
        state.requests.push({ role, ...request });
        return state.replies.shift() ?? '';
    }),
}));

const wizard = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/wizard.js');
const api = await import(apiPath);

beforeEach(() => {
    state.settings = { roleBindings: {} };
    state.studio = {};
    state.chat = [];
    state.metadata = {};
    state.replies = [];
    state.requests = [];
    state.saveResult = true;
    context.saveMetadata.mockClear();
});

function filled(overrides = {}) {
    return {
        ...wizard.emptyWizardState(),
        checklist: {
            title: 'The Salt Road',
            premise: 'Genre: fantasy adventure. A smuggler takes one last job across the salt flats.',
            tone: 'Wry and tense. Close third person, past tense.',
            characters: [
                { name: 'Mira Vale', keys: ['Mira'], description: 'A smuggler who owes the wrong people.' },
                { name: 'Tom Vale', keys: [], description: 'Her younger brother, a terrible liar.' },
            ],
            outline: {
                chapters: [
                    { title: 'Low Tide', scenes: ['Mira loses the cargo at the docks.', 'Tom is taken.'] },
                    { title: 'The Flats', scenes: ['The crossing begins.'] },
                ],
                beats: ['Mira watches the customs boat circle her skiff.', 'She cuts the line.'],
            },
        },
        ...overrides,
    };
}

describe('Story Wizard checklist', () => {
    it('starts empty and reports no progress', () => {
        expect(wizard.emptyChecklist()).toEqual({ title: '', premise: '', tone: '', characters: [], outline: { chapters: [], beats: [] } });
        expect(wizard.checklistProgress(wizard.emptyChecklist())).toEqual({
            done: 0, total: 5, percent: 0,
            fields: { title: false, premise: false, tone: false, characters: false, outline: false },
        });
    });

    it('cleans, bounds and de-duplicates every field', () => {
        const list = wizard.normaliseChecklist({
            title: `  ${'Long '.repeat(60)}  `,
            premise: 'Line one\r\n\r\n\r\n\r\nLine two',
            tone: 42,
            characters: [
                { name: 'Mira', description: 'First.' },
                { name: 'mira', description: 'Duplicate by case.' },
                { name: '', description: 'No name.' },
                'not an object',
                ...Array.from({ length: 12 }, (_, index) => ({ name: `Extra ${index}`, keys: 'Ex, Tra', description: 'x'.repeat(5000) })),
            ],
            outline: {
                chapters: ['Chapter 1: Low Tide', { title: 'Chapter Two - The Flats', scenes: ['One', { summary: 'Two' }, 3] }, { title: '' }],
                beats: ['First beat', 'first beat', '', { text: 'Second beat' }],
            },
        });
        expect(list.title.length).toBeLessThanOrEqual(wizard.WIZARD_LIMITS.title);
        expect(list.premise).toBe('Line one\n\nLine two');
        expect(list.tone).toBe('42');
        expect(list.characters).toHaveLength(wizard.WIZARD_LIMITS.characters);
        expect(list.characters[0]).toEqual({ name: 'Mira', keys: ['Mira'], description: 'First.' });
        expect(list.characters[1].keys).toEqual(['Extra 0', 'Ex', 'Tra']);
        expect(list.characters[1].description.length).toBe(wizard.WIZARD_LIMITS.description);
        expect(list.outline.chapters).toEqual([
            { title: 'Low Tide', scenes: [] },
            { title: 'The Flats', scenes: ['One', 'Two'] },
        ]);
        expect(list.outline.beats).toEqual(['First beat', 'Second beat']);
        expect(wizard.normaliseChecklist(null)).toEqual(wizard.emptyChecklist());
    });

    it('counts a field as done only when it holds something usable', () => {
        const progress = wizard.checklistProgress({ title: 'A', premise: '   ', tone: '...', characters: [{ name: 'Mira' }], outline: { beats: ['Open on the docks.'] } });
        expect(progress.fields).toEqual({ title: true, premise: false, tone: false, characters: true, outline: true });
        expect(progress.done).toBe(3);
        expect(progress.percent).toBe(60);
    });

    it('round-trips characters and outline through their editable text', () => {
        const value = filled().checklist;
        const characters = wizard.formatField('characters', value.characters);
        expect(characters).toBe('Mira Vale [Mira]: A smuggler who owes the wrong people.\nTom Vale: Her younger brother, a terrible liar.');
        expect(wizard.parseFieldReply('characters', characters, { loose: true }).value).toEqual(value.characters.map((item) => ({ ...item, keys: item.name === 'Mira Vale' ? ['Mira Vale', 'Mira'] : ['Tom Vale'] })));
        const outline = wizard.formatField('outline', value.outline);
        expect(outline.split('\n')[0]).toBe('Chapter 1: Low Tide');
        expect(wizard.parseFieldReply('outline', outline, { loose: true }).value).toEqual(value.outline);
    });

    it('bounds the saved draft and drops an empty one', () => {
        expect(wizard.serialiseDraft(wizard.emptyWizardState())).toBeNull();
        const big = filled({
            log: Array.from({ length: 200 }, (_, index) => ({ from: index % 2 ? 'writer' : 'wizard', text: 'y'.repeat(900) })),
            answers: Object.fromEntries(wizard.WIZARD_FIELDS.map((field) => [field, 'z'.repeat(9000)])),
            opening: 'w'.repeat(9000),
        });
        const draft = wizard.serialiseDraft(big);
        expect(new TextEncoder().encode(JSON.stringify(draft)).length).toBeLessThanOrEqual(wizard.WIZARD_LIMITS.draftBytes);
        expect(draft.log.length).toBeLessThanOrEqual(wizard.WIZARD_LIMITS.log);
        expect(draft.checklist.title).toBe('The Salt Road');
    });
});

describe('Story Wizard question flow', () => {
    it('asks one question at a time, in order, and moves on after an answer or a skip', () => {
        let value = wizard.emptyWizardState();
        expect(wizard.nextQuestion(value)).toMatchObject({ field: 'title', step: 1, total: 5, label: 'Title' });
        value = wizard.applyAnswer(value, 'title', '"The Salt Road"');
        expect(value.checklist.title).toBe('The Salt Road');
        expect(value.log.map((line) => line.from)).toEqual(['wizard', 'writer']);
        expect(wizard.nextQuestion(value).field).toBe('premise');
        value = wizard.skipField(value, 'premise');
        expect(value.skipped).toEqual(['premise']);
        expect(wizard.nextQuestion(value).field).toBe('tone');
        value = wizard.applyAnswer(value, 'tone', 'Wry, close third, past tense.');
        value = wizard.applyAnswer(value, 'characters', 'Mira Vale, a smuggler; Tom, her brother');
        expect(value.checklist.characters.map((item) => item.name)).toEqual(['Mira Vale', 'Tom']);
        value = wizard.applyAnswer(value, 'outline', 'It opens at the docks at night and the first chapter ends with the theft.');
        expect(value.checklist.outline).toEqual({ chapters: [], beats: ['It opens at the docks at night and the first chapter ends with the theft.'] });
        expect(wizard.nextQuestion(value)).toBeNull();
        value = wizard.focusField(value, 'premise');
        expect(value.skipped).toEqual([]);
        expect(wizard.nextQuestion(value).field).toBe('premise');
    });

    it('keeps an answer it cannot read as a note and passes over the question', () => {
        let value = wizard.applyAnswer(wizard.emptyWizardState(), 'characters', 'i am not sure yet, maybe two siblings?');
        expect(value.checklist.characters).toEqual([]);
        expect(value.answers.characters).toBe('i am not sure yet, maybe two siblings?');
        expect(value.skipped).toContain('characters');
        value = wizard.focusField(value, 'characters');
        expect(wizard.nextQuestion(value).field).toBe('characters');
    });

    it('ignores empty answers and unknown fields', () => {
        const value = wizard.emptyWizardState();
        expect(wizard.applyAnswer(value, 'title', '   ')).toEqual(value);
        expect(wizard.applyAnswer(value, 'villain', 'Anyone')).toEqual(value);
        expect(wizard.normaliseWizardState({ stage: 'nowhere', focus: 'villain', skipped: ['title', 'villain', 'title'] })).toMatchObject({ stage: 'ask', focus: '', skipped: ['title'] });
    });
});

describe('Story Wizard prompts', () => {
    it('generates an empty field from the setup so far and the writer\'s answer', () => {
        const value = { ...filled(), answers: { characters: 'Two siblings who smuggle salt.' } };
        value.checklist = { ...value.checklist, characters: [] };
        const request = wizard.buildFieldPrompt('characters', value, { story: 'The tide went out.' });
        expect(request.systemPrompt).toMatch(/story development partner/u);
        expect(request.prompt).toMatch(/^Create the main characters for this story\./u);
        expect(request.prompt).toContain('Title: The Salt Road');
        expect(request.prompt).toContain('The writer\'s answer for this part:\nTwo siblings who smuggle salt.');
        expect(request.prompt).toContain('The manuscript so far (end):\nThe tide went out.');
        expect(request.prompt).toContain('Reply with a JSON array and nothing else.');
        expect(request.prompt).not.toContain('Main characters:');
        expect(request.responseLength).toBe(1200);
    });

    it('refines a filled field and quotes its current value', () => {
        const request = wizard.buildFieldPrompt('premise', filled(), { note: 'Make it darker.' });
        expect(request.prompt).toMatch(/^Revise the premise and genre below\./u);
        expect(request.prompt).toContain('Current premise & genre:\nGenre: fantasy adventure.');
        expect(request.prompt).toContain('Writer\'s note for this request: Make it darker.');
        expect(request.prompt).toContain('Reply in plain text: a first line starting with "Genre:"');
    });

    it('steers the opening passage with Chapter 1 and its first beat', () => {
        const request = wizard.buildFieldPrompt('opening', filled());
        expect(request.prompt).toMatch(/^Write the opening passage of Chapter 1\./u);
        expect(request.prompt).toContain('Chapter 1: Low Tide');
        expect(request.prompt).toContain('Open with this beat: Mira watches the customs boat circle her skiff.');
        expect(() => wizard.buildFieldPrompt('villain', filled())).toThrow();
    });

    it('routes fields through the Prewriter, its Workshop fallback, and prose through Prose Continuation', () => {
        expect(wizard.wizardRoute({ roleBindings: {} }, 'title')).toEqual({ role: 'prewriter', temperature: null });
        expect(wizard.wizardRoute({ roleBindings: { prewriter: { connectionProfileId: 'plan' }, workshop: { connectionProfileId: 'muse' } } }, 'tone'))
            .toEqual({ role: 'prewriter', temperature: null });
        expect(wizard.wizardRoute({ roleBindings: { prewriter: { temperature: 0.4 }, workshop: { connectionProfileId: 'muse' } } }, 'tone'))
            .toEqual({ role: 'workshop', temperature: 0.4 });
        expect(wizard.wizardRoute({ roleBindings: { prewriter: { connectionProfileId: 'plan' } } }, 'opening'))
            .toEqual({ role: 'continuation', temperature: null });
    });

    it('keeps people switched Off out of the request and in the draft', async () => {
        state.studio = { cast: { version: 1, people: [{ id: 'p_tom', name: 'Tom Vale', presence: 'off' }] } };
        state.replies = ['[{"name":"Mira Vale","keys":["Mira"],"description":"A smuggler with a debt."}]'];
        const people = await wizard.requestField('characters', filled());
        const sent = JSON.stringify(state.requests[0]);
        expect(sent).toContain('Mira Vale');
        expect(sent).not.toContain('Tom Vale');
        expect(people.map((person) => person.name).sort()).toEqual(['Mira Vale', 'Tom Vale']);
    });

    it('sends one wizard request through runRoleRequest and parses the reply', async () => {
        state.settings = { roleBindings: { workshop: { connectionProfileId: 'muse' } } };
        state.chat = [{ mes: 'The tide went out.', is_user: false }];
        state.replies = ['<think>hmm</think>\nSure! Here is a title:\n"Low Water"'];
        const title = await wizard.requestField('title', filled());
        expect(title).toBe('Low Water');
        expect(api.runRoleRequest).toHaveBeenCalledWith('workshop', expect.objectContaining({ kind: 'wizard', responseLength: 60, temperature: null }));
        expect(state.requests[0].prompt).toContain('The tide went out.');
        state.replies = ['I cannot help with that.'];
        await expect(wizard.requestField('premise', filled())).rejects.toThrow(/did not answer/u);
    });
});

describe('Story Wizard reply parsing', () => {
    it('reads good replies for every field', () => {
        expect(wizard.parseFieldReply('title', '**Title: The Salt Road**')).toEqual({ ok: true, value: 'The Salt Road' });
        expect(wizard.parseFieldReply('premise', 'Here is the premise:\nGenre: noir.\nA detective chases a ghost.').value).toBe('Genre: noir.\nA detective chases a ghost.');
        const characters = wizard.parseFieldReply('characters', '<think>plan</think>```json\n[{"name":"Mira Vale","keys":["Mira"],"description":"A smuggler."},{"name":"Tom","role":"Brother","description":"Lies badly."},]\n```');
        expect(characters.ok).toBe(true);
        expect(characters.value).toEqual([
            { name: 'Mira Vale', keys: ['Mira Vale', 'Mira'], description: 'A smuggler.' },
            { name: 'Tom', keys: ['Tom'], description: 'Brother. Lies badly.' },
        ]);
        expect(wizard.parseFieldReply('characters', 'Sure! {"characters": [{"name": "Ana", "description": "A pilot."}]}').value[0].name).toBe('Ana');
        const outline = wizard.parseFieldReply('outline', 'Plan:\n{"chapters":[{"title":"Chapter 1: Low Tide","scenes":["Docks at night."]}],"beats":["Mira hides the crate."]}');
        expect(outline.value).toEqual({ chapters: [{ title: 'Low Tide', scenes: ['Docks at night.'] }], beats: ['Mira hides the crate.'] });
        expect(wizard.parseFieldReply('outline', 'Chapter 1: Low Tide\n- Docks at night\nBeat: Mira hides the crate.').value.chapters[0].scenes).toEqual(['Docks at night']);
        expect(wizard.parseFieldReply('opening', '# Chapter 1\n\nThe tide went out.').value).toBe('The tide went out.');
    });

    it('turns junk into an error instead of a value', () => {
        for (const field of ['title', 'premise', 'tone', 'characters', 'outline', 'opening']) {
            expect(wizard.parseFieldReply(field, '').ok).toBe(false);
            expect(wizard.parseFieldReply(field, '```\n\n```').ok).toBe(false);
            expect(wizard.parseFieldReply(field, '<think>only thinking</think>').ok).toBe(false);
        }
        expect(wizard.parseFieldReply('premise', 'As an AI, I cannot write that.').ok).toBe(false);
        expect(wizard.parseFieldReply('characters', 'I\'d love to help with your story!').ok).toBe(false);
        expect(wizard.parseFieldReply('characters', 'Note: this is a draft.').ok).toBe(false);
        expect(wizard.parseFieldReply('characters', '[{"nope": 1}]').ok).toBe(false);
        expect(wizard.parseFieldReply('outline', '{"nope": 1}').ok).toBe(false);
        expect(wizard.parseFieldReply('outline', 'What a lovely idea for a story.').ok).toBe(false);
        expect(wizard.parseFieldReply('villain', 'Anything').ok).toBe(false);
        expect(wizard.parseJsonValue('no json here')).toBeNull();
    });
});

describe('Story Wizard commit plan', () => {
    const existing = {
        chatKey: 'character:1:chat',
        title: '',
        rules: { target: 'card', text: 'Keep the prose lean.' },
        book: 'Chat Book',
        entries: [
            { world: 'Chat Book', uid: 4, comment: 'Mira Vale', key: ['Mira Vale', 'Captain'], content: 'Owns a skiff.' },
            { world: 'Global Lore', uid: 9, comment: 'Tom Vale', key: ['Tom Vale'], content: 'Shared elsewhere.' },
            { world: 'Chat Book', uid: 5, comment: 'Harbour', key: ['harbour'], content: 'Wet.' },
        ],
        outline: [],
        beats: [],
        chatLength: 2,
        firstIndex: 0,
    };

    it('merges rules, extends entries by name and never deletes', () => {
        const plan = wizard.planCommit(filled(), existing);
        const byType = (type) => plan.ops.filter((op) => op.type === type);
        expect(byType('title')).toEqual([{ type: 'title', action: 'create', value: 'The Salt Road', previous: '' }]);
        const [rules] = byType('rules');
        expect(rules).toMatchObject({ action: 'append', target: 'card', needsConfirm: false, confirmed: true });
        expect(rules.text.startsWith('Keep the prose lean.\n\n[Story setup]\n')).toBe(true);
        expect(rules.text.endsWith('[/Story setup]')).toBe(true);
        const entries = byType('entry');
        expect(entries).toEqual([
            expect.objectContaining({ action: 'update', name: 'Mira Vale', world: 'Chat Book', uid: 4, keys: ['Mira Vale', 'Captain', 'Mira'], content: 'Owns a skiff.\n\nMira Vale: A smuggler who owes the wrong people.' }),
            expect.objectContaining({ action: 'keep', name: 'Tom Vale', world: 'Global Lore', reason: 'elsewhere' }),
        ]);
        expect(byType('book')).toEqual([]);
        expect(plan.ops.some((op) => op.action === 'delete')).toBe(false);
        expect(byType('heading')).toEqual([
            { type: 'heading', kind: 'chapter', action: 'create', title: 'Low Tide', anchor: 0 },
            { type: 'heading', kind: 'scene', action: 'create', title: 'Mira loses the cargo at the docks.', anchor: 0 },
        ]);
        expect(byType('beat')).toEqual([{ type: 'beat', action: 'create', text: 'Mira watches the customs boat circle her skiff.', anchor: 1 }]);
        expect(byType('opening')).toEqual([]);
        expect(plan.laterChapters).toBe(1);
        for (const op of plan.ops) expect(wizard.describeOp(op)).not.toBe('');
    });

    it('replaces only its own rules section on a second commit, and keeps the rest', () => {
        const once = wizard.planCommit(filled(), existing).ops.find((op) => op.type === 'rules').text;
        const later = filled();
        later.checklist.tone = 'Bleak and quiet.';
        const twice = wizard.planCommit(later, { ...existing, rules: { target: 'card', text: `${once}\nAlways end on a hook.` } }).ops.find((op) => op.type === 'rules');
        expect(twice.action).toBe('update');
        expect(twice.text.startsWith('Keep the prose lean.\n\n[Story setup]')).toBe(true);
        expect(twice.text).toContain('Bleak and quiet.');
        expect(twice.text).not.toContain('Wry and tense.');
        expect(twice.text.endsWith('Always end on a hook.')).toBe(true);
        expect(wizard.planCommit(filled(), { ...existing, rules: { target: 'card', text: once } }).ops.find((op) => op.type === 'rules').action).toBe('keep');
        expect(wizard.mergeRules('Old rules.', '')).toBe('Old rules.');
    });

    it('asks before touching the general rules', () => {
        const plan = wizard.planCommit(filled(), { ...existing, rules: { target: 'global', text: 'General.' } });
        expect(plan.ops.find((op) => op.type === 'rules')).toMatchObject({ target: 'global', needsConfirm: true, confirmed: false });
        const confirmed = wizard.planCommit({ ...filled(), confirmGlobalRules: true }, { ...existing, rules: { target: 'global', text: 'General.' } });
        expect(confirmed.ops.find((op) => op.type === 'rules').confirmed).toBe(true);
    });

    it('creates the chat lorebook only when somebody needs one, and waits for a passage before placing the outline', () => {
        const plan = wizard.planCommit(filled(), { ...existing, book: '', entries: [], chatLength: 0 });
        expect(plan.ops.filter((op) => op.type === 'book')).toEqual([{ type: 'book', action: 'create' }]);
        expect(plan.ops.filter((op) => op.type === 'person').map((op) => op.action)).toEqual(['create', 'create']);
        expect(plan.ops.some((op) => op.type === 'entry')).toBe(false);
        expect(plan.ops.filter((op) => op.type === 'heading' || op.type === 'beat').every((op) => op.action === 'skip')).toBe(true);
    });

    it('anchors the outline to the opening passage only when the writer chose to add it', () => {
        const chosen = wizard.planCommit({ ...filled(), opening: 'The tide went out.', writeOpening: true }, { ...existing, chatLength: 0 });
        expect(chosen.ops.filter((op) => op.type === 'opening')).toEqual([{ type: 'opening', action: 'create', text: 'The tide went out.' }]);
        expect(chosen.ops.find((op) => op.type === 'heading').anchor).toBe('opening');
        // The opening plays the first beat, so the second one waits under it.
        expect(chosen.ops.find((op) => op.type === 'beat')).toMatchObject({ text: 'She cuts the line.', anchor: 'opening' });
        const unchosen = wizard.planCommit({ ...filled(), opening: 'The tide went out.', writeOpening: false }, existing);
        expect(unchosen.ops.some((op) => op.type === 'opening')).toBe(false);
    });

    it('keeps headings and beats that are already there', () => {
        const plan = wizard.planCommit(filled(), {
            ...existing,
            outline: [{ id: 'chapter-a', kind: 'chapter', anchor: 0, title: 'Prologue' }],
            beats: [{ id: 'beat-a', anchor: 1, text: 'Mira watches the customs boat circle her skiff.', status: 'pending' }],
        });
        expect(plan.ops.find((op) => op.type === 'heading' && op.kind === 'chapter').action).toBe('keep');
        expect(plan.ops.find((op) => op.type === 'beat').action).toBe('keep');
    });
});

describe('Story Wizard commit', () => {
    function deps(overrides = {}) {
        const books = {
            'Chat Book': { entries: { 4: { uid: 4, comment: 'Mira Vale', key: ['Mira Vale'], content: 'Owns a skiff.', constant: true }, 5: { uid: 5, comment: 'Harbour', key: ['harbour'], content: 'Wet.' } } },
        };
        const calls = { saved: [], meta: [], passages: [], rules: [], titles: [], people: [] };
        let next = 10;
        return {
            calls,
            books,
            assertChat: jest.fn(),
            saveTitle: jest.fn(async (title) => calls.titles.push(title)),
            writeRules: jest.fn(async (payload) => calls.rules.push(payload)),
            savePerson: jest.fn(async (op) => {
                calls.people.push(op);
                return op.id ? 'updated' : 'created';
            }),
            loadWorldInfo: jest.fn(async (book) => structuredClone(books[book])),
            createWorldInfoEntry: jest.fn((book, data) => {
                const entry = { uid: next++, key: [], content: '', comment: '', position: 0 };
                data.entries[entry.uid] = entry;
                return entry;
            }),
            saveWorldInfo: jest.fn(async (book, data) => {
                calls.saved.push({ book, data: structuredClone(data) });
                books[book] = structuredClone(data);
                return book;
            }),
            appendPassage: jest.fn(async (text) => {
                calls.passages.push(text);
                return 2;
            }),
            getStoryMeta: jest.fn(() => ({ outline: [{ id: 'chapter-old', kind: 'chapter', anchor: 0, title: 'Prologue', parent: null, rev: null }], beats: [] })),
            updateStoryMeta: jest.fn(async (patch) => {
                calls.meta.push(patch);
                return true;
            }),
            ...overrides,
        };
    }

    const existing = {
        rules: { target: 'card', text: 'Keep the prose lean.' },
        book: 'Chat Book',
        entries: [{ world: 'Chat Book', uid: 4, comment: 'Mira Vale', key: ['Mira Vale'], content: 'Owns a skiff.' }],
        outline: [],
        beats: [],
        chatLength: 2,
        firstIndex: 0,
    };

    it('writes the title, rules, new people, the matched Codex entry and outline with the expected payloads', async () => {
        const host = deps();
        const result = await wizard.applyCommit(wizard.planCommit(filled(), existing), host);
        expect(result.errors).toEqual([]);
        expect(host.calls.titles).toEqual(['The Salt Road']);
        expect(host.calls.rules).toHaveLength(1);
        expect(host.calls.rules[0].target).toBe('card');
        expect(host.calls.rules[0].text.startsWith('Keep the prose lean.\n\n[Story setup]')).toBe(true);
        expect(host.saveWorldInfo).toHaveBeenCalledTimes(1);
        const saved = host.calls.saved[0];
        expect(saved.book).toBe('Chat Book');
        // Nothing removed: both old entries are still there, the matched one extended in place.
        expect(Object.keys(saved.data.entries).sort()).toEqual(['4', '5']);
        expect(saved.data.entries[4]).toEqual({ uid: 4, comment: 'Mira Vale', key: ['Mira Vale', 'Mira'], content: 'Owns a skiff.\n\nMira Vale: A smuggler who owes the wrong people.', constant: true });
        expect(saved.data.entries[5]).toEqual(host.books['Chat Book'].entries[5]);
        expect(host.calls.people).toEqual([{ type: 'person', action: 'create', name: 'Tom Vale', aliases: [], addition: 'Her younger brother, a terrible liar.' }]);
        expect(host.appendPassage).not.toHaveBeenCalled();
        expect(host.calls.meta).toHaveLength(1);
        const { outline, beats } = host.calls.meta[0];
        expect(outline.map((entry) => [entry.kind, entry.title, entry.anchor])).toEqual([
            ['chapter', 'Prologue', 0],
            ['chapter', 'Low Tide', 0],
            ['scene', 'Mira loses the cargo at the docks.', 0],
        ]);
        expect(outline[2].parent).toBe(outline[1].id);
        expect(beats).toEqual([expect.objectContaining({ text: 'Mira watches the customs boat circle her skiff.', anchor: 1, status: 'pending' })]);
        expect(result).toMatchObject({ title: true, rules: true, people: 1, created: 0, updated: 1, passage: false, headings: 2, beats: 1 });
        expect(wizard.summariseCommit(result)).toBe('Story setup committed: title saved, Story Rules updated, 1 person added to the Cast, 1 Codex entry extended, 2 outline headings, 1 pending beat.');
    });

    it('adds the opening passage only when chosen, and anchors Chapter 1 to it', async () => {
        const host = deps();
        const plan = wizard.planCommit({ ...filled(), opening: 'The tide went out.', writeOpening: true }, { ...existing, chatLength: 2 });
        const result = await wizard.applyCommit(plan, host);
        expect(host.calls.passages).toEqual(['The tide went out.']);
        expect(result.passage).toBe(true);
        const { outline, beats } = host.calls.meta[0];
        expect(outline.filter((entry) => entry.title !== 'Prologue').every((entry) => entry.anchor === 2)).toBe(true);
        expect(beats[0]).toMatchObject({ anchor: 2, text: 'She cuts the line.' });
    });

    it('adds everyone to the cast in a new story and leaves the general rules alone without confirmation', async () => {
        const host = deps();
        const plan = wizard.planCommit(filled(), { ...existing, rules: { target: 'global', text: 'General.' }, book: '', entries: [] });
        const result = await wizard.applyCommit(plan, host);
        expect(host.calls.people.map((op) => [op.name, op.aliases])).toEqual([['Mira Vale', ['Mira']], ['Tom Vale', []]]);
        expect(host.saveWorldInfo).not.toHaveBeenCalled();
        expect(result.people).toBe(2);
        expect(host.writeRules).not.toHaveBeenCalled();
        expect(result.skipped).toContain('rules');
    });

    it('adds to somebody who is in the cast already, once', async () => {
        const cast = { version: 1, people: [{ id: 'p_mira', name: 'Mira Vale', aliases: [], role: 'Owns a skiff.', presence: 'mentioned' }] };
        // Her own Codex entry carries the cast mark, so the plan goes through her and not through the entry.
        const entries = [{ ...existing.entries[0], sbstoryCast: 'p_mira' }];
        const host = deps();
        const result = await wizard.applyCommit(wizard.planCommit(filled(), { ...existing, cast, entries }), host);
        expect(host.calls.people[0]).toMatchObject({ action: 'update', id: 'p_mira', addition: 'A smuggler who owes the wrong people.' });
        expect(host.saveWorldInfo).not.toHaveBeenCalled();
        expect(result).toMatchObject({ people: 1, peopleUpdated: 1 });
        cast.people[0].role = 'Owns a skiff.\n\nA smuggler who owes the wrong people.';
        expect(wizard.planCommit(filled(), { ...existing, cast, entries }).ops.find((op) => op.id === 'p_mira').action).toBe('keep');
    });

    it('reports a failed step and still runs the others', async () => {
        const host = deps({ saveWorldInfo: jest.fn(async () => null) });
        const result = await wizard.applyCommit(wizard.planCommit(filled(), existing), host);
        expect(result.errors).toEqual([{ step: 'codex', message: 'The lorebook changed somewhere else. Nothing was saved to it.' }]);
        expect(result.created).toBe(0);
        expect(result.title).toBe(true);
        expect(result.headings).toBe(2);
        expect(wizard.summariseCommit(result)).toMatch(/Some steps did not finish: The lorebook changed somewhere else\./u);
    });

    it('stops writing when the chat changes', async () => {
        const host = deps({ assertChat: jest.fn(() => { throw new Error('The chat changed. Nothing more was written.'); }) });
        const result = await wizard.applyCommit(wizard.planCommit(filled(), existing), host);
        expect(host.saveTitle).not.toHaveBeenCalled();
        expect(host.saveWorldInfo).not.toHaveBeenCalled();
        expect(host.updateStoryMeta).not.toHaveBeenCalled();
        expect(result.errors.length).toBeGreaterThan(0);
    });

    it('writes a matched entry again when it vanished after the preview', async () => {
        const host = deps();
        delete host.books['Chat Book'].entries[4];
        const result = await wizard.applyCommit(wizard.planCommit(filled(), existing), host);
        expect(result.created).toBe(1);
        expect(Object.values(host.calls.saved[0].data.entries).map((entry) => entry.comment).sort()).toEqual(['Harbour', 'Mira Vale']);
    });
});

describe('Story Wizard storage', () => {
    it('saves the title and draft beside the other Story Mode keys', async () => {
        state.metadata = { story_mode: { enabled: true, outline: [{ id: 'a' }] }, other: 1 };
        await wizard.saveStoryKeys({ title: 'The Salt Road', wizard: { version: 1 } });
        expect(state.metadata.story_mode).toEqual({ enabled: true, outline: [{ id: 'a' }], title: 'The Salt Road', wizard: { version: 1 } });
        expect(context.saveMetadata).toHaveBeenCalledWith({ throwOnError: true });
        expect(wizard.getStoryTitle()).toBe('The Salt Road');
        await wizard.saveStoryKeys({ wizard: null });
        expect(state.metadata.story_mode).toEqual({ enabled: true, outline: [{ id: 'a' }], title: 'The Salt Road' });
    });

    it('rolls back a failed save and refuses another chat\'s metadata', async () => {
        state.metadata = { story_mode: { enabled: true } };
        state.saveResult = false;
        await expect(wizard.saveStoryKeys({ title: 'Lost' })).rejects.toThrow();
        expect(state.metadata.story_mode).toEqual({ enabled: true });
        state.saveResult = true;
        expect(await wizard.saveStoryKeys({ title: 'Elsewhere' }, { story_mode: {} })).toBe(false);
        expect(context.saveMetadata).toHaveBeenCalledTimes(1);
    });

    it('reads the saved draft back as a normalised wizard state', () => {
        state.metadata = { story_mode: { wizard: { stage: 'preview', checklist: { title: 'Kept' }, log: [{ from: 'robot', text: 'x' }] } } };
        expect(wizard.loadDraft()).toMatchObject({ stage: 'preview', checklist: { title: 'Kept' }, log: [] });
    });
});

describe('Story Wizard copy', () => {
    const source = readFileSync(wizardUrl, 'utf8');

    it('uses no em dashes and keeps placeholders apart in its strings', () => {
        expect(source).not.toMatch(/\u2014/u);
        expect(source).not.toMatch(/\$\{[^}]+\}\$\{/u);
    });

    it('uses the shared Studio button and the accent primary class', () => {
        expect(source).toContain('import { button, h } from \'./dom.js\'');
        expect(source).toContain('sbstory-wizard-primary');
    });
});
