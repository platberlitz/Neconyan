import test from 'node:test';
import assert from 'node:assert/strict';
import { creatorPrefill, joinCreatorPrefill } from '../public/scripts/creator/prefill.js';
import { parseCreatorJson } from '../public/scripts/creator/code-fence.js';
import { mergeCreatorStep, startCreatorWriting } from '../public/scripts/creator/conversion.js';
import { createCreatorDraft } from '../public/scripts/creator/model.js';
import { assertCreatorReplyNotRefused } from '../public/scripts/creator/refusal.js';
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

/** Joins as both reply paths do: `seeded` is the text sent to the model, `reply` its visible part. */
const join = (text, reply, seeded = reply) => joinCreatorPrefill(text, { text: seeded, reply });
const proposal = createCreatorDraft({ id: 'prefill' });
const step = startCreatorWriting(proposal, { fields: ['description'], messages: [
    { role: 'system', content: 'Return only JSON with fields, questions and coverage.' },
    { role: 'user', content: JSON.stringify({ instruction: 'Describe a patient shipwright.', requestedFields: ['description'], existingFields: { description: '' }, context: '' }) },
] }, 'Writing partner');
const shipwright = { fields: { description: 'A patient shipwright.' }, questions: [], coverage: [] };
const body = '"description":"A patient shipwright."},"questions":[],"coverage":[]}';

test('Catelier keeps an echoed prefill once out of replies that change its spacing or lead with a code fence', () => {
    const expected = shipwright;
    // The echo differs from the prefill in whitespace.
    for (const reply of ['{"fields":{' + body, '{ "fields":\n\t{' + body, '\n\n{"fields":{' + body]) {
        const joined = join(reply, '{"fields": {');
        assert.deepEqual(parseCreatorJson(joined), expected);
        assert.equal(joined.startsWith('{"fields": {'), false, 'the prefill is not glued in front of the echo');
    }
    // A code fence before the echo goes with its closing fence, tight tags included.
    assert.equal(join('```json\n{"fields":{' + body, '{'), '{"fields":{' + body);
    assert.equal(join('\n```JSON {"fields":{' + body + '\n```\n', '{'), '{"fields":{' + body);
    assert.equal(join('```json{"fields":{' + body + '```', '{'), '{"fields":{' + body);
    assert.equal(join('```json{"fields": {"description":' + body + '```', '{"fields": {'), '{"fields": {' + '"description":' + body);
    // Commentary before the fence is not mistaken for a continuation of the prefill.
    assert.equal(join('Here it is:\n```json\n{"fields":{' + body + '\n```', '{'), '{"fields":{' + body);
    // Continuations still get the prefill in front, with their spacing kept.
    assert.equal(join(body, '{"fields": {'), '{"fields": {' + body);
    assert.equal(join('\n\n' + body, '{"fields": {'), '{"fields": {\n\n' + body);
    // A stream that has only reached part of the prefill, or its opening fence, shows that part alone.
    assert.equal(join('{"fields"', '{"fields": {'), '{"fields"');
    assert.equal(join('{"fields"  ', '{"fields": {').trimEnd(), '{"fields"');
    assert.equal(join('{"fields":', '{"fields": {'), '{"fields":');
    assert.equal(join('```json', '{'), '');
    assert.equal(join('```\n', '{'), '');
});

test('Catelier joins continuations and handles echoed prefixes without duplicating them', () => {
    assert.equal(join('"fields":{}}', '{'), '{"fields":{}}');
    assert.equal(join('{"fields":{}}', '{'), '{"fields":{}}');
    assert.equal(join('{"fi', '{"fields":'), '{"fi');
    assert.equal(join('', '{'), '');
});

test('Catelier proposals parse after a prose prefill, with or without an echo or a fence', () => {
    const whole = '{"fields":{' + body;
    for (const [prefill, reply] of [
        // The model continues the prefill.
        ['Sure! Here is the JSON:', whole],
        ['Understood.\n', whole],
        ['Sure!\n{', '"fields":{' + body],
        ['Here is the proposal:\n{\n  "fields": {', body],
        // The model echoes the prefill with other spacing.
        ['Sure!\n{', 'Sure!\n{ "fields":{' + body],
        ['Here is the proposal:\n{\n  "fields": {', 'Here is the proposal:\n{\n"fields": {\n' + body],
        ['Sure! Here is the JSON:', 'Sure! Here is the JSON:\n\n' + whole],
        // The model echoes the prose, then fences the whole proposal instead of continuing it.
        ['Sure!\n', 'Sure!\n```json\n' + whole + '\n```'],
        ['Sure!\n{', 'Sure!\n```json\n' + whole + '\n```'],
        ['Here is the proposal:\n{\n  "fields": {', 'Here is the proposal:\n```json\n' + whole + '\n```'],
        // The model adds its own commentary or fence in front of a complete proposal.
        ['{', 'Here it is:\n```json\n' + whole + '\n```'],
        ['Sure! Here is the JSON:', '```json\n' + whole + '\n```'],
        ['Understood.\n', '```json' + whole + '```'],
    ]) {
        const joined = join(reply, prefill);
        assert.deepEqual(parseCreatorJson(joined), shipwright, `prefill ${JSON.stringify(prefill)} with reply ${JSON.stringify(reply)}`);
        assert.deepEqual(mergeCreatorStep(proposal, step, joined).changes.map(change => change.after), ['A patient shipwright.']);
    }
    // A bare continuation is shown with its prefill, which is what the model was asked to write.
    assert.equal(join('"fields":{' + body, 'Sure!\n{'), 'Sure!\n{"fields":{' + body);
});

test('Catelier drops seeded reasoning from replies on every model', () => {
    const thinking = '<think>Check the {fake} brace in {char}.</think>\n';
    // A closed block has a visible part; an open one has none yet.
    assert.deepEqual(creatorPrefill({ prefill: thinking + '{"fields":' }, 'other'), { text: thinking + '{"fields":', partial: false, reply: '{"fields":' });
    assert.deepEqual(creatorPrefill({ prefill: '<think>Planning for {user}.' }, 'other'), { text: '<think>Planning for {user}.', partial: false, reply: '' });
    assert.deepEqual(creatorPrefill({ prefill: 'Understood.\n{' }, 'other'), { text: 'Understood.\n{', partial: false, reply: 'Understood.\n{' });

    // Closed block: the model continues the visible part, or repeats the whole prefill with other reasoning.
    for (const [reply, joined] of [
        ['{' + body, '{"fields":{' + body],
        [thinking + '{"fields":{' + body, '{"fields":{' + body],
        ['<think>\nMy own {plan} with "quotes".\n</think>\n\n{"fields":{' + body, '{"fields":{' + body],
        ['\n```json\n{"fields":{' + body + '\n```', '{"fields":{' + body],
    ]) {
        const result = join(reply, '{"fields":', thinking + '{"fields":');
        assert.equal(result, joined);
        assert.deepEqual(parseCreatorJson(result), shipwright);
    }
    // Open block: the model finishes the reasoning and closes it with a lone tag, or ignores the prefill.
    for (const reply of [' and check {fake}.\n</think>\n{"fields":{' + body, '</think>{"fields":{' + body, '{"fields":{' + body, '```json\n{"fields":{' + body + '\n```']) {
        const result = join(reply, '', '<think>Planning for {user}.');
        assert.deepEqual(parseCreatorJson(result), shipwright);
    }
    // A stream still inside repeated reasoning shows nothing; one still reasoning shows the text so far.
    assert.equal(join('<think>My own {plan}', '{"fields":', thinking + '{"fields":'), '');
    assert.equal(join(' and check {fake}.', '', '<think>Planning for {user}.'), ' and check {fake}.');
});

test('Catelier still reports truncated replies as incomplete and plain refusals as refusals', () => {
    const cut = '{"fields":{"description":"cut off';
    // One that closes an inner value but is cut off before the outer one is still incomplete.
    for (const [prefill, reply] of [['', cut], ['{"fields": {', '"description":"cut off"}'], ['Sure! Here is the JSON:', '{"fields":{"description":"cut off"}'],
        ['Sure!\n{', cut], ['Sure! Here is the JSON:', cut], ['{', '```json\n' + cut], ['Here is the proposal:\n{\n  "fields": {', '"description":"cut off']]) {
        const joined = join(reply, prefill);
        assert.throws(() => mergeCreatorStep(proposal, step, joined), /incomplete text/, joined);
    }
    const messages = [];
    for (const output of ['I cannot help with this request.', 'I cannot write this character.']) {
        // A refusal that continues the prose prefill, and one that echoes it.
        for (const reply of [output, 'Sure! Here is the JSON: ' + output]) {
            assert.throws(() => assertCreatorReplyNotRefused(join(reply, 'Sure! Here is the JSON:'), messages), { code: 'CREATOR_REFUSAL' }, reply);
        }
        assert.throws(() => assertCreatorReplyNotRefused(join('"fields":{"description":"' + output + '"}}', 'Sure!\n{'), messages), { code: 'CREATOR_REFUSAL' });
    }
    assert.doesNotThrow(() => assertCreatorReplyNotRefused(join('{"fields":{' + body, 'Sure! Here is the JSON:'), messages));
});

test('parseCreatorJson tolerates stray prose openers and reasoning while rejecting truncated JSON', () => {
    for (const valid of [
        'Sure! Let\'s pick {some note} and here is the JSON: {"entries": [1]}',
        'Note: { draft\n{"entries": [1]}',
        'Note: {\n{"entries": [1]}',
        'Note: [draft\n{"entries": [1]}',
        'Note: "draft\n{"entries": [1]}',
        '<think>Consider {draft} and {"entries": []}</think>\n{"entries": [1]}',
        '{"entries": [1]} prose {',
        '{"entries": [1]} prose [',
        '```json\n{"entries": [1]}\n```\nnote {',
        '```json\n{"entries": [1]}\n```\nnote [',
    ]) {
        assert.deepEqual(parseCreatorJson(valid), { entries: [1] }, valid);
    }

    const many = Array.from({ length: 20 }, (_, index) => ({ index }));
    assert.deepEqual(parseCreatorJson(`Sure!\n${JSON.stringify(many)}`), many);

    for (const broken of [
        'Note: }\n{"a":{"b":1}',
        'Note: { draft\n{"a":{"b":1}',
        '{"name":"A","nested":{"x":1}',
        'Here is the proposal:\n```json\n{"fields":{"description":"cut off"}\n```',
        '<think>{"entries": [1]}',
        '{"meta": {"a": 1}, "broken": [1, 2,]}',
        '{"meta": {"a": 1}, "name": "Alice" "age": 30}',
        '{"broken": x, "later": {"b": 2}}',
        '{"a": {"b": [1, 2,]}, "c": {"d": 3}}',
        '[x, {"b": 2}]',
        '{"entries": [1]}}',
    ]) {
        assert.throws(() => parseCreatorJson(broken), SyntaxError, broken);
    }

    // Pathological inputs stay linear-time and never throw RangeError.
    const startedAt = performance.now();
    for (const pathological of [
        '['.repeat(10000),
        '{"a":'.repeat(5000) + ' x',
        '{'.repeat(200000),
    ]) {
        assert.throws(() => parseCreatorJson(pathological), err => err instanceof SyntaxError);
    }
    assert.deepEqual(parseCreatorJson('<think></think>'.repeat(5000) + '{"entries": [1]}'), { entries: [1] });
    assert.equal(performance.now() - startedAt < 2000, true, 'pathological inputs complete in linear time');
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
