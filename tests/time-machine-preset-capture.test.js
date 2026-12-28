/* global globalThis */
import { afterEach, expect, jest, test } from '@jest/globals';
import { hashOf } from '../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/core.js';

const storePath = '../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/store.js';
const save = jest.fn(async () => ({ id: 'snapshot' }));
const commitSettings = jest.fn(async () => undefined);
const newestHashes = jest.fn();
jest.unstable_mockModule(storePath, () => ({ save, newestHashes, getSettings: () => ({ capturePresets: true }),
    MODULE_NAME: 'test', commitSettings, withMutationLock: async action => action() }));
const { capturePresets } = await import('../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/api.js');
const originalFetch = globalThis.fetch;
const originalHost = globalThis.SillyTavern;
afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.SillyTavern = originalHost;
    jest.clearAllMocks();
});

test('unchanged automatic sweeps make one catalogue request and no snapshot mutations', async () => {
    const preset = { temperature: 0.7, prompts: [{ content: 'Saved prompt' }] };
    const hash = await hashOf({ data: preset });
    expect(hash).toBeTruthy();
    newestHashes.mockReturnValue(new Map([['openai/Saved', hash]]));
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ openai_setting_names: ['Saved'], openai_settings: [JSON.stringify(preset)] }) }));
    expect(await capturePresets()).toEqual({ taken: 0, skipped: 1, failed: 0 });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    // Manual verification still reaches the store's missing-file repair path.
    expect(await capturePresets({ force: true })).toEqual({ taken: 1, skipped: 0, failed: 0 });
    expect(save).toHaveBeenCalledTimes(1);
    newestHashes.mockReturnValue(new Map([['openai/Saved', 'different']]));
    expect(await capturePresets()).toEqual({ taken: 1, skipped: 0, failed: 0 });
    expect(save).toHaveBeenCalledTimes(2);
    expect(commitSettings).not.toHaveBeenCalled();
});

test('multi-preset sweeps defer individual commits and commit once at the end', async () => {
    const first = { temperature: 0.7, prompts: [{ content: 'First' }] };
    const second = { temperature: 0.9, prompts: [{ content: 'Second' }] };
    newestHashes.mockReturnValue(new Map());
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    globalThis.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({
            openai_setting_names: ['First', 'Second'],
            openai_settings: [JSON.stringify(first), JSON.stringify(second)],
        }),
    }));
    expect(await capturePresets()).toEqual({ taken: 2, skipped: 0, failed: 0 });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(1, expect.objectContaining({ target: 'openai/First' }), { deferCommit: true, skipPrune: true });
    expect(save).toHaveBeenNthCalledWith(2, expect.objectContaining({ target: 'openai/Second' }), { deferCommit: true, skipPrune: true });
    expect(commitSettings).toHaveBeenCalledTimes(1);
    expect(commitSettings).toHaveBeenCalledWith({ pruneAfter: true });
});

function serveManyPresets(count) {
    const names = Array.from({ length: count }, (_, index) => `Preset ${index}`);
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    globalThis.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({
            openai_setting_names: names,
            openai_settings: names.map((_, index) => JSON.stringify({ temperature: index })),
        }),
    }));
}

test('a long sweep saves its progress every 20 presets and tidies up only at the end', async () => {
    newestHashes.mockReturnValue(new Map());
    serveManyPresets(45);
    const savedAtCommit = [];
    commitSettings.mockImplementation(async options => { savedAtCommit.push([save.mock.calls.length, options]); });
    expect(await capturePresets()).toEqual({ taken: 45, skipped: 0, failed: 0 });
    expect(savedAtCommit).toEqual([[20, undefined], [40, undefined], [45, { pruneAfter: true }]]);
    expect(newestHashes).toHaveBeenCalledTimes(1);
});

test('exactly 20 presets are committed once', async () => {
    newestHashes.mockReturnValue(new Map());
    serveManyPresets(20);
    commitSettings.mockImplementation(async () => undefined);
    await capturePresets();
    expect(commitSettings.mock.calls).toEqual([[{ pruneAfter: true }]]);
});

test('a progress commit that fails is not repeated, and the last commit still reports the outcome', async () => {
    newestHashes.mockReturnValue(new Map());
    serveManyPresets(65);
    const logged = [jest.spyOn(console, 'warn'), jest.spyOn(console, 'error')].map(spy => spy.mockImplementation(() => {}));
    try {
        commitSettings.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
        expect(await capturePresets()).toEqual({ taken: 65, skipped: 0, failed: 0 });
        expect(commitSettings.mock.calls).toEqual([[], [{ pruneAfter: true }]]);

        commitSettings.mockClear();
        commitSettings.mockRejectedValue(new Error('offline'));
        expect(await capturePresets()).toEqual({ taken: 65, skipped: 0, failed: 1 });
    } finally {
        commitSettings.mockImplementation(async () => undefined);
        logged.forEach(spy => spy.mockRestore());
    }
});
