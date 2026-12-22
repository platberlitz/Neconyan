import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const accountState = new Map();
const host = {
    extensionSettings: {},
    saveSettingsDebounced: jest.fn(),
    accountStorage: {
        getItem: key => accountState.get(key) ?? null,
        setItem: (key, value) => accountState.set(key, String(value)),
        removeItem: key => accountState.delete(key),
    },
};

const lab = '../public/scripts/extensions/third-party/Neconyan-Prompting-Lab/src';
jest.unstable_mockModule(`${lab}/host.js`, () => ({ getContext: () => host, loadHost: jest.fn() }));
jest.unstable_mockModule(`${lab}/capture.js`, () => ({ readChatCompletionSections: jest.fn(), readTextCompletionSections: jest.fn() }));
jest.unstable_mockModule(`${lab}/storage.js`, () => ({ saveLogEntry: jest.fn(), pruneLog: jest.fn() }));

const { SETTINGS_KEY, TAB } = await import(`${lab}/constants.js`);
const settings = await import(`${lab}/settings.js`);
const { isLogRecordingEnabled, setLogRecordingEnabled } = await import(`${lab}/log.js`);
const { currentRecords } = await import(`${lab}/storage-core.js`);

describe('what the Token log saved while it was the Token ledger', () => {
    beforeEach(() => {
        accountState.clear();
        host.extensionSettings = {};
    });

    test('keeps the open tab and the number of recordings to keep', () => {
        host.extensionSettings[SETTINGS_KEY] = { schemaVersion: 1, lastTab: 'ledger', ledgerRetention: 750 };
        expect(settings.getSettings()).toMatchObject({ lastTab: TAB.LOG, logRetention: 750 });

        settings.updateSettings({ logRetention: 40 });
        expect(settings.getSettings().logRetention).toBe(40);
        expect(host.extensionSettings[SETTINGS_KEY]).not.toHaveProperty('ledgerRetention');
    });

    test('keeps recording switched on until the switch is changed here', () => {
        expect(isLogRecordingEnabled()).toBe(false);
        accountState.set('SBPromptingLab_ledgerEnabled', 'true');
        expect(isLogRecordingEnabled()).toBe(true);

        setLogRecordingEnabled(false);
        expect(isLogRecordingEnabled()).toBe(false);
        expect([...accountState.keys()]).toEqual(['SBPromptingLab_logEnabled']);
    });

    test.each([['old first', false], ['new first', true]])('merges both record names without losing a recording (%s)', (_name, reverse) => {
        const entries = [
            ['index:ledger', ['one', 'two']],
            ['ledger:one', { id: 'one' }],
            ['ledger:two', { id: 'two', total: 1 }],
            ['index:log', ['two', 'three']],
            ['log:two', { id: 'two', total: 2 }],
            ['log:three', { id: 'three' }],
            ['suite:ledger:x', { id: 'ledger:x' }],
        ];
        expect(currentRecords(Object.fromEntries(reverse ? entries.reverse() : entries))).toEqual({
            'index:log': ['one', 'two', 'three'],
            'log:one': { id: 'one' },
            'log:two': { id: 'two', total: 2 },
            'log:three': { id: 'three' },
            'suite:ledger:x': { id: 'ledger:x' },
        });
    });
});
