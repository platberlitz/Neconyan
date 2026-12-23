/* global globalThis */
import { describe, test, expect, jest, beforeEach } from '@jest/globals';
import { readFileSync } from 'node:fs';

describe('in-chat agent scoped enabled state', () => {
    let context;
    let extensionSettings;
    let saveSettingsDebounced;
    let saveSettings;

    async function importStore() {
        jest.resetModules();

        context = { groupId: null };
        extensionSettings = {};
        saveSettingsDebounced = jest.fn();
        saveSettings = jest.fn(async () => true);

        await jest.unstable_mockModule('../public/script.js', () => ({
            getRequestHeaders: jest.fn(() => ({})),
            saveSettingsDebounced,
            saveSettings,
        }));

        await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({
            extension_settings: extensionSettings,
            getContext: jest.fn(() => context),
        }));

        await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
            regexFromString: jest.fn(value => {
                const match = String(value ?? '').match(/^\/([\s\S]*)\/([a-z]*)$/i);
                return match ? new RegExp(match[1], match[2]) : new RegExp(String(value ?? ''));
            }),
            uuidv4: jest.fn(() => 'test-uuid'),
        }));

        return await import('../public/scripts/extensions/in-chat-agents/agent-store.js');
    }

    beforeEach(() => {
        delete globalThis.fetch;
    });

    function useAgents(store) {
        store.loadAgents([
            {
                id: 'agent-individual',
                name: 'Individual Agent',
                enabled: true,
                category: 'custom',
                injection: { order: 10 },
            },
            {
                id: 'agent-group',
                name: 'Group Agent',
                enabled: false,
                category: 'tool',
                injection: { order: 20 },
            },
        ]);
    }

    test('created-agent readback preserves unsaved agents, normalises defaults and never writes', async () => {
        const store = await importStore();
        store.loadAgents([{ id: 'existing', name: 'Existing', prompt: 'Saved' }], { account: 'alice' });
        store.getAgentById('existing').prompt = 'Unsaved local edit';
        const record = { id: 'created', name: 'Notes', prompt: 'Keep notes', execution: 'companion', enabled: false };
        globalThis.fetch = jest.fn(async () => ({ ok: true, headers: new Headers({ 'X-Neconyan-Account': 'alice' }),
            json: async () => ({ records: [{ id: 'existing', name: 'Existing', prompt: 'Saved' }, record] }) }));
        await Promise.all([store.loadCreatedAgent('created', { account: 'alice' }), store.loadCreatedAgent('created', { account: 'alice' })]);
        expect(store.getAgentById('existing').prompt).toBe('Unsaved local edit');
        expect(store.getAgentById('created')).toMatchObject({ ...record, companion: { maxTokens: 64000, trigger: 'auto' } });
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch.mock.calls[0][0]).toBe('/api/in-chat-agents/list');
    });

    test('a rejected companion preference keeps the previous setting and can be retried without changing any Agent records', async () => {
        const store = await importStore();
        useAgents(store);
        const original = structuredClone(store.getAgents());
        extensionSettings.inChatAgents = { unrelated: true, excludedCompanionPromptIds: ['other'] };
        saveSettings.mockImplementationOnce(async (_counter, { extensionSettingsUpdate }) => {
            const payload = { ...extensionSettings };
            expect(extensionSettingsUpdate.apply(payload)).toBe(true);
            expect(payload.inChatAgents.excludedCompanionPromptIds).toEqual(['other', 'agent-individual']);
            expect(extensionSettings.inChatAgents.excludedCompanionPromptIds).toEqual(['other']);
            return undefined;
        });
        await expect(store.setCompanionPromptExcluded('agent-individual', true)).rejects.toThrow('Could not save');
        expect(store.isCompanionPromptExcluded('agent-individual')).toBe(false);
        saveSettings.mockImplementationOnce(async (_counter, { extensionSettingsUpdate }) => {
            const payload = { ...extensionSettings };
            if (!extensionSettingsUpdate.isCurrent() || !extensionSettingsUpdate.apply(payload)) return false;
            extensionSettingsUpdate.acknowledge();
            return true;
        });
        await expect(store.setCompanionPromptExcluded('agent-individual', true)).resolves.toBe(true);
        expect(extensionSettings.inChatAgents).toEqual({ unrelated: true, excludedCompanionPromptIds: ['other', 'agent-individual'] });
        expect(store.getAgents()).toEqual(original);
        expect(saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test('a settings replacement invalidates an in-flight companion edit even without an account handle', async () => {
        const store = await importStore();
        extensionSettings.inChatAgents = { excludedCompanionPromptIds: ['existing'] };
        saveSettings.mockImplementationOnce(async (_counter, { extensionSettingsUpdate }) => {
            expect(extensionSettingsUpdate.isCurrent()).toBe(true);
            expect(extensionSettingsUpdate.apply({ ...extensionSettings })).toBe(true);
            await Promise.resolve();
            extensionSettings.inChatAgents = { newSetting: true };
            return extensionSettingsUpdate.isCurrent();
        });
        await expect(store.setCompanionPromptExcluded('agent-individual', true)).rejects.toThrow('Could not save');
        expect(extensionSettings.inChatAgents).toEqual({ newSetting: true });
    });

    test('normalises how many recent messages a reply rewrite may read and the Length Trimmer target', async () => {
        const store = await importStore();
        const contextFor = value => {
            store.loadAgents([{ id: 'rewrite', name: 'Rewrite', postProcess: { promptTransformContextMessages: value } }], { account: 'alice' });
            return store.getAgentById('rewrite').postProcess.promptTransformContextMessages;
        };

        expect(store.createDefaultAgent().postProcess.promptTransformContextMessages).toBe(0);
        expect(store.createDefaultAgent().postProcess.promptTransformSkipUserMessages).toBe(false);
        expect(store.createDefaultAgent().companion.skipUserMessages).toBe(false);
        store.loadAgents([{ id: 'replies', name: 'Replies', companion: { skipUserMessages: 1 }, postProcess: { promptTransformSkipUserMessages: 'yes' } }], { account: 'alice' });
        expect(store.getAgentById('replies').companion.skipUserMessages).toBe(true);
        expect(store.getAgentById('replies').postProcess.promptTransformSkipUserMessages).toBe(true);
        expect(contextFor(undefined)).toBe(0);
        expect(contextFor('6')).toBe(6);
        expect(contextFor(3.9)).toBe(3);
        expect(contextFor(-2)).toBe(0);
        expect(contextFor(25)).toBe(25);
        expect(contextFor(500)).toBe(store.MAX_PROMPT_TRANSFORM_CONTEXT_MESSAGES);
        expect(store.MAX_PROMPT_TRANSFORM_CONTEXT_MESSAGES).toBe(30);
        expect(store.getAgentLengthTarget({ settings: { lengthTarget: '  Under 150 words ' } })).toBe('Under 150 words');
        expect(store.getAgentLengthTarget({ settings: { lengthTarget: '' } })).toBe(store.DEFAULT_LENGTH_TARGET);
        expect(store.getAgentLengthTarget(null)).toBe(store.DEFAULT_LENGTH_TARGET);
        expect(store.getAgentTargetLanguage({ settings: { targetLanguage: '  Brazilian Portuguese ' } })).toBe('Brazilian Portuguese');
        expect(store.getAgentTargetLanguage({ settings: { targetLanguage: ' ' } })).toBe(store.DEFAULT_TARGET_LANGUAGE);
        expect(store.getAgentTargetLanguage(null)).toBe('English');
        expect(store.isTranslatorAgent({ sourceTemplateId: store.TRANSLATOR_TEMPLATE_ID })).toBe(true);
        expect(store.isTranslatorAgent({ sourceTemplateId: 'tpl-proofreader' })).toBe(false);
        expect(store.isTranslatorAgent(null)).toBe(false);
    });

    test('created-agent readback refuses an account switch during the request', async () => {
        const store = await importStore();
        store.loadAgents([], { account: 'alice' });
        globalThis.fetch = jest.fn(async () => ({ ok: true, headers: new Headers({ 'X-Neconyan-Account': 'alice' }), json: async () => {
            store.loadAgents([], { account: 'bob' });
            return { records: [{ id: 'created', name: 'Private', prompt: 'Alice only' }] };
        } }));
        await expect(store.loadCreatedAgent('created', { account: 'alice' })).rejects.toThrow('account changed');
        expect(store.getAgents()).toEqual([]);
    });

    test('deleting an agent waits for its pending save so it cannot reappear locally or on the server', async () => {
        const store = await importStore();
        useAgents(store);
        const persisted = new Map(store.getAgents().map(agent => [agent.id, structuredClone(agent)]));
        let finishSave;
        let started;
        const saving = new Promise(resolve => { started = resolve; });
        globalThis.fetch = jest.fn(async (url, request) => {
            const data = JSON.parse(request.body);
            if (url.endsWith('/save')) {
                await new Promise(resolve => { finishSave = resolve; started(); });
                persisted.set(data.id, data);
            } else {
                persisted.delete(data.id);
            }
            return { ok: true };
        });
        const pending = store.saveAgent({ ...store.getAgentById('agent-individual'), name: 'Edited' });
        await saving;
        const deletion = store.deleteAgent('agent-individual');
        finishSave();
        await Promise.all([pending, deletion]);
        expect(store.getAgents().some(agent => agent.id === 'agent-individual')).toBe(false);
        expect(persisted.has('agent-individual')).toBe(false);
    });

    test('keeps individual and group enabled agents separate when scoped toggles are enabled', async () => {
        const store = await importStore();
        useAgents(store);

        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);

        store.setGlobalSettings({ separateRecentChats: true });
        expect(store.initializeScopedAgentEnableState()).toBe(true);
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);

        context.groupId = 'group-1';
        expect(store.getEnabledAgents()).toEqual([]);

        const groupAgent = store.getAgentById('agent-group');
        store.setAgentEnabledForCurrentScope(groupAgent, true);
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-group']);
        expect(store.getEnabledToolAgents().map(agent => agent.id)).toEqual(['agent-group']);

        context.groupId = null;
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);
    });

    test('persists scoped global settings without changing extension state shape', async () => {
        const store = await importStore();
        useAgents(store);

        store.setGlobalSettings({ separateRecentChats: true });
        store.initializeScopedAgentEnableState();
        store.persistAgentGlobalSettings();

        expect(extensionSettings.inChatAgents.globalSettings.enabledAgentIdsByChatType).toEqual({
            individual: ['agent-individual'],
            group: [],
        });
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('exposes an empty helper prefill global setting by default', async () => {
        const store = await importStore();

        expect(store.getGlobalSettings().helperPrefillMessages).toBe('');
    });

    test('automatic note clean-up is opt-in, normalises retention and persists its settings', async () => {
        const store = await importStore();
        expect(store.getGlobalSettings()).toMatchObject({ companionAutoCleanupEnabled: false, companionAutoCleanupOlderNotes: 3 });
        store.setGlobalSettings({ companionAutoCleanupEnabled: true, companionAutoCleanupOlderNotes: '0' });
        store.persistAgentGlobalSettings();
        expect(extensionSettings.inChatAgents.globalSettings).toMatchObject({ companionAutoCleanupEnabled: true, companionAutoCleanupOlderNotes: 0 });
        for (const [input, expected] of [[-2, 0], [2.9, 2], [1001, 1000], ['bad', 3], ['', 3], [null, 3], [undefined, 3], [Infinity, 3]]) {
            store.setGlobalSettings({ companionAutoCleanupOlderNotes: input });
            expect(store.getGlobalSettings().companionAutoCleanupOlderNotes).toBe(expected);
        }
        store.setGlobalSettings({ companionAutoCleanupEnabled: 'false' });
        expect(store.getGlobalSettings().companionAutoCleanupEnabled).toBe(false);
    });

    test('stores hidden companion IDs in global settings', async () => {
        const store = await importStore();

        expect([...store.getHiddenAgentIds()]).toEqual([]);

        store.setGlobalSettings({
            hiddenCompanionAgentIds: ['companion-b', '', ' companion-a ', 'companion-b'],
        });

        expect(store.getGlobalSettings().hiddenCompanionAgentIds).toEqual(['companion-a', 'companion-b']);
        expect(store.isAgentHidden('companion-a')).toBe(true);
        expect(store.isAgentHidden('missing-companion')).toBe(false);

        store.setHiddenAgentIds(new Set(['companion-c', 'companion-a']));

        expect(store.getGlobalSettings().hiddenCompanionAgentIds).toEqual(['companion-a', 'companion-c']);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('resolves compact regex snapshots from runtime cache', async () => {
        const store = await importStore();
        const snapshotStore = await import('../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        const regexScript = {
            id: 'script-1',
            findRegex: '/foo/g',
            replaceString: '<div>bar</div>',
        };

        store.loadAgents([{
            id: 'agent-1',
            name: 'Regex Agent',
            regexScripts: [regexScript],
        }]);

        const refs = snapshotStore.buildRegexScriptRefsForAgent('agent-1', store.getAgentById('agent-1').regexScripts);
        expect(snapshotStore.resolveRegexScriptsForSnapshot({ regexScriptRefs: refs })).toEqual(store.getAgentById('agent-1').regexScripts);
        expect(JSON.stringify({ regexScriptRefs: refs })).not.toContain(regexScript.replaceString);
        expect(snapshotStore.resolveRegexScriptsForSnapshot({ regexScripts: [regexScript] })).toEqual([regexScript]);
    });

    test('migrates legacy regex snapshots in messages and swipe metadata when refs are resolvable', async () => {
        const store = await importStore();
        const snapshotStore = await import('../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        const regexScript = {
            id: 'script-1',
            findRegex: '/foo/g',
            replaceString: 'bar',
        };

        store.loadAgents([{
            id: 'agent-1',
            name: 'Regex Agent',
            regexScripts: [regexScript],
        }]);

        const storedRegexScript = store.getAgentById('agent-1').regexScripts[0];
        const legacySnapshot = {
            activeAgentIds: ['agent-1'],
            generationType: 'normal',
            regexScripts: [structuredClone(storedRegexScript)],
            edited: true,
            extraField: 'preserved',
        };
        const message = {
            extra: { inChatAgents: structuredClone(legacySnapshot) },
            swipe_info: [{ extra: { inChatAgents: structuredClone(legacySnapshot) } }],
        };

        expect(snapshotStore.migrateLegacyRegexSnapshotsInMessages([message])).toBe(2);

        const expectedRefs = snapshotStore.buildRegexScriptRefsForAgent('agent-1', store.getAgentById('agent-1').regexScripts);
        expect(message.extra.inChatAgents).toMatchObject({
            activeAgentIds: ['agent-1'],
            generationType: 'normal',
            edited: true,
            extraField: 'preserved',
            regexScriptRefs: expectedRefs,
        });
        expect(message.extra.inChatAgents.regexScripts).toBeUndefined();
        expect(message.swipe_info[0].extra.inChatAgents.regexScriptRefs).toEqual(expectedRefs);
        expect(message.swipe_info[0].extra.inChatAgents.regexScripts).toBeUndefined();
        expect(snapshotStore.resolveRegexScriptsForSnapshot(message.extra.inChatAgents)).toEqual(store.getAgentById('agent-1').regexScripts);
    });

    test('leaves legacy regex snapshots inline when refs are missing, changed, or ambiguous', async () => {
        const store = await importStore();
        const snapshotStore = await import('../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        const legacyScript = {
            id: 'script-1',
            findRegex: '/foo/g',
            replaceString: 'old',
        };
        store.loadAgents([
            {
                id: 'agent-1',
                name: 'Changed Regex Agent',
                regexScripts: [{ ...legacyScript, replaceString: 'new' }],
            },
            {
                id: 'agent-2',
                name: 'Ambiguous Regex Agent A',
                regexScripts: [legacyScript],
            },
            {
                id: 'agent-3',
                name: 'Ambiguous Regex Agent B',
                regexScripts: [legacyScript],
            },
        ]);
        const mismatchedLegacyScript = {
            ...structuredClone(store.getAgentById('agent-1').regexScripts[0]),
            replaceString: 'old',
        };
        const ambiguousLegacyScript = structuredClone(store.getAgentById('agent-2').regexScripts[0]);
        const mismatchMessage = {
            extra: {
                inChatAgents: {
                    activeAgentIds: ['agent-1'],
                    generationType: 'normal',
                    regexScripts: [structuredClone(mismatchedLegacyScript)],
                },
            },
        };
        const ambiguousMessage = {
            extra: {
                inChatAgents: {
                    activeAgentIds: ['agent-2', 'agent-3'],
                    generationType: 'normal',
                    regexScripts: [structuredClone(ambiguousLegacyScript)],
                },
            },
        };
        const missingMessage = {
            extra: {
                inChatAgents: {
                    activeAgentIds: ['missing-agent'],
                    generationType: 'normal',
                    regexScripts: [structuredClone(ambiguousLegacyScript)],
                },
            },
        };

        expect(snapshotStore.migrateLegacyRegexSnapshotsInMessages([mismatchMessage, ambiguousMessage, missingMessage])).toBe(0);
        expect(mismatchMessage.extra.inChatAgents.regexScripts).toEqual([mismatchedLegacyScript]);
        expect(mismatchMessage.extra.inChatAgents.regexScriptRefs).toBeUndefined();
        expect(ambiguousMessage.extra.inChatAgents.regexScripts).toEqual([ambiguousLegacyScript]);
        expect(ambiguousMessage.extra.inChatAgents.regexScriptRefs).toBeUndefined();
        expect(missingMessage.extra.inChatAgents.regexScripts).toEqual([ambiguousLegacyScript]);
        expect(missingMessage.extra.inChatAgents.regexScriptRefs).toBeUndefined();
    });

    test('recovers legacy enabled agents missing from initialized scoped settings', async () => {
        const store = await importStore();
        store.setGlobalSettings({
            separateRecentChats: true,
            scopedEnabledAgentIdsInitialized: true,
            enabledAgentIdsByChatType: {
                individual: ['agent-individual'],
                group: [],
            },
        });
        store.loadAgents([
            {
                id: 'agent-individual',
                name: 'Individual Agent',
                enabled: true,
                category: 'custom',
                injection: { order: 10 },
            },
            {
                id: 'agent-post',
                name: 'Saved Post Agent',
                enabled: true,
                category: 'content',
                injection: { order: 20 },
                phase: 'post',
            },
            {
                id: 'agent-disabled',
                name: 'Disabled Agent',
                enabled: false,
                category: 'custom',
                injection: { order: 30 },
            },
        ]);

        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);
        expect(store.reconcileScopedEnabledAgentIdsFromLegacyFlags()).toBe(true);
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual', 'agent-post']);
        expect(store.getGlobalSettings().enabledAgentIdsByChatType).toEqual({
            individual: ['agent-individual', 'agent-post'],
            group: [],
        });
    });

    test('normalizes pre-generation intercept settings with safe defaults', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'agent-intercept',
            name: 'Intercept Agent',
            preProcess: {
                mode: 'intercept',
                interceptTiming: 'post-main-generation',
                applyMode: 'patch',
                wrapPosition: 'before',
                wrapPrefix: 'prefix',
                wrapSuffix: 'suffix',
                patchStartTag: '',
                patchEndTag: '<done>',
                maxTokens: 999999,
            },
        }]);

        expect(store.getAgentById('agent-intercept').preProcess).toEqual(expect.objectContaining({
            mode: 'intercept',
            interceptTiming: 'post-main-generation',
            applyMode: 'patch',
            wrapPosition: 'before',
            wrapPrefix: 'prefix',
            wrapSuffix: 'suffix',
            patchStartTag: '<context_patch>',
            patchEndTag: '<done>',
            maxTokens: 64000,
        }));

        store.loadAgents([{
            id: 'agent-invalid-intercept',
            name: 'Invalid Intercept Agent',
            preProcess: {
                mode: 'unknown',
                interceptTiming: 'after-lunch',
                applyMode: 'unknown',
                wrapPosition: 'middle',
                maxTokens: 'not-a-number',
            },
        }]);

        expect(store.getAgentById('agent-invalid-intercept').preProcess).toEqual(expect.objectContaining({
            mode: 'inject',
            interceptTiming: 'pre-generation',
            applyMode: 'replace',
            wrapPosition: 'after',
            maxTokens: store.DEFAULT_AGENT_MAX_TOKENS,
        }));
    });

    test('defaults agents to inline execution with companion settings available', async () => {
        const store = await importStore();
        const agent = store.createDefaultAgent();

        expect(agent.execution).toBe('inline');
        expect(agent.companion).toEqual({
            trigger: 'auto',
            displayMode: 'panel',
            format: 'markdown',
            rawPrompt: false,
            inlinePhase: '',
            minContextTokens: 0,
            contextMessages: 10,
            skipUserMessages: false,
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeAuthorsNote: true,
            includeSystemPrompt: true,
            includeHistory: true,
            includeInChatHistory: false,
            chatHistoryDepth: 1,
            includeAllChatHistory: true,
            chatHistoryPlacement: 'latest',
            chatHistoryInsertDepth: null,
            keepInChatHistoryWhenHostHidden: false,
            historyDepth: 3,
            feedback: {
                enabled: false,
                depth: 1,
            },
            batch: false,
            batchAgentIds: [],
            sendContextToCompanions: false,
            contextRecipientAgentIds: [],
            dependencies: [],
            waitForDependencies: false,
            maxTokens: 64000,
        });
        expect(store.isCompanionAgent(agent)).toBe(false);
    });

    test('normalizes companion execution settings with safe defaults and clamps', async () => {
        const store = await importStore();

        expect(store.normalizeCompanionConfig({
            trigger: 'manual',
            displayMode: 'hidden',
            format: 'html',
            contextMessages: 999,
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeHistory: true,
            includeInChatHistory: true,
            chatHistoryDepth: 999,
            includeAllChatHistory: false,
            keepInChatHistoryWhenHostHidden: true,
            historyDepth: -1,
            feedback: {
                enabled: true,
                depth: 999,
            },
            batch: true,
            batchAgentIds: ['continuity-companion', 'director-commentary'],
            sendContextToCompanions: true,
            contextRecipientAgentIds: ['level-up-companion', 'stats-companion'],
            dependencies: ['level-up-companion'],
            waitForDependencies: true,
            maxTokens: 999999,
        })).toEqual(expect.objectContaining({
            trigger: 'manual',
            displayMode: 'hidden',
            format: 'html',
            // Context Messages and Notes to keep have no upper bound: they are look-back dials,
            // and a ceiling silently rewrote whatever the user saved.
            contextMessages: 999,
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeHistory: true,
            includeInChatHistory: true,
            chatHistoryDepth: 999,
            includeAllChatHistory: false,
            keepInChatHistoryWhenHostHidden: true,
            historyDepth: 1,
            feedback: {
                enabled: true,
                depth: 10,
            },
            batch: true,
            batchAgentIds: ['continuity-companion', 'director-commentary'],
            sendContextToCompanions: true,
            contextRecipientAgentIds: ['level-up-companion', 'stats-companion'],
            dependencies: ['level-up-companion'],
            waitForDependencies: true,
            maxTokens: 64000,
        }));

        expect(store.normalizeCompanionConfig({
            trigger: 'sometimes',
            displayMode: 'window',
            format: 'pdf',
            contextMessages: 'never',
            historyDepth: 'never',
            feedback: { depth: 'never' },
            maxTokens: 'never',
        })).toEqual(store.createDefaultCompanionConfig());

        // The reported case: 200 survives a save/load round trip instead of snapping back to 50.
        expect(store.normalizeCompanionConfig({
            contextMessages: 200,
            chatHistoryDepth: 200,
        })).toEqual(expect.objectContaining({
            contextMessages: 200,
            chatHistoryDepth: 200,
        }));

        // The lower bound still holds.
        expect(store.normalizeCompanionConfig({
            contextMessages: 0,
            chatHistoryDepth: -5,
        })).toEqual(expect.objectContaining({
            contextMessages: 1,
            chatHistoryDepth: 1,
        }));
    });

    test('normalizes category and execution independently for companion agents', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'pure-companion',
                name: 'Pure Companion',
                category: 'companion',
                execution: 'inline',
            },
            {
                id: 'tracker-companion',
                name: 'Status Tracker',
                category: 'companion',
                sourceTemplateId: 'tpl-status-tracker',
                execution: 'companion',
            },
        ]);

        expect(store.getAgentById('pure-companion')).toEqual(expect.objectContaining({
            category: 'companion',
            execution: 'companion',
        }));
        expect(store.isCompanionAgent(store.getAgentById('pure-companion'))).toBe(true);
        expect(store.getCompanionConfig(store.getAgentById('pure-companion'))).toEqual(store.createDefaultCompanionConfig());

        expect(store.getAgentById('tracker-companion')).toEqual(expect.objectContaining({
            category: 'tracker',
            execution: 'companion',
        }));
        expect(store.isCompanionAgent(store.getAgentById('tracker-companion'))).toBe(true);
    });

    test('converts an inline tracker to companion execution while keeping its identity', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'inline-tracker',
            name: 'Inline Tracker',
            category: 'tracker',
            phase: 'pre',
            prompt: 'Track statuses.',
            regexScripts: [{ id: 'rs-1', scriptName: 'Beautifier', findRegex: '/foo/', replaceString: 'bar' }],
            injection: { position: 1, depth: 6, role: 2, order: 42, scan: true },
            conditions: { triggerKeywords: ['status'], triggerProbability: 100, generationTypes: ['normal'] },
        }]);
        const agent = store.getAgentById('inline-tracker');

        expect(store.convertAgentExecution(agent, 'companion')).toBe(true);

        expect(agent.execution).toBe('companion');
        expect(agent.phase).toBe('post');
        expect(agent.category).toBe('tracker');
        expect(store.isCompanionAgent(agent)).toBe(true);
        expect(agent.companion).toEqual({
            ...store.createDefaultCompanionConfig(),
            displayMode: 'panel',
            rawPrompt: true,
            inlinePhase: 'pre',
            feedback: { enabled: true, depth: 1 },
        });
        expect(agent.regexScripts).toHaveLength(1);
        expect(agent.regexScripts[0]).toEqual(expect.objectContaining({ findRegex: '/foo/', replaceString: 'bar' }));
        expect(agent.injection).toEqual(expect.objectContaining({ position: 1, depth: 6, role: 2, order: 42, scan: true }));
        expect(agent.conditions.triggerKeywords).toEqual(['status']);
        expect(agent.prompt).toBe('Track statuses.');
    });

    test('converts a companion-category agent back to inline by moving it to custom', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'pure-companion',
            name: 'Pure Companion',
            category: 'companion',
            execution: 'companion',
            prompt: 'Write a side note.',
        }]);
        const agent = store.getAgentById('pure-companion');

        expect(store.convertAgentExecution(agent, 'inline')).toBe(true);

        expect(agent.execution).toBe('inline');
        expect(agent.category).toBe('custom');
        expect(store.isCompanionAgent(agent)).toBe(false);
    });

    test('round-trips a customized companion config through inline conversion', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'customized-companion',
            name: 'Customized Companion',
            category: 'custom',
            execution: 'companion',
            prompt: 'Write a side note.',
            companion: { trigger: 'manual', format: 'text', maxTokens: 4096 },
        }]);
        const agent = store.getAgentById('customized-companion');

        expect(store.convertAgentExecution(agent, 'inline')).toBe(true);
        expect(agent.companion).toEqual(expect.objectContaining({ trigger: 'manual', format: 'text', maxTokens: 4096 }));

        expect(store.convertAgentExecution(agent, 'companion')).toBe(true);
        expect(store.isCompanionAgent(agent)).toBe(true);
        expect(agent.companion).toEqual(expect.objectContaining({ trigger: 'manual', format: 'text', maxTokens: 4096 }));
    });

    test('keeps converted trackers in the automatic panel loop', async () => {
        const store = await importStore();
        store.loadAgents([
            { id: 'plain-tracker', name: 'Plain Tracker', category: 'tracker', phase: 'pre' },
            { id: 'plain-content', name: 'Content Agent', category: 'content', phase: 'post' },
        ]);

        const plainTracker = store.getAgentById('plain-tracker');
        expect(store.convertAgentExecution(plainTracker, 'companion')).toBe(true);
        expect(plainTracker.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            rawPrompt: true,
            feedback: expect.objectContaining({ enabled: true }),
        }));

        const contentAgent = store.getAgentById('plain-content');
        expect(store.convertAgentExecution(contentAgent, 'companion')).toBe(true);
        expect(contentAgent.companion).toEqual(expect.objectContaining({
            displayMode: 'panel',
            rawPrompt: false,
            feedback: expect.objectContaining({ enabled: false }),
        }));
    });

    test('applies the tracker auto-loop defaults once and only to tracker companions', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'manual-card-tracker',
                name: 'Manual Card Tracker',
                category: 'tracker',
                execution: 'companion',
                companion: { trigger: 'manual', displayMode: 'card', feedback: { enabled: false, depth: 2 } },
            },
            { id: 'inline-tracker', name: 'Inline Tracker', category: 'tracker' },
            { id: 'note-companion', name: 'Note Companion', category: 'companion', execution: 'companion' },
        ]);

        // The startup migration never overrides choices the user saved.
        const trackerCompanion = store.getAgentById('manual-card-tracker');
        expect(store.applyTrackerCompanionAutoLoopDefaults(trackerCompanion)).toBe(false);
        expect(trackerCompanion.companion).toEqual(expect.objectContaining({
            trigger: 'manual',
            displayMode: 'card',
            feedback: { enabled: false, depth: 2 },
        }));

        // A deliberate conversion applies the whole loop.
        expect(store.applyTrackerCompanionAutoLoopDefaults(trackerCompanion, { force: true })).toBe(true);
        expect(trackerCompanion.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            rawPrompt: true,
            feedback: { enabled: true, depth: 2 },
        }));
        expect(store.applyTrackerCompanionAutoLoopDefaults(trackerCompanion, { force: true })).toBe(false);

        // Absent choices are filled without force.
        const bareTracker = { id: 'bare-tracker', name: 'Bare', category: 'tracker', execution: 'companion', companion: { maxTokens: 512 } };
        expect(store.applyTrackerCompanionAutoLoopDefaults(bareTracker)).toBe(true);
        expect(bareTracker.companion).toEqual(expect.objectContaining({ trigger: 'auto', rawPrompt: true, maxTokens: 512, feedback: expect.objectContaining({ enabled: true }) }));

        const lockedTracker = { id: 'locked-tracker', name: 'Locked', category: 'tracker', execution: 'companion', phaseLocked: true, companion: {} };
        expect(store.applyTrackerCompanionAutoLoopDefaults(lockedTracker)).toBe(false);

        expect(store.applyTrackerCompanionAutoLoopDefaults(store.getAgentById('inline-tracker'))).toBe(false);
        const noteCompanion = store.getAgentById('note-companion');
        expect(store.applyTrackerCompanionAutoLoopDefaults(noteCompanion)).toBe(false);
        expect(noteCompanion.companion.displayMode).toBe('panel');
    });

    test('normalizes the panel display mode for companion configs', async () => {
        const store = await importStore();

        expect(store.normalizeCompanionConfig({ displayMode: 'panel' }).displayMode).toBe('panel');
        expect(store.normalizeCompanionConfig({ displayMode: 'window' }).displayMode).toBe('panel');
        expect(store.normalizeCompanionConfig({}).minContextTokens).toBe(0);
        expect(store.normalizeCompanionConfig({ minContextTokens: 30000 }).minContextTokens).toBe(30000);
        expect(store.normalizeCompanionConfig({ minContextTokens: 500000 }).minContextTokens).toBe(200000);
    });

    test('keeps kept-note placement to the newest reply unless a known choice is saved', async () => {
        const store = await importStore();

        expect(store.normalizeCompanionConfig({}).chatHistoryPlacement).toBe('latest');
        expect(store.normalizeCompanionConfig({ chatHistoryPlacement: 'source' }).chatHistoryPlacement).toBe('source');
        expect(store.normalizeCompanionConfig({ chatHistoryPlacement: 'block' }).chatHistoryPlacement).toBe('block');
        expect(store.normalizeCompanionConfig({ chatHistoryPlacement: 'sideways' }).chatHistoryPlacement).toBe('latest');
    });

    test('keeps kept-note depth insertion blank unless a whole number is saved', async () => {
        const store = await importStore();

        expect(store.normalizeCompanionConfig({}).chatHistoryInsertDepth).toBeNull();
        expect(store.normalizeCompanionConfig({ chatHistoryInsertDepth: '5' }).chatHistoryInsertDepth).toBe(5);
        expect(store.normalizeCompanionConfig({ chatHistoryInsertDepth: 200 }).chatHistoryInsertDepth).toBe(99);
        expect(store.normalizeCompanionConfig({ chatHistoryInsertDepth: -1 }).chatHistoryInsertDepth).toBe(0);
        expect(store.normalizeCompanionConfig({ chatHistoryInsertDepth: 'abc' }).chatHistoryInsertDepth).toBeNull();
        expect(store.normalizeCompanionConfig({ chatHistoryInsertDepth: '' }).chatHistoryInsertDepth).toBeNull();
        expect(store.normalizeCompanionConfig({ chatHistoryInsertDepth: 3.7 }).chatHistoryInsertDepth).toBe(3);
    });

    test('grants context access defaults to companions while honoring explicit choices', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'opted-out-companion',
                name: 'Opted Out',
                category: 'companion',
                execution: 'companion',
                companion: { includeCharacterCard: false, includePersona: false, includeWorldInfo: false, includeAuthorsNote: false, includeSystemPrompt: false },
            },
            { id: 'fresh-companion', name: 'Fresh', category: 'companion', execution: 'companion' },
            { id: 'inline-agent', name: 'Inline', category: 'custom' },
        ]);

        // Stored explicit false survives normalization; absent keys pick up the new true defaults.
        const optedOut = store.getAgentById('opted-out-companion');
        expect(optedOut.companion.includeCharacterCard).toBe(false);
        expect(store.getAgentById('fresh-companion').companion).toEqual(expect.objectContaining({
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeAuthorsNote: true,
            includeSystemPrompt: true,
        }));

        // The migration must not undo an explicit opt-out: those choices decide what is sent to a model.
        expect(store.applyCompanionContextAccessDefaults(optedOut)).toBe(false);
        expect(optedOut.companion).toEqual(expect.objectContaining({
            includeCharacterCard: false,
            includePersona: false,
            includeWorldInfo: false,
            includeAuthorsNote: false,
            includeSystemPrompt: false,
        }));
        expect(store.applyCompanionContextAccessDefaults(store.getAgentById('inline-agent'))).toBe(false);

        // A record that never stored the keys picks up the defaults through normalisation; its own false stays.
        const bare = { id: 'bare-companion', name: 'Bare', category: 'companion', execution: 'companion', companion: { includePersona: false } };
        store.applyCompanionContextAccessDefaults(bare);
        expect(bare.companion).toEqual(expect.objectContaining({ includePersona: false, includeCharacterCard: true, includeHistory: true }));

        const locked = { id: 'locked-companion', name: 'Locked', category: 'companion', execution: 'companion', phaseLocked: true, companion: {} };
        expect(store.applyCompanionContextAccessDefaults(locked)).toBe(false);
        expect(store.applyCompanionPanelDisplayDefault({ ...locked, companion: { displayMode: 'card' } })).toBe(false);
    });

    test('moves card-mode companions into the panel once', async () => {
        const store = await importStore();
        store.loadAgents([
            { id: 'card-companion', name: 'Card Companion', category: 'companion', execution: 'companion', companion: { displayMode: 'card' } },
            { id: 'hidden-companion', name: 'Hidden Companion', category: 'companion', execution: 'companion', companion: { displayMode: 'hidden' } },
            { id: 'inline-agent', name: 'Inline', category: 'custom' },
        ]);

        const cardCompanion = store.getAgentById('card-companion');
        expect(store.applyCompanionPanelDisplayDefault(cardCompanion)).toBe(true);
        expect(cardCompanion.companion.displayMode).toBe('panel');
        expect(store.applyCompanionPanelDisplayDefault(cardCompanion)).toBe(false);

        const hiddenCompanion = store.getAgentById('hidden-companion');
        expect(store.applyCompanionPanelDisplayDefault(hiddenCompanion)).toBe(false);
        expect(hiddenCompanion.companion.displayMode).toBe('hidden');

        expect(store.applyCompanionPanelDisplayDefault(store.getAgentById('inline-agent'))).toBe(false);
    });

    test('matches agents to list tabs by phase and execution', async () => {
        const store = await importStore();
        const preAgent = { phase: 'pre' };
        const postAgent = { phase: 'post' };
        const bothAgent = { phase: 'both' };
        const companionAgent = { phase: 'post', execution: 'companion' };

        expect(store.agentMatchesListTab(preAgent, 'pre')).toBe(true);
        expect(store.agentMatchesListTab(preAgent, 'post')).toBe(false);
        expect(store.agentMatchesListTab(postAgent, 'post')).toBe(true);
        expect(store.agentMatchesListTab(bothAgent, 'pre')).toBe(true);
        expect(store.agentMatchesListTab(bothAgent, 'post')).toBe(true);
        expect(store.agentMatchesListTab(companionAgent, 'companion')).toBe(true);
        expect(store.agentMatchesListTab(companionAgent, 'post')).toBe(false);
        expect(store.agentMatchesListTab(preAgent, 'all')).toBe(true);
        expect(store.agentMatchesListTab(companionAgent, 'all')).toBe(true);
    });

    test('sorts agents into one list type each, with companions and unknown types kept apart', async () => {
        const store = await importStore();
        const tracker = { category: 'tracker', phase: 'pre' };
        const writing = { category: 'content', phase: 'post' };
        const trackerCompanion = { category: 'tracker', phase: 'post', execution: 'companion' };
        const unknown = { category: 'mystery', phase: 'pre' };

        expect(store.getAgentListKind(tracker)).toBe('tracker');
        expect(store.getAgentListKind(writing)).toBe('content');
        expect(store.getAgentListKind(trackerCompanion)).toBe('companion');
        expect(store.getAgentListKind(unknown)).toBe('custom');
        expect(store.agentMatchesListTab(tracker, 'tracker')).toBe(true);
        expect(store.agentMatchesListTab(trackerCompanion, 'tracker')).toBe(false);
        expect(store.agentMatchesListTab(trackerCompanion, 'companion')).toBe(true);
        expect(store.agentMatchesListTab(unknown, 'custom')).toBe(true);
        expect(store.agentMatchesListTab(writing, 'randomizer')).toBe(false);
    });

    test('resolves companion connection profiles through the dedicated default', async () => {
        const store = await importStore();
        store.setGlobalSettings({ connectionProfile: 'default-profile', companionConnectionProfile: 'cheap-profile' });

        expect(store.resolveCompanionConnectionProfile('agent-profile')).toBe('agent-profile');
        expect(store.resolveCompanionConnectionProfile('')).toBe('cheap-profile');
        expect(store.resolveConnectionProfile('')).toBe('default-profile');

        store.setGlobalSettings({ companionConnectionProfile: '' });
        expect(store.resolveCompanionConnectionProfile('')).toBe('default-profile');
    });

    test('keeps a separate Fix trackers connection, fallback list and time limit', async () => {
        const store = await importStore();
        expect(store.getGlobalSettings()).toEqual(expect.objectContaining({
            trackerRepairConnectionProfile: '',
            trackerRepairConnectionFallbacks: [],
            trackerRepairTimeoutSeconds: 180,
        }));

        store.setGlobalSettings({ trackerRepairTimeoutSeconds: '-4' });
        expect(store.getGlobalSettings().trackerRepairTimeoutSeconds).toBe(0);
        store.setGlobalSettings({ trackerRepairTimeoutSeconds: 99999 });
        expect(store.getGlobalSettings().trackerRepairTimeoutSeconds).toBe(3600);
        store.setGlobalSettings({ trackerRepairTimeoutSeconds: 'soon' });
        expect(store.getGlobalSettings().trackerRepairTimeoutSeconds).toBe(180);

        store.setGlobalSettings({ connectionFallbacks: ['usual'], companionConnectionFallbacks: ['cheap'], trackerRepairConnectionFallbacks: [] });
        expect(store.getAgentConnectionFallbacks({ execution: 'companion', trackerRepairRun: true }, '')).toEqual(['cheap']);
        store.setGlobalSettings({ trackerRepairConnectionFallbacks: [' repair ', 'repair', 'spare'] });
        expect(store.getGlobalSettings().trackerRepairConnectionFallbacks).toEqual(['repair', 'spare']);
        expect(store.getAgentConnectionFallbacks({ execution: 'companion', trackerRepairRun: true }, 'spare')).toEqual(['repair']);
        expect(store.getAgentConnectionFallbacks({ execution: 'companion' }, '')).toEqual(['cheap']);
    });

    test('keeps up to ten ordered fallback connections for each Agent kind', async () => {
        const store = await importStore();
        expect(store.getGlobalSettings()).toEqual(expect.objectContaining({ connectionFallbacks: [], companionConnectionFallbacks: [] }));

        const many = Array.from({ length: 12 }, (_, index) => `profile-${index}`);
        store.setGlobalSettings({
            connectionFallbacks: [' backup ', '', 'backup', 42, 'spare', ...many],
            companionConnectionFallbacks: 'not-a-list',
        });
        const { connectionFallbacks, companionConnectionFallbacks } = store.getGlobalSettings();
        expect(connectionFallbacks).toEqual(['backup', 'spare', ...many.slice(0, 8)]);
        expect(connectionFallbacks).toHaveLength(store.MAX_AGENT_FALLBACK_CONNECTIONS);
        expect(companionConnectionFallbacks).toEqual([]);

        store.setGlobalSettings({ connectionFallbacks: ['backup', 'spare'], companionConnectionFallbacks: ['cheap-backup', 'spare'] });
        expect(store.getAgentConnectionFallbacks({ execution: 'post' }, 'backup')).toEqual(['spare']);
        expect(store.getAgentConnectionFallbacks({ execution: 'companion' }, '')).toEqual(['cheap-backup', 'spare']);
        expect(store.getAgentConnectionFallbacks({ execution: 'companion' }, 'spare')).toEqual(['cheap-backup']);
    });

    test('restores the inline phase when converting a companion back', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'pre-gen-tracker',
            name: 'Pre Tracker',
            category: 'tracker',
            phase: 'pre',
            prompt: 'Track things.',
        }]);
        const agent = store.getAgentById('pre-gen-tracker');

        expect(store.convertAgentExecution(agent, 'companion')).toBe(true);
        expect(agent.phase).toBe('post');
        expect(agent.companion.inlinePhase).toBe('pre');

        expect(store.convertAgentExecution(agent, 'inline')).toBe(true);
        expect(agent.phase).toBe('pre');
    });

    test('refuses no-op and tool-agent execution conversions', async () => {
        const store = await importStore();
        store.loadAgents([
            { id: 'already-companion', name: 'Companion', category: 'companion', execution: 'companion' },
            { id: 'already-inline', name: 'Inline', category: 'custom' },
            { id: 'tool-agent', name: 'Tool', category: 'tool' },
        ]);

        expect(store.convertAgentExecution(store.getAgentById('already-companion'), 'companion')).toBe(false);
        expect(store.convertAgentExecution(store.getAgentById('already-inline'), 'inline')).toBe(false);
        expect(store.convertAgentExecution(store.getAgentById('tool-agent'), 'companion')).toBe(false);
        expect(store.convertAgentExecution(undefined, 'companion')).toBe(false);
    });

    test('preserves disabled Pathfinder summary tool toggles while normalizing agents', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'pathfinder-agent',
                name: 'Pathfinder',
                category: 'tool',
                sourceTemplateId: 'tpl-pathfinder',
                tools: [
                    { name: 'Pathfinder_Summarize', enabled: false },
                    { name: 'Pathfinder_Search', enabled: true },
                ],
            },
        ]);

        expect(store.getAgentById('pathfinder-agent').tools).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'Pathfinder_Summarize', enabled: false }),
            expect.objectContaining({ name: 'Pathfinder_Search', enabled: true }),
        ]));
    });

    test('preserves all deliberately added Pathfinder copies', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-pathfinder',
            name: 'Pathfinder',
            prompt: '',
            category: 'tool',
        }];
        const agents = [
            {
                id: 'keep-pathfinder',
                name: 'Pathfinder',
                prompt: '',
                category: 'tool',
                sourceTemplateId: 'tpl-pathfinder',
                author: 'Neconyan',
                tools: [{ name: 'Pathfinder_Search' }],
            },
            {
                id: 'duplicate-pathfinder',
                name: 'Pathfinder',
                prompt: '',
                category: 'tool',
                author: 'Neconyan',
                tools: [{ name: 'Pathfinder_Search' }],
            },
            {
                id: 'custom-locked-pathfinder',
                name: 'Pathfinder',
                prompt: '',
                category: 'tool',
                sourceTemplateId: 'tpl-pathfinder',
                author: 'Neconyan',
                phaseLocked: true,
                tools: [{ name: 'Pathfinder_Search' }],
            },
        ];

        expect(store.getRedundantBundledAgentDuplicateIds(agents, templates)).toEqual([]);
    });

    test('keeps an enabled same-template copy even when a fresh template copy exists', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-prose-polisher',
            name: 'Prose Polisher',
            prompt: 'new bundled wording',
            category: 'content',
        }];
        const agents = [
            {
                id: 'old-prose-polisher',
                name: 'Prose Polisher',
                prompt: 'old bundled wording',
                sourceTemplateId: 'tpl-prose-polisher',
                enabled: true,
            },
            {
                id: 'current-prose-polisher',
                name: 'Prose Polisher',
                prompt: 'new bundled wording',
                sourceTemplateId: 'tpl-prose-polisher',
                enabled: false,
            },
        ];

        expect(store.getRedundantBundledAgentDuplicateIds(agents, templates)).toEqual([]);
    });

    test('startup cleanup never deletes deliberately added agent copies', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-scene-tracker',
            name: 'Scene Tracker',
            prompt: 'bundled scene prompt',
            author: 'Neconyan',
            category: 'companion',
            execution: 'companion',
            version: 1,
        }];
        const base = {
            name: 'Scene Tracker',
            prompt: 'bundled scene prompt',
            author: 'Neconyan',
            category: 'companion',
            execution: 'companion',
            sourceTemplateId: 'tpl-scene-tracker',
            version: 1,
        };

        const enabledSecond = [
            { ...base, id: 'first-copy', enabled: false },
            { ...base, id: 'second-copy', enabled: true },
        ];
        expect(store.getRedundantBundledAgentDuplicateIds(enabledSecond, templates)).toEqual([]);
        expect(store.getBundledAgentLatestTemplatePlan(enabledSecond, templates).redundantIds).toEqual([]);

        const lockedFirst = [
            { ...base, id: 'first-copy', enabled: false, phaseLocked: true, prompt: 'my locked wording' },
            { ...base, id: 'second-copy', enabled: false },
        ];
        expect(store.getRedundantBundledAgentDuplicateIds(lockedFirst, templates)).toEqual([]);
        expect(store.getBundledAgentLatestTemplatePlan(lockedFirst, templates).redundantIds).toEqual([]);

        const favouriteSecond = [
            { ...base, id: 'first-copy', enabled: false },
            { ...base, id: 'second-copy', enabled: false, favorite: true },
        ];
        expect(store.getRedundantBundledAgentDuplicateIds(favouriteSecond, templates)).toEqual([]);

        const untouchedSeeds = [
            { ...base, id: 'first-copy', enabled: false },
            { ...base, id: 'second-copy', enabled: false },
        ];
        expect(store.getRedundantBundledAgentDuplicateIds(untouchedSeeds, templates)).toEqual([]);
        expect(store.getBundledAgentLatestTemplatePlan(untouchedSeeds, templates).redundantIds).toEqual([]);
    });

    test('refreshes saved bundled agents from the latest template while preserving runtime state', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-chatroom-companion',
            name: 'Chatroom',
            prompt: 'latest bundled prompt',
            author: 'Neconyan',
            category: 'companion',
            execution: 'companion',
            version: 2,
            companion: {
                trigger: 'auto',
                displayMode: 'panel',
                format: 'html',
                includeWorldInfo: true,
                maxTokens: 32000,
            },
            regexScripts: [{
                id: 'latest-renderer',
                scriptName: 'Latest renderer',
                findRegex: '/x/g',
                replaceString: 'y',
            }],
        }];
        const agents = [{
            id: 'saved-chatroom',
            name: 'Chatroom',
            prompt: 'old bundled prompt',
            author: 'Neconyan',
            category: 'companion',
            execution: 'companion',
            sourceTemplateId: 'tpl-chatroom-companion',
            version: 1,
            enabled: true,
            favorite: true,
            connectionProfile: 'sidecar-profile',
            modelOverride: 'small-model',
            injection: { order: 420 },
            companion: {
                trigger: 'manual',
                displayMode: 'card',
                format: 'markdown',
                includeWorldInfo: false,
                maxTokens: 2048,
            },
            regexScripts: [],
            settings: {
                chatroomStyle: 'reddit',
            },
        }];

        const plan = store.getBundledAgentLatestTemplatePlan(agents, templates);

        expect(plan.redundantIds).toEqual([]);
        expect(plan.updates).toHaveLength(1);
        expect(plan.updates[0].agent).toEqual(expect.objectContaining({
            id: 'saved-chatroom',
            name: 'Chatroom',
            prompt: 'latest bundled prompt',
            sourceTemplateId: 'tpl-chatroom-companion',
            enabled: true,
            favorite: true,
            connectionProfile: 'sidecar-profile',
            modelOverride: 'small-model',
            phaseLocked: false,
            settings: { chatroomStyle: 'reddit' },
        }));
        expect(plan.updates[0].agent.injection.order).toBe(420);
        expect(plan.updates[0].agent.companion).toEqual(expect.objectContaining({
            trigger: 'manual',
            displayMode: 'card',
            format: 'markdown',
            includeWorldInfo: false,
            maxTokens: 2048,
        }));
        expect(plan.updates[0].agent.regexScripts).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'latest-renderer' }),
        ]));
    });

    test('updates every unlocked outdated template copy without deleting any copy', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-relationship-lens-companion',
            name: 'Relationship Lens',
            prompt: 'latest relationship prompt',
            author: 'Neconyan',
            category: 'companion',
            execution: 'companion',
            version: 2,
            companion: {
                includeCharacterCard: true,
                includePersona: true,
                includeWorldInfo: true,
            },
        }];
        const agents = [
            {
                id: 'old-relationship-lens',
                name: 'Relationship Lens',
                prompt: 'stale relationship prompt',
                author: 'Neconyan',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-relationship-lens-companion',
                version: 1,
                enabled: true,
            },
            {
                id: 'duplicate-relationship-lens',
                name: 'Relationship Lens',
                prompt: 'another stale prompt',
                author: 'Neconyan',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-relationship-lens-companion',
                version: 1,
                enabled: false,
            },
            {
                id: 'locked-relationship-lens',
                name: 'Relationship Lens',
                prompt: 'custom locked prompt',
                author: 'Neconyan',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-relationship-lens-companion',
                version: 1,
                phaseLocked: true,
            },
        ];

        const plan = store.getBundledAgentLatestTemplatePlan(agents, templates);

        expect(plan.redundantIds).toEqual([]);
        expect(plan.updates).toHaveLength(2);
        expect(plan.updates.map(update => update.agent.id)).toEqual(['old-relationship-lens', 'duplicate-relationship-lens']);
        expect(plan.updates[0].agent.id).toBe('old-relationship-lens');
        expect(plan.updates[0].agent.prompt).toBe('latest relationship prompt');
        expect(plan.updates[0].agent.companion).toEqual(expect.objectContaining({
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
        }));
    });

    test('keeps same-version bundled copies without refreshing or deleting them', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-current-agent',
            name: 'Current Agent',
            prompt: 'current bundled prompt',
            author: 'Neconyan',
            category: 'companion',
            execution: 'companion',
            version: 2,
        }];
        const agents = [
            {
                id: 'current-agent',
                name: 'Current Agent',
                prompt: 'stale bundled prompt',
                author: 'Neconyan',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-current-agent',
                version: 2,
                enabled: true,
                settings: { runtimeState: 'preserve' },
            },
            {
                id: 'duplicate-current-agent',
                name: 'Current Agent',
                prompt: 'stale bundled prompt',
                author: 'Neconyan',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-current-agent',
                version: 2,
                enabled: false,
            },
        ];

        const plan = store.getBundledAgentLatestTemplatePlan(agents, templates);

        expect(plan.updates).toEqual([]);
        expect(plan.redundantIds).toEqual([]);
    });

    test('does not mark phase-locked same-template duplicates redundant', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-prose-polisher',
            name: 'Prose Polisher',
            prompt: 'new bundled wording',
            category: 'content',
        }];
        const agents = [
            {
                id: 'old-locked-prose-polisher',
                name: 'Prose Polisher',
                prompt: 'old bundled wording',
                sourceTemplateId: 'tpl-prose-polisher',
                phaseLocked: true,
            },
            {
                id: 'current-prose-polisher',
                name: 'Prose Polisher',
                prompt: 'new bundled wording',
                sourceTemplateId: 'tpl-prose-polisher',
            },
        ];

        expect(store.getRedundantBundledAgentDuplicateIds(agents, templates)).toEqual([]);
    });

    test('matches bundled template snapshots after template prompt wording changes', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-achievements-tracker',
            name: 'Achievements Tracker',
            prompt: 'new bundled wording',
            author: 'Purachina',
            category: 'tracker',
        }];

        const agent = {
            id: 'saved-achievements',
            name: 'Achievements Tracker',
            prompt: 'old bundled wording',
            author: 'Purachina',
            category: 'tracker',
        };

        expect(store.findTemplateForAgentSnapshot(agent, templates)?.id).toBe('tpl-achievements-tracker');
    });

    test('normalizes legacy bundled tracker copies with stale categories', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'saved-status',
                name: 'Saved Status',
                category: 'custom',
                sourceTemplateId: 'tpl-status-tracker',
                enabled: true,
            },
            {
                id: 'saved-scene',
                name: 'Scene Tracker',
                category: 'custom',
                enabled: true,
            },
        ]);

        expect(store.getAgentById('saved-status').category).toBe('tracker');
        expect(store.getAgentById('saved-scene').category).toBe('tracker');
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['saved-status', 'saved-scene']);
    });

    test('considers pre-phase extract trackers repairable', async () => {
        const store = await importStore();

        expect(store.isTrackerFixAgent({
            category: 'tracker',
            phase: 'pre',
            postProcess: {
                enabled: true,
                type: 'extract',
            },
        })).toBe(true);
        expect(store.isTrackerFixAgent({
            category: 'tracker',
            phase: 'pre',
            postProcess: {
                enabled: false,
                type: 'extract',
            },
        })).toBe(false);
        expect(store.isTrackerFixAgent({
            category: 'tracker',
            phase: 'pre',
            postProcess: {
                enabled: true,
                type: 'append',
            },
        })).toBe(false);
    });

    test('keeps prompt-changed custom snapshots from matching bundled templates', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-scene-tracker',
            name: 'Scene Tracker',
            prompt: 'new scene wording',
            author: 'Purachina',
            category: 'tracker',
        }];

        const agent = {
            id: 'custom-scene',
            name: 'Scene Tracker',
            prompt: 'custom scene wording',
            author: 'Someone Else',
            category: 'tracker',
        };

        expect(store.findTemplateForAgentSnapshot(agent, templates)).toBeNull();
    });

    test('recognises bundled agents saved with the old SillyBunny credit', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-scene-tracker',
            name: 'Scene Tracker',
            prompt: 'new scene wording',
            author: 'Neconyan',
            category: 'tracker',
        }];

        expect(store.findTemplateForAgentSnapshot({
            id: 'saved-scene',
            name: 'Scene Tracker',
            prompt: 'old scene wording',
            author: 'SillyBunny',
            category: 'tracker',
        }, templates)?.id).toBe('tpl-scene-tracker');
        expect(store.isBundledPathfinderAgentSnapshot({
            name: 'Pathfinder',
            category: 'tool',
            prompt: '',
            author: 'SillyBunny',
        })).toBe(true);
    });

    test('rewrites old bundled credits in one library write', () => {
        const source = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/index.js', import.meta.url), 'utf8');
        const start = source.indexOf('async function migrateBundledTemplateMetadataToSavedAgents()');
        const body = source.slice(start, source.indexOf('\n}\n', start));

        expect(body).toContain('await saveAgentBatch(changes, \'Bundled agent credits\');');
        expect(body).not.toContain('saveAgent(');
    });

    test('moves only the untouched old Parallel prompt to the "Person: thing" wording', async () => {
        const { getStringHash } = await import('../public/scripts/macro-primitives.js');
        const source = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/index.js', import.meta.url), 'utf8');
        const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/parallel-tracker.json', import.meta.url), 'utf8'));
        const legacy = source.match(/LEGACY_PARALLEL_TRACKER_PROMPT = Object\.freeze\(\{ templateId: '([^']+)', hash: (\d+), length: (\d+) \}\)/);
        const start = source.indexOf('async function migrateLegacyParallelTrackerPromptToSavedAgents()');
        const body = source.slice(start, source.indexOf('\n}\n', start));
        const initialisation = source.slice(source.indexOf('async function finishAgentLibraryInitialization()'), source.indexOf('async function retryAgentSetupLoading'));

        expect(legacy?.[1]).toBe(template.id);
        expect(getStringHash(template.prompt) === Number(legacy[2]) && template.prompt.length === Number(legacy[3])).toBe(false);
        expect(body).toContain('getStringHash(prompt) !== LEGACY_PARALLEL_TRACKER_PROMPT.hash');
        expect(body).toContain('await saveAgentBatch(changes, \'Parallel tracker prompt\');');
        expect(body).not.toContain('saveAgent(');
        expect(initialisation).toContain('await migrateLegacyParallelTrackerPromptToSavedAgents()');
    });
});

describe('legacy kit migration keeps its source until every write is acknowledged', () => {
    test('index.js only deletes the legacy groups after a successful migration', () => {
        const source = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/index.js', import.meta.url), 'utf8');
        const persist = source.slice(source.indexOf('function persistExtensionState()'), source.indexOf('function restoreAutoSeededTemplateIds'));
        expect(persist).toMatch(/if \(legacyGroupsRetired\) \{\s*delete extension_settings\.inChatAgents\.groups;/);
        const migration = source.slice(source.indexOf('async function migrateStoredLegacyGroups()'), source.indexOf('function hasMatchingAgentSnapshot'));
        expect(migration.indexOf('await migrateLegacyGroups(saved.groups)')).toBeLessThan(migration.indexOf('legacyGroupsRetired = true'));
        const initialisation = source.slice(source.indexOf('async function finishAgentLibraryInitialization()'), source.indexOf('async function retryAgentSetupLoading'));
        expect(initialisation.indexOf('if (getAgentLibraryErrors().length)')).toBeLessThan(initialisation.indexOf('await migrateStoredLegacyGroups()'));
    });
});

describe('imports, kits and reorders are safe to fail', () => {
    let extensionSettings;

    async function importStore() {
        jest.resetModules();
        let counter = 0;
        extensionSettings = {};

        await jest.unstable_mockModule('../public/script.js', () => ({
            getRequestHeaders: jest.fn(() => ({})),
            saveSettingsDebounced: jest.fn(),
            saveSettings: jest.fn(async () => true),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({
            extension_settings: extensionSettings,
            getContext: jest.fn(() => ({ groupId: null })),
        }));
        await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
            regexFromString: jest.fn(value => new RegExp(String(value ?? ''))),
            uuidv4: jest.fn(() => `new-id-${++counter}`),
        }));

        return await import('../public/scripts/extensions/in-chat-agents/agent-store.js');
    }

    function mockFetch({ failOn = () => false, initial = [] } = {}) {
        const calls = [];
        const agents = new Map(initial.map(agent => [agent.id, structuredClone(agent)]));
        const presets = new Map();
        globalThis.fetch = jest.fn(async (url, request) => {
            const body = JSON.parse(request.body);
            calls.push({ url, body });
            if (failOn(url, body)) return { ok: false };
            if (url === '/api/settings/get') return { ok: true, json: async () => ({ inChatAgents: [...agents.values()] }) };
            const collection = url.includes('/presets/') ? presets : agents;
            if (url.endsWith('/save')) collection.set(body.id, structuredClone(body));
            if (url.endsWith('/delete')) collection.delete(body.id);
            return { ok: true, json: async () => body };
        });
        return calls;
    }

    beforeEach(() => {
        delete globalThis.fetch;
    });

    test('a pack with a malformed later entry writes nothing', async () => {
        const store = await importStore();
        store.loadAgents([]);
        const calls = mockFetch();

        await expect(store.importAgents({
            format: 'neconyan-inchat-agents',
            version: 1,
            agents: [
                { id: 'a', name: 'A', prompt: 'prompt a' },
                'not an agent',
            ],
        })).rejects.toThrow('Agent 2 in the pack is not an object');

        expect(calls.filter(call => call.url.endsWith('/save'))).toHaveLength(0);
        expect(store.getAgents()).toHaveLength(0);
    });

    test('an unsupported pack version is rejected before any write', async () => {
        const store = await importStore();
        store.loadAgents([]);
        const calls = mockFetch();

        await expect(store.importAgents({
            format: 'neconyan-inchat-agents',
            version: 2,
            agents: [{ id: 'a', name: 'A', prompt: 'prompt a' }],
        })).rejects.toThrow('Unsupported agent pack version: 2');
        expect(calls).toHaveLength(0);
    });

    test('imported agents start paused and keep their links to each other', async () => {
        const store = await importStore();
        store.loadAgents([]);
        mockFetch();

        const imported = await store.importAgents({
            format: 'neconyan-inchat-agents',
            agents: [
                {
                    id: 'old-tracker',
                    name: 'Tracker',
                    prompt: 'track things',
                    enabled: true,
                    execution: { mode: 'companion' },
                    companion: { batchAgentIds: ['old-notes'], dependencies: ['old-notes', 'outside-pack'] },
                },
                {
                    id: 'old-notes',
                    name: 'Notes',
                    prompt: 'take notes',
                    enabled: true,
                    execution: { mode: 'companion' },
                    companion: { contextRecipientAgentIds: ['old-tracker'] },
                    conditions: { companionOutputTargetAgentIds: ['old-tracker'] },
                },
            ],
        });

        const [trackerId, notesId] = imported.map(agent => agent.id);
        expect(trackerId).not.toBe('old-tracker');
        expect(notesId).not.toBe('old-notes');
        expect(trackerId).not.toBe(notesId);
        expect(imported.every(agent => agent.enabled === false)).toBe(true);
        expect(imported[0].companion.batchAgentIds).toEqual([notesId]);
        expect(imported[0].companion.dependencies).toEqual([notesId, 'outside-pack']);
        expect(imported[1].companion.contextRecipientAgentIds).toEqual([trackerId]);
        expect(imported[1].conditions.companionOutputTargetAgentIds).toEqual([trackerId]);
        expect(store.getAgents().filter(agent => agent.enabled)).toHaveLength(0);
    });

    test('reference lists keep case-sensitive, untruncated ids', async () => {
        const store = await importStore();
        const longId = 'setup-' + 'x'.repeat(200);
        const ids = store.normalizeStringIdList(['Agent-A', 'agent-a', longId, ' Agent-A ']);
        expect(ids).toEqual(['Agent-A', 'agent-a', longId]);
    });

    test('a failed reorder save leaves the live order untouched', async () => {
        const store = await importStore();
        const initial = [
            { id: 'first', name: 'First', prompt: 'p', injection: { order: 10 } },
            { id: 'second', name: 'Second', prompt: 'p', injection: { order: 20 } },
        ];
        store.loadAgents(initial);
        mockFetch({ initial, failOn: url => url === '/api/in-chat-agents/save' });

        await expect(store.reorderAgentsIntoOrderSlots(['second', 'first'])).rejects.toThrow();

        expect(store.getAgentById('first').injection.order).toBe(10);
        expect(store.getAgentById('second').injection.order).toBe(20);
    });

    test('only the clean-up the app does by itself skips the Litterbox', async () => {
        const store = await importStore();
        const initial = ['duplicate', 'chosen', 'refused'].map(id => ({ id, name: id, prompt: 'p' }));
        store.loadAgents(initial);
        store.loadCustomGroups([{ id: 'kit-1', name: 'Kit' }]);
        const calls = mockFetch({ initial, failOn: (url, body) => url === '/api/in-chat-agents/delete' && body.id === 'refused' });

        await store.deleteAgent('duplicate');
        await store.deleteAgentBatch(['chosen']);
        await store.deleteGroup('kit-1');
        const deletes = calls.filter(call => /in-chat-agents\/(groups\/)?delete$/.test(call.url)).map(call => call.body);
        expect(deletes).toEqual([{ id: 'duplicate', disposal: 'internal' }, { id: 'chosen' }, { id: 'kit-1' }]);
    });

    test('a delete of several agents that fails saves the deleted ones back exactly', async () => {
        const store = await importStore();
        const initial = ['first', 'refused'].map(id => ({ id, name: id, prompt: 'p' }));
        store.loadAgents(initial);
        const before = structuredClone(store.getAgents());
        const calls = mockFetch({ initial: before, failOn: (url, body) => url === '/api/in-chat-agents/delete' && body.id === 'refused' });

        await expect(store.deleteAgentBatch(['first', 'refused'])).rejects.toThrow();

        expect(store.getAgents()).toEqual(before);
        // The server removes its Litterbox copy only for a record equal to the deleted one.
        expect(calls.filter(call => call.url === '/api/in-chat-agents/save').map(call => call.body)).toEqual([before[0]]);
    });

    test('Undo is offered for the agents of a delete only once all of them are gone', async () => {
        const store = await importStore();
        const initial = ['first', 'second'].map(id => ({ id, name: id, prompt: 'p' }));
        store.loadAgents(initial);
        store.loadCustomGroups([{ id: 'kit-1', name: 'Kit' }]);
        const move = { request: { batch: 'together' }, note: jest.fn() };
        const before = structuredClone(store.getAgents());
        mockFetch({ initial: before, failOn: (url, body) => url === '/api/in-chat-agents/delete' && body.id === 'second' });
        await expect(store.deleteAgentBatch(['first', 'second'], { move })).rejects.toThrow();
        expect(move.note).not.toHaveBeenCalled();

        const calls = mockFetch({ initial: before });
        expect(await store.deleteAgentBatch(['first', 'second'], { move })).toBe(true);
        expect(await store.deleteGroup('kit-1', { move })).toBe(true);
        const deletes = ['first', 'second', 'kit-1'].map(id => ({ id, batch: 'together' }));
        expect(calls.filter(call => /in-chat-agents\/(groups\/)?delete$/.test(call.url)).map(call => call.body)).toEqual(deletes);
        expect(move.note.mock.calls.map(([answer]) => answer)).toEqual(deletes);
    });

    test('an agent from the Litterbox is switched on only where it was on, and nobody else changes', async () => {
        const store = await importStore();
        store.loadAgents([{ id: 'other', name: 'Other', prompt: 'p' }], { account: 'alice' });
        store.setGlobalSettings({ enabledAgentIdsByChatType: { individual: ['other'], group: ['other'] } });
        const records = [{ id: 'back', name: 'Back', prompt: 'p' }, { id: 'other', name: 'Changed elsewhere', prompt: 'p' }];
        globalThis.fetch = jest.fn(async () => ({ ok: true, headers: new Headers({ 'X-Neconyan-Account': 'alice' }), json: async () => ({ records }) }));
        await store.adoptRestoredAgent('back', ['group']);
        await store.adoptRestoredAgent('back', ['group']);
        expect(store.getAgents().map(agent => agent.name)).toEqual(['Other', 'Back']);
        expect(extensionSettings.inChatAgents.globalSettings.enabledAgentIdsByChatType).toEqual({ individual: ['other'], group: ['other', 'back'] });
    });

    test('an agent restored before the library is loaded leaves the other saved settings alone', async () => {
        const store = await importStore();
        const saved = { connectionProfile: 'mine', enabledAgentIdsByChatType: { individual: ['other'], group: [] } };
        extensionSettings.inChatAgents = { globalSettings: structuredClone(saved) };
        await store.adoptRestoredAgent('back', ['individual']);
        expect(extensionSettings.inChatAgents.globalSettings).toEqual({ ...saved, enabledAgentIdsByChatType: { individual: ['other', 'back'], group: [] } });
    });

    test('a kit only appears locally once the server accepts it', async () => {
        const store = await importStore();
        store.loadCustomGroups([]);
        mockFetch({ failOn: url => url.endsWith('/groups/save') });

        await expect(store.saveGroup({ id: 'kit-1', name: 'Kit' })).rejects.toThrow('Failed to save group');
        expect(store.getCustomGroups()).toHaveLength(0);

        mockFetch();
        await store.saveGroup({ id: 'kit-1', name: 'Kit' });
        expect(store.getCustomGroups().map(group => group.id)).toEqual(['kit-1']);
    });

    test('a saved kit listing a renamed template keeps it once under its current id', async () => {
        const store = await importStore();
        store.loadCustomGroups([{ id: 'kit-old', name: 'Kit', agentTemplateIds: ['tpl-the-ledger', 'tpl-the-census', 'tpl-the-tally'] }]);
        expect(store.getCustomGroups()[0].agentTemplateIds).toEqual(['tpl-the-tally', 'tpl-the-census']);
    });

    test('deleting a kit waits for its pending save so it cannot come back', async () => {
        const store = await importStore();
        store.loadCustomGroups([]);
        const persisted = new Map();
        let finishSave;
        let started;
        const saving = new Promise(resolve => { started = resolve; });
        globalThis.fetch = jest.fn(async (url, request) => {
            const body = JSON.parse(request.body);
            if (url.endsWith('/groups/save')) {
                await new Promise(resolve => { finishSave = resolve; started(); });
                persisted.set(body.id, body);
            } else {
                persisted.delete(body.id);
            }
            return { ok: true };
        });

        const pending = store.saveGroup({ id: 'kit-2', name: 'Kit two' });
        await saving;
        const deletion = store.deleteGroup('kit-2');
        finishSave();
        await pending;
        await deletion;

        expect(persisted.has('kit-2')).toBe(false);
        expect(store.getCustomGroups()).toHaveLength(0);
    });
});
