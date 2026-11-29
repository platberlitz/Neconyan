/* eslint-disable playwright/no-duplicate-hooks */
/* global globalThis */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { assembleLocaleData } from '../public/scripts/locale-assembly.js';
import { localizeString } from '../public/scripts/ui-localization.js';

const toolSource = readFileSync(new URL('../public/scripts/tool-calling.js', import.meta.url), 'utf8');
const ToolDefinition = new Function(`return (${toolSource.match(/class ToolDefinition \{[\s\S]*?\n\}/)[0]});`)();
const TOOL_NAMES = ['Pathfinder_Search', 'Pathfinder_Summarize', 'Pathfinder_Remember'];
let runtimeAgent;
let refreshRegistrations;

await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ getContext: () => null }));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
    isPathfinderSubmoduleEnabled: () => true,
    getEnabledToolAgents: () => runtimeAgent ? [runtimeAgent] : [],
}));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-runner.js', () => ({
    getPathfinderRuntimeAgent: () => runtimeAgent,
    getToolRecursionState: () => ({ depth: 0, limit: 5, registeredToolNames: TOOL_NAMES }),
    isPathfinderToolEnabledForAgent: (agent, name) => agent?.tools?.find(tool => tool.name === name)?.enabled === true,
    syncToolAgentRegistrations: () => refreshRegistrations(),
}));

const { clearFeed, logPathfinderRetrievalDetail } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/activity-feed.js');
const { clearAllTrees, getSettings, getTree, replaceSettings, saveTree } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/tree-store.js');
const { runDiagnostics } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/diagnostics.js');

describe('Pawthfinder diagnostics', () => {
    let manager;
    let load;
    let save;

    beforeEach(() => {
        clearFeed();
        clearAllTrees();
        replaceSettings({
            enabledLorebooks: ['Manual Book'], includeContextualLorebooks: false, sidecarEnabled: true,
            toolStates: Object.fromEntries(TOOL_NAMES.map(name => [name, true])),
        });
        saveTree('Manual Book', { id: 'root', entries: [0, 1], children: [] });
        runtimeAgent = { tools: TOOL_NAMES.map(name => ({ name, enabled: true })) };
        refreshRegistrations = jest.fn();
        manager = {
            tools: TOOL_NAMES.map(name => new ToolDefinition(name, name, '', {}, jest.fn())),
            isToolCallingSupported: () => true,
        };
        load = jest.fn();
        save = jest.fn();
        globalThis.window = { SillyTavern: { getContext: () => ({ ToolManager: manager, loadWorldInfo: load, saveWorldInfo: save }) } };
    });

    afterEach(() => { delete globalThis.window; });

    test('recognises registered real ToolDefinitions, which have no public name property', async () => {
        expect(manager.tools[0].name).toBeUndefined();
        expect(manager.tools[0].toFunctionOpenAI().function.name).toBe('Pathfinder_Search');
        const results = await runDiagnostics();
        expect(refreshRegistrations).toHaveBeenCalledTimes(1);
        expect(results['Tool Registration'].ok).toBe(true);
        expect(results['Tool Registration'].message).toContain('All 3 enabled Pawthfinder tool(s) registered and active.');
        expect(results['Tool Registration'].message).toContain('Recursion: 0/5.');
    });

    test('reports a missing runtime agent rather than guessing from registration', async () => {
        runtimeAgent = null;
        const results = await runDiagnostics();
        expect(results['Tool Registration'].ok).toBe(false);
        expect(results['Tool Registration'].message).toContain('Pawthfinder tool agent is not active');
    });

    test('reports the actual denied read, write and delete permissions', async () => {
        getSettings().bookPermissions = { 'Manual Book': { read: false, write: false, delete: false } };
        const results = await runDiagnostics();
        expect(results['Tool Permissions'].ok).toBe(false);
        expect(results['Tool Permissions'].message).not.toContain('Manual Book');
    });

    test('uses enabled tools from the active agent when no canonical tool state is configured', async () => {
        runtimeAgent.tools.forEach(tool => { tool.enabled = tool.name === 'Pathfinder_Summarize'; });
        getSettings().toolStates = {};
        manager.tools = new Map(manager.tools.map(tool => [tool.toFunctionOpenAI().function.name, tool]));
        const results = await runDiagnostics();
        expect(results['Tool Registration'].ok).toBe(true);
        expect(results['Tool Registration'].message).toContain('All 1 enabled Pawthfinder tool(s)');
        expect(results['Tool Registration'].message).toContain('Enabled: Pathfinder_Summarize.');
    });

    test('prefers canonical tool states over stale agent tool arrays', async () => {
        getSettings().toolStates = { Pathfinder_Search: false, Pathfinder_Summarize: true, Pathfinder_Remember: false };
        const results = await runDiagnostics();
        expect(results['Tool Registration'].ok).toBe(true);
        expect(results['Tool Registration'].message).toContain('Enabled: Pathfinder_Summarize.');
    });

    test('acquires settings after registration refresh replaces the settings object', async () => {
        const oldSettings = getSettings();
        refreshRegistrations.mockImplementation(() => replaceSettings({
            enabledLorebooks: ['New Book'], includeContextualLorebooks: false, sidecarEnabled: false, pipelineEnabled: true,
        }));
        const results = await runDiagnostics();
        expect(getSettings()).not.toBe(oldSettings);
        expect(results['Lorebooks'].message).toContain('New Book');
        expect(results['Tool Mode'].message).toBe('Disabled - AI cannot call Pawthfinder tools');
        expect(results['Pipeline Mode'].message).toContain('Enabled (default pipeline)');
        expect(results['Tool Registration'].message).toContain('Tool mode disabled');
    });

    test('reports actually missing registrations without loading, building or saving lorebooks', async () => {
        manager.tools.pop();
        const before = structuredClone(getTree('Manual Book'));
        const results = await runDiagnostics();
        expect(results['Tool Registration'].ok).toBe(false);
        expect(results['Tool Registration'].message).toContain('Missing: Pathfinder_Remember.');
        expect(getTree('Manual Book')).toEqual(before);
        expect(load).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    test('reports the World Info keyword suppression state for Pawthfinder books', async () => {
        let results = await runDiagnostics();
        expect(results['World Info Keywords'].ok).toBe(true);
        expect(results['World Info Keywords'].message).toBe('On. World Info keyword activation runs normally.');
        replaceSettings({ enabledLorebooks: ['Manual Book'], includeContextualLorebooks: false, suppressKeywordActivation: true });
        results = await runDiagnostics();
        expect(results['World Info Keywords'].ok).toBe(true);
        expect(results['World Info Keywords'].message).toContain('Manual Book');
        expect(results['World Info Keywords'].message).toContain('Constant and sticky entries still activate');
        expect(results['World Info Keywords'].message).toContain('keywords return if a retrieval fails');
    });

    test('formats pipeline zero-selection and injected entry/candidate counts without (s) leaks', async () => {
        replaceSettings({
            enabledLorebooks: ['Manual Book'], includeContextualLorebooks: false, pipelineEnabled: true, pipelineId: 'default',
        });

        clearFeed();
        logPathfinderRetrievalDetail({ mode: 'pipeline', metadata: { selectedEntryCount: 0, candidateCount: 5 } });
        expect((await runDiagnostics())['Pipeline Mode'].message)
            .toBe('Enabled (default pipeline). Last run returned 0 entries from 5 candidates.');

        clearFeed();
        logPathfinderRetrievalDetail({
            mode: 'pipeline',
            stageResults: [{ promptId: 'lore', entriesFound: 0 }, { promptId: 'rank', entriesFound: 1 }],
            metadata: { selectedEntryCount: 0, candidateCount: 5 },
        });
        expect((await runDiagnostics())['Pipeline Mode'].message)
            .toBe('Enabled (default pipeline). Last run returned 0 entries from 5 candidates. Stages: lore: 0 entries; rank: 1 entry.');

        clearFeed();
        logPathfinderRetrievalDetail({ mode: 'pipeline', metadata: { selectedEntryCount: 0, candidateCount: 1 } });
        expect((await runDiagnostics())['Pipeline Mode'].message)
            .toBe('Enabled (default pipeline). Last run returned 0 entries from 1 candidate.');

        clearFeed();
        logPathfinderRetrievalDetail({ mode: 'pipeline', metadata: { selectedEntryCount: 3, candidateCount: 5 } });
        expect((await runDiagnostics())['Pipeline Mode'].message)
            .toBe('Enabled (default pipeline). Last run injected 3 entries from 5 candidates.');

        clearFeed();
        logPathfinderRetrievalDetail({ mode: 'pipeline', metadata: { selectedEntryCount: 1, candidateCount: 1 } });
        expect((await runDiagnostics())['Pipeline Mode'].message)
            .toBe('Enabled (default pipeline). Last run injected 1 entry from 1 candidate.');

        clearFeed();
        logPathfinderRetrievalDetail({ mode: 'pipeline', metadata: { selectedEntryCount: 1, candidateCount: 0 } });
        expect((await runDiagnostics())['Pipeline Mode'].message)
            .toBe('Enabled (default pipeline). Last run injected 1 entry.');
    });

    test.each([
        ['is-is', [0, 1, 11, 21, 31, 101, 111], ['0 færslur', '1 færsla', '11 færslur', '21 færsla', '31 færsla', '101 færsla', '111 færslur']],
        ['ar-sa', [0, 1, 2, 3, 10, 11, 100, 250], ['مدخلات: 0', '1 مدخل', 'مدخلات: 2', 'مدخلات: 3', 'مدخلات: 10', 'مدخلات: 11', 'مدخلات: 100', 'مدخلات: 250']],
        ['ru-ru', [1, 2, 5, 21], ['1 запись', 'записей: 2', 'записей: 5', 'записей: 21']],
        ['uk-ua', [1, 2, 5, 21], ['1 запис', 'записів: 2', 'записів: 5', 'записів: 21']],
    ])('uses the shipped stage count forms for %s', async (locale, counts, expected) => {
        const supplement = JSON.parse(readFileSync(new URL(`../public/locales/neconyan/${locale}.json`, import.meta.url), 'utf8'));
        const { scoped } = assembleLocaleData({ supplement });
        const context = globalThis.window.SillyTavern.getContext();
        globalThis.window.SillyTavern.getContext = () => ({ ...context, translate: (text, key) => scoped[key] ?? text });
        globalThis.document = { documentElement: { lang: locale } };
        try {
            replaceSettings({ enabledLorebooks: ['Manual Book'], pipelineEnabled: true, pipelineId: 'default' });
            logPathfinderRetrievalDetail({
                mode: 'pipeline', stageResults: counts.map(count => ({ promptId: 'Default', entriesFound: count })),
                metadata: { selectedEntryCount: 0, candidateCount: 5 },
            });
            const results = await runDiagnostics();
            expect(results['Pipeline Mode'].message).toContain(expected.map(caption => `Default: ${caption}`).join('; '));
        } finally {
            delete globalThis.document;
        }
    });

    test('translates multi-stage zero-selection diagnostics completely in tr-tr via SillyTavern translate', async () => {
        const readJson = rel => JSON.parse(readFileSync(new URL(`../public/locales/${rel}`, import.meta.url), 'utf8'));
        const { dictionary, scoped } = assembleLocaleData({
            base: readJson('tr-tr.json'),
            supplement: readJson('neconyan/tr-tr.json'),
            catalogue: readJson('neconyan/en.json'),
        });
        replaceSettings({
            enabledLorebooks: ['Manual Book'], includeContextualLorebooks: false, pipelineEnabled: true, pipelineId: 'default',
        });
        globalThis.window = {
            SillyTavern: {
                getContext: () => ({
                    ToolManager: manager,
                    loadWorldInfo: load,
                    saveWorldInfo: save,
                    translate: (text, key = null) => (key && Object.hasOwn(scoped, key) ? scoped[key] : (dictionary[text] ?? text)),
                }),
            },
        };
        clearFeed();
        logPathfinderRetrievalDetail({
            mode: 'pipeline',
            stageResults: [{ promptId: 'lore', entriesFound: 0 }, { promptId: 'rank', entriesFound: 1 }],
            metadata: { selectedEntryCount: 0, candidateCount: 5 },
        });
        const results = await runDiagnostics();
        expect(localizeString(results['Pipeline Mode'].message, dictionary))
            .toBe('Etkin (default ardışık düzen). Son çalıştırma 5 aday arasından 0 girdi döndürdü. Aşamalar: lore: 0 girdi; rank: 1 girdi.');
    });
});
