import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const EXT = '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
const model = await import(EXT + 'ideas-model.js');
const server = await import('../src/story-studio/idea-limits.js');
const { newPerson } = await import(EXT + 'cast-model.js');

const state = {};
const context = {
    chatId: 'ideas-story', characterId: 0, characters: [{ name: 'Mira', avatar: 'mira.png' }], currentUserHandle: 'writer',
    chat: [], getRequestHeaders: () => ({}), substituteParams: (text) => text,
};

jest.unstable_mockModule('../public/scripts/world-info.js', () => ({
    world_names: [], loadWorldInfo: async () => null, saveWorldInfo: async () => true, createWorldInfoEntry: () => null, createNewWorldInfo: async () => true,
}));
jest.unstable_mockModule(EXT + 'notices.js', () => ({ showNotice: jest.fn(), clearNotice: jest.fn() }));
jest.unstable_mockModule(EXT + 'studio.js', () => ({ closePane: jest.fn() }));
jest.unstable_mockModule(EXT + 'manuscript.js', () => ({ renderAll: jest.fn() }));
jest.unstable_mockModule(EXT + 'ui.js', () => ({
    getDirectionText: () => state.direction,
    setDirectionText: (text) => {
        state.direction = text;
        return true;
    },
}));
jest.unstable_mockModule(EXT + 'api.js', () => ({
    ctx: () => context,
    toast: jest.fn(),
    getSettings: () => ({}),
    getStudioMeta: (key) => state.meta[key],
    setStudioMeta: async () => true,
    getStoryMeta: () => state.story,
    updateStoryMeta: async (patch) => {
        Object.assign(state.story, patch);
        state.metaSaves.push(patch);
        return true;
    },
    getStoryRules: () => state.rules,
    setStoryRules: async (text) => {
        state.rules = text;
        return true;
    },
    getCardConfig: () => null,
    getRoleBinding: () => null,
    currentCharacter: () => null,
    roleRoute: () => null,
    isBlankStory: () => state.blank,
    isEnabled: () => true,
    isBusy: () => false,
    hasChat: () => true,
    lastIndex: () => context.chat.length - 1,
    messageAt: (index) => context.chat[index],
    chatKey: () => 'ideas-story',
    addRequestPreparer: () => () => {},
    onPassageUnlocked: () => () => {},
    onStudioRequest: () => () => {},
    runRoleRequest: async (role, request) => {
        state.requests.push({ role, ...request });
        return state.reply;
    },
}));

const store = await import(EXT + 'ideas.js');
const help = await import(EXT + 'ideas-help.js');
const use = await import(EXT + 'ideas-use.js');

const empty = () => ({ version: 1, items: [] });
const make = (values) => model.newIdea(values);
const withIdeas = (...values) => model.addIdeas(empty(), values.map(make));
const titles = (list) => list.map((idea) => idea.title);

/** A server that keeps one story's ideas and refuses a save from an older copy, as the real one does. */
const remote = {
    ideas: empty(), revision: 1, saves: 0, fail: 0,
    state() {
        return {
            version: 1, chatId: context.chatId, updatedAt: 1, archive: [], librarian: {}, characterChats: { version: 1, activeId: null, threads: [] }, ideas: structuredClone(this.ideas),
            revisions: { archive: 'a', librarian: 'l', characterChats: 'c', ideas: `r${this.revision}` },
        };
    },
    /** Another device's save. */
    put(ideas) {
        this.ideas = ideas;
        this.revision++;
    },
};
globalThis.fetch = jest.fn(async (url, { body }) => {
    const answer = (status, data) => ({ ok: status === 200, status, json: async () => data });
    if (url.endsWith('/save')) {
        if (remote.fail) return answer(remote.fail, {});
        const { patch, expectedRevisions } = JSON.parse(body);
        if (expectedRevisions.ideas !== `r${remote.revision}`) return answer(409, {});
        expect(Object.keys(patch)).toEqual(['ideas']);
        remote.saves++;
        remote.put(patch.ideas);
    }
    return answer(200, { ok: true, state: remote.state() });
});

beforeEach(async () => {
    Object.assign(state, { meta: {}, story: { outline: [], beats: [], paper: null }, metaSaves: [], rules: '', direction: '', blank: false, reply: '', requests: [] });
    context.chat = [{ mes: 'PROSE_SENTINEL the ferry left without her.', is_user: false }];
    Object.assign(remote, { ideas: empty(), saves: 0, fail: 0 });
    remote.revision++;
    globalThis.window = { matchMedia: () => ({ matches: false }) };
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await store.reloadIdeas();
});

describe('what an idea is', () => {
    it('holds the same limits as the server, and the same rule for each', () => {
        expect(model.IDEA_LIMITS).toEqual(server.IDEA_LIMITS);
        const cases = [
            [{ title: 'x'.repeat(256), text: 'y'.repeat(8192) }, true],
            [{ title: '\u732b'.repeat(86) }, false],
            [{ title: 'long', text: '\u732b'.repeat(2731) }, false],
        ];
        for (const [values, fits] of cases) {
            const ideas = withIdeas(values);
            expect(model.ideasProblem(ideas) === '').toBe(fits);
            const check = expect(() => server.assertIdeasFit(ideas));
            if (fits) check.not.toThrow();
            else check.toThrow(model.ideasProblem(ideas));
        }
    });

    it('keeps text whole when it is too long, and says ideas are full past either budget', () => {
        const long = 'y'.repeat(9000);
        expect(make({ text: long }).text).toBe(long);
        const many = { version: 1, items: Array.from({ length: 301 }, () => make({ title: 'one more' })) };
        expect(model.ideasProblem(many)).toBe(model.IDEAS_FULL);
        const heavy = { version: 1, items: Array.from({ length: 70 }, () => make({ text: 'y'.repeat(8000) })) };
        expect(model.ideasProblem(heavy)).toBe(model.IDEAS_FULL);
        expect(() => server.assertIdeasFit(heavy)).toThrow(model.IDEAS_FULL);
    });

    it('stops a full box at its byte limit without cutting a letter, taking off what was just typed', () => {
        expect(model.limitText(10, 'abc')).toEqual({ value: 'abc', caret: 3, full: false });
        expect(model.limitText(7, '\u732b\u732b\u732b')).toEqual({ value: '\u732b\u732b', caret: 2, full: true });
        expect(model.limitText(6, 'abXYcdef', 4)).toEqual({ value: 'abcdef', caret: 2, full: true });
    });

    it('lists pinned ideas first, and moves one past the neighbour it is drawn beside', () => {
        let ideas = withIdeas({ title: 'one' }, { title: 'gone', status: 'discarded' }, { title: 'two' }, { title: 'three', pinned: true });
        const id = (title) => ideas.items.find((idea) => idea.title === title).id;
        expect(titles(model.listIdeas(ideas, 'open'))).toEqual(['three', 'one', 'two']);
        ideas = model.moveIdea(ideas, id('two'), -1);
        expect(titles(model.listIdeas(ideas, 'open'))).toEqual(['three', 'two', 'one']);
        expect(model.moveIdea(ideas, id('two'), -1)).toBe(ideas);
        expect(titles(model.listIdeas(ideas, 'discarded'))).toEqual(['gone']);
    });

    it('puts a fuller version under the idea it came from, and on its own when that idea is in another list', () => {
        let ideas = withIdeas({ title: 'seed' });
        const seed = ideas.items[0];
        ideas = model.addIdeas(ideas, [make({ kind: 'development', title: 'fuller', parentId: seed.id })]);
        expect(model.nestIdeas(model.listIdeas(ideas, 'open')).map(({ idea, children }) => [idea.title, titles(children)])).toEqual([['seed', ['fuller']]]);
        ideas = model.updateIdea(ideas, seed.id, { status: 'discarded' });
        expect(model.nestIdeas(model.listIdeas(ideas, 'open')).map(({ idea }) => idea.title)).toEqual(['fuller']);
        ideas = model.deleteIdea(ideas, seed.id);
        expect(ideas.items).toEqual([expect.objectContaining({ title: 'fuller', parentId: null })]);
    });

    it('deletes for good only from Discarded', () => {
        const ideas = withIdeas({ title: 'keep', status: 'chosen' }, { title: 'open' });
        for (const { id } of ideas.items) expect(model.deleteIdea(ideas, id)).toBe(ideas);
    });

    it('spots a suggestion like a discarded one, in scripts with and without spaces', () => {
        const ideas = withIdeas({ title: 'The ferry sinks at dawn', status: 'discarded' }, { title: '\u6e21\u3057\u8239\u304c\u591c\u660e\u3051\u306b\u6c88\u3080', status: 'discarded' }, { title: 'Mara leaves town', status: 'open' });
        expect(model.likeDiscarded(ideas, { title: 'Ferry sinks at dawn' })).toBe(true);
        expect(model.likeDiscarded(ideas, { title: '\u6e21\u3057\u8239\u306f\u591c\u660e\u3051\u306b\u6c88\u3080' })).toBe(true);
        expect(model.likeDiscarded(ideas, { title: 'Mara leaves town' })).toBe(false);
        expect(model.likeDiscarded(ideas, { title: 'A letter arrives at dawn' })).toBe(false);
    });

    it('names a what-if once, however it was typed, and leaves blank answers out', () => {
        expect(model.whatIfTitle('What if the ferry never came back?')).toBe('What if the ferry never came back?');
        expect(model.whatIfTitle('the ferry never came back')).toBe('What if the ferry never came back');
        expect(model.answersText([{ question: 'Who?' }, { question: 'Why?' }], ['', ' For love. '])).toBe('Why?\nFor love.');
    });
});

describe('saving ideas', () => {
    const add = (title, options) => store.changeIdeas((ideas) => model.addIdeas(ideas, [make({ title })]), options);

    it('saves changes made together one after the other', async () => {
        await Promise.all([add('one'), add('two'), add('three')]);
        expect(titles(remote.ideas.items)).toEqual(['three', 'two', 'one']);
        expect(remote.saves).toBe(3);
        expect(store.readIdeas()).toEqual(remote.ideas);
    });

    it('never overwrites another device: it says so, stays stopped, and carries on after a reload', async () => {
        await add('mine');
        remote.put(model.addIdeas(remote.ideas, [make({ title: 'from the phone' })]));
        await expect(add('late')).rejects.toThrow(store.IDEAS_CONFLICT);
        await expect(add('later')).rejects.toThrow(store.IDEAS_CONFLICT);
        expect(store.ideasConflicted()).toBe(true);
        expect(titles(remote.ideas.items)).toEqual(['from the phone', 'mine']);
        await store.reloadIdeas();
        await add('after');
        expect(titles(remote.ideas.items)).toEqual(['after', 'from the phone', 'mine']);
    });

    it('puts what a model just sent on top of the newer copy instead of losing either', async () => {
        await add('mine');
        remote.put(model.addIdeas(remote.ideas, [make({ title: 'from the phone' })]));
        await add('suggested', { rebase: true });
        expect(titles(remote.ideas.items)).toEqual(['suggested', 'from the phone', 'mine']);
        expect(store.ideasConflicted()).toBe(false);
    });

    it('refuses a save over the limit before sending it, and keeps the saved ideas', async () => {
        await add('mine');
        const before = structuredClone(remote.ideas);
        await expect(store.changeIdeas((ideas) => model.addIdeas(ideas, Array.from({ length: 300 }, () => make({ title: 'x' }))))).rejects.toThrow(model.IDEAS_FULL);
        expect(remote.ideas).toEqual(before);
        expect(remote.saves).toBe(1);
        expect(store.readIdeas()).toEqual(before);
    });

    it('starts again from the saved copy after a save that failed', async () => {
        await add('mine');
        remote.fail = 500;
        await expect(add('lost')).rejects.toThrow('That wasn\'t saved. Check your connection and try again.');
        remote.fail = 413;
        await expect(add('big')).rejects.toThrow(model.IDEAS_FULL);
        remote.fail = 0;
        await add('next');
        expect(titles(remote.ideas.items)).toEqual(['next', 'mine']);
    });
});

describe('what a request holds', () => {
    const lists = () => withIdeas(
        { title: 'CHOSEN_TITLE', text: 'CHOSEN_TEXT', status: 'chosen' },
        { title: 'OPEN_TITLE', text: 'OPEN_TEXT' },
        { title: 'DISCARDED_TITLE', text: 'DISCARDED_TEXT', status: 'discarded' },
    );
    const partIds = (request) => request.parts.map(({ id }) => id);
    const whole = (request) => `${request.systemPrompt}\n${request.prompt}`;

    beforeEach(() => {
        state.story.outline = [{ id: 'c1', kind: 'chapter', title: 'OUTLINE_SENTINEL', anchor: 0 }];
        state.meta.cast = { version: 1, people: [
            newPerson({ name: 'Mara', role: 'the ferrywoman', privateNotes: 'PRIVATE_SENTINEL' }),
            newPerson({ name: 'OFF_SENTINEL', role: 'cut', presence: 'off' }),
        ] };
    });

    it.each(['questions', 'alternatives', 'whatif', 'develop'])('sends chosen ideas only by default: %s', (action) => {
        const ideas = lists();
        const request = help.describeIdeasRequest(action, { ideas, idea: ideas.items[2], premise: 'What if PREMISE_SENTINEL' });
        for (const text of ['PROSE_SENTINEL', 'OUTLINE_SENTINEL', 'Mara', 'CHOSEN_TITLE', 'CHOSEN_TEXT']) expect(request.prompt).toContain(text);
        for (const text of ['OPEN_T', 'PRIVATE_SENTINEL', 'OFF_SENTINEL']) expect(whole(request)).not.toContain(text);
        expect(request.prompt.includes('DISCARDED_TEXT')).toBe(action === 'develop');
        expect(request.prompt.includes('PREMISE_SENTINEL')).toBe(action === 'whatif');
        expect(request.prompt).not.toMatch(/\{\{/u);
        const own = { develop: ['idea'], whatif: ['premise'] }[action] ?? [];
        expect(partIds(request)).toEqual([...own, 'story', 'outline', 'cast', 'chosen']);
        expect(request.parts.find(({ id }) => id === 'cast').count).toBe(1);
    });

    it('sends discarded titles, or open titles and text, only in the request that asks', () => {
        const ideas = lists();
        const discarded = help.describeIdeasRequest('alternatives', { ideas, includeDiscarded: true });
        expect(discarded.prompt).toContain('DISCARDED_TITLE');
        expect(discarded.prompt).not.toMatch(/DISCARDED_TEXT|OPEN_T/u);
        expect(partIds(discarded)).toContain('discarded');
        const open = help.describeIdeasRequest('alternatives', { ideas, includeOpen: true });
        expect(open.prompt).toMatch(/OPEN_TITLE[\s\S]*OPEN_TEXT/u);
        expect(open.prompt).not.toContain('DISCARDED_T');
        expect(whole(help.describeIdeasRequest('alternatives', { ideas }))).not.toMatch(/DISCARDED_T|OPEN_T/u);
    });

    it('sends only the first line of a discarded note that has no title', () => {
        const ideas = withIdeas({ text: '\n  FIRST_LINE \nREST_OF_NOTE', status: 'discarded' });
        const request = help.describeIdeasRequest('alternatives', { ideas, includeDiscarded: true });
        expect(request.prompt).toContain('- FIRST_LINE\n');
        expect(request.prompt).not.toContain('REST_OF_NOTE');
    });

    it('asks about a foundation without any prose, written or not', () => {
        const ideas = withIdeas(
            { topic: 'goals', title: 'MY_NOTE' },
            { topic: 'goals', title: 'UNPICKED_SUGGESTION', source: 'model' },
            { topic: 'genre', title: 'SETTLED_GENRE', status: 'chosen' },
            { topic: 'arcs', title: 'OPEN_ARC' },
            { title: 'LOOSE_CHOSEN', status: 'chosen' },
        );
        const written = help.describeIdeasRequest('foundation-questions', { ideas, topic: 'goals' });
        expect(written.prompt).toMatch(/Goals[\s\S]*MY_NOTE/u);
        expect(written.prompt).toContain('SETTLED_GENRE');
        expect(whole(written)).not.toMatch(/PROSE_SENTINEL|OUTLINE_SENTINEL|UNPICKED_SUGGESTION|OPEN_ARC|LOOSE_CHOSEN|PRIVATE_SENTINEL|OFF_SENTINEL|not? .*story is written/iu);
        expect(partIds(written)).toEqual(['topic', 'notes', 'cast', 'chosen']);
        for (const action of ['foundation-questions', 'foundation-options']) {
            expect(help.describeIdeasRequest(action, { ideas, topic: 'goals', includeOpen: true, includeDiscarded: true }).prompt).not.toMatch(/\{\{/u);
        }

        context.chat = [];
        state.story.outline = [];
        state.meta = {};
        const blank = help.describeIdeasRequest('foundation-options', { ideas: empty(), topic: 'premise' });
        expect(blank.prompt).toContain('None of the story is written yet.');
        expect(partIds(blank)).toEqual(['topic']);
    });

    it('calls the model with the described request, word for word', async () => {
        state.reply = '```json\n[{"title":"She rows back","text":"Mara turns round."},{"title":"She rows back"},"She waits.",{"title":""}]\n```';
        const request = help.describeIdeasRequest('alternatives', { ideas: lists() });
        expect(await help.askForIdeas('alternatives', request)).toEqual([{ title: 'She rows back', text: 'Mara turns round.' }, { title: '', text: 'She waits.' }]);
        expect(state.requests).toEqual([expect.objectContaining({ role: 'prewriter', kind: 'prewriter', systemPrompt: request.systemPrompt, prompt: request.prompt })]);
    });

    it('makes nothing up when the reply can\'t be read', async () => {
        state.reply = 'Sorry, I can\'t.';
        for (const action of ['questions', 'alternatives']) {
            await expect(help.askForIdeas(action, help.describeIdeasRequest(action, { ideas: empty() }))).rejects.toThrow('The model sent back nothing that fits here. Try again.');
        }
    });
});

describe('putting an idea to work', () => {
    const saved = async (values) => {
        await store.changeIdeas((ideas) => model.addIdeas(ideas, [make(values)]));
        return store.readIdeas().items[0];
    };
    const uses = () => store.readIdeas().items[0].usedAs.map(({ way }) => way);

    it('makes one pending beat at the end of the story and notes it', async () => {
        const idea = await saved({ title: 'The ferry sinks', text: 'At dawn.' });
        expect(await use.useIdea(idea, 'beat')).toBe('It\'s a beat now. The next Continue follows it.');
        expect(state.story.beats).toEqual([expect.objectContaining({ text: expect.stringContaining('The ferry sinks'), anchor: 0, status: 'pending' })]);
        expect(state.story.outline).toEqual([]);
        expect([state.rules, state.direction]).toEqual(['', '']);
        expect(uses()).toEqual(['beat']);
    });

    it('fills the Direction box only, below anything already typed', async () => {
        const idea = await saved({ title: 'The ferry sinks' });
        state.direction = 'Keep it short.';
        await use.useIdea(idea, 'direction');
        expect(state.direction).toBe('Keep it short.\nThe ferry sinks');
        expect(state.metaSaves).toEqual([]);
        expect(state.rules).toBe('');
        expect(uses()).toEqual(['direction']);
    });

    it('adds exactly the text that was shown to this story\'s rules', async () => {
        const idea = await saved({ title: 'No magic', text: 'Every trick has a cause.' });
        state.rules = 'Past tense.';
        await use.useIdea(idea, 'rules');
        expect(state.rules).toBe(`Past tense.\n\n${use.ruleText(idea)}`);
        expect(use.ruleText(idea)).toBe('No magic\nEvery trick has a cause.');
        expect(state.metaSaves).toEqual([]);
    });

    it('adds a chapter or scene heading with the title', async () => {
        const idea = await saved({ title: 'The crossing', text: 'A long night.' });
        await use.useIdea(idea, 'chapter');
        await use.useIdea(idea, 'scene');
        expect(state.story.outline).toEqual([
            expect.objectContaining({ kind: 'chapter', title: 'The crossing', anchor: 0 }),
            expect.objectContaining({ kind: 'scene', title: 'The crossing', anchor: 0 }),
        ]);
        expect(state.story.beats).toEqual([]);
        expect(uses()).toEqual(['chapter', 'scene']);
    });

    it('says why a way is off in a story with no passages or no character', async () => {
        const idea = await saved({ title: 'First light' });
        context.chat = [];
        state.blank = true;
        await store.reloadIdeas();
        const blocked = Object.fromEntries(use.waysToUse(idea).map((way) => [way.id, Boolean(way.blocked)]));
        expect(blocked).toEqual({ chapter: true, scene: true, beat: true, direction: false, rules: false, workshop: true });
        await expect(use.useIdea(idea, 'beat')).rejects.toThrow('Write a first passage');
        expect(state.metaSaves).toEqual([]);
    });

    it('hands the Workshop the idea and nothing else', async () => {
        const idea = await saved({ title: 'The crossing', text: 'A long night.' });
        const sent = [];
        await use.useIdea(idea, 'workshop', { sendIdeaToWorkshop: async (text) => sent.push(text) });
        expect(sent).toEqual(['The crossing\nA long night.']);
        await expect(use.useIdea(idea, 'workshop', { sendIdeaToWorkshop: async () => { throw new Error('Busy.'); } })).rejects.toThrow('Busy.');
        expect(uses()).toEqual(['workshop']);
    });

    it('keeps a direction card as an open idea, and marks one like a discarded idea', async () => {
        await saved({ title: 'The ferry sinks at dawn', status: 'discarded' });
        await use.keepIdea({ title: 'Ferry sinks at dawn', text: 'Again.' });
        expect(store.readIdeas().items[0]).toMatchObject({ status: 'open', source: 'model', anchor: 0, likeDiscarded: true });
    });

    it('gives the Story Wizard chosen foundations only', () => {
        expect(use.wizardAnswers(withIdeas({ topic: 'premise', title: 'open one' }))).toBeNull();
        expect(use.wizardAnswers(withIdeas(
            { topic: 'conflict', title: 'The river', status: 'chosen' },
            { topic: 'premise', title: 'A ferrywoman', status: 'chosen' },
            { topic: 'endings', title: 'She stays', status: 'chosen' },
            { title: 'no topic', status: 'chosen' },
        ))).toEqual({ premise: 'A ferrywoman\n\nThe river', outline: 'She stays' });
    });
});
