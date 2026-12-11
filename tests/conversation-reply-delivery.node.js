import assert from 'node:assert/strict';
import test from 'node:test';
import { deliverConversationReply, splitChatroomMessages } from '../public/scripts/neconyan-conversation/reply-delivery.js';

test('shared delivery preserves quoted commands, speaker references and the successful-append boundary', async () => {
    const speakers = [{ avatar: 'a.png', name: 'Aster' }, { avatar: 'b.png', name: 'Birch' }];
    const settings = { schedule_command_enabled: true, selfie_command_enabled: true };
    const events = [];
    const host = {
        fallbackSpeaker: speakers[0], groupId: 'group', getSpeakers: () => speakers,
        append: async (text, speaker, options) => { events.push(['append', text, speaker.avatar, options]); return true; },
        commitCommands: async (commands, speaker) => { events.push(['commands', commands, speaker]); },
        generateImage: async (context, speaker, options) => { events.push(['image', context, speaker.avatar, options]); return true; },
    };
    const output = await deliverConversationReply('Aster: Hello [schedule_update: status="dnd" activity="working"]\nBirch: Hi [selfie: context="at my desk"]\nBirch: Another message', settings, host);
    assert.equal(output.posted, true);
    assert.deepEqual(output.text, ['Hello', 'Hi', 'Another message']);
    assert.deepEqual(events.map(event => event[0]), ['append', 'commands', 'append', 'image', 'append']);
    assert.deepEqual(events[1][1].scheduleUpdates, ['status="dnd" activity="working"']);
    assert.equal(events[2][3].attachReplyReference, true);
    assert.equal(events[3][1], 'at my desk');
    assert.equal(events[3][3].attachReplyReference, false);
    assert.equal(events[4][3].attachReplyReference, false);
    events.length = 0;
    await deliverConversationReply('Aster: Later [schedule_update: status="dnd"]', settings, { ...host, append: async () => false });
    assert.equal(events.length, 0);
    await deliverConversationReply('Later [schedule_update: status="dnd"]\nAgain', settings, { ...host, groupId: '' });
    assert.deepEqual(events[1][1].scheduleUpdates, ['status="dnd"']);
});

test('the host and a partner both send one message per line in a direct chat', async () => {
    const speaker = { avatar: 'a.png', name: 'Aster' };
    const messages = [];
    const host = { fallbackSpeaker: speaker, append: async text => { messages.push(text); return true; } };
    const result = await deliverConversationReply('Hey.\nHow are you?\n\nI was waiting for you.', {}, host);
    assert.deepEqual(result.text, ['Hey.', 'How are you?', 'I was waiting for you.']);
    assert.deepEqual(messages, result.text);
});

test('a group reply keeps a speaker name with its following lines', async () => {
    const speakers = [{ avatar: 'a.png', name: 'Aster' }, { avatar: 'b.png', name: 'Birch' }];
    const posted = [];
    const host = {
        fallbackSpeaker: speakers[0], groupId: 'group', getSpeakers: () => speakers,
        append: async (text, speaker) => { posted.push([speaker.avatar, text]); return true; },
    };
    const result = await deliverConversationReply('Aster: Hello\none moment\nBirch: Hi!', {}, host);
    assert.equal(result.posted, true);
    assert.deepEqual(posted, [['a.png', 'Hello'], ['a.png', 'one moment'], ['b.png', 'Hi!']]);
});

test('a closed code fence stays one message and an unclosed fence does not join the reply', async () => {
    const speaker = { avatar: 'a.png', name: 'Aster' };
    const messages = [];
    const host = { fallbackSpeaker: speaker, append: async text => { messages.push(text); return true; } };
    const code = '```js\nconst a = 1;\nconst b = 2;\n```';
    await deliverConversationReply(`Try this:\n${code}\nIt prints 3.`, {}, host);
    assert.deepEqual(messages, ['Try this:', code, 'It prints 3.']);
    messages.length = 0;
    await deliverConversationReply('```\nStill separate\nand this too', {}, host);
    assert.deepEqual(messages, ['```', 'Still separate', 'and this too']);
    messages.length = 0;
    await deliverConversationReply('~~~\nclosed by tildes only\n```\nnext', {}, host);
    assert.deepEqual(messages, ['~~~', 'closed by tildes only', '```', 'next']);
});

test('a shorter fence inside a longer code block does not close it and a code span is not an opening fence', async () => {
    const speaker = { avatar: 'a.png', name: 'Aster' };
    const messages = [];
    const host = { fallbackSpeaker: speaker, append: async text => { messages.push(text); return true; } };
    const block = '````md\n```js\nconst inner = 1;\n```\nstill inside\n````';
    await deliverConversationReply(`Docs:\n${block}\nAfter.`, {}, host);
    assert.deepEqual(messages, ['Docs:', block, 'After.']);
    messages.length = 0;
    await deliverConversationReply('```span``` is text\nBetween\n```\nLast', {}, host);
    assert.deepEqual(messages, ['```span``` is text', 'Between', '```', 'Last']);
});

test('a command on its own line commits after the first text bubble and makes no empty message', async () => {
    const speaker = { avatar: 'a.png', name: 'Aster' };
    const events = [];
    const host = {
        fallbackSpeaker: speaker,
        append: async text => { events.push(['append', text]); return true; },
        commitCommands: async commands => { events.push(['commands', commands.scheduleUpdates]); },
    };
    const command = '[schedule_update: status="dnd"]';
    const result = await deliverConversationReply(`${command}\nWorking now\nBack at six.`, { schedule_command_enabled: true }, host);
    assert.deepEqual(events, [['append', 'Working now'], ['commands', ['status="dnd"']], ['append', 'Back at six.']]);
    assert.deepEqual(result.text, ['Working now', 'Back at six.']);
});

test('the composer keeps Shift+Enter line breaks inside one message', () => {
    assert.deepEqual(splitChatroomMessages('line one\nline two'), ['line one\nline two']);
    assert.deepEqual(splitChatroomMessages('first\n\nsecond'), ['first', 'second']);
});

test('a schedule command in its own paragraph does not create an empty bubble', async () => {
    const speaker = { avatar: 'a.png', name: 'Aster' };
    const settings = { schedule_command_enabled: true };
    const messages = [];
    const updates = [];
    const host = {
        fallbackSpeaker: speaker, getSpeakers: () => [speaker],
        append: async text => { messages.push(text); return true; },
        commitCommands: async commands => { updates.push(...commands.scheduleUpdates); },
    };
    const command = '[schedule_update: status="dnd"]';
    const empty = await deliverConversationReply(command, settings, host);
    assert.equal(empty.posted, false);
    assert.deepEqual(updates, []);
    const reply = await deliverConversationReply(`${command}\n\nI’ll be working.\n\n${command}`, settings, host);
    assert.equal(reply.posted, true);
    assert.deepEqual(messages, ['I’ll be working.']);
    assert.deepEqual(updates, ['status="dnd"', 'status="dnd"']);
});
