import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { loadGroupAgentRunner, unloadGroupAgentRunner } from './in-chat-agents-group-harness.js';

let context;
let chat;
let extensionPrompts;
let eventSource;
let runCompanionStage;
let loadAgents;

function userSays(mes) {
    chat.push({ mes, name: 'User', is_user: true, is_system: false, extra: {} });
}

/** One member's reply, as the group wrapper runs it: a full generation per member. */
async function memberReplies(name, mes, type = 'normal') {
    for (const key of Object.keys(extensionPrompts)) delete extensionPrompts[key];
    if (type === 'regenerate') chat.pop();
    await eventSource.emit('GENERATION_STARTED', type, {}, false);
    await eventSource.emit('GENERATION_AFTER_COMMANDS', type, {}, false);
    const injected = Object.keys(extensionPrompts);
    chat.push({ mes, name, is_user: false, is_system: false, extra: {} });
    const index = chat.length - 1;
    runCompanionStage.mockClear();
    await eventSource.emit('GENERATION_ENDED');
    await eventSource.emit('MESSAGE_RECEIVED', index, type);
    await jest.runOnlyPendingTimersAsync();
    const companions = runCompanionStage.mock.calls.flatMap(([args]) => args.activeAgents.map(agent => agent.id));
    return { injected, companions };
}

beforeEach(async () => {
    ({ context, chat, extensionPrompts, eventSource, runCompanionStage, loadAgents } = await loadGroupAgentRunner(jest));
});

afterEach(() => unloadGroupAgentRunner(jest));

describe('inline Agent keyword triggers in a group', () => {
    const KEY = 'inchat_agent_dragon-lore';

    beforeEach(() => {
        loadAgents({ id: 'dragon-lore', phase: 'pre', conditions: { triggerKeywords: ['dragon'], triggerProbability: 100 } });
    });

    test('every member tests the user\'s message, not the reply before theirs', async () => {
        userSays('Tell me about the dragon.');
        expect((await memberReplies('Nova', 'It sleeps under the hill.')).injected).toContain(KEY);
        expect((await memberReplies('Other', 'Nobody wakes it.')).injected).toContain(KEY);
    });

    test('a keyword in an earlier member\'s reply does not fire for the next member', async () => {
        userSays('What is under the hill?');
        expect((await memberReplies('Nova', 'A dragon, I think.')).injected).not.toContain(KEY);
        expect((await memberReplies('Other', 'Nobody knows.')).injected).not.toContain(KEY);
    });

    test('a solo chat still tests the last message', async () => {
        context.groupId = null;
        chat.push({ mes: 'A dragon sleeps here.', name: 'Nova', is_user: false, is_system: false, extra: {} });
        expect((await memberReplies('Nova', 'Go on.', 'continue')).injected).toContain(KEY);
    });
});

describe('Companion keyword triggers in a group', () => {
    beforeEach(() => {
        loadAgents({ id: 'dragon-card', execution: 'companion', conditions: { triggerKeywords: ['dragon'], triggerProbability: 100, generationTypes: ['normal', 'regenerate'] } });
    });

    test('one user message fires a keyword Companion once across every member and a Let them talk burst', async () => {
        userSays('Tell me about the dragon.');
        expect((await memberReplies('Nova', 'It sleeps.')).companions).toEqual(['dragon-card']);
        expect((await memberReplies('Other', 'Nobody wakes it.')).companions).toEqual([]);
        // 'Let them talk' asks for more replies without a new user message.
        expect((await memberReplies('Nova', 'Shall we look?')).companions).toEqual([]);
        expect((await memberReplies('Other', 'Not today.')).companions).toEqual([]);
    });

    test('a new user message fires it again, and regenerating a reply still runs it', async () => {
        userSays('Tell me about the dragon.');
        expect((await memberReplies('Nova', 'It sleeps.')).companions).toEqual(['dragon-card']);
        expect((await memberReplies('Other', 'Nobody wakes it.')).companions).toEqual([]);
        expect((await memberReplies('Other', 'It snores.', 'regenerate')).companions).toEqual(['dragon-card']);
        userSays('Is the dragon awake now?');
        expect((await memberReplies('Nova', 'No.')).companions).toEqual(['dragon-card']);
    });

    test('a message without the keyword never fires it', async () => {
        userSays('Hello there.');
        expect((await memberReplies('Nova', 'A dragon!')).companions).toEqual([]);
        expect((await memberReplies('Other', 'Where?')).companions).toEqual([]);
    });
});
