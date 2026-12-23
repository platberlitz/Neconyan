/* global globalThis */
import { afterAll, beforeEach, expect, jest, test } from '@jest/globals';

const EXTENSION = '../public/scripts/extensions/third-party/Neconyan-Time-Machine/src';
const removeTargets = jest.fn();
await jest.unstable_mockModule(`${EXTENSION}/store.js`, () => ({ removeTargets }));
const { readLitterbox, tidyAfterLitterbox } = await import(`${EXTENSION}/litterbox.js`);

const originalFetch = globalThis.fetch;
const originalHost = globalThis.SillyTavern;
const line = (target, live = false) => ({ kind: 'lorebook', target, purgedAt: 1, live });

let told;
let answer;

beforeEach(() => {
    told = [];
    answer = { targets: [], purged: [] };
    removeTargets.mockReset().mockImplementation(async targets => ({ removed: targets.length, done: targets }));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({}) }) };
    globalThis.fetch = jest.fn(async (url, { body }) => {
        if (url === '/api/litterbox/targets') return { ok: true, json: async () => answer };
        if (url !== '/api/litterbox/purged-targets/ack') throw new Error(`Unexpected request: ${url}`);
        told.push(JSON.parse(body).targets.map(({ target }) => target));
        return { ok: true, json: async () => ({ ok: true }) };
    });
});

afterAll(() => {
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
    globalThis.SillyTavern = originalHost;
});

test('versions go with what was deleted for good, and only then is the server told', async () => {
    answer.purged = [line('Gone')];
    removeTargets.mockImplementation(async targets => {
        expect(told).toEqual([]);
        return { removed: 3, done: targets };
    });
    expect((await tidyAfterLitterbox()).removed).toBe(3);
    expect(removeTargets).toHaveBeenCalledWith([line('Gone')]);
    expect(told).toEqual([['Gone']]);
});

test('a name in use again keeps its versions, and one waiting in the Litterbox is left for later', async () => {
    answer = { targets: [{ kind: 'lorebook', target: 'Waiting', id: 'x' }], purged: [line('Reused', true), line('Waiting')] };
    const { holds, removed } = await tidyAfterLitterbox();
    expect(removed).toBe(0);
    expect(removeTargets).toHaveBeenCalledWith([]);
    expect(told).toEqual([['Reused']]);
    expect(holds({ kind: 'lorebook', target: 'Waiting' })).toBe(true);
    expect(holds({ kind: 'character', target: 'Waiting' })).toBe(false);
});

test('a subject with a version being restored stays on the list', async () => {
    answer.purged = [line('Busy'), line('Free')];
    removeTargets.mockResolvedValue({ removed: 1, done: [line('Free')] });
    await tidyAfterLitterbox();
    expect(told).toEqual([['Free']]);
});

test('the server is not told when the versions could not be removed', async () => {
    answer.purged = [line('Stuck')];
    removeTargets.mockRejectedValue(new Error('disk'));
    await expect(tidyAfterLitterbox()).resolves.toMatchObject({ removed: 0 });
    expect(told).toEqual([]);
});

test('without an answer nothing counts as kept or gone', async () => {
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 500 }));
    const { holds, purged } = await readLitterbox();
    expect(holds({ kind: 'lorebook', target: 'Atlas' })).toBe(false);
    expect(purged).toEqual([]);
    await expect(tidyAfterLitterbox()).resolves.toMatchObject({ removed: 0 });
    expect(told).toEqual([]);
});

test('looks run one after another', async () => {
    answer.purged = [line('Gone')];
    let release;
    removeTargets.mockImplementationOnce(targets => new Promise(resolve => {
        release = () => resolve({ removed: 1, done: targets });
    }));
    const first = tidyAfterLitterbox();
    const second = tidyAfterLitterbox();
    while (!release) await new Promise(resolve => setImmediate(resolve));
    expect(removeTargets).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
    expect(removeTargets).toHaveBeenCalledTimes(2);
});
