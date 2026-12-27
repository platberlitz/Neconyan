import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { jobFeature, materialPresetName } from '../src/usage/features.js';
import { createUsageReader, normaliseUsage } from '../src/usage/reply-usage.js';
import { clearUsage, readUsage, recordReply, USAGE_MONTHS } from '../src/usage/store.js';
import { trackReplyUsage, USAGE_HEADER } from '../src/usage/track-reply.js';

const event = value => `data: ${JSON.stringify(value)}\n\n`;

function account(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-usage-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root };
}

function fakeResponse() {
    const response = new EventEmitter();
    response.statusCode = 200;
    response.sent = [];
    response.write = function (chunk) {
        this.sent.push(String(chunk));
        return true;
    };
    response.end = function (chunk) {
        if (chunk !== undefined) this.write(chunk);
        this.emit('finish');
        this.emit('close');
    };
    response.send = function (body) {
        return this.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    response.json = function (body) {
        return this.send(JSON.stringify(body));
    };
    return response;
}

function tracked(options = {}) {
    const records = [];
    const response = fakeResponse();
    const request = { user: { directories: { root: '/account' } }, headers: {}, ...options };
    trackReplyUsage(request, response, { provider: 'openai', model: 'demo' }, (directories, reply) => records.push(reply));
    return { records, response };
}

test('reads each provider\'s own names for the counts', () => {
    assert.deepEqual(normaliseUsage({ prompt_tokens: 10, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 6 }, completion_tokens_details: { reasoning_tokens: 3 }, cost: 0.02 }),
        { input: 10, output: 4, cached: 6, reasoning: 3, cost: 0.02 });
    assert.deepEqual(normaliseUsage({ input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }),
        { input: 130, output: 4, cached: 100, reasoning: null, cost: null });
    assert.deepEqual(normaliseUsage({ promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 5 }),
        { input: 10, output: 9, cached: null, reasoning: 5, cost: null });
    assert.deepEqual(normaliseUsage({ prompt_eval_count: 10, eval_count: 4 }),
        { input: 10, output: 4, cached: null, reasoning: null, cost: null });
    assert.equal(normaliseUsage({ total_tokens: 'many' }), null);
});

test('joins counts from separate stream events, however the stream is cut', () => {
    const stream = Buffer.from([
        ': keep-alive\n\n',
        event({ type: 'message_start', message: { usage: { input_tokens: 25, output_tokens: 1 } } }),
        event({ type: 'content_block_delta', delta: { text: 'Miaow, café 猫' } }),
        event({ type: 'message_delta', usage: { output_tokens: 15 } }),
    ].join(''));
    for (const size of [1, 7, stream.length]) {
        const reader = createUsageReader();
        for (let start = 0; start < stream.length; start += size) reader.push(stream.subarray(start, start + size));
        assert.deepEqual(reader.finish(), { input: 25, output: 15, cached: null, reasoning: null, cost: null });
    }
});

test('a streamed reply is counted once and passed on unchanged', () => {
    const { records, response } = tracked({ usageLabel: { feature: 'Roleplay', preset: 'Director' } });
    const parts = [event({ choices: [{ delta: { content: 'Hi' } }] }), event({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 2 } }), 'data: [DONE]\n\n'];
    for (const part of parts) response.write(part);
    response.end();

    assert.deepEqual(response.sent, parts);
    assert.equal(records.length, 1);
    assert.equal(records[0].feature, 'Roleplay');
    assert.equal(records[0].preset, 'Director');
    assert.deepEqual([records[0].usage.input, records[0].usage.output], [8, 2]);
});

test('a whole reply is counted once through send, json or end', () => {
    const body = { choices: [{ message: { content: 'Hi' } }], usage: { prompt_tokens: 8, completion_tokens: 2 } };
    for (const reply of [response => response.send(body), response => response.json(body), response => response.end(JSON.stringify(body))]) {
        const { records, response } = tracked();
        reply(response);
        assert.equal(records.length, 1);
        assert.equal(records[0].usage.input, 8);
        assert.deepEqual(JSON.parse(response.sent.join('')), body);
    }
});

test('failed replies are left out, and a reply without counts is kept as unknown', () => {
    const refused = tracked();
    refused.response.statusCode = 502;
    refused.response.send({ error: true });
    assert.equal(refused.records.length, 0);

    const failed = tracked();
    failed.response.send({ error: { message: 'No credit' } });
    assert.equal(failed.records.length, 0);

    const uncounted = tracked();
    uncounted.response.send({ choices: [{ message: { content: 'Hi' } }] });
    assert.equal(uncounted.records.length, 1);
    assert.equal(uncounted.records[0].usage, null);
});

test('a reply that outlives its page is counted when it really ends', () => {
    const left = tracked();
    left.response.emit('close');
    assert.equal(left.records.length, 1);

    const resumable = tracked({ resumableGeneration: {} });
    resumable.response.emit('close');
    assert.equal(resumable.records.length, 0);
    resumable.response.end(event({ usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    assert.equal(resumable.records.length, 1);
    assert.equal(resumable.records[0].usage.input, 3);
});

test('the browser label is read from its header, and a damaged one is ignored', () => {
    const label = Buffer.from(JSON.stringify({ feature: 'Chat', preset: 'Café 猫' })).toString('base64');
    const named = tracked({ headers: { [USAGE_HEADER]: label } });
    named.response.send({ choices: [] });
    assert.equal(named.records[0].preset, 'Café 猫');

    const damaged = tracked({ headers: { [USAGE_HEADER]: 'not base64 json' } });
    damaged.response.send({ choices: [] });
    assert.equal(damaged.records[0].feature, undefined);
});

test('a converter can hand over counts it would otherwise drop', () => {
    const { records, response } = tracked();
    response.write(event({ choices: [{ text: 'Hi' }] }));
    response.reportReplyUsage({ response: 'Hi', prompt_eval_count: 12, eval_count: 3 });
    response.end();
    assert.deepEqual([records[0].usage.input, records[0].usage.output], [12, 3]);
});

test('daily totals add up, stay apart by name and hold no other fields', async t => {
    const directories = account(t);
    const now = new Date(2026, 11, 27, 12);
    const reply = { feature: 'Chat', provider: 'openai', model: 'demo', preset: 'Director', time: 2000, wait: 500, text: 'secret',
        usage: { input: 10, output: 4, cached: null, reasoning: null, cost: 0.5 } };
    await Promise.all([recordReply(directories, reply, now), recordReply(directories, { ...reply, usage: null }, now), recordReply(directories, { ...reply, preset: 'Other' }, now)]);

    const { rows, damaged } = readUsage(directories);
    assert.equal(damaged, false);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.find(row => row.preset === 'Director'), {
        day: '2026-12-27', feature: 'Chat', provider: 'openai', model: 'demo', preset: 'Director',
        replies: 2, counted: 1, input: 10, output: 4, cached: 0, reasoning: 0, costed: 1, cost: 0.5, timed: 2, time: 4000, waited: 2, wait: 1000,
    });
    assert.ok(!fs.readFileSync(path.join(directories.root, 'usage', '2026-12.json'), 'utf8').includes('secret'));

    await clearUsage(directories);
    assert.deepEqual(readUsage(directories).rows, []);
});

test('old months are dropped, and a damaged month is reported without being overwritten', async t => {
    const directories = account(t);
    for (let month = 0; month < USAGE_MONTHS + 2; month++) {
        await recordReply(directories, { feature: 'Chat', time: 1 }, new Date(2025, month, 15));
    }
    const files = fs.readdirSync(path.join(directories.root, 'usage')).filter(file => file.endsWith('.json')).sort();
    assert.equal(files.length, USAGE_MONTHS);
    assert.equal(files[0], '2025-03.json');

    const newest = path.join(directories.root, 'usage', files.at(-1));
    fs.writeFileSync(newest, '{ damaged');
    t.mock.method(console, 'warn', () => {});
    await recordReply(directories, { feature: 'Chat', time: 1 }, new Date(2026, 2, 16));
    assert.equal(fs.readFileSync(newest, 'utf8'), '{ damaged');
    const usage = readUsage(directories);
    assert.equal(usage.damaged, true);
    assert.equal(usage.rows.length, USAGE_MONTHS - 1);
});

test('server jobs are named by feature, with the preset they used', () => {
    assert.equal(jobFeature('roleplay.agent'), 'Agents');
    assert.equal(jobFeature('roleplay.reply'), 'Roleplay');
    assert.equal(jobFeature('constructor.reply'), '');
    assert.equal(jobFeature(undefined), '');
    assert.equal(materialPresetName({ kind: 'active', active: { preset_settings_openai: 'Director' }, preset: { temperature: 1 } }), 'Director');
    assert.equal(materialPresetName({ profile: { preset: 'Saved' }, active: { preset_settings_openai: 'Director' } }), 'Saved');
    assert.equal(materialPresetName({ profile: {}, active: { preset_settings_openai: 'Director' } }), '');
});
