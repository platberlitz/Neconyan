/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { SETTINGS_KEY } from '../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/constants.js';
import { clearSettings, getSettings, normalizeSettings, updateSettings } from '../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/settings.js';
import { appendHistory, clearHistory, listHistory } from '../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/history.js';

const runMock = jest.fn(async (_kind, input, options) => {
    const prepared = await options.prepareInput(input);
    return { key: 'job-key', resultHash: 'job-hash', result: { prepared } };
});

jest.unstable_mockModule('../public/scripts/labs-client.js', () => ({
    getLabClient: jest.fn(async () => ({ run: runMock })),
    labRecordCaption: jest.fn(record => ({ label: record.label, state: record.state })),
    mountLabRecovery: jest.fn(),
}));

const { runWorldInfoLab } = await import('../public/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/native.js');

const originalHost = globalThis.SillyTavern;

function installContext(overrides = {}) {
    const context = {
        extensionSettings: {},
        saveSettingsDebounced: jest.fn(),
        saveChat: jest.fn(async () => {}),
        getCurrentChatId: () => 'group-chat',
        groupId: 'group-1',
        characters: [],
        characterId: undefined,
        ...overrides,
    };
    globalThis.SillyTavern = { getContext: () => context };
    return context;
}

afterEach(() => {
    clearHistory();
    globalThis.SillyTavern = originalHost;
    runMock.mockClear();
});

describe('World Info Lab settings and privacy', () => {
    test('normalizes attachedBooks preserving exact names, deduping, filtering invalid items, and capping at 100', () => {
        const padded = '  Leading and trailing  ';
        const many = Array.from({ length: 120 }, (_, index) => `Book ${index}`);
        const normalized = normalizeSettings({
            attachedBooks: ['', '   ', 42, null, padded, 'Garden', padded, 'Forest', ...many],
            includeActiveBooks: true,
        });

        expect(normalized.attachedBooks).toHaveLength(100);
        expect(normalized.attachedBooks.slice(0, 4)).toEqual([padded, 'Garden', 'Forest', 'Book 0']);
        expect(normalized.includeActiveBooks).toBe(true);
    });

    test('resets includeActiveBooks to false when attachedBooks is empty or only invalid items', () => {
        expect(normalizeSettings({ attachedBooks: [], includeActiveBooks: true })).toMatchObject({
            attachedBooks: [],
            includeActiveBooks: false,
        });
        expect(normalizeSettings({ attachedBooks: ['', '   ', 123], includeActiveBooks: true })).toMatchObject({
            attachedBooks: [],
            includeActiveBooks: false,
        });
        expect(normalizeSettings({ attachedBooks: 'Garden', includeActiveBooks: true })).toMatchObject({
            attachedBooks: [],
            includeActiveBooks: false,
        });
    });

    test('updateSettings and clearSettings persist, auto-reset includeActiveBooks, and clean SETTINGS_KEY', () => {
        const context = installContext();
        expect(getSettings()).toMatchObject({ attachedBooks: [], includeActiveBooks: false });

        const attached = updateSettings({ attachedBooks: ['Garden'], includeActiveBooks: true });
        expect(attached.attachedBooks).toEqual(['Garden']);
        expect(attached.includeActiveBooks).toBe(true);
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(1);

        const clearedAttached = updateSettings({ attachedBooks: [] });
        expect(clearedAttached.attachedBooks).toEqual([]);
        expect(clearedAttached.includeActiveBooks).toBe(false);

        clearSettings();
        expect(Object.hasOwn(context.extensionSettings, SETTINGS_KEY)).toBe(false);
    });

    test('appendHistory never stores lorebook names or attachedBooks', () => {
        installContext({
            extensionSettings: {
                [SETTINGS_KEY]: {
                    attachedBooks: ['SecretBook'],
                    includeActiveBooks: true,
                },
            },
        });
        const entry = appendHistory({
            kind: 'simulated',
            fingerprint: 'fp-1',
            input: { mode: 'text', trigger: 'normal', books: ['SecretBook'] },
            seed: 1,
            activated: [{ id: 'SecretBook.1' }],
            budget: { used: 12, limit: 100 },
            replay: { sourcePlan: { all: ['SecretBook'] } },
        });
        const serialized = JSON.stringify({ entry, history: listHistory() });
        expect(serialized).not.toContain('SecretBook');
        expect(serialized).not.toContain('attachedBooks');
        expect(entry).not.toHaveProperty('books');
    });
});

describe('World Info Lab native scan prepareInput locator handling', () => {
    test('omits group locator and skips saveChat for pasted-text scan with attached books only', async () => {
        const context = installContext();
        const response = await runWorldInfoLab('scan', {
            mode: 'text',
            text: 'Earth',
            books: ['Garden'],
            includeActiveBooks: false,
        });
        expect(context.saveChat).not.toHaveBeenCalled();
        expect(response.prepared.locator).toBeUndefined();
    });

    test('keeps group locator and calls saveChat when includeActiveBooks is true, books is absent, or mode is chat', async () => {
        const cases = [
            { mode: 'text', text: 'Earth', books: ['Garden'], includeActiveBooks: true },
            { mode: 'text', text: 'Earth' },
            { mode: 'chat', text: '', books: ['Garden'], includeActiveBooks: false },
        ];
        for (const payload of cases) {
            const context = installContext();
            const response = await runWorldInfoLab('scan', payload);
            expect(context.saveChat).toHaveBeenCalledTimes(1);
            expect(response.prepared.locator).toEqual({ group: true, chat: 'group-chat' });
        }
    });
});
