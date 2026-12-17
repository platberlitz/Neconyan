import assert from 'node:assert/strict';
import test from 'node:test';

import { pruneSpeakerQueue, queuePosition, toggleQueuedSpeaker } from '../public/scripts/group-chat-queue.js';
import { describeGroupStage } from '../public/scripts/group-chat-stage.js';
import { matchGroupBarHotkey } from '../public/scripts/group-chat-hotkeys.js';

test('the speaker queue adds members in tap order and a second tap takes them out', () => {
    let queue = toggleQueuedSpeaker([], 'juniper.png');
    queue = toggleQueuedSpeaker(queue, 'bram.png');
    assert.deepEqual(queue, ['juniper.png', 'bram.png']);
    assert.equal(queuePosition(queue, 'bram.png'), 2);
    assert.equal(queuePosition(queue, 'pip.png'), 0);
    assert.deepEqual(toggleQueuedSpeaker(queue, 'juniper.png'), ['bram.png']);
    assert.deepEqual(toggleQueuedSpeaker(null, ''), []);
});

test('the queue drops members who were muted, marked away or removed, keeping the order', () => {
    const queue = ['bram.png', 'pip.png', 'juniper.png', 'bram.png'];
    assert.deepEqual(pruneSpeakerQueue(queue, ['juniper.png', 'bram.png']), ['bram.png', 'juniper.png']);
    assert.deepEqual(pruneSpeakerQueue(queue, []), []);
    assert.deepEqual(pruneSpeakerQueue(undefined, ['bram.png']), []);
});

test('the stage line names the queue: short on phones, the existing Next up wording on desktop', () => {
    const one = describeGroupStage({ queue: ['Juniper'], strategy: 'natural', present: 5, total: 6, location: 'Harbour tavern' });
    assert.equal(one.short, 'Next: Juniper');
    assert.equal(one.long, 'Next up: Juniper');
    assert.equal(one.sceneShort, '5 of 6 here · Harbour tavern');
    assert.equal(one.sceneLong, 'Scene · Harbour tavern · 5 of 6 here');
    assert.equal(one.sentence, 'Next up: Juniper. Scene · Harbour tavern · 5 of 6 here.');
    assert.equal(one.tone, 'queued');

    const two = describeGroupStage({ queue: ['Juniper', 'Bram'], present: 2, total: 2 });
    assert.equal(two.short, 'Next: Juniper +1');
    assert.equal(two.long, 'Next up: Juniper, then Bram');
    assert.equal(two.sceneShort, '2 of 2 here');
});

test('the stage line describes each reply order when nobody is queued', () => {
    const forms = strategy => describeGroupStage({ strategy, total: 3, present: 3 });
    assert.deepEqual([forms('natural').short, forms('natural').long], ['Whoever fits', 'Whoever fits answers']);
    assert.deepEqual([forms('manual').short, forms('manual').long], ['You pick', 'You pick who answers']);
    assert.deepEqual([forms('director').short, forms('director').long], ['Director picks', 'Scene Director picks who answers']);
    assert.deepEqual([forms('list').short, forms('list').long], ['Roster order', 'Members answer in roster order']);
    const pooled = describeGroupStage({ strategy: 'pooled', predicted: ['A', 'B', 'C'] });
    assert.deepEqual([pooled.short, pooled.long], ['One of 3 answers', 'Next from: A, B, C']);
    const listed = describeGroupStage({ strategy: 'list', predicted: ['Kit'] });
    assert.deepEqual([listed.short, listed.long], ['Next: Kit', 'Next up: Kit']);
    const picked = describeGroupStage({ strategy: 'director', predicted: ['Bram'] });
    assert.equal(picked.long, 'Director picked: Bram');
    const waiting = describeGroupStage({ strategy: 'director', directorWaiting: true, directorReason: 'Nobody was addressed' });
    assert.deepEqual([waiting.short, waiting.long], ['Waiting for you', 'Waiting for you · Nobody was addressed']);
});

test('a blocked pick outranks talking, which outranks the manual prompt, whispers and the queue', () => {
    const base = { queue: ['Juniper'], whisper: ['Saffron', 'Pip'], awaitingPick: true, talking: 2, strategy: 'manual' };
    const muted = describeGroupStage({ ...base, blocked: { name: 'Pip', reason: 'muted' } });
    assert.deepEqual([muted.short, muted.long, muted.tone], ['Pip is muted', 'Pip is muted. Unmute to let them speak.', 'blocked']);
    const away = describeGroupStage({ ...base, blocked: { name: 'Pip', reason: 'away' } });
    assert.equal(away.long, 'Pip is away. Bring them back to let them speak.');
    assert.equal(away.sentence, 'Pip is away. Bring them back to let them speak. Scene · 0 of 0 here.');

    const talking = describeGroupStage(base);
    assert.deepEqual([talking.short, talking.long, talking.tone], ['Talking · 2 left', 'Talking among themselves · 2 left', 'talking']);

    const awaiting = describeGroupStage({ ...base, talking: null });
    assert.deepEqual([awaiting.short, awaiting.long], ['Who answers?', 'Your message is in. Who answers?']);
    assert.equal(awaiting.sentence, 'Your message is in. Who answers? Scene · 0 of 0 here.');

    const whisper = describeGroupStage({ ...base, talking: null, awaitingPick: false });
    assert.deepEqual([whisper.short, whisper.long], ['Whisper: Saffron +1', 'Whisper to Saffron, Pip']);
});

test('the stage line runs every caption through the translator tag', () => {
    const seen = [];
    const t = (strings, ...values) => {
        seen.push(strings.join('${}'));
        return strings.reduce((text, part, index) => text + part + (index < values.length ? `[${values[index]}]` : ''), '');
    };
    const result = describeGroupStage({ queue: ['Juniper'], present: 1, total: 2 }, t);
    assert.equal(result.long, 'Next up: [Juniper]');
    assert.ok(seen.includes('${} of ${} here'));
    assert.ok(seen.includes('Scene'));
});

test('group bar shortcuts use Alt with C, L and W and ignore other modifiers', () => {
    const key = (code, extra = {}) => matchGroupBarHotkey({ code, altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, repeat: false, ...extra });
    assert.equal(key('KeyC'), 'cast');
    assert.equal(key('KeyL'), 'talk');
    assert.equal(key('KeyW'), 'scene');
    assert.equal(key('Digit1'), '');
    assert.equal(key('KeyL', { ctrlKey: true }), '');
    assert.equal(key('KeyL', { shiftKey: true }), '');
    assert.equal(key('KeyL', { repeat: true }), '');
    assert.equal(key('KeyL', { altKey: false }), '');
});
