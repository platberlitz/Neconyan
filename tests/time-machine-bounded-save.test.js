import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { getExcludedCompanionPromptIds } from '../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { createSettingsSaveRecovery, resendWhileUnreachable } from '../public/scripts/settings-save-retry.js';
import { isAgentRecordId } from '../public/scripts/extensions/in-chat-agents/setup-presets.js';

// Run the real save, adoption and conflict-recovery bodies against a small host fixture.
const source = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const MODULE_NAME = 'NeconyanCardTimeMachine';
const exported = name => source.match(new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}`))[0].replace('export ', '');
const local = name => source.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`))[0];
const utils = readFileSync(new URL('../public/scripts/utils.js', import.meta.url), 'utf8');
const runtimeSource = [
    'const debounceMap = new WeakMap();',
    ...['debounce', 'cancelDebounce'].map(name => utils.match(new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}`))[0].replace('export ', '')),
    source.match(/const scheduleSettingsSave = [\s\S]*?saveSettingsDebounced\.cancel = [^\n]+/)[0].replace('export const saveSettingsDebounced', 'globalThis.saveSettingsDebounced'),
    exported('adoptServerSettingsWrite'),
    exported('registerSamePageServerWriteRecovery'),
    local('consumeRecentSamePageWrite'),
    local('recoverSamePageSettingsConflict'),
    local('saveSettingsInner'),
    local('checkGenerationSettingsSaved'),
    exported('getActiveGenerationAcknowledgement'),
    local('matchesLiveGenerationSettings'),
    local('acknowledgeGenerationSettings'),
    local('runAcknowledgedGeneration'),
    ...['quiet', 'raw'].map(kind => `const ${kind}Prepare = ${source.match(new RegExp(`runAcknowledgedGeneration\\(client, '${kind}-generation',[\\s\\S]*?prepareInput: (async \\(body, force\\) => [\\s\\S]*?),\\n            \\}\\);`))[1]}; globalThis.${kind}Prepare = ${kind}Prepare;`),
    source.match(/export async function saveSettings\([\s\S]*?\n\}/)[0].replace('export ', ''),
].join('\n');

function runtime({ version = 8, revision = 4, wait = 1000 } = {}) {
    const context = {
        account: 'alice',
        settingsSaveQueue: Promise.resolve(),
        settingsLoadRevision: 0,
        pendingSettingsAcknowledgements: 0,
        accountImportSettingsPause: null,
        settingsConflictReloadRequired: false,
        settingsConflictPromptDismissed: false,
        settingsReady: true,
        samePageServerWriteRecovery: null,
        recentSamePageServerWrite: null,
        SAME_PAGE_WRITE_WAIT_MS: wait,
        lastServerSettingsVersion: version,
        lastServerSettingsRevision: revision,
        acknowledgedGenerationSettings: { account: 'alice', settingsRevision: revision, controls: {} },
        lastSavedSettings: null,
        settingsMutationRevision: 0,
        downloadedSettings: null,
        settings: {},
        fetch: jest.fn(),
        compressRequest: async request => request,
        getCurrentUserHandle: () => context.account,
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        promptSettingsConflictReload: jest.fn(async () => {}),
        DEFAULT_SAVE_EDIT_TIMEOUT: 1000,
        console: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
        toastr: { error: jest.fn() },
        t: strings => strings[0],
        saveFailureKind: () => 'server',
        resendWhileUnreachable,
        settingsSaveRecovery: createSettingsSaveRecovery({ getAccount: () => context.account, save: async () => {} }),
        settingsSaveFailureMessage: kind => `Settings save failed (${kind})`,
        eventSource: { emit: jest.fn(async () => {}) },
        event_types: { SETTINGS_UPDATED: 'settings_updated' },
        normalizeSettingsVersion: value => {
            const number = Number(value);
            return Number.isSafeInteger(number) && number >= 0 ? number : 0;
        },
        normalizeSettingsRevision: value => {
            const number = Number(value);
            return Number.isSafeInteger(number) && number >= 0 ? number : 0;
        },
        generationSettingsSnapshot: settings => ({ effort: settings.oai_settings?.reasoning_effort }),
        rememberSavedSettings: () => ({ account: 'alice', body: 'accepted', acknowledgement: null }),
        matchesDownloadedSettings: () => false,
        captureActiveGenerationSelection: () => ({}),
        chatSettingsForSave: settings => settings,
        saveChatConditional: jest.fn(async () => {}),
        getWorldInfoSettings: () => ({}),
        extension_settings: {},
        buildSettingsPayloadExtensionSettings: () => structuredClone(context.extension_settings),
        accountStorage: { getState: () => ({}) },
        TempResponseLength: { isCustomized: () => false, restore: jest.fn() },
        firstRun: false,
        currentVersion: 'test',
        name1: 'User',
        active_character: '',
        active_group: '',
        user_avatar: '',
        amount_gen: 1,
        max_context: 1,
        main_api: 'openai',
        textgen_settings: {},
        swipes: false,
        horde_settings: {},
        power_user: {},
        tags: [],
        tag_map: {},
        nai_settings: {},
        kai_settings: {},
        oai_settings: {},
        background_settings: {},
        proxies: [],
        selected_proxy: null,
        custom_endpoint_presets: [],
        selected_custom_endpoint_preset: null,
        AbortController,
        setTimeout,
        clearTimeout,
    };
    runInNewContext(runtimeSource, context);
    return context;
}

const conflict = (extra = {}) => ({ status: 409, json: async () => ({ error: 'settings_conflict', version: 9, ...extra }) });
const success = (version = 10, settingsRevision = 6) => ({ ok: true, status: 200, json: async () => ({ version, settingsRevision }) });

function withBodies(context, responses) {
    const bodies = [];
    context.fetch = jest.fn(async (_url, options) => {
        bodies.push(JSON.parse(options.body));
        return responses.shift();
    });
    return bodies;
}

function companionPreferenceRuntime() {
    const context = runtime();
    context.CONVERSATION_STORE_KEY = 'neconyan_conversation';
    context.getExcludedCompanionPromptIds = getExcludedCompanionPromptIds;
    context.isAgentRecordId = isAgentRecordId;
    context.storageContext = { account: null, isCurrent: () => true };
    context.extension_settings = { neconyan_conversation: { native: true }, inChatAgents: { globalSettings: { enabled: true } } };
    const store = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/agent-store.js', import.meta.url), 'utf8');
    runInNewContext([
        ...['buildSettingsPayloadExtensionSettings', 'rememberSavedSettings', 'matchesDownloadedSettings'].map(local),
        ...['isCompanionPromptExcluded', 'writeExcludedCompanionPromptIds', 'setCompanionPromptExcluded'].map(name => store.match(new RegExp(`(?:export )?(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`))[0].replace('export ', '')),
    ].join('\n'), context);
    return context;
}

describe('queued companion prompt settings', () => {
    test.each([true, false])('isolates a pending preference from live settings and ordinary saves when acknowledged=%s', async acknowledged => {
        const context = companionPreferenceRuntime();
        const reached = Promise.withResolvers();
        const release = Promise.withResolvers();
        const bodies = [];
        const notified = [];
        context.eventSource.emit.mockImplementation(async () => { notified.push(context.isCompanionPromptExcluded('tracker')); });
        context.fetch = jest.fn(async (_url, options) => {
            bodies.push(JSON.parse(options.body));
            if (bodies.length === 1) {
                reached.resolve();
                await release.promise;
                return acknowledged ? success(9, 5) : { ok: false, status: 500, json: async () => ({}) };
            }
            return success();
        });
        const outcome = context.setCompanionPromptExcluded('tracker', true).then(
            value => ({ value }),
            error => ({ message: error.message }),
        );
        await reached.promise;
        expect(context.isCompanionPromptExcluded('tracker')).toBe(false);
        expect(bodies[0].extension_settings).not.toHaveProperty('neconyan_conversation');
        expect(bodies[0].extension_settings.inChatAgents.excludedCompanionPromptIds).toEqual(['tracker']);
        context.extension_settings.inChatAgents = { ...context.extension_settings.inChatAgents, globalSettings: { enabled: false } };
        const ordinary = context.saveSettings(0, { returnResult: true });
        release.resolve();
        await expect(outcome).resolves.toEqual(acknowledged
            ? { value: true }
            : { message: 'Could not save this companion’s chat prompt setting. Try again.' });
        await expect(ordinary).resolves.toBe(true);
        expect(context.isCompanionPromptExcluded('tracker')).toBe(acknowledged);
        expect(bodies[1].extension_settings.inChatAgents).toEqual({
            globalSettings: { enabled: false },
            ...(acknowledged ? { excludedCompanionPromptIds: ['tracker'] } : {}),
        });
        expect(notified).toEqual(acknowledged ? [true, true] : [false]);
    });

    test('two queued owners merge, unchanged values skip saves and the last removal drops the key', async () => {
        const context = companionPreferenceRuntime();
        const bodies = withBodies(context, [success(9, 5), success(10, 6), success(11, 7), success(12, 8)]);
        await expect(context.setCompanionPromptExcluded('tracker', false)).resolves.toBe(false);
        expect(context.extension_settings.inChatAgents).not.toHaveProperty('excludedCompanionPromptIds');
        await expect(Promise.all([
            context.setCompanionPromptExcluded('tracker', true),
            context.setCompanionPromptExcluded('companion', true),
        ])).resolves.toEqual([true, true]);
        await expect(context.setCompanionPromptExcluded('tracker', true)).resolves.toBe(false);
        await context.setCompanionPromptExcluded('tracker', false);
        await context.setCompanionPromptExcluded('companion', false);
        expect(bodies.map(body => body.extension_settings.inChatAgents.excludedCompanionPromptIds)).toEqual([
            ['tracker'], ['tracker', 'companion'], ['companion'], undefined,
        ]);
        expect(context.extension_settings.inChatAgents).toEqual({ globalSettings: { enabled: true } });
    });

    test('a proven same-page conflict rebuilds the patched body from current settings', async () => {
        const context = companionPreferenceRuntime();
        const recover = jest.fn(async () => {
            expect(context.isCompanionPromptExcluded('tracker')).toBe(false);
            expect(context.adoptServerSettingsWrite({ account: 'alice', previousVersion: 8, previousSettingsRevision: 4, version: 9, settingsRevision: 5 })).toBe(true);
            context.extension_settings.inChatAgents.globalSettings.enabled = false;
            return { account: 'alice', previousSettingsRevision: 4, version: 9, settingsRevision: 5 };
        });
        context.registerSamePageServerWriteRecovery({ account: 'alice', recover });
        const bodies = withBodies(context, [conflict(), success()]);
        await expect(context.setCompanionPromptExcluded('tracker', true)).resolves.toBe(true);
        expect(bodies.map(body => body.extension_settings.inChatAgents)).toEqual([
            { globalSettings: { enabled: true }, excludedCompanionPromptIds: ['tracker'] },
            { globalSettings: { enabled: false }, excludedCompanionPromptIds: ['tracker'] },
        ]);
        expect(context.eventSource.emit).toHaveBeenCalledTimes(1);
    });

    test.each(['accepted', 'downloaded'])('acknowledges an equal %s body without uploading it', async source => {
        const warmContext = companionPreferenceRuntime();
        const bodies = withBodies(warmContext, [success(9, 5)]);
        await warmContext.setCompanionPromptExcluded('tracker', true);
        const context = companionPreferenceRuntime();
        const body = JSON.stringify(bodies[0]);
        if (source === 'accepted') context.lastSavedSettings = { account: 'alice', body, acknowledgement: context.acknowledgedGenerationSettings };
        else context.downloadedSettings = { account: 'alice', version: 8, settingsRevision: 4, text: body };
        await expect(context.setCompanionPromptExcluded('tracker', true)).resolves.toBe(true);
        expect(context.isCompanionPromptExcluded('tracker')).toBe(true);
        expect(context.fetch).not.toHaveBeenCalled();
    });

    test.each(['invalid acknowledgement', 'settings replaced', 'unproven conflict'])('leaves the saved preference intact after %s', async failure => {
        const context = companionPreferenceRuntime();
        context.fetch = jest.fn(async () => {
            if (failure === 'unproven conflict') return conflict();
            if (failure === 'settings replaced') {
                context.settingsLoadRevision++;
                context.extension_settings.inChatAgents = { globalSettings: { replaced: true } };
            }
            return failure === 'settings replaced' ? success() : success(8, 4);
        });
        await expect(context.setCompanionPromptExcluded('tracker', true)).rejects.toThrow('Could not save');
        expect(context.isCompanionPromptExcluded('tracker')).toBe(false);
        expect(context.extension_settings.inChatAgents).toEqual(failure === 'settings replaced'
            ? { globalSettings: { replaced: true } }
            : { globalSettings: { enabled: true } });
        expect(context.eventSource.emit).not.toHaveBeenCalled();
        expect(context.fetch).toHaveBeenCalledTimes(1);
    });
});

describe('settings saves before generation', () => {
    test('the skip path does not restore the old acknowledgement after adopting a server write', async () => {
        const context = runtime();
        context.lastSavedSettings = { account: 'alice', revision: 0, acknowledgement: context.acknowledgedGenerationSettings };
        const bodies = withBodies(context, [success()]);
        expect(context.adoptServerSettingsWrite({ account: 'alice', previousVersion: 8, previousSettingsRevision: 4, version: 9, settingsRevision: 5 })).toBe(true);
        await expect(context.saveSettings(0, { returnResult: true, skipIfUnchanged: true })).resolves.toBe(true);
        expect(bodies[0]._settingsRevision).toBe(5);
        expect(context.acknowledgedGenerationSettings.settingsRevision).toBe(6);
    });

    test('force writes even with a matching revision and cancels the pending debounced save', async () => {
        jest.useFakeTimers();
        try {
            const context = runtime();
            const bodies = withBodies(context, [success()]);
            context.saveSettingsDebounced();
            context.lastSavedSettings = { account: 'alice', revision: context.settingsMutationRevision, acknowledgement: context.acknowledgedGenerationSettings };
            await expect(context.saveSettings(0, { returnResult: true, skipIfUnchanged: true, force: true })).resolves.toBe(true);
            await jest.runAllTimersAsync();
            expect(bodies).toHaveLength(1);
            expect(context.acknowledgedGenerationSettings.settingsRevision).toBe(6);
        } finally {
            jest.useRealTimers();
        }
    });

    test('cancelDebounce on the public wrapper cancels the pending settings write', async () => {
        jest.useFakeTimers();
        try {
            const context = runtime();
            context.fetch.mockResolvedValue(success());
            context.saveSettingsDebounced();
            expect(jest.getTimerCount()).toBe(1);
            context.cancelDebounce(context.saveSettingsDebounced);
            expect(jest.getTimerCount()).toBe(0);
            await jest.runAllTimersAsync();
            expect(context.fetch).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    test('a generation control changed in memory without a save request is saved before generating', async () => {
        const context = runtime();
        context.lastSavedSettings = { account: 'alice', revision: context.settingsMutationRevision, acknowledgement: context.acknowledgedGenerationSettings };
        context.oai_settings.reasoning_effort = 'high';
        const bodies = withBodies(context, [success()]);
        await expect(context.rawPrepare({ prompt: 'A prompt' }, false)).resolves.toEqual({ prompt: 'A prompt', acknowledgement: { account: 'alice', settingsRevision: 6 } });
        expect(bodies).toHaveLength(1);
        expect(bodies[0].oai_settings.reasoning_effort).toBe('high');
    });

    test('an acknowledgement that never matches the live settings stops after three saves with a refusal code', async () => {
        const context = runtime();
        context.fetch = jest.fn(async () => {
            const saves = context.fetch.mock.calls.length;
            context.oai_settings.reasoning_effort = `moving-${saves}`;
            return success(9 + saves, 5 + saves);
        });
        context.oai_settings.reasoning_effort = 'high';
        await expect(context.rawPrepare({ prompt: 'A prompt' }, false)).rejects.toMatchObject({
            code: 'active_settings_ack_required', message: 'Save the active connection settings before generating a reply.',
        });
        expect(context.fetch).toHaveBeenCalledTimes(3);
    });

    const refusal = Object.assign(new Error('The active connection settings are not acknowledged.'), {
        status: 409, code: 'active_settings_ack_required', notAccepted: true,
    });

    test.each([
        { status: 500 }, { code: 'uncertain' }, { notAccepted: false }, { notAccepted: undefined },
    ])('never resubmits generation after an error without proof of refusal (%j)', async overrides => {
        const context = runtime();
        const error = Object.assign(new Error('Provider outcome unknown'), refusal, overrides);
        const client = { run: jest.fn().mockRejectedValue(error) };
        await expect(context.runAcknowledgedGeneration(client, 'raw-generation', {}, { prepareInput: context.rawPrepare })).rejects.toBe(error);
        expect(client.run).toHaveBeenCalledTimes(1);
        expect(context.fetch).not.toHaveBeenCalled();
    });

    test('checks the forced save before re-submitting and does not retry a second refusal', async () => {
        const context = runtime();
        const input = { prompt: 'A prompt' };
        const bodies = withBodies(context, [success()]);
        const client = { run: jest.fn().mockRejectedValueOnce(refusal).mockImplementation(async (_kind, body, options) => {
            expect(await options.prepareInput(body)).toMatchObject({ ...input, acknowledgement: { settingsRevision: 6 } });
            throw refusal;
        }) };
        await expect(context.runAcknowledgedGeneration(client, 'raw-generation', input, { prepareInput: context.rawPrepare })).rejects.toBe(refusal);
        expect(client.run).toHaveBeenCalledTimes(2);
        expect(bodies).toHaveLength(1);
    });

    test('quiet retry preserves the awaited chat save before forcing a fresh acknowledgement', async () => {
        const context = runtime();
        const stages = [];
        context.saveChatConditional.mockImplementation(async () => { await Promise.resolve(); stages.push('chat'); });
        const responses = [success(), success(11, 7)];
        context.fetch.mockImplementation(async () => { stages.push('settings'); return responses.shift(); });
        const prepareInput = jest.fn(context.quietPrepare);
        const client = { run: jest.fn(async (_kind, body, options) => {
            const prepared = await options.prepareInput(body);
            stages.push(`submit:${prepared.acknowledgement.settingsRevision}`);
            if (prepared.acknowledgement.settingsRevision === 6) throw refusal;
            return prepared;
        }) };
        const input = { prompt: 'A quiet prompt' };
        await expect(context.runAcknowledgedGeneration(client, 'quiet-generation', input, { prepareInput })).resolves.toMatchObject(input);
        expect(stages).toEqual(['chat', 'settings', 'submit:6', 'chat', 'settings', 'submit:7']);
        expect(prepareInput.mock.calls).toEqual([[input, false], [input, true]]);
        expect(context.saveChatConditional.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ throwOnError: true, throwOnPromptError: true }]));
        expect(client.run).toHaveBeenCalledTimes(2);
    });

    test.each([
        [conflict(), 'settings_conflict'], [{ ok: false, status: 500 }, 'settings_save_failed'],
    ])('refuses to build a second submission when the forced save fails (%s)', async (response, code) => {
        const context = runtime();
        withBodies(context, [response]);
        const submit = jest.fn();
        const client = { run: jest.fn().mockRejectedValueOnce(refusal).mockImplementation(async (_kind, body, options) => {
            submit(await options.prepareInput(body));
        }) };
        await expect(context.runAcknowledgedGeneration(client, 'raw-generation', {}, { prepareInput: context.rawPrepare })).rejects.toMatchObject({ code });
        expect(submit).not.toHaveBeenCalled();
        expect(context.fetch).toHaveBeenCalledTimes(1);
    });
});

describe('same-page settings conflict recovery', () => {
    test('an unrelated 409 keeps the original prompt and performs no extra request', async () => {
        const context = runtime();
        context.fetch = jest.fn(async () => conflict());
        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(false);
        expect(context.fetch).toHaveBeenCalledTimes(1);
        expect(context.promptSettingsConflictReload).toHaveBeenCalledTimes(1);
        expect(context.lastServerSettingsVersion).toBe(9);
        expect(context.settingsConflictReloadRequired).toBe(true);
    });

    test('a completed same-page write retries exactly once with a rebuilt payload', async () => {
        const context = runtime();
        context.extension_settings = {
            [MODULE_NAME]: { snapshots: [{ id: 'old-row' }], lastCommit: 'old-commit', captureCharacters: false },
            character_attachments: { [MODULE_NAME]: [{ id: 'old-attachment' }], other: [{ id: 'keep-attachment' }] },
            local: { keep: true },
        };
        const recover = jest.fn(async ({ rejectedSettingsRevision, isAllowed }) => {
            expect(rejectedSettingsRevision).toBe(4);
            expect(isAllowed()).toBe(true);
            expect(context.adoptServerSettingsWrite({ account: 'alice', previousVersion: 8, previousSettingsRevision: 4, version: 9, settingsRevision: 5 })).toBe(true);
            context.extension_settings[MODULE_NAME].snapshots = [{ id: 'new-row' }];
            context.extension_settings[MODULE_NAME].lastCommit = 'server-job-1-123';
            context.extension_settings.character_attachments[MODULE_NAME] = [{ id: 'new-attachment' }];
            return { account: 'alice', previousSettingsRevision: 4, version: 9, settingsRevision: 5 };
        });
        context.registerSamePageServerWriteRecovery({ account: 'alice', recover });
        const bodies = withBodies(context, [conflict(), success()]);

        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(true);
        expect(context.fetch).toHaveBeenCalledTimes(2);
        expect(bodies[0]).toMatchObject({ _version: 8, _settingsRevision: 4 });
        expect(bodies[0].extension_settings).toEqual({
            [MODULE_NAME]: { snapshots: [{ id: 'old-row' }], lastCommit: 'old-commit', captureCharacters: false },
            character_attachments: { [MODULE_NAME]: [{ id: 'old-attachment' }], other: [{ id: 'keep-attachment' }] },
            local: { keep: true },
        });
        expect(bodies[1]).toMatchObject({ _version: 9, _settingsRevision: 5 });
        expect(bodies[1].extension_settings).toEqual({
            [MODULE_NAME]: { snapshots: [{ id: 'new-row' }], lastCommit: 'server-job-1-123', captureCharacters: false },
            character_attachments: { [MODULE_NAME]: [{ id: 'new-attachment' }], other: [{ id: 'keep-attachment' }] },
            local: { keep: true },
        });
        expect(context.promptSettingsConflictReload).not.toHaveBeenCalled();
        expect(context.recentSamePageServerWrite).toBeNull();
    });

    test('an adoption that lands before the 409 response is consumed without an active handle', async () => {
        const context = runtime();
        const bodies = [];
        context.fetch = jest.fn(async (_url, options) => {
            bodies.push(JSON.parse(options.body));
            if (bodies.length === 1) {
                context.lastServerSettingsVersion = 9;
                context.lastServerSettingsRevision = 5;
                context.recentSamePageServerWrite = { account: 'alice', previousSettingsRevision: 4, version: 9, settingsRevision: 5 };
                return conflict();
            }
            return success();
        });

        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(true);
        expect(bodies).toHaveLength(2);
        expect(bodies[1]).toMatchObject({ _version: 9, _settingsRevision: 5 });
        expect(context.promptSettingsConflictReload).not.toHaveBeenCalled();
        expect(context.recentSamePageServerWrite).toBeNull();
    });

    test('a conversation-only version drift is reconciled by revision, not strict version equality', async () => {
        const context = runtime();
        const bodies = [];
        context.fetch = jest.fn(async (_url, options) => {
            bodies.push(JSON.parse(options.body));
            if (bodies.length === 1) {
                // A Conversation write moved the server version while this save was in flight.
                context.adoptServerSettingsWrite({ account: 'alice', previousVersion: 9, previousSettingsRevision: 4, version: 10, settingsRevision: 5 });
                return conflict();
            }
            return success(11, 6);
        });

        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(true);
        expect(bodies).toHaveLength(2);
        expect(bodies[0]).toMatchObject({ _version: 8, _settingsRevision: 4 });
        expect(bodies[1]).toMatchObject({ _version: 10, _settingsRevision: 5 });
        expect(context.promptSettingsConflictReload).not.toHaveBeenCalled();
    });

    test('normal adoption during the recovery callback is reused for the one retry', async () => {
        const context = runtime();
        context.registerSamePageServerWriteRecovery({
            account: 'alice',
            recover: async () => {
                // Normal delivery wins the race while the callback is still reading.
                context.adoptServerSettingsWrite({ account: 'alice', previousVersion: 8, previousSettingsRevision: 4, version: 9, settingsRevision: 5 });
                return null;
            },
        });
        const bodies = withBodies(context, [conflict(), success()]);

        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(true);
        expect(bodies).toHaveLength(2);
        expect(bodies[1]).toMatchObject({ _version: 9, _settingsRevision: 5 });
        expect(context.promptSettingsConflictReload).not.toHaveBeenCalled();
    });

    test('a second 409 is not retried again', async () => {
        const context = runtime();
        context.registerSamePageServerWriteRecovery({
            account: 'alice',
            recover: async () => {
                context.lastServerSettingsVersion = 9;
                context.lastServerSettingsRevision = 5;
                context.recentSamePageServerWrite = { account: 'alice', previousSettingsRevision: 4, version: 9, settingsRevision: 5 };
                return { account: 'alice', previousSettingsRevision: 4, version: 9, settingsRevision: 5 };
            },
        });
        context.fetch = jest.fn(async () => conflict({ version: 10 }));

        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(false);
        expect(context.fetch).toHaveBeenCalledTimes(2);
        expect(context.promptSettingsConflictReload).toHaveBeenCalledTimes(1);
        expect(context.lastServerSettingsVersion).toBe(10);
    });

    test('a failed or mismatched recovery falls through immediately', async () => {
        const context = runtime();
        const recover = jest.fn(async () => null);
        context.registerSamePageServerWriteRecovery({ account: 'alice', recover });
        context.fetch = jest.fn(async () => conflict());
        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(false);
        expect(recover).toHaveBeenCalledTimes(1);
        expect(context.fetch).toHaveBeenCalledTimes(1);
        expect(context.promptSettingsConflictReload).toHaveBeenCalledTimes(1);

        const mismatch = runtime();
        mismatch.registerSamePageServerWriteRecovery({ account: 'alice', recover: async () => ({
            account: 'alice', previousSettingsRevision: 3, version: 9, settingsRevision: 5,
        }) });
        mismatch.fetch = jest.fn(async () => conflict());
        await expect(mismatch.saveSettingsInner(0, 'alice')).resolves.toBe(false);
        expect(mismatch.fetch).toHaveBeenCalledTimes(1);
    });

    test('conversation conflicts never invoke the same-page recovery', async () => {
        const context = runtime();
        const recover = jest.fn(async () => null);
        context.registerSamePageServerWriteRecovery({ account: 'alice', recover });
        context.fetch = jest.fn(async () => conflict({ error: 'conversation_conflict' }));
        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(false);
        expect(recover).not.toHaveBeenCalled();
        expect(context.promptSettingsConflictReload).toHaveBeenCalledTimes(1);
    });

    test('an account change during recovery cannot retry under the old account', async () => {
        const context = runtime();
        context.registerSamePageServerWriteRecovery({
            account: 'alice',
            recover: async () => {
                context.account = 'bob';
                return { account: 'bob', previousSettingsRevision: 4, version: 9, settingsRevision: 5 };
            },
        });
        context.fetch = jest.fn(async () => conflict());
        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(false);
        expect(context.fetch).toHaveBeenCalledTimes(1);
        expect(context.promptSettingsConflictReload).not.toHaveBeenCalled();
    });

    test('an import pause refuses recovery, marks a save for resume and does not prompt', async () => {
        const context = runtime();
        context.accountImportSettingsPause = { account: 'alice', dirty: false };
        const recover = jest.fn(async () => null);
        context.registerSamePageServerWriteRecovery({ account: 'alice', recover });
        context.fetch = jest.fn(async () => conflict());
        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(false);
        expect(recover).not.toHaveBeenCalled();
        expect(context.accountImportSettingsPause.dirty).toBe(true);
        expect(context.promptSettingsConflictReload).not.toHaveBeenCalled();
    });

    test('a hanging recovery is bounded and releases the save queue', async () => {
        const context = runtime({ wait: 20 });
        context.registerSamePageServerWriteRecovery({ account: 'alice', recover: () => new Promise(() => {}) });
        const responses = [conflict(), success()];
        context.fetch = jest.fn(async () => responses.shift());

        await expect(context.saveSettings(0, { returnResult: true })).resolves.toBe(false);
        expect(context.promptSettingsConflictReload).toHaveBeenCalledTimes(1);
        // A reload clears the conflict flag; the next save must run rather than wait forever.
        context.settingsConflictReloadRequired = false;
        await expect(context.saveSettings(0, { returnResult: true })).resolves.toBe(true);
        expect(context.fetch).toHaveBeenCalledTimes(2);
    });

    test('a successful accepted save clears the recent proof', async () => {
        const context = runtime();
        context.recentSamePageServerWrite = { account: 'alice', previousSettingsRevision: 4, version: 9, settingsRevision: 5 };
        context.fetch = jest.fn(async () => success());
        await expect(context.saveSettingsInner(0, 'alice')).resolves.toBe(true);
        expect(context.recentSamePageServerWrite).toBeNull();
    });

    test('adoption stores one recent proof and an account change clears it', () => {
        const context = runtime();
        expect(context.adoptServerSettingsWrite({ account: 'alice', previousVersion: 8, previousSettingsRevision: 4, version: 9, settingsRevision: 5 })).toBe(true);
        expect(context.recentSamePageServerWrite).toEqual({ account: 'alice', previousSettingsRevision: 4, version: 9, settingsRevision: 5 });
        context.account = 'bob';
        expect(context.adoptServerSettingsWrite({ account: 'bob', previousVersion: 9, previousSettingsRevision: 5, version: 10, settingsRevision: 6 })).toBe(true);
        expect(context.recentSamePageServerWrite).toEqual({ account: 'bob', previousSettingsRevision: 5, version: 10, settingsRevision: 6 });
        context.account = 'alice';
        expect(context.adoptServerSettingsWrite({ account: 'bob', previousVersion: 10, previousSettingsRevision: 6, version: 11, settingsRevision: 7 })).toBe(false);
        expect(context.recentSamePageServerWrite).toBeNull();
    });
});
