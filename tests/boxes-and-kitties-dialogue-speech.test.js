import { matchTypedTopic, talkChoose } from '../src/boxes-and-kitties/rules/dialogue.js';
import { dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';

function makeTalkState() {
    return {
        turn: 2,
        seq: 5,
        act: 1,
        mode: 'dialogue',
        status: 'active',
        phase: 'awaiting-choice',
        clocks: { extra: {} },
        scene: { title: 'Chapel Vestibule', location: 'chapel', summary: 'Dim candles.' },
        sheet: { inventory: [], skills: {} },
        choices: {
            offered: [
                { id: 'c-ask', source: 'dialogue', kind: 'ask', label: 'Ask about the bell', line: { topic: 'bell' } },
                { id: 'c-leave', source: 'dialogue', kind: 'leave', label: 'Leave' },
            ],
        },
        adventure: {
            pockets: [],
            talk: {
                npc: 'father',
                exchange: 1,
                exchanges: 1,
                patience: 3,
                maxPatience: 3,
                disposition: 1,
                spent: [],
                open: [],
                log: [],
                asked: [],
                opened: [],
                closed: [],
                clues: [],
            },
        },
    };
}

function makeTalkGame(adjudication = null) {
    return {
        at: '2026-12-20T00:00:00.000Z',
        freeActionAdjudication: adjudication,
        world: {
            public: { title: 'Test', premise: 'Test.' },
            sealed: {
                cast: [{ id: 'father', name: 'Father Aldous', role: 'priest', traits: 'dry, watchful' }],
                dialogues: {
                    father: {
                        npc: 'father',
                        patience: 3,
                        topics: [
                            { id: 'bell', kind: 'ask', label: 'Ask about him and the bell', keys: ['him', 'bell', 'out'], cost: 1, reply: 'The bell rings at dusk.' },
                            { id: 'leave', kind: 'leave', label: 'Leave', keys: ['leave'], cost: 0, reply: 'Go in peace.' },
                        ],
                    },
                },
            },
        },
    };
}

describe('dialogue puzzle speech-alone and free-action fidelity', () => {
    test('speech alone ("What do you think of Beau?") submits without Act, costs 0 patience, and reaches Father verbatim', () => {
        const state = makeTalkState();
        const game = makeTalkGame({ topic: null });
        const result = talkChoose(state, game, { say: 'What do you think of Beau?' }, { actOnItem: () => { throw new Error('unexpected item'); } });
        expect(result.dialogue.topic).toBe('free');
        expect(result.dialogue.cost).toBe(0);
        expect(result.dialogue.replyCtx.name).toBe('Father Aldous');
        expect(result.dialogue.replyCtx.line).toBe('What do you think of Beau?');
        expect(result.after.adventure.talk.log.at(-1).spoken).toBe('What do you think of Beau?');
        const prompt = dialogueReplyModule.buildMessages(result.dialogue.replyCtx);
        expect(prompt.messages[1].content).toContain('What do you think of Beau?');
    });

    test('action plus speech keeps both verbatim', () => {
        const state = makeTalkState();
        const game = makeTalkGame({ topic: null });
        const result = talkChoose(state, game, { freeAction: 'I tell it out loud', say: 'What do you think of Beau?' }, { actOnItem: () => { throw new Error('unexpected item'); } });
        expect(result.dialogue.topic).toBe('free');
        expect(result.dialogue.cost).toBe(0);
        expect(result.dialogue.replyCtx.line).toBe('I tell it out loud "What do you think of Beau?"');
        expect(result.after.adventure.talk.log.at(-1).spoken).toBe('What do you think of Beau?');
    });

    test('Talk drops closing cues from generated replies and retains story questions', () => {
        const reply = dialogueReplyModule.parse('(worried) The bell rings at dusk. Did you take the logbook? What do you do, Mara?\nYour call, captain.');
        expect(dialogueReplyModule.validate(reply)).toEqual({
            ok: true,
            value: { expression: 'worried', text: 'The bell rings at dusk. Did you take the logbook?' },
        });
    });

    test('action alone ("I ask Father, out loud, to tease Beau, what he thinks of him") is never hijacked by a choice card, even offline', () => {
        const state = makeTalkState();
        const game = makeTalkGame(null);
        const raw = 'I ask Father, out loud, to tease Beau, what he thinks of him';
        expect(matchTypedTopic(state, game.world, raw, null)).toBeNull();
        expect(matchTypedTopic(state, game.world, 'I wonder if Beau would ever leave this gloomy chapel tonight', null)).toBeNull();
        const result = talkChoose(state, game, { freeAction: raw }, { actOnItem: () => { throw new Error('unexpected item'); } });
        expect(result.dialogue.topic).toBe('free');
        expect(result.dialogue.cost).toBe(0);
        expect(result.dialogue.replyCtx.line).toBe(raw);
    });

    test('duplicate check catches repeated speech-only Talk retries', async () => {
        const { talkDuplicate } = await import('../src/boxes-and-kitties/rules/dialogue.js');
        const state = makeTalkState();
        state.adventure.talk.lastTyped = 'What do you think of Beau?';
        expect(talkDuplicate(state, { say: 'What do you think of Beau?' })).toBe(true);
        expect(talkDuplicate(state, { say: 'Different question?' })).toBe(false);
    });
});
