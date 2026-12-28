/* eslint playwright/expect-expect: off -- Node assertions run through the comparison helper. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { createWorldInfoTokenBudget, getTokenBoundKind } from '../public/scripts/world-info-token-budget.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { countOpenAIChatTokens, router } = await import('../src/endpoints/tokenizers.js');

const MODELS = ['claude', 'llama3', 'llama', 'mistral', 'yi', 'gemma', 'jamba', 'gpt-4', 'gpt-4o', 'gpt-3.5-turbo-0301'];
const PIECES = [
    'The lighthouse keeper counts every lantern twice. ', 'harbour', ' ', '    ', '\n', '\n\n\n', '\t', '...', '!!!???', '----',
    '灯台守は毎晩数える。', '고양이', 'Привет, мир', 'مرحبا', '🐈‍⬛', '👩‍👩‍👧‍👦', 'e\u0301', 'é', '\uFDFA', '\u3300', 'ﬃ', '\u200B', '\uD800',
    '{"name": "Miso", "age": 3}', '<b>bold</b>', '**', '```', '0123456789', 'antidisestablishmentarianism', '\u0000', '[INST]',
];
// The OpenAI tokenisers refuse text holding this marker, so it only joins some rounds.
const REFUSED_PIECE = '<|endoftext|>';

function createRandom(seed) {
    let state = seed;
    return () => {
        state = (state + 0x6D2B79F5) | 0;
        let value = Math.imul(state ^ (state >>> 15), 1 | state);
        value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

function createEntries(random, count, pieces) {
    return Array.from({ length: count }, () => ({
        content: Array.from({ length: Math.floor(random() * 14) }, () => pieces[Math.floor(random() * pieces.length)]).join(''),
        ignoreBudget: random() < 0.08,
    }));
}

async function acceptCountingEveryEntry(entries, budget, countTokens) {
    let content = '';
    const accepted = [];
    for (const [index, entry] of entries.entries()) {
        const next = `${content}${entry.content}\n`;
        if (!entry.ignoreBudget && await countTokens(next) >= budget) continue;
        content = next;
        accepted.push(index);
    }
    return { accepted, content };
}

async function acceptWithBudget(entries, budget, countTokens, boundKind) {
    const text = createWorldInfoTokenBudget({ countTokens, budget, boundKind });
    const accepted = [];
    for (const [index, entry] of entries.entries()) {
        if (await text.add(`${entry.content}\n`, { ignoreBudget: entry.ignoreBudget })) accepted.push(index);
    }
    return { accepted, content: text.content };
}

for (const model of MODELS) {
    test(`${model}: accepts the same lorebook entries as counting every one`, async (t) => {
        t.mock.method(console, 'warn', () => {});
        const random = createRandom(20261228);
        const countTokens = async text => countOpenAIChatTokens(model, model, [{ role: 'system', content: text }]);
        for (let round = 0; round < 24; round++) {
            const entries = createEntries(random, 40, round % 4 === 3 ? [...PIECES, REFUSED_PIECE] : PIECES);
            const budget = [0, 5, 60, 150, 400, 900][round % 6] + Math.floor(random() * 40);
            assert.deepEqual(
                await acceptWithBudget(entries, budget, countTokens, getTokenBoundKind(model)),
                await acceptCountingEveryEntry(entries, budget, countTokens),
                `round ${round}, budget ${budget}`,
            );
        }
    });
}

test('counts only when the budget could be reached', async () => {
    const entries = Array.from({ length: 400 }, (_, index) => ({ content: `Entry ${index} describes a quiet street.` }));
    let requests = 0;
    const countTokens = async text => {
        requests++;
        return countOpenAIChatTokens('gpt-4o', 'gpt-4o', [{ role: 'system', content: text }]);
    };

    const roomy = await acceptWithBudget(entries, 100000, countTokens, 'pieces');
    assert.equal(roomy.accepted.length, 400);
    assert.equal(requests, 0);

    await acceptWithBudget(entries, 5000, countTokens, 'pieces');
    assert.ok(requests > 0 && requests < 40, `${requests} requests`);
});

test('counts every entry when the tokeniser has no proven limit', async () => {
    const entries = Array.from({ length: 10 }, () => ({ content: 'Short.' }));
    let requests = 0;
    await acceptWithBudget(entries, 100000, async text => {
        requests++;
        return text.length;
    }, getTokenBoundKind('command-r'));
    assert.equal(requests, 10);
});

test('only tokenisers with a proven limit may skip a count', () => {
    for (const model of ['claude', 'llama3', 'gpt-4', 'gpt-4o', 'gpt-4.1-mini', 'gpt-5.1', 'gpt-3.5-turbo', 'o1', 'o3-mini', 'GPT-4o', 'my-own-model', 'anthropic/claude-sonnet-4', 'meta/Llama-3.3-70B']) {
        assert.equal(getTokenBoundKind(model), 'pieces', model);
    }
    for (const model of ['llama', 'mistral', 'yi', 'gemma', 'jamba', 'mistral-large', 'gemini-3-pro']) assert.equal(getTokenBoundKind(model), 'bytes', model);
    for (const model of ['', undefined, null, 'qwen2', 'qwen3-32b', 'command-r', 'command-a', 'nemo', 'deepseek', 'deepseek/deepseek-chat', 'text-davinci-003', 'nemo#gpt-4', 'a&b']) {
        assert.equal(getTokenBoundKind(model), '', String(model));
    }
});

for (const model of MODELS) {
    test(`${model}: long runs of symbols and spaces are accepted as when counting every one`, async () => {
        const random = createRandom(4242);
        const countTokens = async text => countOpenAIChatTokens(model, model, [{ role: 'system', content: text }]);
        const runs = ['=', '-', ' ', '\n', '\t', '*', '.', '─', '🐾', '\u0301', 'ﾞ', '」'];
        for (let round = 0; round < 12; round++) {
            const entries = Array.from({ length: 25 }, () => ({
                content: `${random() < 0.5 ? 'cat' : ''}${runs[Math.floor(random() * runs.length)].repeat(Math.floor(random() * 90))}`,
            }));
            const budget = 40 + Math.floor(random() * 500);
            assert.deepEqual(
                await acceptWithBudget(entries, budget, countTokens, getTokenBoundKind(model)),
                await acceptCountingEveryEntry(entries, budget, countTokens),
                `round ${round}, budget ${budget}`,
            );
        }
    });
}

test('a very long run of symbols is read once', async () => {
    let requests = 0;
    const text = createWorldInfoTokenBudget({ budget: 1000, boundKind: 'pieces', countTokens: async () => { requests++; return 10; } });
    const started = performance.now();
    assert.equal(await text.add(`${'word '.repeat(100000)}${'-'.repeat(400000)}\n`), true);
    assert.equal(requests, 1);
    // Reading the run once takes milliseconds; trying it from every start takes minutes.
    assert.ok(performance.now() - started < 5000);
});

for (const model of MODELS) {
    test(`${model}: a long chain of small entries stops at the same one`, async () => {
        const random = createRandom(77);
        const words = ['cat', 'Miso', '猫', '!', '...', ' ', 'é', '12', '\n', '🐾'];
        const entries = Array.from({ length: 1500 }, () => ({
            content: Array.from({ length: 1 + Math.floor(random() * 3) }, () => words[Math.floor(random() * words.length)]).join(''),
        }));
        const countTokens = async text => countOpenAIChatTokens(model, model, [{ role: 'system', content: text }]);
        // Nothing is counted for a long way here, so any error in the limit would have added up.
        for (const budget of [700, 1900]) {
            const text = createWorldInfoTokenBudget({ countTokens, budget, boundKind: getTokenBoundKind(model) });
            let accepted = 0;
            while (accepted < entries.length && await text.add(`${entries[accepted].content}\n`)) accepted++;
            assert.ok(accepted > 100 && accepted < entries.length, `${accepted} accepted`);
            assert.ok(await countTokens(text.content) < budget);
            assert.ok(await countTokens(`${text.content}${entries[accepted].content}\n`) >= budget);
        }
    });
}

test('real count requests agree for the names people type', async (t) => {
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(router);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await new Promise(resolve => server.once('listening', resolve));

    for (const model of ['my-own-model', 'anthropic/claude-sonnet-4', 'claude', 'meta/Llama-3.3-70B', 'mistral-large', 'gemini-3-pro', 'gpt-5.1', 'gpt-4.1-mini']) {
        assert.notEqual(getTokenBoundKind(model), '', model);
        let requests = 0;
        const countTokens = async (text) => {
            requests++;
            const response = await fetch(`http://127.0.0.1:${server.address().port}/openai/count?model=${model}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([{ role: 'system', content: text }]),
            });
            return (await response.json()).token_count;
        };
        const entries = createEntries(createRandom(99), 120, PIECES);
        const result = await acceptWithBudget(entries, 1200, countTokens, getTokenBoundKind(model));
        const quick = requests;
        requests = 0;
        assert.deepEqual(result, await acceptCountingEveryEntry(entries, 1200, countTokens), model);
        assert.ok(quick < requests, `${model}: ${quick} of ${requests} requests`);
    }
});
