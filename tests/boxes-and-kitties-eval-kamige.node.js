import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { CASES, createRecorder, parseArgs } from '../scripts/boxes-and-kitties-eval-kamige.js';

// The live cases themselves need a model; here a made-up one answers, so that the script cannot rot.
const answering = reply => createRecorder({
    url: 'http://model.test/v1', key: 'secret-key', model: 'claude-code/test',
    fetchImpl: async (_url, { body }) => ({ ok: true, json: async () => ({ choices: [{ message: { content: reply(JSON.parse(body).messages.at(-1).content) }, finish_reason: 'stop' }] }) }),
});
const said = answer => text => (text.startsWith('Read only this:') ? JSON.stringify({ answer, why: 'Because.' }) : 'I keep my own counsel tonight.');

describe('The live cases of a kamige', () => {
    it('run on claude-code models only, one at a time', () => {
        assert.throws(() => parseArgs(['--case', 'press', '--model', 'other/model']), /claude-code/);
        assert.throws(() => parseArgs(['--case', 'everything']), /Choose one case/);
        assert.throws(() => parseArgs(['--case', 'typed']), /--from/);
        assert.equal(parseArgs(['--case', 'charts']).times, 10);
    });

    it('never let the key out of a failed request', async () => {
        const live = createRecorder({ url: 'http://model.test/v1', key: 'secret-key', model: 'claude-code/test', fetchImpl: async () => { throw new Error('refused secret-key'); } });
        await assert.rejects(live.generate({ messages: [] }), error => !error.message.includes('secret-key'));
        assert.doesNotMatch(JSON.stringify(live.requests), /secret-key/);
    });

    for (const [name, count] of [['press', 3], ['house', 9]]) {
        it(`fail where the judge has a doubt, and pass where it has none (${name})`, async () => {
            const good = await CASES[name](answering(said('no')), { times: 1 });
            assert.equal(good.length, count);
            assert.deepEqual(good.filter(row => !row.passed).map(row => row.faults), []);
            for (const row of good) assert.match(row.reply, /I keep my own counsel tonight\./);
            assert.ok((await CASES[name](answering(said('yes')), { times: 1 })).every(row => !row.passed));
        });
    }

    it('ask the narrator at each of the fourteen stage words', async () => {
        const live = answering(text => (text.startsWith('Read only this:') ? '{"answer": "no", "why": ""}' : '@narrate: Ada sets the lamp down and looks at the door, and the room waits for somebody to speak.'));
        const rows = await CASES.warmth(live, {});
        assert.equal(rows.length, 14);
        assert.deepEqual(rows.filter(row => !row.passed).map(row => [row.name, row.faults]), []);
    });
});
