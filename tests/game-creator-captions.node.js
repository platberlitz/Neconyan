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
import { RULES as connectFour } from '../public/scripts/neconyan-conversation/games/rules/connect-four.js';
import { buildConversationGamesContext } from '../public/scripts/neconyan-conversation/games/prompt-context.js';
import { describeGameMove, gameResultCaption, gameStatusCaption, shownGameName } from '../public/scripts/neconyan-conversation/games/captions.js';

const literal = 'Recap $& <b>keep</b>';
const fixture = data => (text, key = text, { fallbackKey } = {}) => data[key] ?? data[fallbackKey] ?? text;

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

test('chess move captions keep the canonical rule descriptions and enable reordered captures', () => {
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
});

test('a game shows its own name in every language, also in the saved note, while the model reads the English one', () => {
    const games = [chess, connectFour, mines, picross];
    assert.deepEqual(games.map(rules => shownGameName(rules, fixture({}))), games.map(rules => rules.name));
    const translate = fixture({ Chess: 'wrong', Picross: 'wrong', 'scoped.games.name_chess': 'Königsspiel', 'scoped.games.name_connect_four': 'Vierer',
        'scoped.games.name_minesweeper': 'Minenfeld', 'scoped.games.name_picross': 'Rasterbild' });
    assert.deepEqual(games.map(rules => shownGameName(rules, translate)), ['Königsspiel', 'Vierer', 'Minenfeld', 'Rasterbild']);
    // No own sentence for a lost game: the older frame is used, and the name must not get lost on that way.
    assert.equal(gameResultCaption(chess, { winner: 'pal' }, literal, translate), `Königsspiel with ${literal}: ${literal} won.`);
    assert.equal(gameResultCaption(connectFour, { winner: 'you' }, 'Nova', fixture({ 'scoped.games.result_you_won': '${1} loses ${0}', 'scoped.games.name_connect_four': 'Vierer' })), 'Nova loses Vierer');
    assert.equal(gameResultCaption(picross, { winner: 'you' }, 'Nova', translate), 'Rasterbild: puzzle solved.');
    const record = { version: 1, id: 'chess', difficulty: 'normal', options: {}, state: chess.createState(), startedAt: 1, finishedNoted: false };
    assert.match(buildConversationGamesContext(record, { charName: 'Nova', palNames: ['Nova'], userName: 'Kris' }), /a game of Chess is being played/);
});

test('puzzle hints give instructions with reorderable coordinates and preserve rule descriptions', () => {
    let draw = 0;
    const puzzle = picross.createState({ options: { size: 'easy' }, random: () => draw++ % 2 ? 0 : 1 });
    const wrongPaint = { ...puzzle, cells: puzzle.answer.map((value, index) => index === 0 ? 1 : value) };
    const field = mines.applyMove(mines.createState({ options: { size: 'easy' }, random: () => 0.25 }), { row: 3, col: 3, value: 'reveal' });
    for (const [rules, state, action, verb, description, newKey, oldKey] of [
        [picross, puzzle, 'paint', 'Paint', 'Painted', 'picross_hint_paint', 'picross_paint'],
        [picross, wrongPaint, 'clear', 'Clear', 'Cleared', 'picross_hint_clear', 'picross_clear'],
        [mines, field, 'reveal', 'Uncover', 'Uncovered', 'mines_hint_reveal', 'mines_reveal'],
    ]) {
        const before = structuredClone(state);
        const hint = rules.hintCell(state);
        assert.equal(hint.value, action);
        const row = hint.row + 1;
        const col = hint.col + 1;
        const oldOnly = fixture({ ['scoped.games.' + oldKey]: 'obsolete r${0} c${1}' });
        const overlay = fixture({ ['scoped.games.' + newKey]: 'c${1} before r${0}' });
        assert.equal(rules.describeMove(state, hint), `${description} row ${row}, column ${col}`);
        assert.equal(describeGameMove(rules, state, hint, oldOnly), `${verb} row ${row}, column ${col}`);
        assert.equal(describeGameMove(rules, state, hint, overlay), `c${col} before r${row}`);
        assert.deepEqual(state, before);
    }

    // These actions can be described by the helper but are never suggested by Hint.
    for (const [rules, action, key] of [[picross, 'mark', 'picross_mark'], [mines, 'chord', 'mines_chord'], [mines, 'flag', 'mines_flag']]) {
        assert.equal(describeGameMove(rules, {}, { row: 2, col: 5, value: action }, fixture({ ['scoped.games.' + key]: action + ' c${1}:r${0}' })), `${action} c6:r3`);
    }
});

test('Minesweeper captions expose all flags and configured mines as independent counts', () => {
    let state = mines.applyMove(mines.createState({ options: { size: 'easy' }, random: () => 0.25 }), { row: 3, col: 3, value: 'reveal' });
    const covered = state.revealed.flatMap((revealed, index) => revealed ? [] : [index]);
    for (const index of covered.slice(0, 11)) {
        state = mines.applyMove(state, { row: Math.floor(index / state.cols), col: index % state.cols, value: 'flag' });
    }
    const status = mines.status(state);
    const { revealed } = mines.progress(state);
    assert.equal(mines.progress(state).flags, 11);
    assert.equal(mines.progress(state).mines, 10);
    assert.match(status.detail, /-1 mines left to find\.$/);
    const oldOnly = fixture({ 'scoped.games.mines_progress': 'obsolete ${2}' });
    assert.equal(gameStatusCaption(mines, state, status, oldOnly), `${revealed} of 54 safe cells uncovered. Flags placed: 11. Total mines: 10.`);
    const overlay = fixture({ 'scoped.games.mines_progress_flags': 'mines ${3}; uncovered ${0}/${1}; flags ${2}' });
    assert.equal(gameStatusCaption(mines, state, status, overlay), `mines 10; uncovered ${revealed}/54; flags 11`);
});
