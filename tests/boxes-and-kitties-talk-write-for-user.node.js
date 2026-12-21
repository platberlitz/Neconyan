/* eslint playwright/expect-expect: off -- Uses node:assert, not Playwright expect. */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
    dialogueReplyModule,
    parseDialogueReply,
    shouldWritePlayerLine,
} from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { ADVENTURE_HANDLERS } from '../src/boxes-and-kitties/store/adventure-reducer.js';
import { publicAdventure } from '../src/boxes-and-kitties/store/public-adventure.js';
import { talkSummary } from '../src/boxes-and-kitties/rules/dialogue.js';

const BASE_CTX = {
    name: 'The Messenger',
    role: 'Night-shift Daena courier',
    place: 'House of Daena',
    disposition: 0,
    gist: 'They deflect cleanly without revealing who sent them.',
    outcome: null,
    persona: { name: 'Kris', description: 'Sharp-tongued archivist.' },
};

test('Write for me ON generates actual @player words for both owner Talk intent examples in one call', () => {
    for (const intent of [
        'Tell The Messenger they look like someone you once owed money',
        'Start a rumour about yourself, to The Messenger’s face',
    ]) {
        const ctx = { ...BASE_CTX, kind: 'tell', line: intent, writeForPlayer: true, personaMode: 'brief', verbatimSpeech: false };
        assert.equal(shouldWritePlayerLine(ctx), true);
        const built = dialogueReplyModule.buildMessages(ctx);
        const userMsg = built.messages.find(m => m.role === 'user').content;
        assert.match(userMsg, /@player:/);
        assert.match(userMsg, /never quote or paraphrase the instruction/i);
        assert.match(userMsg, new RegExp(intent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }

    const ctx = {
        ...BASE_CTX,
        kind: 'tell',
        line: 'Tell The Messenger they look like someone you once owed money',
        writeForPlayer: true,
        personaMode: 'brief',
        verbatimSpeech: false,
    };
    const parsed = dialogueReplyModule.parse(
        '@player: Funny, you have the exact same crooked grin as a clerk I owe six silver.\n(smug) Careful who you mistake for a debt collector.',
        ctx,
    );
    assert.deepEqual(parsed, {
        text: 'Careful who you mistake for a debt collector.',
        expression: 'smug',
        playerLine: 'Funny, you have the exact same crooked grin as a clerk I owe six silver.',
    });
});

test('Write for me OFF never asks for or accepts @player dialogue', () => {
    const ctx = {
        ...BASE_CTX,
        kind: 'tell',
        line: 'Tell The Messenger they look like someone you once owed money',
        writeForPlayer: false,
        personaMode: 'off',
        verbatimSpeech: false,
    };
    assert.equal(shouldWritePlayerLine(ctx), false);
    const built = dialogueReplyModule.buildMessages(ctx);
    assert.doesNotMatch(built.messages.find(m => m.role === 'user').content, /@player:/);
    const parsed = parseDialogueReply(
        '@player: Should be ignored.\n(neutral) I do not owe you anything.',
        ctx,
    );
    assert.equal(parsed.playerLine, undefined);
    assert.equal(parsed.text, 'I do not owe you anything.');
});

test('explicit verbatim speech, quoted speech, show and leave never invent or paraphrase player words', () => {
    // Explicit say field
    assert.equal(shouldWritePlayerLine({ ...BASE_CTX, kind: 'free', line: 'Who sent you?', writeForPlayer: true, verbatimSpeech: true }), false);
    // Paired action + quoted speech
    assert.equal(shouldWritePlayerLine({ ...BASE_CTX, kind: 'free', line: 'I lean in "Who sent you?"', writeForPlayer: true, verbatimSpeech: false }), false);
    // Non-speech controls
    assert.equal(shouldWritePlayerLine({ ...BASE_CTX, kind: 'show', line: 'Show brass key', writeForPlayer: true, verbatimSpeech: false }), false);
    assert.equal(shouldWritePlayerLine({ ...BASE_CTX, kind: 'leave', line: 'Leave', writeForPlayer: true, verbatimSpeech: false }), false);
});

test('malformed or omitted @player falls back safely while keeping the NPC reply', () => {
    const ctx = { ...BASE_CTX, kind: 'free', line: 'Tease them gently', writeForPlayer: true, personaMode: 'brief', verbatimSpeech: false };
    const missing = parseDialogueReply('(worried) Save the jokes for daylight.', ctx);
    assert.equal(missing.playerLine, undefined);
    assert.equal(missing.text, 'Save the jokes for daylight.');
    assert.equal(missing.expression, 'worried');

    const badTerms = parseDialogueReply('@player: I rolled a 12 on d20!\n(grim) Keep your voice down.', ctx);
    assert.equal(badTerms.playerLine, undefined);
    assert.equal(badTerms.text, 'Keep your voice down.');
});

test('Write for me ON uses non-conflicting system prompt and rejects verbatim intent echo', () => {
    const intent = 'Tell The Messenger they look like someone you once owed money';
    const ctx = { ...BASE_CTX, kind: 'tell', line: intent, writeForPlayer: true, personaMode: 'brief', verbatimSpeech: false };
    const built = dialogueReplyModule.buildMessages(ctx);
    const sys = built.messages.find(m => m.role === 'system').content;
    assert.doesNotMatch(sys, /Speak only as that person/);
    assert.match(sys, /@player:/);

    // If the model echoes the meta-instruction verbatim as @player, reject it cleanly.
    const echoed = parseDialogueReply(
        `@player: ${intent}\n(smug) Clever try.`,
        ctx,
    );
    assert.equal(echoed.playerLine, undefined);
    assert.equal(echoed.text, 'Clever try.');
});

test('dialogue.replied persists spoken on talk log and projects it through publicAdventure', () => {
    const state = {
        turn: 2,
        adventure: {
            talk: {
                npc: 'messenger',
                exchange: 1,
                patience: 3,
                max: 3,
                log: [{ topic: 'tell-debt', kind: 'tell', label: 'Tell The Messenger they look like someone you once owed money', cost: 1, reply: 'Old gist', outcome: null }],
            },
        },
    };
    const next = ADVENTURE_HANDLERS['dialogue.replied'](state, {
        npc: 'messenger',
        topic: 'tell-debt',
        exchange: 1,
        source: 'model',
        expression: 'smug',
        spoken: 'You look awfully like a clerk I owe six silver.',
        text: 'Careful who you mistake for a debt collector.',
    });
    assert.equal(next.adventure.talk.log[0].spoken, 'You look awfully like a clerk I owe six silver.');
    assert.equal(next.adventure.talk.reply.spoken, 'You look awfully like a clerk I owe six silver.');

    const pub = publicAdventure(next, { sealed: { cast: [{ id: 'messenger', name: 'The Messenger' }] } });
    assert.equal(pub.talk.lines[0].spoken, 'You look awfully like a clerk I owe six silver.');
    assert.equal(pub.talk.lines[0].reply, 'Careful who you mistake for a debt collector.');

    const summary = talkSummary({ npc: 'messenger', exchanges: 1, reason: 'left', log: next.adventure.talk.log }, 'The Messenger');
    assert.match(summary, /You: 'You look awfully like a clerk I owe six silver\.'/);
});
