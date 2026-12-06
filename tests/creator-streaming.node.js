import test from 'node:test';
import assert from 'node:assert/strict';
import { creatorPrefill, joinCreatorPrefill } from '../public/scripts/creator/prefill.js';
import { collectGenerationStream } from '../public/scripts/generation-stream-result.js';

test('Catelier chooses the prefill for each attempted model without changing its settings', () => {
    const settings = { prefill: '{', partialPrefill: '<think>Plan carefully.</think>{"fields":' };
    for (const model of ['kimi-k3', 'moonshot/kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed']) {
        assert.deepEqual(creatorPrefill(settings, model), { text: settings.partialPrefill, partial: true, reply: '{"fields":' });
    }
    assert.deepEqual(creatorPrefill(settings, 'other'), { text: '{', partial: false, reply: '{' });
    assert.equal(creatorPrefill({ prefill: '{', partialPrefill: '' }, 'kimi-k3').text, '{');
    assert.equal(creatorPrefill({ partialPrefill: '<think>Plan carefully.' }, 'kimi-k3').reply, '');
    assert.equal(settings.prefill, '{');
});

test('Catelier joins continuations and handles echoed prefixes without duplicating them', () => {
    assert.equal(joinCreatorPrefill('"fields":{}}', '{'), '{"fields":{}}');
    assert.equal(joinCreatorPrefill('{"fields":{}}', '{'), '{"fields":{}}');
    assert.equal(joinCreatorPrefill('{"fi', '{"fields":'), '{"fi');
    assert.equal(joinCreatorPrefill('', '{'), '');
});

test('Catelier keeps an echoed prefill once out of replies that change its spacing or lead with a code fence', () => {
    const body = '"description":"A patient shipwright."},"questions":[],"coverage":[]}';
    const expected = { fields: { description: 'A patient shipwright.' }, questions: [], coverage: [] };
    // The echo differs from the prefill in whitespace.
    for (const reply of ['{"fields":{' + body, '{ "fields":\n\t{' + body, '\n\n{"fields":{' + body]) {
        const joined = joinCreatorPrefill(reply, '{"fields": {');
        assert.deepEqual(JSON.parse(joined), expected);
        assert.equal(joined.startsWith('{"fields": {'), false, 'the prefill is not glued in front of the echo');
    }
    // A code fence before the echo goes with its closing fence.
    assert.equal(joinCreatorPrefill('```json\n{"fields":{' + body, '{'), '{"fields":{' + body);
    assert.equal(joinCreatorPrefill('\n```JSON {"fields":{' + body + '\n```\n', '{'), '{"fields":{' + body);
    // Continuations still get the prefill in front, with their spacing kept.
    assert.equal(joinCreatorPrefill(body, '{"fields": {'), '{"fields": {' + body);
    assert.equal(joinCreatorPrefill('\n\n' + body, '{"fields": {'), '{"fields": {\n\n' + body);
    // A stream that has only reached part of the prefill shows that part alone.
    assert.equal(joinCreatorPrefill('{"fields"', '{"fields": {'), '{"fields"');
    assert.equal(joinCreatorPrefill('{"fields"  ', '{"fields": {').trimEnd(), '{"fields"');
    assert.equal(joinCreatorPrefill('{"fields":', '{"fields": {'), '{"fields":');
    assert.equal(joinCreatorPrefill('```\n', '{'), '');
});

test('Auxiliary streams report cumulative text and preserve length stops', async () => {
    const updates = [];
    const result = await collectGenerationStream(async function* () {
        yield { text: 'First', state: { reasoning: 'Plan' } };
        yield { text: 'First second', state: { finishReason: 'length' } };
        yield { text: 'First second', state: {} };
    }, { onChunk: chunk => updates.push(chunk.text) });
    assert.deepEqual(updates, ['First', 'First second', 'First second']);
    assert.equal(result.choices[0].finish_reason, 'length');
    assert.equal(result.choices[0].message.content, 'First second');
});

test('Auxiliary streams reject cut-short or blocked output and cancellation', async () => {
    for (const status of ['truncated', 'blocked', 'error']) {
        await assert.rejects(collectGenerationStream(async function* () {
            yield { text: '{"fields":{}}', state: { outcome: { status } } };
        }), /did not complete/);
    }
    const controller = new AbortController();
    await assert.rejects(collectGenerationStream(async function* () {
        yield { text: 'First', state: {} };
        controller.abort();
        yield { text: 'Late reply', state: {} };
    }, { signal: controller.signal }), { name: 'AbortError' });
});
