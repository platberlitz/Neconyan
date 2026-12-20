import assert from 'node:assert/strict';
import test from 'node:test';

import { installFakeDom } from './boxes-and-kitties-fake-dom.js';
import { renderAudioAi } from '../public/scripts/boxes-and-kitties/views/workshop-audio-ai.js';

test('BK13 & BK18: multiple waiting previews stay visible, new generation does not discard them, and failed assign reports partial success', async () => {
    const doc = installFakeDom();
    const calls = [];
    const notices = [];
    const jobs = [
        { id: 'job-1', kind: 'sfx', state: 'ready', description: 'First thunder', provider: 'mock', providerLabel: 'Mock', previewUrl: '/p/1' },
        { id: 'job-2', kind: 'sfx', state: 'ready', description: 'Second chime', provider: 'mock', providerLabel: 'Mock', previewUrl: '/p/2' },
    ];
    const api = {
        call: async (method, url, body) => {
            calls.push({ method, url, body });
            if (url === '/audio/providers') return { providers: [{ id: 'mock', label: 'Mock', hasKey: true, kinds: ['sfx'], limits: { minSeconds: 1, maxSeconds: 10, promptMax: 600 } }] };
            if (url === '/audio/jobs') return { jobs };
            if (url === '/audio/generate') {
                return { job: { id: 'job-3', kind: 'sfx', state: 'running', description: 'Third rain', provider: 'mock', providerLabel: 'Mock' } };
            }
            if (url === '/audio/jobs/job-1/keep') return { item: { id: 'lib-1', kind: 'sfx', name: body.name } };
            return {};
        },
    };
    const root = renderAudioAi({
        api: { audio: api.call },
        player: { button: () => doc.createElement('button') },
        say: text => notices.push(text),
        slotList: () => [{ key: 'battle.hit', label: 'Battle hit' }],
        assign: async () => false,
        kept: () => {},
    });
    doc.body.append(root);
    await new Promise(resolve => setTimeout(resolve, 20));

    const cards = root.querySelectorAll('[data-bk-job-id]');
    assert.equal(cards.length, 2, 'BK13: both waiting previews render');

    const desc = root.querySelector('textarea');
    desc.value = 'Rain on tin roof';
    desc.dispatch('input');
    const buttons = root.querySelectorAll('button');
    const makeBtn = buttons.find(b => /Make sound|Make it|Generate/i.test(b.textContent));
    assert.ok(makeBtn, 'generate button found');
    makeBtn.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls.some(c => /\/discard/.test(c.url)), false, 'BK13: existing ready previews are not discarded before /audio/generate');

    const firstCard = root.querySelector('[data-bk-job-id="job-1"]');
    const select = firstCard.querySelector('select');
    select.value = 'battle.hit';
    select.dispatch('change');
    const keepBtn = firstCard.querySelectorAll('button').find(b => /Keep in Library/i.test(b.textContent));
    keepBtn.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 20));
    const last = notices.at(-1);
    assert.match(last, /could not set it/i, 'BK18: reports partial success when assign returns false');
    assert.doesNotMatch(last, /set for every campaign/i, 'BK18: never claims false assignment success');
});
