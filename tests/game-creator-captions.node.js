/* global globalThis */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCreatorDraft, creatorAssistantContext } from '../public/scripts/creator/model.js';
import { buildCreatorInterview, interviewExample } from '../public/scripts/creator/interview.js';
import { recoverCreatorServerReply } from '../public/scripts/creator/server-generation.js';
import { appendInterviewExchange, isInterviewQuestion } from '../public/scripts/creator/interview-turns.js';
import { loreEntryCaption, writingProgress } from '../public/scripts/creator/captions.js';
import { applyImportedCharacterPurrks, buildSceneDirectorMessages, convertOrbFragmentsToPurrks, evaluateCharacterPurrks, extractHeuristicPurrksFromCard, normalizeCharacterPurrks } from '../public/scripts/purrks/model.js';
import { purrkDepthCaption, purrkDisplayLabel } from '../public/scripts/purrks/captions.js';
import { RULES as chess, CHESS_INTERNALS } from '../public/scripts/neconyan-conversation/games/rules/chess.js';
import { RULES as picross } from '../public/scripts/neconyan-conversation/games/rules/picross.js';
import { RULES as mines } from '../public/scripts/neconyan-conversation/games/rules/minesweeper.js';
import { describeGameMove, gameResultCaption, gameStatusCaption } from '../public/scripts/neconyan-conversation/games/captions.js';

const literal = 'Recap $& <b>keep</b>';
const fixture = data => (text, key = text) => data[key] ?? text;

test('ordinary and recovered interview exchanges persist speaker identity outside the next model payload', () => {
    const draft = createCreatorDraft({ id: 'interview-test' });
    draft.interview = { turns: [], assistants: [] };
    appendInterviewExchange(draft.interview, 'Question one', 'Interviewer', literal);
    const result = recoverCreatorServerReply(draft, { source: structuredClone(draft), recovery: { kind: 'interview', question: 'Question two', speaker: 'character' }, text: literal });
    const saved = JSON.parse(JSON.stringify(result));
    const turns = saved.interview.turns;
    assert.deepEqual(turns.map((_, i) => Boolean(isInterviewQuestion(saved.interview, i))), [true, false, true, false]);
    assert.deepEqual(turns.map(({ speaker, text }) => [speaker, text]), [['Interviewer', 'Question one'], ['Interviewer', literal], ['Interviewer', 'Question two'], ['character', literal]]);
    for (const turn of turns) assert.deepEqual(Object.keys(turn), ['id', 'speaker', 'text']);
    const expected = JSON.stringify({ character: creatorAssistantContext(saved), interview: turns, question: 'Next?' });
    assert.equal(buildCreatorInterview(saved, 'Next?')[1].content, expected);
    assert.equal(interviewExample(saved, turns.at(-1).id), `Interviewer: Question two\n{{char}}: ${literal}`);
    assert.equal(Boolean(isInterviewQuestion({ turns: [turns[0]] }, 0)), false);
    assert.equal(Boolean(isInterviewQuestion({ turns: [turns[2], turns[3]] }, 0)), true);
    // Without IDs the first pair has two identical names. Its reply cannot hide
    // the next identifiable question, which has a distinct answering speaker.
    const legacy = { turns };
    assert.deepEqual(turns.map((_, i) => isInterviewQuestion(legacy, i)), [false, false, true, false]);
});

test('lore and writing captions reorder values without modifying step payloads or authored text', t => {
    const translate = fixture({
        'scoped.creator.lore_entry': 'entry#${0}', 'scoped.creator.lore_disabled_protected': 'protected [${0}] off',
        'scoped.creator.lore_disabled': '[${0}] off', 'scoped.creator.lore_protected': 'protected [${0}]',
        'scoped.creator.writing_next': '${2} / ${1} / ${0}', 'scoped.creator.writing_ready': 'ready ${1} / ${0}',
        'scoped.creator.writing_progress': '${2} ${0} / ${1}', Description: 'fixture description', [literal]: 'wrong',
    });
    const previous = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ translate }) };
    t.after(() => { if (previous === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previous; });
    assert.equal(loreEntryCaption({ disable: true, agentBlacklisted: true }, 7), 'protected [entry#7] off');
    assert.equal(loreEntryCaption({ disable: true, comment: literal }, 7), `[${literal}] off`);
    assert.equal(loreEntryCaption({ agentBlacklisted: true, comment: literal }, 7), `protected [${literal}]`);
    assert.equal(loreEntryCaption({ comment: literal }, 7), literal);
    const plan = { next: 0, steps: [{ fields: ['description'], label: 'Description' }, { fields: ['description'], label: literal, agent: {} }] };
    assert.equal(writingProgress(plan, true), 'fixture description 1 / 2');
    assert.equal(writingProgress({ ...plan, next: 1 }), `${literal} / 2 / 1`);
    assert.equal(writingProgress({ ...plan, next: 2 }), 'ready 2 / 2');
    assert.equal(plan.steps[0].label, 'Description');
});

test('generated Purrk origins survive import and re-import without changing canonical prompt text or IDs', () => {
    const lookup = fixture({ 'scoped.purrks.generated_item': 'item#${0}', 'scoped.purrks.generated_mood': 'mood#${0}',
        'scoped.purrks.generated_directive': 'rule#${0}', 'scoped.purrks.generated_condition': '[${0}] when',
        'scoped.purrks.depth_role': '(${1}) d${0}', 'scoped.purrks.depth_assistant': 'a', 'scoped.purrks.depth_user': 'u', 'scoped.purrks.depth_system': 's' });
    const fragments = { mood: [{ prompt: 'Whisper.' }, { label: 'Mood 1', prompt: 'Speak.' }], interactive: [{ description: 'Close the shutters.' }, { label: 'Directive 1', description: literal }] };
    const card = { data: { name: 'Test', extensions: { orb: { fragments } } } };
    const imported = applyImportedCharacterPurrks(card);
    const restored = applyImportedCharacterPurrks(JSON.parse(JSON.stringify(card)));
    assert.deepEqual(restored, imported);
    assert.deepEqual(restored.items.map(item => purrkDisplayLabel(item, lookup)), ['mood#1', 'Mood 1', 'rule#1', 'Directive 1']);
    assert.deepEqual(restored.items.map(item => item.id), ['mood-1', 'mood-1-2', 'directive-1', 'directive-1-2']);
    assert.equal(restored.items[2].prompt, '[Directive 1: Close the shutters.]');
    const raw = normalizeCharacterPurrks({ items: [{ prompt: 'Sample.' }, { label: 'Purrk 1', prompt: 'Sample.' }, { label: 'Mood 1', labelOrigin: { kind: 'mood', value: 2 } }, { label: 'Directive 1', labelOrigin: { kind: 'bad', value: 1 } }] });
    assert.deepEqual(raw.items.map(item => purrkDisplayLabel(item, lookup)), ['item#1', 'Purrk 1', 'Mood 1', 'Directive 1']);
    const trigger = extractHeuristicPurrksFromCard({ description: 'When it rains, she wraps the cat in a thick blanket and closes the door.' }).find(item => item.label.startsWith('When '));
    assert.equal(trigger.label, 'When It Rains');
    assert.equal(purrkDisplayLabel(trigger, lookup), '[It Rains] when');
    assert.equal(purrkDisplayLabel({ id: trigger.id, label: trigger.label }, lookup), 'When It Rains');
    const longTrigger = 'a'.repeat(50);
    const prompt = `When ${longTrigger} bbbbb, she wraps the cat in a thick blanket and closes the door.`;
    const longCard = { data: { description: prompt } };
    applyImportedCharacterPurrks(longCard, { autoExtract: true });
    const clipped = applyImportedCharacterPurrks(JSON.parse(JSON.stringify(longCard))).items[0];
    const words = 'A' + longTrigger.slice(1);
    assert.equal(clipped.label, `When ${words}`);
    assert.equal(clipped.id, `when-${longTrigger}`);
    assert.equal(clipped.prompt, prompt);
    assert.equal(purrkDisplayLabel(clipped, lookup), `[${words}] when`);
    assert.deepEqual(['system', 'user', 'assistant'].map(role => purrkDepthCaption({ role, depth: 4 }, lookup)), ['(s) d4', '(u) d4', '(a) d4']);
    const canonical = structuredClone(card);
    for (const item of canonical.data.extensions.neconyan_purrks.items) delete item.labelOrigin;
    assert.equal(JSON.stringify(buildSceneDirectorMessages(card, imported.items)), JSON.stringify(buildSceneDirectorMessages(canonical, canonical.data.extensions.neconyan_purrks.items)));
    assert.deepEqual(evaluateCharacterPurrks(card).placements, evaluateCharacterPurrks(canonical).placements);
    assert.deepEqual(convertOrbFragmentsToPurrks(fragments), imported.items);
});

test('game move captions keep the canonical rule descriptions and enable reordered captures and coordinates', () => {
    const translate = fixture({ 'scoped.games.chess_capture_promotion': '${4} ⇐ ${3} on ${2} from ${1} (${0})',
        'scoped.games.captured_rook': 'captured-R', 'scoped.games.moving_pawn': 'mover-P', 'scoped.games.promotion_knight': 'new-N',
        'scoped.games.chess_your_move': 'turn ${0}', 'scoped.games.castle_queenside': 'castle-Q',
        'scoped.games.result_pal_won': '${1} beats you at ${0}', [literal]: 'wrong' });
    const state = chess.createState();
    const { squareIndex } = CHESS_INTERNALS;
    state.board[squareIndex('g7')] = 'wP';
    const move = { from: squareIndex('g7'), to: squareIndex('h8'), promotion: 'n' };
    assert.equal(chess.describeMove(state, move), 'Pawn g7 to h8, taking the rook, promoted to a knight');
    assert.equal(describeGameMove(chess, state, move, translate), 'new-N ⇐ captured-R on h8 from g7 (mover-P)');
    assert.equal(describeGameMove(chess, state, { from: squareIndex('e1'), to: squareIndex('c1') }, translate), 'castle-Q');
    assert.equal(gameStatusCaption(chess, state, chess.status(state), translate), 'turn 1');
    const draw = { over: true, winner: null, detail: '' };
    const lookup = dictionary => (text, key = text, { fallbackKey } = {}) => dictionary[key] ?? dictionary[fallbackKey] ?? text;
    assert.equal(gameStatusCaption(chess, state, draw, lookup({ Draw: 'sketch' }), 'fr-fr'), 'Draw.');
    assert.equal(gameStatusCaption(chess, state, draw, lookup({ Draw: 'Berabere' }), 'tr-tr'), 'Berabere.');
    assert.equal(gameResultCaption(chess, { winner: 'pal' }, literal, translate), `${literal} beats you at Chess`);
    for (const [rules, action, key] of [[picross, 'paint', 'picross_paint'], [picross, 'mark', 'picross_mark'], [picross, 'clear', 'picross_clear'], [mines, 'reveal', 'mines_reveal'], [mines, 'chord', 'mines_chord'], [mines, 'flag', 'mines_flag']]) {
        assert.equal(describeGameMove(rules, {}, { row: 2, col: 5, value: action }, fixture({ ['scoped.games.' + key]: action + ' c${1}:r${0}' })), `${action} c6:r3`);
    }
});
