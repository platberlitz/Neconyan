import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createEnsembleMessages } from '../public/scripts/group-chat-ensemble.js';
import { loadGroupAgentRunner, unloadGroupAgentRunner } from './in-chat-agents-group-harness.js';

const source = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
const extract = name => source.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))[0].replace(/^export /, '');

const COMBINED = '**Mira:** The lantern is lit.\n\n**Kit:** Then we go now.';
let env;

/** The real ensemble wrapper, over the real Agents runner, with a Generate that emits the page's events in the page's order. */
function ensembleRuntime() {
    const { chat, eventSource } = env;
    const runtime = vm.createContext({
        chat,
        characters: [{ name: 'Mira', avatar: 'mira.png' }, { name: 'Kit', avatar: 'kit.png' }],
        activeGroupEnsemble: null,
        selected_group: 'group-a',
        group_generation_id: 7,
        name1: 'User',
        system_avatar: 'system.png',
        event_types: { GROUP_MEMBER_DRAFTED: 'GROUP_MEMBER_DRAFTED' },
        eventSource,
        getCurrentChatId: () => env.context.chatId,
        getChatGeneration: () => 0,
        getCharacterChatName: character => character.name,
        deactivateSendButtons() {},
        setCharacterId() {},
        setCharacterName() {},
        setGroupTypingIndicator() {},
        runWithGroupScene: (_avatars, callback) => callback(),
        buildEnsemblePrompt: () => '',
        getGroupScenePrompt: () => '',
        getThumbnailUrl: (_type, avatar) => `/thumb/${avatar}`,
        createEnsembleMessages,
        waitForAgentWorkIdle: options => env.workState.waitForAgentWorkIdle(options),
        saveGroupChat: jest.fn(async () => {}),
        printMessages: jest.fn(async () => {}),
        async Generate(type) {
            await eventSource.emit('GENERATION_STARTED', type, {}, false);
            await eventSource.emit('GENERATION_AFTER_COMMANDS', type, {}, false);
            chat.push({
                name: 'Narrator', mes: COMBINED, is_user: false, is_system: false, send_date: 'sent', gen_started: 'started', gen_finished: 'finished',
                swipe_id: 0, swipes: [COMBINED], swipe_info: [{ send_date: 'sent', gen_started: 'started', gen_finished: 'finished', extra: { gen_id: 7 } }],
                extra: { gen_id: 7 },
            });
            await eventSource.emit('MESSAGE_RECEIVED', chat.length - 1, type);
            await eventSource.emit('GENERATION_ENDED', chat.length);
        },
    });
    vm.runInContext(extract('generateGroupEnsemble'), runtime);
    return runtime;
}

async function ensembleReply() {
    env.chat.push({ name: 'User', mes: 'Shall we go?', is_user: true, is_system: false, extra: {} });
    const running = ensembleRuntime().generateGroupEnsemble({ id: 'group-a' }, [0, 1], {});
    // Let every queued Agent pass and the wrapper's own wait settle.
    for (let step = 0; step < 40; step++) await jest.advanceTimersByTimeAsync(250);
    await running;
    return env.chat.slice(1);
}

beforeEach(async () => {
    env = await loadGroupAgentRunner(jest);
});

afterEach(() => unloadGroupAgentRunner(jest));

describe('Agents on an ensemble reply', () => {
    test('an after-reply Agent reads the whole ensemble reply before it is split into passages', async () => {
        env.loadAgents({ id: 'review', postProcess: { promptTransformEnabled: true, promptTransformMode: 'append' } });
        env.context.generateRaw.mockImplementation(async () => 'NOTE');
        const info = jest.spyOn(console, 'info');

        const passages = await ensembleReply();

        expect(env.context.generateRaw).toHaveBeenCalledTimes(1);
        const request = JSON.stringify(env.context.generateRaw.mock.calls[0][0]);
        expect(request).toContain('The lantern is lit.');
        expect(request).toContain('Then we go now.');
        expect(info.mock.calls.flat().join('\n')).not.toMatch(/result discarded/);
        expect(passages.map(message => message.name)).toEqual(['Mira', 'Kit']);
        expect(passages[0].mes).toBe('The lantern is lit.');
        expect(passages.at(-1).mes).toMatch(/^Then we go now\.\s+NOTE$/);
    });

    test('every passage keeps the Agent display rules and the record that Agents already ran', async () => {
        env.loadAgents({ id: 'regex', prompt: '', regexScripts: [{ id: 'regex-script', findRegex: '/lantern|go/g', replaceString: 'X' }] });

        const passages = await ensembleReply();

        expect(passages.map(message => message.name)).toEqual(['Mira', 'Kit']);
        for (const message of passages) {
            expect(message.extra.inChatAgents).toEqual(passages[0].extra.inChatAgents);
            expect(message.extra.inChatAgents).toBeTruthy();
            expect(message.extra.inChatAgentPostRuns).toEqual(passages[0].extra.inChatAgentPostRuns);
            expect(message.swipe_info[0].extra.inChatAgents).toEqual(message.extra.inChatAgents);
        }
    });
});
