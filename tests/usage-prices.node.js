import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { listedPrices, readPrices, savePrices } from '../src/usage/prices.js';

function account(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-prices-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root };
}

const plain = prices => prices && JSON.parse(JSON.stringify(prices));

test('every provider ends up in dollars per million tokens', () => {
    assert.deepEqual(plain(listedPrices('openrouter', [{ id: 'cat', pricing: { prompt: '0.000002', completion: '0.00001' } }])),
        { cat: { input: 2, output: 10 } });
    for (const provider of ['chutes', 'electronhub']) {
        assert.deepEqual(plain(listedPrices(provider, [{ id: 'cat', pricing: { input: 0.5, output: 1.5 } }])),
            { cat: { input: 0.5, output: 1.5 } });
    }
    assert.deepEqual(plain(listedPrices('nanogpt', [{ id: 'cat', pricing: { prompt: 0.5, completion: 1.5 } }])),
        { cat: { input: 0.5, output: 1.5 } });
});

test('a free model has a price of nothing, and an unlisted price stays unknown', () => {
    assert.deepEqual(plain(listedPrices('openrouter', [
        { id: 'free', pricing: { prompt: '0', completion: '0' } },
        { id: 'router', pricing: { prompt: '-1', completion: '-1' } },
        { id: 'half', pricing: { prompt: '0.1' } },
        { id: 'blank', pricing: { prompt: '', completion: null } },
        { id: 'none' },
        null,
    ])), { free: { input: 0, output: 0 } });
});

test('subscription models and providers without listed prices get no estimate', () => {
    assert.equal(listedPrices('nanogpt', [{ id: 'cat', pricing: { prompt: 1, completion: 2 }, subscription: { included: true } }]), null);
    assert.equal(listedPrices('claude', [{ id: 'cat', pricing: { prompt: 1, completion: 2 } }]), null);
    assert.equal(listedPrices('openrouter', { error: true }), null);
});

test('a refreshed list replaces its own provider only', async t => {
    const directories = account(t);
    await savePrices(directories, 'chutes', [{ id: 'old', pricing: { input: 1, output: 2 } }]);
    await savePrices(directories, 'openrouter', [{ id: 'cat', pricing: { prompt: '0.000001', completion: '0.000002' } }]);
    await savePrices(directories, 'chutes', [{ id: 'new', pricing: { input: 3, output: 4 } }]);
    await savePrices(directories, 'chutes', []);
    assert.deepEqual(readPrices(directories), {
        chutes: { new: { input: 3, output: 4 } },
        openrouter: { cat: { input: 1, output: 2 } },
    });
});

test('a missing account or a damaged file never throws', async t => {
    const directories = account(t);
    t.mock.method(console, 'warn', () => {});
    const list = [{ id: 'cat', pricing: { input: 1, output: 2 } }];
    await savePrices(undefined, 'chutes', list);
    fs.mkdirSync(path.join(directories.root, 'usage'));
    fs.writeFileSync(path.join(directories.root, 'usage', 'prices.json'), '{broken');
    assert.deepEqual(readPrices(directories), {});
    await savePrices(directories, 'chutes', list);
    assert.deepEqual(readPrices(directories), { chutes: { cat: { input: 1, output: 2 } } });
});
