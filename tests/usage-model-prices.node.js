import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { groupRows } from '../public/scripts/usage/totals.js';
import { createModelMatcher } from '../src/usage/model-match.js';
import { withReferencePrices } from '../src/usage/reference-prices.js';

const LIST = [
    ['~google/gemini-flash-latest', 9, 9], ['google/gemini-4-neon', 3, 15], ['google/gemini-4-neon:batch', 1.5, 7.5],
    ['google/gemini-3.5-flash', 0.5, 3], ['google/gemini-3.5-flash-lite', 0.1, 0.4], ['google/gemini-3.1-pro-preview', 2, 12],
    ['anthropic/claude-opus-5', 5, 25], ['anthropic/claude-opus-5.6', 4, 20], ['openai/gpt-6-sol', 1, 5], ['openai/gpt-6-sol-pro', 2, 10],
    ['deepseek/deepseek-r1', 0.5, 2], ['meta/llama-3.3-8b', 0.1, 0.2], ['z-ai/glm-5.3:free', 0, 0],
];
const match = createModelMatcher(Object.fromEntries(LIST.map(([id, input, output]) => [id, { input, output }])));
const matched = name => match(name)?.as ?? null;

test('prefixes and suffixes around a model name are seen through', () => {
    for (const name of [
        'gemini-4-neon', 'proxy/gemini-4-neon', 'proxy-gemini-4-neon', '[proxy] Gemini-4-Neon', 'gemini-4-neon-myproxy', 'gemini-4-neon/proxy',
        'vertex/google/gemini-4-neon:free', 'gemini-4-neon-high', 'gemini-4-neon-20261201', 'gemini-4-neon-200k',
    ]) assert.equal(matched(name), 'google/gemini-4-neon', name);
    assert.deepEqual(match('proxy/gemini-4-neon'), { input: 3, output: 15, as: 'google/gemini-4-neon' });
    assert.equal(matched('claude-opus-5-6-20261130'), 'anthropic/claude-opus-5.6');
    assert.equal(matched('proxy/gemini-3.1-pro'), 'google/gemini-3.1-pro-preview');
});

test('the closest name wins, and a different model gets no price', () => {
    assert.equal(matched('proxy/gemini-3.5-flash-lite'), 'google/gemini-3.5-flash-lite');
    assert.equal(matched('proxy/gpt-6-sol-pro'), 'openai/gpt-6-sol-pro');
    for (const name of ['claude-opus-5-9', 'gpt-6-sol-lite', 'gemini-3.5-flash-8b', 'deepseek-r1-distill-llama-3.3-8b', 'gemini-4', 'glm-5.3', 'my-finetune', '', undefined]) {
        assert.equal(matched(name), null, String(name));
    }
});

function account(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-reference-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root };
}

const row = values => ({ provider: 'custom', model: 'proxy/gemini-4-neon', replies: 1, counted: 1, costed: 0, cost: 0, input: 1_000_000, output: 100_000, ...values });
const answer = () => new Response(JSON.stringify({
    data: LIST.map(([id, input, output]) => ({ id, pricing: { prompt: String(input / 1e6), completion: String(output / 1e6) } })),
}));

test('a proxied model is priced and named, from one download that says nothing about the account', async t => {
    const directories = account(t);
    const requests = [];
    const load = async (url, options) => {
        requests.push([url, Object.keys(options)]);
        return answer();
    };
    const [prices] = await Promise.all([1, 2].map(() => withReferencePrices(directories, [row()], {}, load)));
    const [group] = groupRows([row()], 'model', prices);
    assert.equal(group.cost.toFixed(4), '4.5000');
    assert.equal(group.estimated, 1);
    assert.equal(group.pricedAs, 'google/gemini-4-neon');
    await withReferencePrices(directories, [row()], {}, load);
    assert.deepEqual(requests, [['https://openrouter.ai/api/v1/models', ['signal']]]);
});

test('nothing is downloaded when no counted model needs a price', async t => {
    const directories = account(t);
    const load = () => assert.fail('downloaded');
    const own = { nanogpt: { other: { input: 1, output: 2 } } };
    const rows = [row({ provider: 'nanogpt' }), row({ provider: 'ollama' }), row({ counted: 0 }), row({ costed: 1, cost: 0.2 }), row({ model: '' })];
    assert.equal(await withReferencePrices(directories, rows, own, load), own);
    assert.equal(await withReferencePrices(directories, [], own, load), own);
});

test('without a connection the cost stays unknown, and an old list is used while a new one loads', async t => {
    const directories = account(t);
    t.mock.method(console, 'warn', () => {});
    let tries = 0;
    const broken = async () => {
        tries++;
        throw new Error('offline');
    };
    assert.deepEqual(await withReferencePrices(directories, [row()], {}, broken), {});
    assert.deepEqual(await withReferencePrices(directories, [row()], {}, broken), {});
    assert.equal(tries, 1);

    const older = account(t);
    fs.mkdirSync(path.join(older.root, 'usage'));
    fs.writeFileSync(path.join(older.root, 'usage', 'reference-prices.json'), JSON.stringify({ at: 1, prices: { 'google/gemini-4-neon': { input: 7, output: 8 } } }));
    const prices = await withReferencePrices(older, [row()], {}, async () => answer());
    assert.equal(prices.custom['proxy/gemini-4-neon'].input, 7);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setTimeout(resolve, 50));
    const fresh = await withReferencePrices(older, [row()], {}, () => assert.fail('downloaded twice'));
    assert.equal(fresh.custom['proxy/gemini-4-neon'].input.toFixed(2), '3.00');
});
