import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const EXT = '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
const model = await import(EXT + 'cast-model.js');
const server = await import('../src/story-studio/cast-limits.js');

const state = { meta: {}, books: {}, names: [], context: null, failSave: false, conflict: 0, cutOff: false, saves: [] };

jest.unstable_mockModule('../public/scripts/world-info.js', () => ({
    world_names: state.names,
    loadWorldInfo: async (name) => (state.books[name] ? structuredClone(state.books[name]) : null),
    saveWorldInfo: async (name, data) => {
        if (state.cutOff) throw new TypeError('Failed to fetch');
        if (state.conflict > 0) {
            state.conflict--;
            return null;
        }
        state.books[name] = structuredClone(data);
        state.saves.push([name, structuredClone(data)]);
        return true;
    },
    createWorldInfoEntry: (_name, data) => {
        const uid = Math.max(-1, ...Object.keys(data.entries).map(Number)) + 1;
        data.entries[uid] = { uid, key: [], keysecondary: [], comment: '', content: '', constant: false, disable: false, agentBlacklisted: false, order: 100 };
        return data.entries[uid];
    },
    createNewWorldInfo: async (name) => {
        state.books[name] = { entries: {} };
        state.names.push(name);
        return true;
    },
}));
const notices = [];
jest.unstable_mockModule(EXT + 'notices.js', () => ({ showNotice: (key, notice) => notices.push([key, notice.text]), clearNotice: () => { } }));
jest.unstable_mockModule(EXT + 'state-contract.js', () => ({
    captureSource: (context) => ({ locator: { chatId: context.chatId, characterAvatar: 'mira.png', groupId: null }, signal: undefined }),
    sourceIsCurrent: (source, context) => source.locator.chatId === context.chatId,
    assertCurrentSource: (source, context) => {
        if (source.locator.chatId !== context.chatId) throw new Error('The open story changed. Reopen it to retry.');
    },
}));
jest.unstable_mockModule(EXT + 'api.js', () => ({
    ctx: () => state.context,
    getStudioMeta: (key) => state.meta[key],
    setStudioMeta: async (patch) => {
        if (state.failSave) throw new Error('The story could not be saved.');
        for (const [key, value] of Object.entries(patch)) {
            if (value === null) delete state.meta[key];
            else state.meta[key] = structuredClone(value);
        }
        return true;
    },
}));
const cast = await import(EXT + 'cast.js');

const entries = (book = 'Chat Book one') => Object.values(state.books[book].entries);
const people = () => state.meta.cast?.people ?? [];

beforeEach(() => {
    state.meta = {};
    state.books = {};
    state.names.length = 0;
    state.failSave = false;
    state.conflict = 0;
    state.cutOff = false;
    state.saves = [];
    notices.length = 0;
    state.context = {
        chatId: 'one',
        chatMetadata: {},
        standaloneStory: true,
        executeSlashCommandsWithOptions: async () => {
            const name = `Chat Book ${state.context.chatId}`;
            state.books[name] = { entries: {} };
            state.names.push(name);
            state.context.chatMetadata.world_info = name;
        },
    };
});

const PRIVATE = 'PRIVATE-SENTINEL';
const everyField = (prefix) => Object.fromEntries(model.CAST_FIELDS.map(({ id }) => [id, `${prefix}-${id}`]));
const person = (values) => model.newPerson(values);

describe('cast data', () => {
    it('reads a quick line as a name and one line about them', () => {
        expect(model.parseQuickLine('Mara - the ferrywoman who never asks why')).toEqual({ name: 'Mara', role: 'the ferrywoman who never asks why' });
        expect(model.parseQuickLine('Mara, the ferrywoman')).toEqual({ name: 'Mara', role: 'the ferrywoman' });
        expect(model.parseQuickLine('Mara \u2014 the ferrywoman')).toEqual({ name: 'Mara', role: 'the ferrywoman' });
        expect(model.parseQuickLine('Jean-Luc - the captain')).toEqual({ name: 'Jean-Luc', role: 'the captain' });
        expect(model.parseQuickLine('  Mara  ')).toEqual({ name: 'Mara', role: '' });
        expect(model.parseQuickLine(', nobody')).toMatchObject({ name: '' });
    });

    it('starts people as When mentioned', () => {
        expect(person({ name: 'Mara' })).toMatchObject({ name: 'Mara', aliases: [], presence: 'mentioned', loreUid: null, source: 'me' });
    });

    it('gives a model the listed fields of the people who are on, and nothing else', () => {
        const value = {
            version: 1,
            people: [
                { ...person({ name: 'Mara', ...everyField('mara'), aliases: ['the ferrywoman'] }), somethingNew: 'NEW-FIELD' },
                person({ name: 'OFF-name', aliases: ['OFF-alias'], ...everyField('OFF'), presence: 'off' }),
            ],
        };
        const sent = JSON.stringify(model.castForModel(value));
        expect(sent).toContain('mara-secret');
        expect(sent).not.toContain('mara-privateNotes');
        expect(sent).not.toContain('NEW-FIELD');
        expect(sent).not.toContain('OFF');
        expect(model.MODEL_FIELDS).not.toContain('privateNotes');
        expect(model.FILL_FIELDS).not.toContain('privateNotes');
    });

    it('writes a lorebook entry from the presence, the names and the fields a model may see', () => {
        const mara = person({ name: 'Mara', aliases: ['the ferrywoman'], role: 'Ferrywoman', secret: 'Took the bribe', privateNotes: PRIVATE });
        const entry = model.renderCastEntry(mara);
        expect(entry).toMatchObject({ key: ['Mara', 'the ferrywoman'], comment: 'Mara', constant: false, disable: false, matchWholeWords: true, excludeRecursion: true, sbstoryCast: mara.id });
        expect(entry.content).toContain('Secret (the reader does not know this yet): Took the bribe');
        expect(JSON.stringify(entry)).not.toContain(PRIVATE);
        expect(model.renderCastEntry({ ...mara, presence: 'always' })).toMatchObject({ constant: true, disable: false });
        expect(model.renderCastEntry({ ...mara, presence: 'off' })).toMatchObject({ constant: false, disable: true, agentBlacklisted: true });
        expect(model.renderCastEntry({ ...mara, name: '/Mara/i', aliases: [] }).key).toEqual(['Mara']);
    });

    it('stops at a byte limit on a whole character', () => {
        const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
        for (const [text, limit] of [[family, 256], ['\u0E19\u0E49\u0E33', 256], ['\u3042', 4096], ['e\u0301', 4096]]) {
            const cut = model.clipBytes(text.repeat(2000), limit);
            const size = model.utf8Bytes(text);
            expect(cut).toBe(text.repeat(cut.length / text.length));
            expect(model.utf8Bytes(cut)).toBeLessThanOrEqual(limit);
            expect(model.utf8Bytes(cut)).toBeGreaterThan(limit - size);
        }
    });

    it('takes what no longer fits from the text just typed', () => {
        const full = 'a'.repeat(256);
        expect(model.limitInput('name', `${full.slice(0, 10)}X${full.slice(10)}`, 11)).toEqual({ value: full, caret: 10, full: true });
        expect(model.limitInput('name', 'Mara', 4)).toEqual({ value: 'Mara', caret: 4, full: false });
        const aliases = `Old Mara, ${'b'.repeat(129)}`;
        expect(model.limitInput('aliases', aliases, aliases.length).value).toBe(`Old Mara, ${'b'.repeat(128)}`);
        expect(model.limitInput('aliases', `${'b'.repeat(128)}, Old`, 133).full).toBe(false);
    });

    it('measures the same sizes in the browser and on the server', () => {
        expect(server.CAST_LIMITS).toEqual(model.CAST_LIMITS);
        const fits = { version: 1, people: [person({ name: '\u3042'.repeat(85), aliases: ['\u0E19'.repeat(42)], looks: '\u3042'.repeat(1365) })] };
        const long = (values) => ({ version: 1, people: [{ ...person({ name: 'Mara' }), ...values }] });
        const cases = [
            fits,
            long({ name: '\u3042'.repeat(86) }),
            long({ aliases: ['\u0E19'.repeat(43)] }),
            long({ looks: '\u3042'.repeat(1366) }),
            long({ privateNotes: 'x'.repeat(4097) }),
            { version: 1, people: Array.from({ length: 61 }, (_, index) => person({ name: `P${index}` })) },
            { version: 1, people: Array.from({ length: 20 }, (_, index) => person({ name: `P${index}`, ...Object.fromEntries(model.MODEL_FIELDS.map((id) => [id, 'x'.repeat(4000)])) })) },
        ];
        const serverSays = (value) => {
            try {
                server.assertStoryCastFits({ chat_metadata: { story_mode: { cast: value } } });
                return '';
            } catch (error) {
                return error.status === 413 && error.code === 'STORY_CAST_TOO_LARGE' ? error.message : `wrong refusal: ${error}`;
            }
        };
        expect(cases.map(serverSays)).toEqual(cases.map(model.castProblem));
        expect(model.castProblem(fits)).toBe('');
        expect(cases.slice(1).every((value) => model.castProblem(value))).toBe(true);
        // A chat that already holds a large cast can still have its prose saved.
        const header = { chat_metadata: { story_mode: { cast: cases[1] } } };
        expect(() => server.assertStoryCastFits(header, () => structuredClone(header))).not.toThrow();
    });

    it('leaves Private notes and people who are Off out of a shared file unless asked', () => {
        const mara = person({ name: 'Mara', secret: 'Took the bribe', privateNotes: PRIVATE });
        const off = person({ name: 'Hidden', role: 'OFF-role', presence: 'off' });
        const value = { version: 1, story: 'one', people: [{ ...mara, loreUid: 3 }, off] };
        const lore = [{ uid: 3, ...model.renderCastEntry(mara) }, { uid: 4, ...model.renderCastEntry(off) }, { uid: 5, comment: 'Harbour', disable: true }];
        expect(model.hasPrivateParts(value)).toBe(true);
        const shared = JSON.stringify([model.castForExport(value), model.loreForExport(lore, value)]);
        expect(shared).toContain('Took the bribe');
        expect(shared).toContain('Harbour');
        expect(shared).not.toMatch(/PRIVATE-SENTINEL|Hidden|OFF-role|loreUid/);
        const whole = JSON.stringify([model.castForExport(value, { includePrivate: true }), model.loreForExport(lore, value, { includePrivate: true })]);
        expect(whole).toContain(PRIVATE);
        expect(whole).toContain('OFF-role');
        expect(model.castForExport({ people: [off] })).toBeNull();
    });

    it('keeps drafts to the fields that were asked for and drops people the story has', () => {
        expect(model.parseFill('Sure:\n{"looks":"Tall","role":"New role","privateNotes":"x"}', ['looks', 'privateNotes'])).toEqual({ looks: 'Tall' });
        expect(model.parseFill('no json', ['looks'])).toEqual({});
        const reply = JSON.stringify([{ name: 'mara' }, { name: 'Ines', role: 'Customs' }, { name: 'Ines' }, { name: 'Oda' }, { name: 'Bo' }, { name: 'Too many' }]);
        expect(model.parseCandidates(reply, { people: [person({ name: 'Mara' })] }).map((item) => item.name)).toEqual(['Ines', 'Oda', 'Bo']);
    });

    it('takes lines naming somebody who is Off out of notes about people', () => {
        const value = { people: [person({ name: 'Al', presence: 'off' }), person({ name: '\u7F8E\u54B2', presence: 'off' }), person({ name: 'Mara' })] };
        expect(model.withoutOffPeople(value, 'Mara also sails.\nAl: her brother.\n\u6628\u65E5\u7F8E\u54B2\u304C\u6765\u305F')).toBe('Mara also sails.');
    });
});

describe('cast and its lorebook entries', () => {
    it('saves a person with one entry in the story\'s own lorebook', async () => {
        const saved = await cast.savePerson({ name: 'Mara', role: 'Ferrywoman' });
        expect(entries()).toHaveLength(1);
        expect(entries()[0]).toMatchObject({ key: ['Mara'], comment: 'Mara', disable: false, agentBlacklisted: false, constant: false, sbstoryCast: saved.id });
        expect(state.meta.cast).toMatchObject({ version: 1, story: 'one', people: [{ name: 'Mara', loreUid: 0, presence: 'mentioned' }] });
        await cast.savePerson({ name: 'Old Mara', aliases: ['Mara'] }, { id: saved.id });
        expect(entries()).toHaveLength(1);
        expect(entries()[0].key).toEqual(['Old Mara', 'Mara']);
        expect(people()[0]).toMatchObject({ name: 'Old Mara', role: 'Ferrywoman' });
    });

    it('writes nothing for a nameless person or a cast past a limit', async () => {
        await expect(cast.savePerson({ name: ' ' })).rejects.toThrow('Give this person a name first.');
        await expect(cast.savePerson({ name: 'Mara', looks: 'x'.repeat(4097) })).rejects.toThrow('One of the fields is too long.');
        expect(state.saves).toEqual([]);
        expect(state.meta).toEqual({});
    });

    it('two quick presses save two people', async () => {
        await Promise.all([cast.savePerson({ name: 'Mara' }), cast.savePerson({ name: 'Ines' })]);
        expect(people().map((item) => item.name)).toEqual(['Mara', 'Ines']);
        expect(entries().map((entry) => entry.comment)).toEqual(['Mara', 'Ines']);
    });

    it('puts the entry back when the story could not be saved', async () => {
        const saved = await cast.savePerson({ name: 'Mara', role: 'Ferrywoman' });
        const before = structuredClone(state.books);
        state.failSave = true;
        await expect(cast.savePerson({ name: 'Mara', role: 'Smuggler' }, { id: saved.id })).rejects.toThrow('could not be saved');
        await expect(cast.savePerson({ name: 'Ines' })).rejects.toThrow('could not be saved');
        await expect(cast.setPresence(saved.id, 'off')).rejects.toThrow('could not be saved');
        await expect(cast.deletePerson(saved.id)).rejects.toThrow('could not be saved');
        expect(state.books).toEqual(before);
        expect(people()[0].role).toBe('Ferrywoman');
    });

    it('tries a lorebook that changed elsewhere once more, then says so', async () => {
        state.conflict = 1;
        await cast.savePerson({ name: 'Mara' });
        expect(entries()).toHaveLength(1);
        state.conflict = 2;
        await expect(cast.savePerson({ name: 'Ines' })).rejects.toThrow('This story\'s lorebook changed somewhere else. Try again.');
        expect(people()).toHaveLength(1);
    });

    it('switches a person Off, Always and back without losing words edited in the lorebook', async () => {
        const { id } = await cast.savePerson({ name: 'Mara' });
        state.books['Chat Book one'].entries[0].content = 'Edited by hand';
        await cast.setPresence(id, 'always');
        expect(entries()[0]).toMatchObject({ constant: true, disable: false, content: 'Edited by hand' });
        await cast.setPresence(id, 'off');
        expect(entries()[0]).toMatchObject({ disable: true, agentBlacklisted: true });
        await cast.setPresence(id, 'mentioned');
        expect(entries()[0]).toMatchObject({ constant: false, disable: false, agentBlacklisted: false });
    });

    it('never leaves a new person or one coming back switched on before the story is saved', async () => {
        await cast.savePerson({ name: 'Mara' });
        expect(state.saves.map(([, data]) => data.entries[0].disable)).toEqual([true, false]);
    });

    it('copies people from another story as new people with entries of their own', async () => {
        await cast.savePerson({ name: 'Kuro' });
        state.saves = [];
        const theirs = [
            { ...person({ name: 'Coco', aliases: ['the cook'], secret: 'Owes the harbour', privateNotes: PRIVATE, presence: 'always' }), loreUid: 7 },
            { ...person({ name: 'Fran', presence: 'off' }), loreUid: 8 },
        ];
        const before = structuredClone(theirs);
        await cast.addPeople(theirs);
        expect(theirs).toEqual(before);
        expect(people().map((item) => [item.name, item.loreUid, item.presence])).toEqual([['Kuro', 0, 'mentioned'], ['Coco', 1, 'always'], ['Fran', 2, 'off']]);
        const theirIds = theirs.map((item) => item.id);
        expect(people().some((item) => theirIds.includes(item.id))).toBe(false);
        expect(people()[1]).toMatchObject({ aliases: ['the cook'], secret: 'Owes the harbour', privateNotes: PRIVATE });
        expect(entries().map((entry) => entry.sbstoryCast)).toEqual(people().map((item) => item.id));
        expect(entries().slice(1)).toMatchObject([{ comment: 'Coco', constant: true, disable: false }, { comment: 'Fran', disable: true, agentBlacklisted: true }]);
        expect(JSON.stringify(state.books)).not.toContain(PRIVATE);
        expect(state.saves.map(([, data]) => [data.entries[1].disable, data.entries[2].disable])).toEqual([[true, true], [false, true]]);
    });

    it('copies nobody when one of the names or aliases is taken, or the cast would be past a limit', async () => {
        await cast.savePerson({ name: 'Kuro', aliases: ['Blackie'] });
        const before = structuredClone([state.books, state.meta]);
        await expect(cast.addPeople([person({ name: 'Coco' }), person({ name: 'blackie' })])).rejects.toThrow('blackie is already in the cast.');
        await expect(cast.addPeople(Array.from({ length: 60 }, (_, index) => person({ name: `P${index}` })))).rejects.toThrow('A story can hold 60 people.');
        const full = Object.fromEntries(model.MODEL_FIELDS.map((id) => [id, 'x'.repeat(4000)]));
        await expect(cast.addPeople(Array.from({ length: 20 }, (_, index) => person({ name: `P${index}`, ...full })))).rejects.toThrow('This story\'s cast is full.');
        await expect(cast.addPeople([])).rejects.toThrow('Pick someone to copy first.');
        expect([state.books, state.meta]).toEqual(before);
    });

    it('keeps copied people, switched off, when the connection drops after they were saved', async () => {
        await cast.savePerson({ name: 'Kuro' });
        let armed = true;
        cast.onCastChange(() => {
            if (armed) state.cutOff = true;
            armed = false;
        });
        await expect(cast.addPeople([person({ name: 'Coco' })])).rejects.toThrow('the connection dropped');
        expect(people().map((item) => item.name)).toEqual(['Kuro', 'Coco']);
        expect(entries()[1]).toMatchObject({ comment: 'Coco', disable: true, sbstoryCast: people()[1].id });
    });

    it('leaves no half copied people behind when any of the three saves fails', async () => {
        await cast.savePerson({ name: 'Kuro' });
        const before = structuredClone([state.books, state.meta]);
        const theirs = [person({ name: 'Coco' }), person({ name: 'Fran' })];
        state.conflict = 2;
        await expect(cast.addPeople(theirs)).rejects.toThrow('changed somewhere else');
        expect([state.books, state.meta]).toEqual(before);
        state.failSave = true;
        await expect(cast.addPeople(theirs)).rejects.toThrow('could not be saved');
        expect([state.books, state.meta]).toEqual(before);
        state.failSave = false;
        let armed = true;
        cast.onCastChange(() => {
            if (armed) state.conflict = 2;
            armed = false;
        });
        await expect(cast.addPeople(theirs)).rejects.toThrow('changed somewhere else');
        expect([state.books, state.meta]).toEqual(before);
        await cast.addPeople(theirs);
        expect(people().map((item) => item.name)).toEqual(['Kuro', 'Coco', 'Fran']);
    });

    it('deletes a person and their entry, and nothing else', async () => {
        const mara = await cast.savePerson({ name: 'Mara' });
        await cast.savePerson({ name: 'Ines' });
        await cast.deletePerson(mara.id);
        expect(entries().map((entry) => entry.comment)).toEqual(['Ines']);
        expect(people().map((item) => item.name)).toEqual(['Ines']);
    });

    it('turns a person Off with a notice when their entry was deleted by hand', async () => {
        const { id } = await cast.savePerson({ name: 'Mara' });
        state.books['Chat Book one'].entries = {};
        await cast.reconcileCast();
        expect(people()[0]).toMatchObject({ presence: 'off', loreUid: null });
        expect(notices).toEqual([['cast', 'The Codex entry for Mara is gone, so they\'re Off in the Cast now.']]);
        await cast.reconcileCast();
        expect(notices).toHaveLength(1);
        await cast.setPresence(id, 'mentioned');
        expect(entries()[0]).toMatchObject({ comment: 'Mara', disable: false });
    });

    it('keeps an Off person off when their entry is switched on by hand', async () => {
        const { id } = await cast.savePerson({ name: 'Mara' });
        await cast.setPresence(id, 'off');
        Object.assign(state.books['Chat Book one'].entries[0], { disable: false, agentBlacklisted: false });
        await cast.reconcileCast();
        expect(entries()[0]).toMatchObject({ disable: true, agentBlacklisted: true });
        expect(people()[0].presence).toBe('off');
        expect(notices[0][1]).toContain('Mara is Off in the Cast');
    });

    it('follows an entry switched off or made constant by hand', async () => {
        await cast.savePerson({ name: 'Mara' });
        await cast.savePerson({ name: 'Ines' });
        state.books['Chat Book one'].entries[0].disable = true;
        state.books['Chat Book one'].entries[1].constant = true;
        await cast.reconcileCast();
        expect(people().map((item) => item.presence)).toEqual(['off', 'always']);
        expect(entries()[0].agentBlacklisted).toBe(true);
    });

    it('changes nobody when the lorebook would not open', async () => {
        await cast.savePerson({ name: 'Mara' });
        const { books } = state;
        state.books = {};
        await cast.reconcileCast();
        expect(people()[0].presence).toBe('mentioned');
        state.books = books;
    });

    it('keeps the lorebook a duplicate was given, and makes no second one', async () => {
        const mara = await cast.savePerson({ name: 'Mara', role: 'Rows the ferry' });
        state.names.push('Chat Book two');
        state.books['Chat Book two'] = structuredClone(state.books['Chat Book one']);
        state.books['Chat Book two'].entries[7] = { uid: 7, comment: 'Harbour', key: ['harbour'], content: 'Wet.' };
        state.books['Chat Book two'].entries[8] = { uid: 8, comment: 'Quill', key: ['Quill'], content: 'Left behind.', [model.CAST_MARK]: 'p_gone' };
        const original = structuredClone(state.books['Chat Book one']);
        Object.assign(state.context, { chatId: 'two', chatMetadata: { world_info: 'Chat Book two' } });
        await cast.reconcileCast();
        expect(state.names).toEqual(['Chat Book one', 'Chat Book two']);
        expect(state.context.chatMetadata.world_info).toBe('Chat Book two');
        expect(state.meta.cast.story).toBe('two');
        expect(entries('Chat Book two').map((entry) => entry.comment)).toEqual(['Mara', 'Harbour']);
        await cast.setPresence(mara.id, 'off');
        expect(entries('Chat Book two')[0].disable).toBe(true);
        expect(state.books['Chat Book one']).toEqual(original);
        expect(notices).toEqual([]);
    });

    it('gives a duplicated story its own lorebook', async () => {
        const { id } = await cast.savePerson({ name: 'Mara', privateNotes: PRIVATE });
        state.books['Chat Book one'].entries[7] = { uid: 7, comment: 'Harbour', key: ['harbour'], content: 'Wet.' };
        const original = structuredClone(state.books['Chat Book one']);
        state.context = { ...state.context, chatId: 'two', chatMetadata: { ...state.context.chatMetadata } };
        await cast.setPresence(id, 'off');
        expect(state.context.chatMetadata.world_info).toBe('Chat Book two');
        expect(state.books['Chat Book one']).toEqual(original);
        expect(entries('Chat Book two').map((entry) => [entry.comment, entry.disable])).toEqual([['Mara', true], ['Harbour', undefined]]);
        expect(state.meta.cast).toMatchObject({ story: 'two', people: [{ presence: 'off', privateNotes: PRIVATE }] });
    });

    it('tells a renamed chat from a branch by whether the first one is still there', async () => {
        const { id } = await cast.savePerson({ name: 'Mara' });
        const fetched = jest.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, json: async () => state.chats }));
        try {
            state.context = { ...state.context, standaloneStory: undefined, chatId: 'renamed', getRequestHeaders: () => ({}) };
            state.chats = [{ file_name: 'renamed.jsonl' }];
            await cast.reconcileCast();
            expect(state.meta.cast.story).toBe('renamed');
            expect(state.names).toEqual(['Chat Book one']);
            state.chats = [{ file_name: 'renamed.jsonl' }, { file_name: 'branch.jsonl' }];
            state.context = { ...state.context, chatId: 'branch', chatMetadata: { ...state.context.chatMetadata } };
            await cast.setPresence(id, 'off');
            expect(state.names).toEqual(['Chat Book one', 'Chat Book branch']);
            expect(entries()[0].disable).toBe(false);
        } finally {
            fetched.mockRestore();
        }
    });

    it('takes over an entry moved to the cast', async () => {
        state.books['Chat Book one'] = { entries: { 3: { uid: 3, comment: 'Mara', key: ['Mara', 'Old Mara', '/mar.*/i'], content: 'Rows the ferry.', order: 40, agentBlacklisted: true } } };
        state.names.push('Chat Book one');
        state.context.chatMetadata.world_info = 'Chat Book one';
        const values = model.personFromEntry(state.books['Chat Book one'].entries[3]);
        expect(values).toMatchObject({ name: 'Mara', aliases: ['Old Mara'], role: 'Rows the ferry.', source: 'codex' });
        const saved = await cast.savePerson(values, { adoptUid: 3 });
        expect(entries()).toHaveLength(1);
        expect(entries()[0]).toMatchObject({ uid: 3, order: 40, sbstoryCast: saved.id, disable: false, agentBlacklisted: true });
        expect(model.personFromEntry({ comment: 'Long', content: 'x'.repeat(4097) })).toBeNull();
    });
});
