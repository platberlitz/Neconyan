/* eslint playwright/expect-expect: off -- Node assertions run through the comparison helper. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createWorldInfoTokenBudget } from '../public/scripts/world-info-token-budget.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { countOpenAIChatTokens } = await import('../src/endpoints/tokenizers.js');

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

async function acceptWithBudget(entries, budget, countTokens, canEstimate) {
    const text = createWorldInfoTokenBudget({ countTokens, budget, canEstimate });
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
                await acceptWithBudget(entries, budget, countTokens, true),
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

    const roomy = await acceptWithBudget(entries, 100000, countTokens, true);
    assert.equal(roomy.accepted.length, 400);
    assert.equal(requests, 0);

    await acceptWithBudget(entries, 5000, countTokens, true);
    assert.ok(requests > 0 && requests < 40, `${requests} requests`);
});

test('counts every entry when the tokeniser is not a bundled one', async () => {
    const entries = Array.from({ length: 10 }, () => ({ content: 'Short.' }));
    let requests = 0;
    await acceptWithBudget(entries, 100000, async text => {
        requests++;
        return text.length;
    }, false);
    assert.equal(requests, 10);
});
