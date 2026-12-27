import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { usageHeaders } from '../public/scripts/usage-label.js';
import { trackReplyUsage } from '../src/usage/track-reply.js';

function recordedLabel(headers) {
    const saved = [];
    const response = Object.assign(new EventEmitter(), {
        statusCode: 200,
        write: () => true,
        end: () => {},
        send: () => {},
        json: () => {},
    });
    const request = { headers, user: { directories: { root: '/unused' } } };
    trackReplyUsage(request, response, { provider: 'openai', model: 'demo' }, (_directories, reply) => { saved.push(reply); });
    response.json({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } });
    assert.equal(saved.length, 1);
    return { feature: saved[0].feature, preset: saved[0].preset };
}

test('the server reads the label the page sent, whatever letters the preset uses', () => {
    const label = { feature: 'Roleplay', preset: 'Pura\'s プリセット 🐈' };
    assert.deepEqual(recordedLabel(usageHeaders(label)), label);
});

test('the label is plain ASCII, so it can travel as a header', () => {
    const value = usageHeaders({ feature: 'Roleplay', preset: 'Ñandú 🐈' })['x-neconyan-usage'];
    assert.match(value, /^[A-Za-z0-9+/=]+$/);
});

test('a very long preset name still fits', () => {
    const { preset } = recordedLabel(usageHeaders({ feature: 'Roleplay', preset: '猫'.repeat(5000) }));
    assert.equal(preset, '猫'.repeat(200));
});
