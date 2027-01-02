/* global globalThis */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, jest, test } from '@jest/globals';

const extension = '../public/scripts/extensions/third-party/Neconyan-Time-Machine';
const originalFetch = globalThis.fetch;
const originalHost = globalThis.SillyTavern;
const NAME = 'cardtm_preset_abc.json';
const ROW = { kind: 'preset', target: 'openai/Saved', label: 'Saved', name: NAME, ts: 1, size: 10, hash: null, id: NAME, url: `/user/files/${NAME}` };
const SETTINGS = {
    settingsVersion: 1, snapshots: [ROW], quarantinedSnapshots: [], captureCharacters: true, captureLorebooks: true,
    capturePresets: true, keepPerTarget: 10, maxTotalBytes: 50 * 1024 * 1024, lastCommit: 'token',
};

afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.SillyTavern = originalHost;
});

async function tidyWith(settings) {
    jest.resetModules();
    const store = await import(`${extension}/src/store.js`);
    globalThis.SillyTavern = { getContext: () => ({ extensionSettings: { [store.MODULE_NAME]: settings }, getRequestHeaders: () => ({}) }) };
    globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ deleted: 3, refused: null }) }));
    return { result: await store.tidyLeftoverFiles(), calls: globalThis.fetch.mock.calls };
}

test('the page sends the list version it knows and leaves the choice of files to the server', async () => {
    const { result, calls } = await tidyWith(structuredClone(SETTINGS));
    expect(result).toEqual({ deleted: 3, refused: null });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/api/operations/time-machine/tidy');
    expect(JSON.parse(calls[0][1].body)).toEqual({ lastCommit: 'token' });
});

test.each([
    ['empty', { ...SETTINGS, snapshots: [] }],
    ['never saved', { ...SETTINGS, lastCommit: '' }],
    ['damaged', { ...SETTINGS, snapshots: null }],
    ['missing', undefined],
])('a page whose own list is %s asks for nothing', async (_label, settings) => {
    const { result, calls } = await tidyWith(structuredClone(settings));
    expect(result).toBeNull();
    expect(calls).toHaveLength(0);
});

test('start-up tidies only after a sweep without failures', () => {
    const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), extension, 'index.js'), 'utf8');
    expect(source).toMatch(/prepared = result\.failed === 0;\s+if \(prepared\) \{[^}]*tidyLeftoverFiles\(\)\.catch/);
});
