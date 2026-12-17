/* eslint-disable playwright/no-standalone-expect, playwright/no-duplicate-hooks */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ getContext: () => null }));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({ isPathfinderSubmoduleEnabled: () => true }));
await jest.unstable_mockModule('../public/scripts/util/AccountStorage.js', () => ({ accountStorage: { getItem: () => null, setItem: jest.fn() } }));
await jest.unstable_mockModule('../public/scripts/world-info.js', () => ({
    createWorldInfoEntry: jest.fn(), syncWIOriginalDataEntry: jest.fn(), deleteWIOriginalDataValue: jest.fn(), reloadEditor: jest.fn(),
}));
const parser = { commands: {}, addCommandObject(command) { this.commands[command.name] = command; } };
await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommand.js', () => ({ SlashCommand: { fromProps: props => props } }));
await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandArgument.js', () => ({
    ARGUMENT_TYPE: { STRING: 'string' }, SlashCommandArgument: { fromProps: props => props },
}));
await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandParser.js', () => ({ SlashCommandParser: parser }));

const { clearAllTrees, getTree, getSettings, getAllEntryUids, replaceSettings, setBookPermission } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/tree-store.js');
const { buildTreeFromMetadata, buildTreeWithLLM } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/tree-builder.js');
const { LAYOUT_KEY } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/tree-layout.js');
const { initEntryManagerAPIs, listNodeEntries } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/entry-manager.js');
const { initCommands, removeCommands } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/commands.js');
const { registerActions } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/tools/search.js');
const { getToolAction } = await import('../public/scripts/extensions/in-chat-agents/tool-action-registry.js');
const { getEntryContent, getAllEntriesWithContent } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/pathfinder-tool-bridge.js');
registerActions();

describe('Pathfinder search and category reads', () => {
    let book;
    let load;
    let save;

    beforeEach(() => {
        clearAllTrees();
        replaceSettings({ enabledLorebooks: ['Book', 'Denied'], includeContextualLorebooks: false });
        setBookPermission('Denied', 'read', false);
        book = {
            extensions: { [LAYOUT_KEY]: { version: 1, tree: {
                id: 'root', name: 'Root', description: '', children: [{ id: 'child', name: 'Child', description: '', children: [] }],
            } } },
            entries: {
                0: { uid: 0, comment: 'Root memory', content: 'root text', extensions: { [LAYOUT_KEY]: { version: 1, nodeId: 'root' } } },
                1: { uid: 1, comment: 'Child memory', content: 'child text', extensions: { [LAYOUT_KEY]: { version: 1, nodeId: 'child' } } },
                2: { uid: 2, comment: 'Disabled secret', content: 'disabled content', disable: true, extensions: { [LAYOUT_KEY]: { version: 1, nodeId: 'root' } } },
                3: { uid: 3, comment: 'Blacklisted secret', content: 'blacklisted content', agentBlacklisted: true, extensions: { [LAYOUT_KEY]: { version: 1, nodeId: 'root' } } },
            },
        };
        load = jest.fn(async () => structuredClone(book));
        save = jest.fn(async name => name);
        initEntryManagerAPIs(load, jest.fn(), save);
        globalThis.window = { SillyTavern: { getContext: () => ({ loadWorldInfo: load }) } };
        initCommands();
    });

    afterEach(() => {
        removeCommands();
        delete globalThis.window;
    });

    test.each(['traversal', 'collapsed'])('root-held entries remain navigable in %s mode', async mode => {
        getSettings().searchMode = mode;
        const overview = await getToolAction('pathfinder_search')({});
        const tree = getTree('Book');
        expect(overview).toContain(`[id: ${tree.id}]`);
        expect(overview).not.toContain('Denied');
        const root = await getToolAction('pathfinder_search')({ node_id: tree.id });
        expect(root).toContain('root text');
        expect(root).toContain(`[id: ${tree.children[0].id}]`);
        expect(root).not.toContain('child text');
        const child = await getToolAction('pathfinder_search')({ node_id: tree.children[0].id });
        expect(child).toContain('child text');
        expect(save).not.toHaveBeenCalled();
    });

    test('actual reads and UID listings recheck exclusions even when the cached tree is stale', async () => {
        book.entries[2].disable = false;
        book.entries[3].agentBlacklisted = false;
        const tree = await buildTreeFromMetadata('Book', book);
        book.entries[2].disable = true;
        book.entries[3].agentBlacklisted = true;
        const result = await getToolAction('pathfinder_search')({ node_id: tree.id });
        expect(result).toContain('root text');
        expect(result).not.toContain('secret');
        expect(result).not.toContain('disabled content');
        expect(result).not.toContain('blacklisted content');
        expect(result).not.toContain('UID:2');
        expect(result).not.toContain('UID:3');
        expect((await listNodeEntries('Book', tree.id)).map(entry => entry.uid)).toEqual([0]);
    });

    test('slash search lazily builds readable books and keeps IDs usable by the tool', async () => {
        expect(getTree('Book')).toBeNull();
        const result = await parser.commands['pf-search'].callback({}, 'Child');
        expect(result).toContain('Book: Child (1 entries)');
        expect(load).toHaveBeenCalledWith('Book');
        expect(load).not.toHaveBeenCalledWith('Denied');
        expect(await getToolAction('pathfinder_search')({ node_id: getTree('Book').children[0].id })).toContain('child text');
        expect(save).not.toHaveBeenCalled();
    });

    test('slash search handles a failed lazy load without a write or an unhandled rejection', async () => {
        load.mockRejectedValueOnce(new Error('offline'));
        expect(await parser.commands['pf-search'].callback({}, 'Child')).toBe('No waypoints found matching query.');
        expect(save).not.toHaveBeenCalled();
    });

    test('metadata and model category building both exclude hidden entries without changing the source book', async () => {
        delete book.extensions;
        const before = structuredClone(book);
        const metadata = await buildTreeFromMetadata('Book', book);
        expect(getAllEntryUids(metadata)).toEqual([0, 1]);
        const generate = jest.fn(async () => 'WAYPOINT: Known\nENTRIES: 0, 1, 2, 3');
        const modelTree = await buildTreeWithLLM('Book', book, generate);
        expect(getAllEntryUids(modelTree)).toEqual([0, 1]);
        expect(generate.mock.calls[0][0]).not.toContain('secret');
        expect(generate.mock.calls[0][0]).not.toContain('disabled content');
        expect(generate.mock.calls[0][0]).not.toContain('blacklisted content');
        expect(book).toEqual(before);
        expect(save).not.toHaveBeenCalled();
    });

    test.each(['search', 'entry', 'all'])('a delayed %s read returns no contents after read permission is revoked', async method => {
        const tree = await buildTreeFromMetadata('Book', book);
        let release;
        let started;
        const loading = new Promise(resolve => { started = resolve; });
        load.mockImplementationOnce(() => new Promise(resolve => { release = resolve; started(); }));
        const pending = method === 'entry' ? getEntryContent('Book', 0)
            : method === 'all' ? getAllEntriesWithContent('Book')
                : getToolAction('pathfinder_search')({ node_id: tree.id });
        await loading;
        setBookPermission('Book', 'read', false);
        release(structuredClone(book));
        const result = JSON.stringify(await pending);
        expect(result).not.toContain('root text');
        expect(result).not.toContain('Root memory');
        expect(save).not.toHaveBeenCalled();
    });

    test('slash search drops earlier results when a later load revokes their permission', async () => {
        setBookPermission('Denied', 'read', true);
        load.mockImplementation(async name => {
            if (name === 'Denied') setBookPermission('Book', 'read', false);
            return structuredClone(book);
        });
        const result = await parser.commands['pf-search'].callback({}, 'Root');
        expect(result).not.toContain('Book: Root');
        expect(result).toContain('Denied: Root');
    });
});

describe('Pathfinder search serves the speaking card view', () => {
    let ctx;

    beforeEach(() => {
        clearAllTrees();
        replaceSettings({ enabledLorebooks: ['Lore'], includeContextualLorebooks: false });
        const lore = { entries: {
            0: { uid: 0, comment: 'Location: Harbour', content: 'harbour text' },
            1: { uid: 1, comment: 'Location: Vault', content: 'vault text', characterFilter: { names: ['Other Card'], tags: [], isExclude: false } },
            2: { uid: 2, comment: 'Faction: Guild', content: 'guild text' },
            3: { uid: 3, comment: 'Rule: Magic', content: 'magic text', characterFilter: { names: [], tags: ['tag-a'], isExclude: false } },
        } };
        const load = jest.fn(async () => structuredClone(lore));
        initEntryManagerAPIs(load, jest.fn(), jest.fn(async name => name));
        ctx = {
            loadWorldInfo: load,
            characters: [{ avatar: 'Alice.png' }, { avatar: 'Bob.png' }],
            characterId: 0,
            tagMap: { 'Alice.png': ['tag-a'] },
            worldInfoSettings: { cardEntryExclusions: { version: 1, cards: [{ avatar: 'Alice.png', entries: [{ book: 'Lore', uid: '2', title: 'Faction: Guild' }] }] } },
        };
        globalThis.window = { SillyTavern: { getContext: () => ctx } };
        initCommands();
    });

    afterEach(() => {
        removeCommands();
        delete globalThis.window;
    });

    test('the waypoint map, counts and drill-downs never show hidden lore', async () => {
        const search = getToolAction('pathfinder_search');
        const overview = await search({});
        expect(overview).toContain('📚 Lore (2 entries)');
        expect(overview).toContain('Locations (1 entries)');
        expect(overview).toContain('World Rules (1 entries)');
        expect(overview).not.toMatch(/Characters|Guild|Vault/);
        const canonical = getTree('Lore');
        expect(getAllEntryUids(canonical).sort()).toEqual([0, 1, 2, 3]);
        const locations = canonical.children.find(node => node.name === 'Locations');
        const places = await search({ node_id: locations.id });
        expect(places).toContain('harbour text');
        expect(places).not.toMatch(/vault text|UID:1/);
        const hidden = canonical.children.find(node => node.name === 'Characters');
        expect(await search({ node_id: hidden.id })).toBe(await search({ node_id: 'node_missing' }));
        expect(await listNodeEntries('Lore', hidden.id)).toEqual(await listNodeEntries('Lore', 'node_missing'));
        expect(await parser.commands['pf-search'].callback({}, 'Characters')).toBe(await parser.commands['pf-search'].callback({}, 'Nothing'));
        expect(await getEntryContent('Lore', 2)).toEqual(await getEntryContent('Lore', 99));
        expect(await getEntryContent('Lore', 1)).toBeNull();
        expect((await getAllEntriesWithContent('Lore')).map(entry => entry.uid)).toEqual([0, 3]);
        expect(getAllEntryUids(getTree('Lore')).sort()).toEqual([0, 1, 2, 3]);
    });

    test('a different speaker sees its own view of the same cached tree', async () => {
        const search = getToolAction('pathfinder_search');
        await search({});
        const canonical = getTree('Lore');
        ctx.characterId = 1;
        const overview = await search({});
        expect(getTree('Lore')).toBe(canonical);
        expect(overview).toContain('📚 Lore (2 entries)');
        expect(overview).toContain('Characters (1 entries)');
        expect(overview).not.toMatch(/World Rules|Vault/);
        expect(await search({ node_id: canonical.children.find(node => node.name === 'Characters').id })).toContain('guild text');
    });
});
