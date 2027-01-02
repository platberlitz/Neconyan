import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createSettingsSaveRecovery, resendWhileUnreachable } from '../public/scripts/settings-save-retry.js';

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
}));
const { saveFailureKind, settingsSaveFailureMessage } = await import('../public/scripts/save-failure-wording.js');

// Run the real settings save against a small host fixture.
const source = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const local = name => source.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`))[0];
const recoverySource = source.match(/const settingsSaveRecovery = createSettingsSaveRecovery\(\{[\s\S]*?\n\}\);/)?.[0] ?? '';
const runtimeSource = [
    recoverySource,
    'globalThis.recovery = typeof settingsSaveRecovery === "undefined" ? null : settingsSaveRecovery;',
    local('saveSettingsInner'),
    local('saveSettings'),
].join('\n');

const saved = (version, settingsRevision) => ({ ok: true, status: 200, json: async () => ({ result: 'ok', version, settingsRevision }) });
const cut = (status = 502) => ({ ok: false, status, statusText: 'Bad Gateway', json: async () => { throw new SyntaxError('empty'); } });
const refused = (status, error) => ({ ok: false, status, statusText: 'Refused', json: async () => ({ error, version: 99 }) });
const networkError = () => new TypeError('Failed to fetch');

function runtime(responses) {
    const bodies = [];
    const normalize = value => Number.isSafeInteger(Number(value)) ? Number(value) : 0;
    const context = {
        account: 'alice',
        bodies,
        responses,
        resendWhileUnreachable,
        createSettingsSaveRecovery,
        settingsSaveQueue: Promise.resolve(),
        settingsLoadRevision: 0,
        pendingSettingsAcknowledgements: 0,
        accountImportSettingsPause: null,
        settingsConflictReloadRequired: false,
        settingsConflictPromptDismissed: false,
        settingsReady: true,
        recentSamePageServerWrite: null,
        lastServerSettingsVersion: 8,
        lastServerSettingsRevision: 4,
        acknowledgedGenerationSettings: null,
        lastSavedSettings: null,
        settingsMutationRevision: 0,
        downloadedSettings: null,
        settings: {},
        fetch: jest.fn(async (_url, options) => {
            bodies.push(JSON.parse(options.body));
            const response = responses.length > 1 ? responses.shift() : responses[0];
            if (response instanceof Error) throw response;
            return response;
        }),
        compressRequest: async request => request,
        getCurrentUserHandle: () => context.account,
        getRequestHeaders: () => ({}),
        promptSettingsConflictReload: jest.fn(async () => {}),
        recoverSamePageSettingsConflict: async () => null,
        cancelDebounce: jest.fn(),
        scheduleSettingsSave: jest.fn(),
        saveSettingsDebounced: jest.fn(),
        console: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
        toastr: { error: jest.fn() },
        t: strings => strings[0],
        saveFailureKind,
        settingsSaveFailureMessage,
        eventSource: { emit: jest.fn(async () => {}) },
        event_types: { SETTINGS_UPDATED: 'settings_updated' },
        normalizeSettingsVersion: normalize,
        normalizeSettingsRevision: normalize,
        generationSettingsSnapshot: () => ({}),
        matchesLiveGenerationSettings: () => true,
        rememberSavedSettings: () => null,
        matchesDownloadedSettings: () => false,
        captureActiveGenerationSelection: () => ({}),
        chatSettingsForSave: value => value,
        getWorldInfoSettings: () => ({}),
        extension_settings: { choice: 'first' },
        buildSettingsPayloadExtensionSettings: () => structuredClone(context.extension_settings),
        accountStorage: { getState: () => ({}) },
        TempResponseLength: { isCustomized: () => false, restore: jest.fn() },
        ...Object.fromEntries(['firstRun', 'currentVersion', 'name1', 'active_character', 'active_group', 'user_avatar', 'amount_gen',
            'max_context', 'main_api', 'textgen_settings', 'swipes', 'horde_settings', 'power_user', 'tags', 'tag_map', 'nai_settings',
            'kai_settings', 'oai_settings', 'background_settings', 'proxies', 'selected_proxy', 'selected_custom_endpoint_preset'].map(name => [name, null])),
        custom_endpoint_presets: [],
    };
    runInNewContext(runtimeSource, context);
    context.save = options => context.saveSettings(0, { returnResult: true, ...options });
    return context;
}

const choices = context => context.bodies.map(body => body.extension_settings.choice);

describe('settings saves over a connection that is cut', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    const settle = async (pending, ms = 4000) => {
        await jest.advanceTimersByTimeAsync(ms);
        return await pending;
    };

    test.each([['an empty 502', cut()], ['an empty 504', cut(504)], ['a network error', networkError()]])('saves quietly after %s', async (_name, failure) => {
        const context = runtime([failure, saved(9, 5)]);
        await expect(settle(context.save())).resolves.toBe(true);
        expect(context.bodies).toHaveLength(2);
        expect(context.bodies[1]).toEqual(context.bodies[0]);
        expect(context.toastr.error).not.toHaveBeenCalled();
        expect(context.lastServerSettingsRevision).toBe(5);
        expect(jest.getTimerCount()).toBe(0);
    });

    test.each([
        [400, 'invalid_settings', 1],
        [500, 'settings_save_failed', 1],
        [409, 'settings_conflict', 0],
    ])('does not resend a save the server answered with %i', async (status, error, messages) => {
        const context = runtime([refused(status, error)]);
        await expect(settle(context.save())).resolves.toBe(false);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(context.bodies).toHaveLength(1);
        expect(context.toastr.error).toHaveBeenCalledTimes(messages);
        expect(context.promptSettingsConflictReload).toHaveBeenCalledTimes(status === 409 ? 1 : 0);
    });

    test('reports a true outage once and saves the latest settings when the connection returns', async () => {
        const context = runtime([cut()]);
        await expect(settle(context.save())).resolves.toBe(false);
        expect(context.bodies).toHaveLength(3);
        expect(context.toastr.error).toHaveBeenCalledWith(settingsSaveFailureMessage('unreachable'), 'Settings could not be saved');

        context.extension_settings.choice = 'second';
        await expect(settle(context.save())).resolves.toBe(false);
        expect(context.toastr.error).toHaveBeenCalledTimes(1);

        context.responses.splice(0, Infinity, saved(9, 5), saved(10, 6));
        await settle(context.recovery.resume());
        expect(choices(context).slice(-2)).toEqual(['first', 'second']);
        expect(context.bodies.at(-1)).toMatchObject({ _version: 9, _settingsRevision: 5 });
        expect(context.toastr.error).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(120_000);
        await context.recovery.resume();
        expect(context.bodies).toHaveLength(6);
    });

    test('a send that checks its settings again during an outage is not kept waiting', async () => {
        const context = runtime([cut()]);
        await settle(context.save());
        for (let attempt = 0; attempt < 3; attempt++) await expect(settle(context.save(), 0)).resolves.toBe(false);
        expect(context.bodies).toHaveLength(6);
        expect(context.toastr.error).toHaveBeenCalledTimes(1);
    });

    test('tries again by itself while no browser event arrives', async () => {
        const context = runtime([cut()]);
        await settle(context.save());
        context.responses.splice(0, Infinity, saved(9, 5), saved(10, 6));
        await jest.advanceTimersByTimeAsync(30_000);
        expect(context.bodies).toHaveLength(5);
        expect(context.lastServerSettingsRevision).toBe(6);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('reports the next outage again', async () => {
        const context = runtime([cut(), cut(), cut(), saved(9, 5), saved(10, 6), cut()]);
        await settle(context.save());
        await expect(settle(context.save())).resolves.toBe(true);
        await expect(settle(context.save())).resolves.toBe(false);
        expect(context.toastr.error).toHaveBeenCalledTimes(2);
    });

    test('a real conflict after an outage still asks to reload', async () => {
        const context = runtime([cut(), cut(), cut(), refused(409, 'settings_conflict')]);
        await settle(context.save());
        await expect(settle(context.save())).resolves.toBe(false);
        expect(context.promptSettingsConflictReload).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('reports each explicit extension change that was put back', async () => {
        const context = runtime([cut()]);
        const update = { isCurrent: () => true, apply: value => { value.choice = 'extension'; return true; }, acknowledge: jest.fn() };
        await settle(context.save());
        await expect(settle(context.save({ extensionSettingsUpdate: update }))).resolves.toBe(false);
        expect(context.toastr.error).toHaveBeenCalledTimes(2);
        expect(update.acknowledge).not.toHaveBeenCalled();
    });

    test.each([
        ['the account changes', context => { context.account = 'bob'; }],
        ['the settings are loaded again', context => { context.settingsLoadRevision++; }],
    ])('stops resending when %s', async (_name, change) => {
        const context = runtime([cut()]);
        const pending = context.save();
        await jest.advanceTimersByTimeAsync(500);
        change(context);
        await expect(settle(pending)).resolves.toBe(false);
        expect(context.bodies).toHaveLength(1);
        expect(context.toastr.error).not.toHaveBeenCalled();
    });

    test('never saves one account after an outage in another', async () => {
        const context = runtime([cut()]);
        await settle(context.save());
        context.account = 'bob';
        await context.recovery.resume();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(context.bodies).toHaveLength(3);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('leaves settings alone while an account import has them paused', async () => {
        const context = runtime([cut()]);
        await settle(context.save());
        context.accountImportSettingsPause = { account: 'alice', dirty: false };
        await jest.advanceTimersByTimeAsync(30_000);
        expect(context.bodies).toHaveLength(3);
        expect(context.accountImportSettingsPause.dirty).toBe(true);
        context.recovery.settle();
    });
});

test('the page retries an unsaved change when it is online or visible again', () => {
    expect(source).toContain('window.addEventListener(\'online\', () => settingsSaveRecovery.resume());');
    expect(source).toMatch(/visibilitychange', \(\) => \{\n\s+if \(document\.visibilityState !== 'hidden'\) settingsSaveRecovery\.resume\(\);/);
});
