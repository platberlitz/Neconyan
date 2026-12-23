/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const ICA = '../public/scripts/extensions/in-chat-agents';
const AUTO_NAME = 'Mira - 2026-12-01@10h20m30s400ms';
const hash = text => [...text].reduce((total, letter) => (total * 31 + letter.charCodeAt(0)) | 0, 7);
const originalFetch = globalThis.fetch;
let app;

async function load({ settings = {}, context = {}, characters = [{ avatar: 'mira.png' }], groups = [], chats = [] } = {}) {
    jest.resetModules();
    const listeners = {};
    const agents = [{ id: 'plot', sourceTemplateId: 'tpl-plot-compass-companion', settings }];
    app = {
        agents,
        context: { avatar: 'mira.png', groupId: '', chatId: 'one', chatMetadata: {}, ...context },
        failSaves: 0,
        emit: (name, ...args) => Promise.all((listeners[name] ?? []).map(listener => listener(...args))),
    };
    const types = { CHAT_RENAMED: 'chat_renamed', CHARACTER_RENAMED: 'character_renamed', CHAT_COPIED: 'chat_copied', CHAT_CHANGED: 'chat_id_changed',
        CHAT_DELETED: 'chat_deleted', GROUP_CHAT_DELETED: 'group_chat_deleted', CHARACTER_DELETED: 'characterDeleted' };
    app.types = types;
    jest.unstable_mockModule('../public/script.js', () => ({ characters, getRequestHeaders: () => ({}) }));
    jest.unstable_mockModule('../public/scripts/events.js', () => ({ event_types: types, eventSource: { on: (name, listener) => (listeners[name] ??= []).push(listener) } }));
    jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ getContext: () => ({ ...app.context, chatMetadata: app.context.chatMetadata }) }));
    jest.unstable_mockModule('../public/scripts/group-chats.js', () => ({ groups }));
    jest.unstable_mockModule('../public/scripts/macro-primitives.js', () => ({ getStringHash: hash }));
    jest.unstable_mockModule(`${ICA}/agent-store.js`, () => ({
        areAgentsLoaded: () => true,
        getAgents: () => agents,
        saveAgent: async (id, { update }) => {
            if (app.failSaves-- > 0) throw new Error('offline');
            const next = update(structuredClone(agents[0]));
            if (next) agents[0] = next;
        },
    }));
    jest.unstable_mockModule(`${ICA}/companion/plot-compass-context.js`, () => ({
        getPlotCompassIdentity: () => ({ avatar: app.context.avatar, groupId: app.context.groupId, chatId: app.context.chatId }),
    }));
    globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => chats.map(name => ({ file_name: `${name}.jsonl` })) }));
    const tracking = await import(`${ICA}/companion/plot-compass-tracking.js`);
    const shared = await import(`${ICA}/companion/companion-shared.js`);
    const drafts = await import(`${ICA}/companion/plot-compass-drafts.js`);
    const stamps = await import(`${ICA}/companion/plot-compass-stamp.js`);
    app.draw = (identity, scope = 'chat') => {
        const near = {
            '.ica--plot-objective-composer': { classList: { contains: name => name === 'ica--tpanel-plot-objective' } },
            '[data-agent-id]': { dataset: { agentId: 'plot' } },
            '[data-plot-identity]': { dataset: { plotIdentity: stamps.stampPlotCompassIdentity(identity) } },
        };
        const control = { dataset: { role: 'plot-compass-objective', plotScope: scope, plotSavedValue: '' }, value: '',
            closest: selector => near[selector] ?? null, matches: () => true, querySelectorAll: () => [] };
        drafts.restorePlotCompassDrafts([control]);
        return control;
    };
    app.type = (identity, value, scope) => {
        const control = app.draw(identity, scope);
        control.value = value;
        drafts.rememberPlotCompassDraft(control);
    };
    app.refresh = jest.fn();
    tracking.trackPlotCompassScopes(app.refresh);
    app.settle = tracking.settlePlotCompassScopes;
    app.prompt = identity => shared.getPlotCompassPrompt(agents[0].settings, { ...app.context, ...identity }, text => text);
    app.shared = shared;
}

const key = (...parts) => JSON.stringify(parts);
beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { globalThis.fetch = originalFetch; jest.restoreAllMocks(); });

describe('Plot Compass objectives follow their owner', () => {
    const card = key('character', 'mira.png');
    const chat = key('character', 'mira.png', 'one');

    test('a named or renamed chat keeps its objective, switch, goals and tropes', async () => {
        await load({ settings: {
            plotCompassObjectives: { [chat]: 'Reach the coast' }, plotCompassObjectiveEnabled: { [chat]: true },
            plotCompassGoals: { [chat]: { shortTerm: 'Find a boat' } }, tropeGuardScopedTropes: { [chat]: 'amnesia' },
        } });
        app.context.chatId = 'The coast';
        await app.emit(app.types.CHAT_RENAMED, { avatarId: 'mira.png', groupId: null, oldFileName: 'one.jsonl', newFileName: 'The coast.jsonl' });
        expect(app.prompt()).toContain('Reach the coast');
        expect(app.prompt()).toContain('Find a boat');
        expect(app.agents[0].settings.tropeGuardScopedTropes).toEqual({ [key('character', 'mira.png', 'The coast')]: 'amnesia' });
        expect(app.prompt({ chatId: 'one' })).not.toContain('Reach the coast');
        expect(app.refresh).toHaveBeenCalled();
    });

    test('a renamed group chat keeps its objective', async () => {
        await load({ settings: { plotCompassObjectives: { [key('group', 'g1', 'one')]: 'Hold the line' } }, context: { avatar: '', groupId: 'g1', chatId: 'two' } });
        await app.emit(app.types.CHAT_RENAMED, { avatarId: null, groupId: 'g1', oldFileName: 'one.jsonl', newFileName: 'two.jsonl' });
        expect(app.prompt()).toContain('Hold the line');
    });

    test('a renamed card keeps its card and chat objectives', async () => {
        await load({ settings: { plotCompassObjectives: { [card]: 'Card plan', [chat]: 'Chat plan', [key('character', 'other.png')]: 'Other plan' } } });
        await app.emit(app.types.CHARACTER_RENAMED, 'mira.png', 'mira2.png');
        expect(app.prompt({ avatar: 'mira2.png' })).toMatch(/Card plan[\s\S]*Chat plan/);
        expect(app.prompt({ avatar: 'other.png' })).toContain('Other plan');
        expect(app.prompt({ avatar: 'other.png' })).not.toContain('Card plan');
    });

    test('a branch starts with a copy, then each chat goes its own way', async () => {
        await load({ settings: { plotCompassObjectives: { [chat]: 'Parent plan' } } });
        await app.emit(app.types.CHAT_COPIED, { from: { avatar: 'mira.png', chatId: 'one' }, to: { avatar: 'mira.png', chatId: 'Branch #1' } });
        expect(app.prompt()).toContain('Parent plan');
        expect(app.prompt({ chatId: 'Branch #1' })).toContain('Parent plan');
    });

    test('a rename whose save fails is followed the next time a chat opens', async () => {
        await load({ settings: { plotCompassObjectives: { [chat]: 'Reach the coast' } } });
        app.failSaves = 1;
        app.context.chatId = 'two';
        await app.emit(app.types.CHAT_RENAMED, { avatarId: 'mira.png', oldFileName: 'one.jsonl', newFileName: 'two.jsonl' });
        expect(app.prompt()).not.toContain('Reach the coast');
        await app.emit(app.types.CHAT_CHANGED, 'two');
        await app.settle();
        expect(app.prompt()).toContain('Reach the coast');
    });
});

describe('Recovering objectives left behind by earlier renames', () => {
    const lost = key('character', 'mira.png', AUTO_NAME);
    const renamed = { chatId: 'The coast', chatMetadata: { chat_id_hash: hash(AUTO_NAME) } };

    test('finds a chat objective by the original name recorded in the chat', async () => {
        await load({ settings: { plotCompassObjectives: { [lost]: 'Reach the coast' } }, context: renamed, chats: ['The coast'] });
        await app.settle();
        expect(app.prompt()).toContain('Reach the coast');
    });

    test.each([
        ['the original chat still exists', { chats: ['The coast', AUTO_NAME] }],
        ['the chat is a branch', { chats: ['The coast'], context: { ...renamed, chatMetadata: { ...renamed.chatMetadata, main_chat: AUTO_NAME } } }],
        ['the objective belongs to another card', { chats: ['The coast'], owner: 'other.png' }],
        ['this chat already has its own, even cleared', { chats: ['The coast'], enabled: { [key('character', 'mira.png', 'The coast')]: true } }],
    ])('leaves it alone when %s', async (_, { chats, context = renamed, owner = 'mira.png', enabled = {} }) => {
        const source = key('character', owner, AUTO_NAME);
        await load({ settings: { plotCompassObjectives: { [source]: 'Reach the coast' }, plotCompassObjectiveEnabled: enabled }, context, chats, characters: [{ avatar: 'mira.png' }, { avatar: 'other.png' }] });
        await app.settle();
        expect(app.prompt()).not.toContain('Reach the coast');
        expect(app.agents[0].settings.plotCompassObjectives[source]).toBe('Reach the coast');
    });

    test('finds a renamed card by a chat that kept its unique name, and never guesses between two', async () => {
        const settings = names => ({ plotCompassObjectives: Object.fromEntries(names.flatMap(name => [[key('character', name), `${name} plan`], [key('character', name, AUTO_NAME), 'Chat plan']])) });
        await load({ settings: settings(['before.png']), context: { chatId: AUTO_NAME } });
        await app.settle();
        expect(app.prompt()).toMatch(/before\.png plan[\s\S]*Chat plan/);
        await load({ settings: settings(['a.png', 'b.png']), context: { chatId: AUTO_NAME } });
        await app.settle();
        expect(app.prompt()).not.toContain('plan');
        expect(Object.keys(app.agents[0].settings.plotCompassObjectives)).toHaveLength(4);
    });
});

describe('Unsaved text follows its owner', () => {
    const mira = { avatar: 'mira.png', chatId: 'one' };

    test('a chat renamed with nothing saved is redrawn once the rename is known', async () => {
        await load();
        app.type(mira, 'A draft');
        const renamed = { ...mira, chatId: 'The coast' };
        app.context.chatId = 'The coast';
        // The rename reloads the chat first, so the field is drawn empty under the new name.
        expect(app.draw(renamed).value).toBe('');
        let shown = '';
        app.refresh.mockImplementation(() => { shown = app.draw(renamed).value; });
        await app.emit(app.types.CHAT_RENAMED, { avatarId: 'mira.png', oldFileName: 'one.jsonl', newFileName: 'The coast.jsonl' });
        expect(shown).toBe('A draft');
    });

    test('a deleted chat takes only its own text with it', async () => {
        await load();
        app.type(mira, 'Mira draft');
        app.type({ avatar: 'other.png', chatId: 'one' }, 'Other draft');
        app.type(mira, 'Card draft', 'character');
        await app.emit(app.types.CHAT_DELETED, 'one', 'mira.png');
        expect(app.draw(mira).value).toBe('');
        expect(app.draw({ avatar: 'other.png', chatId: 'one' }).value).toBe('Other draft');
        expect(app.draw(mira, 'character').value).toBe('Card draft');
    });

    test('a deleted card or group chat does not hand its text to a new one of the same name', async () => {
        await load();
        const group = { groupId: 'g1', chatId: 'two' };
        app.type(mira, 'Card draft', 'character');
        app.type(group, 'Group chat draft');
        app.type(mira, 'Global draft', 'global');
        await app.emit(app.types.CHARACTER_DELETED, { id: 0, character: { avatar: 'mira.png' } });
        await app.emit(app.types.GROUP_CHAT_DELETED, 'two');
        expect(app.draw(mira, 'character').value).toBe('');
        expect(app.draw(group).value).toBe('');
        expect(app.draw(mira, 'global').value).toBe('Global draft');
    });
});
