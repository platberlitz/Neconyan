// Testimony and deductions in the rules: press, present, patience, the pause,
// the three ways through, the final hearing, questions, hints and typed words.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { evaluateCondition } from '../src/boxes-and-kitties/rules/endings.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { hintHearing, openHints, readTyped } from '../src/boxes-and-kitties/rules/testimony.js';
import { currentScene } from '../src/boxes-and-kitties/rules/kamige.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { press } from './boxes-and-kitties-kamige-fixture.js';
import { cardOf, hearingGame, live, open, show } from './boxes-and-kitties-kamige-hearing-fixture.js';

/** The parts of the state a mistake may never touch. */
const purse = ({ sheet, clocks, kamige, revealedFacts, flags, npcs, turn }) => structuredClone({ sheet, clocks, story: kamige.story, bonds: kamige.bonds, revealedFacts, flags, npcs, turn });

const hard = play => cardOf(play, entry => entry.hearing?.route === 'skill');

describe('Kamige testimony', () => {
    it('is offered after the needed lines, and starting it takes no turn', () => {
        const play = hearingGame();
        const { turn } = play.state;
        assert.equal(cardOf(play, entry => entry.kind === 'decision'), undefined, 'the hearing comes before the decision');
        assert.match(cardOf(play, entry => entry.kind === 'hearing').text, /^Hear what \S+ has to say$/);
        open(play);
        assert.equal(play.state.turn, turn);
        assert.deepEqual(live(play).shown, ['s1', 's2', 's3']);
        assert.equal(live(play).patience, 5);
        assert.equal(play.state.choices.talks, undefined);
    });

    it('lets every statement be pressed for nothing, and a press may reveal a fact', () => {
        const play = open(hearingGame());
        const before = purse(play.state);
        press(play, cardOf(play, entry => entry.press === 's1'));
        assert.deepEqual(purse(play.state), before);
        assert.equal(cardOf(play, entry => entry.press === 's1'), undefined);
        press(play, cardOf(play, entry => entry.press === 's3'));
        assert.ok(play.state.revealedFacts.includes('lb-f3'));
        assert.equal(live(play).patience, 5);
    });

    it('breaks on the right evidence, brings out the next statement and is solved by the last', () => {
        const play = open(hearingGame());
        assert.deepEqual(show(play, 's2', { fact: 'lb-f1' }), { result: 'contradiction', text: 'Somebody did.' });
        assert.deepEqual(live(play).shown, ['s1', 's2', 's3', 's4']);
        assert.equal(play.state.kamige.bonds.ada.values.trust, 1);
        assert.deepEqual(show(play, 's4', { item: 'slip' }), { result: 'contradiction', text: 'It left at nine.' });
        assert.equal(live(play), null);
        assert.equal(play.state.kamige.solved['the-lamp'], 'solved');
        assert.ok(play.state.revealedFacts.includes('lb-f2'));
        assert.equal(evaluateCondition({ testimony: 'the-lamp', solved: true }, play.state), true);
        assert.ok(cardOf(play, entry => entry.kind === 'decision'), 'the scene goes on');
    });

    it('takes one pip for a wrong show and nothing else', () => {
        const play = open(hearingGame());
        const before = purse(play.state);
        assert.deepEqual(show(play, 's1', { item: 'spoon' }), { result: 'no-match' });
        assert.equal(live(play).patience, 4);
        assert.deepEqual(purse(play.state), before);
    });

    it('takes the same proof in either form, as the thing or as the Journal\'s note of it', () => {
        for (const evidence of [{ item: 'slip' }, { fact: 'lb-f1' }]) {
            const play = open(hearingGame({ edit: sealed => { sealed.kamige.testimonies[0].contradictions[0].evidence = { item: 'slip', fact: 'lb-f1' }; } }));
            assert.equal(show(play, 's2', evidence).result, 'contradiction');
            assert.equal(live(play).patience, 5);
        }
    });

    it('pauses for one Resolve when patience runs out, and starts again in full', () => {
        const play = open(hearingGame());
        const resolve = play.state.sheet.resolve.now;
        const results = Array.from({ length: 5 }, () => show(play, 's1', { item: 'spoon' }).result);
        assert.deepEqual(results, ['no-match', 'no-match', 'no-match', 'no-match', 'paused']);
        assert.equal(live(play), null);
        assert.equal(play.state.sheet.resolve.now, resolve - 1);
        assert.equal(evaluateCondition({ testimony: 'the-lamp', solved: true }, play.state), false);
        assert.equal(live(open(play)).patience, 5);
    });

    it('shows the weak statement by skill, and leaves the breaking to the right evidence', () => {
        const marked = play => live(play).marked;
        for (let n = 0; n < 40; n++) {
            const play = open(hearingGame({ seedText: `skill-${n}` }));
            const trust = play.state.kamige.bonds.ada?.values.trust ?? 0;
            for (let tries = 0; tries < 6 && !marked(play).length; tries++) press(play, hard(play));
            if (!marked(play).length) continue;
            assert.ok(play.log.some(entry => entry.type === 'roll.resolved'));
            assert.deepEqual(marked(play), ['s2']);
            assert.deepEqual([live(play).broken, live(play).patience, live(play).shown], [[], 5, ['s1', 's2', 's3']]);
            assert.equal(play.state.kamige.bonds.ada?.values.trust ?? 0, trust, 'marking gives nothing the evidence would');
            assert.ok(!play.state.revealedFacts.includes('lb-f2'));
            assert.equal(hard(play), undefined, 'nothing is left to show up until the next statement is out');

            assert.equal(show(play, 's2', { fact: 'lb-f1' }).result, 'contradiction');
            assert.ok(hard(play), 'the statement that came out can be pressed hard too');
            assert.equal(show(play, 's4', { item: 'slip' }).result, 'contradiction');
            assert.equal(play.state.kamige.solved['the-lamp'], 'solved');
            assert.ok(play.state.revealedFacts.includes('lb-f2'));
            return;
        }
        assert.fail('no seed showed the weak statement');
    });

    it('remembers through a pause what was pressed and which statement was shown to be weak', () => {
        for (let n = 0; n < 40; n++) {
            const play = open(hearingGame({ seedText: `skill-${n}` }));
            press(play, cardOf(play, entry => entry.press === 's1'));
            press(play, hard(play));
            if (!live(play).marked.length) continue;
            const { pressed, marked } = live(play);
            assert.deepEqual([pressed, marked], [['s1'], ['s2']]);
            while (live(play)) show(play, 's1', { item: 'spoon' });
            open(play);
            assert.deepEqual([live(play).pressed, live(play).marked], [pressed, marked]);
            assert.equal(cardOf(play, entry => entry.press === 's1'), undefined, 'what was said is not asked again');
            return;
        }
        assert.fail('no seed showed the weak statement');
    });

    it('goes on after a pause from what is already broken, and pays for it once', () => {
        const play = open(hearingGame());
        assert.equal(show(play, 's2', { fact: 'lb-f1' }).result, 'contradiction');
        while (live(play)) show(play, 's1', { item: 'spoon' });
        open(play);
        assert.deepEqual([live(play).broken, live(play).shown, live(play).patience], [[0], ['s1', 's2', 's3', 's4'], 5]);
        assert.throws(() => show(play, 's2', { fact: 'lb-f1' }), error => error.code === 'statement_broken');
        assert.equal(show(play, 's4', { item: 'slip' }).result, 'contradiction');
        assert.equal(play.state.kamige.solved['the-lamp'], 'solved');
        assert.equal(play.state.kamige.bonds.ada.values.trust, 1, 'the reward came once');
    });

    it('refuses to argue with a broken statement, at no cost', () => {
        const play = open(hearingGame());
        show(play, 's2', { fact: 'lb-f1' });
        const before = [purse(play.state), structuredClone(live(play)), play.log.length];
        for (const evidence of [{ item: 'spoon' }, { fact: 'lb-f1' }]) {
            assert.throws(() => show(play, 's2', evidence), error => error.status === 409 && error.code === 'statement_broken');
        }
        assert.deepEqual([purse(play.state), live(play), play.log.length], before);
    });

    it('is forced by the costly way, which never rolls', () => {
        const play = open(hearingGame());
        const rolls = play.log.filter(entry => entry.type === 'roll.resolved').length;
        assert.equal(cardOf(play, entry => entry.hearing?.route === 'costly').hearing.price, 'Rumour rises', 'the price is named, never its points');
        press(play, cardOf(play, entry => entry.hearing?.route === 'costly'));
        assert.equal(play.log.filter(entry => entry.type === 'roll.resolved').length, rolls);
        assert.equal(play.state.kamige.solved['the-lamp'], 'forced');
        assert.equal(play.state.kamige.story.rumour, 2);
        assert.ok(play.state.revealedFacts.includes('lb-f2'));
    });

    it('ends the story when a final hearing is lost, in the bad ending of the route', () => {
        const play = open(hearingGame({
            decisive: true,
            edit: sealed => {
                sealed.endings = [
                    ...sealed.endings,
                    { id: 'lamp-lit', class: 'victory', priority: 9, title: 'The Lamp Lit', when: { route: 'ada' }, epilogueFacts: ['It burns.'] },
                    { id: 'lamp-out', class: 'defeat', priority: 1, title: 'The Lamp Out', when: { all: [{ route: 'ada' }] }, epilogueFacts: ['It is dark.'] },
                ];
            },
        }));
        play.state = { ...play.state, kamige: { ...play.state.kamige, route: 'ada' } };
        assert.equal(live(play).decisive, true);
        for (let n = 0; n < 4; n++) assert.equal(show(play, 's1', { item: 'spoon' }).result, 'no-match');
        assert.equal(show(play, 's1', { item: 'spoon' }).result, 'failed');
        assert.equal(play.state.ending.id, 'lamp-out');
    });

    it('keeps a prior answer after a lost final hearing in a story that asks for it', () => {
        for (const answer of ['yes', 'no']) {
            const play = hearingGame({
                decisive: true,
                edit: sealed => {
                    sealed.kamige.lostHearing = 'answers';
                    sealed.endings = [
                        { id: 'lamp-lit', class: 'victory', priority: 9, title: 'The Lamp Lit', when: { all: [{ route: 'ada' }, { chose: 'light:yes' }] } },
                        { id: 'lamp-out', class: 'defeat', priority: 1, title: 'The Lamp Out', when: { route: 'ada' } },
                    ];
                },
            });
            play.state.kamige.route = 'ada';
            play.state.kamige.chose.light = answer;
            const seen = () => publicCampaign({ id: play.game.campaignId, frozen: {} }, play.game.world, play.state).state.kamige.testimony;
            const warning = 'This hearing is final. If your patience runs out it is over, and what you have already decided stands.';
            assert.equal(seen().warning, warning);
            open(play);
            assert.equal(seen().warning, warning);
            const results = Array.from({ length: 5 }, () => show(play, 's1', { item: 'spoon' }).result);
            assert.deepEqual(results, ['no-match', 'no-match', 'no-match', 'no-match', 'failed']);
            assert.equal(play.state.ending.id, answer === 'yes' ? 'lamp-lit' : 'lamp-out');
            assert.ok(!play.log.some(entry => entry.type === 'roll.resolved'));
        }
    });

    it('refuses what is not there, in plain words and without a cost', () => {
        const play = hearingGame();
        const refused = (code, statement, evidence) => assert.throws(() => show(play, statement, evidence), error => error.code === code && /\. [A-Z]/.test(error.message));
        refused('no_testimony', 's1', { item: 'slip' });
        open(play);
        refused('statement_unknown', 's4', { item: 'slip' });
        refused('evidence_unknown', 's2', { item: 'crown' });
        refused('evidence_unknown', 's2', { fact: 'lb-f2' });
        refused('evidence_unknown', 's2', { npc: 'ada' });
        assert.equal(live(play).patience, 5);
    });

    it('sells the three hints at a lead\'s price, and composes a missing answer', () => {
        const play = open(hearingGame());
        const scene = currentScene(play.state, play.game.world);
        const texts = [];
        while (openHints(play.state, play.game.world, scene, play.game.tierId).next) {
            const bought = hintHearing(play.state, play.game, scene, { puzzleId: 'the-lamp', requestId: `h${texts.length}` });
            texts.push(bought.outcome.text);
            play.state = play.step(play.state, bought.events);
        }
        assert.deepEqual(texts.slice(0, 2), ['Mind the stair.', 'One of them is about the stair.']);
        if (texts[2]) assert.match(texts[2], /^Present '.+' against statement 2\.$/);
        assert.ok(texts.length >= 2);
    });

    it('never lets typed words break a statement or move a meter', () => {
        const play = open(hearingGame());
        const type = text => {
            const result = tm.choose(play.state, play.game, { seq: play.state.seq, freeAction: text });
            if (result.events.length) play.state = play.step(play.state, result.events);
            return result;
        };
        const before = purse(play.state);
        const shown = type('I show her the tide slip');
        assert.match(shown.dialogue.pointed.text, /Tide slip/);
        assert.deepEqual(shown.events, []);
        assert.match(type('Bananas for everyone').dialogue.pointed.text, /statement/);
        assert.match(type('What was it that you were told about the stair?').dialogue.pointed.text, /statement/);
        type('Are you sure nobody came up the stair?');
        assert.deepEqual(live(play).pressed, ['s2']);
        assert.deepEqual(purse(play.state), before);
        assert.equal(live(play).patience, 5);
    });
});

describe('Words typed in a hearing', () => {
    const texts = ['Kit was with me the whole evening.', 'The bus stops outside my window at seven.', 'I never touched the bell that night.'];
    const statements = texts.map((text, at) => ({ id: `s${at + 1}`, text }));
    const world = { sealed: { kamige: { testimonies: [{ id: 'h', statements }], deductions: [] }, facts: [], cast: [] } };
    const state = { kamige: { testimony: { id: 'h', shown: ['s1', 's2', 's3'] } }, adventure: { pockets: [] }, sheet: { inventory: [] } };
    const found = text => readTyped(state, world, text).statement ?? null;

    it('find a statement by its short names and nouns too', () => {
        assert.equal(found('Was Kit really here all evening?'), 's1');
        assert.equal(found('Did the bus stop by the window?'), 's2');
        assert.equal(found('Is there a bus at seven?'), 's2');
    });

    it('find nothing where only filler words are shared', () => {
        assert.equal(found('What was that with the, you know, whole thing?'), null);
        assert.equal(found('Was that you, or was it me?'), null);
    });
});

describe('Kamige deductions', () => {
    it('asks one question, takes a try for a wrong answer and settles on the right one', () => {
        const play = hearingGame({ hearing: false, question: true });
        assert.deepEqual(play.state.choices.deduction, { id: 'who-rowed', question: 'Who rowed the boat?' });
        const before = purse(play.state);
        assert.deepEqual(show(play, undefined, { npc: 'ada' }), { result: 'wrong', text: '' });
        assert.deepEqual(purse(play.state), before);
        assert.equal(play.state.kamige.tries['who-rowed'], 2);
        assert.deepEqual(show(play, undefined, { npc: 'martin' }), { result: 'right', text: 'Martin did.' });
        assert.equal(play.state.choices.deduction, undefined);
        assert.equal(evaluateCondition({ deduction: 'who-rowed', solved: true }, play.state), true);
        assert.ok(cardOf(play, entry => entry.kind === 'decision'));
    });

    it('goes on without the answer when the tries are gone', () => {
        const play = hearingGame({ hearing: false, question: true });
        const results = [1, 2, 3].map(() => show(play, undefined, { item: 'spoon' }));
        assert.deepEqual(results.at(-1), { result: 'failed', text: 'You cannot say.' });
        assert.equal(evaluateCondition({ deduction: 'who-rowed', solved: true }, play.state), false);
        assert.ok(cardOf(play, entry => entry.kind === 'decision'), 'a wrong answer never traps the scene');
    });

    it('takes only people the player has met or heard named', () => {
        const people = play => publicKamige(play.state, play.game.world).deduction.people.map(person => person.id);
        const stranger = hearingGame({ hearing: false, question: true, named: false });
        const before = JSON.stringify(stranger.state);
        assert.ok(!people(stranger).includes('martin'));
        assert.throws(() => show(stranger, undefined, { npc: 'martin' }), error => error.code === 'evidence_unknown');
        assert.equal(JSON.stringify(stranger.state), before, 'no try is lost');

        const heard = hearingGame({ hearing: false, question: true });
        assert.ok(people(heard).includes('martin') && people(heard).includes('ada'));
        assert.ok(publicKamige(heard.state, heard.game.world).deduction.people.every(person => Object.keys(person).sort().join() === 'id,name'));
        assert.equal(show(heard, undefined, { npc: 'martin' }).result, 'right');
    });

    it('gives what the question always gives, right or wrong, and says how it went only once it is over', () => {
        const always = sealed => { sealed.kamige.deductions[0].rewards = [{ type: 'fact.reveal', id: 'lb-f2' }]; };
        for (const [answer, solved] of [[{ npc: 'martin' }, true], [{ item: 'spoon' }, false]]) {
            const play = hearingGame({ hearing: false, question: true, edit: always });
            const over = wanted => evaluateCondition({ deduction: 'who-rowed', solved: wanted }, play.state);
            assert.deepEqual([over(true), over(false)], [false, false]);
            assert.ok(!play.state.revealedFacts.includes('lb-f2'));
            for (let tries = 0; play.state.choices.deduction && tries < 3; tries += 1) show(play, undefined, answer);
            assert.ok(play.state.revealedFacts.includes('lb-f2'));
            assert.deepEqual([over(true), over(false)], [solved, !solved]);
        }
    });

    it('waits for a decision the scene puts first', () => {
        const play = hearingGame({ hearing: false, question: true, edit: (sealed, scene) => { scene.decisions[0].first = true; } });
        assert.equal(play.state.choices.deduction, undefined);
        press(play, cardOf(play, entry => entry.kind === 'decision'));
        assert.equal(play.state.choices.deduction?.id, 'who-rowed');
    });

    it('comes after the hearing when a scene has both', () => {
        const play = hearingGame({ question: true });
        assert.equal(play.state.choices.deduction, undefined);
        press(open(play), cardOf(play, entry => entry.hearing?.route === 'costly'));
        assert.equal(play.state.choices.deduction?.id, 'who-rowed');
    });
});

describe('What the browser learns of a hearing', () => {
    const view = play => publicCampaign({ id: play.game.campaignId, frozen: {} }, play.game.world, play.state).state;

    it('shows what was said, never what is weak, what breaks it or what is still to come', () => {
        const play = open(hearingGame({ decisive: true }));
        let seen = view(play);
        assert.deepEqual(seen.kamige.testimony.statements.map(entry => entry.number), [1, 2, 3]);
        assert.deepEqual(seen.kamige.testimony.patience, { now: 5, max: 5 });
        assert.equal(seen.kamige.testimony.warning, 'This hearing is final. If your patience runs out, the story ends here.');
        const hidden = ['The boat never left the quay.', 'Somebody did.', 'It left at nine.', 'She looks at the stair.', 'Mind the stair.', '"evidence"', '"contradictions"', '"breaks"', '"rewards"', '"sealed"'];
        for (const secret of hidden) assert.ok(!JSON.stringify(seen).includes(secret), `${secret} left the server`);
        show(play, 's2', { fact: 'lb-f1' });
        seen = view(play);
        assert.equal(seen.kamige.testimony.statements[1].broken, 'Somebody did.');
        assert.equal(seen.kamige.testimony.statements.at(-1).number, 4);
        assert.ok(!JSON.stringify(seen).includes('It left at nine.'));
    });

    it('shows the question and the tries left, never the answer', () => {
        const play = hearingGame({ hearing: false, question: true });
        const seen = view(play);
        assert.deepEqual([seen.kamige.deduction.question, seen.kamige.deduction.left, seen.kamige.deduction.max], ['Who rowed the boat?', 3, 3]);
        for (const secret of ['"answer"', 'Martin did.', 'You cannot say.', 'Think of the oars.']) assert.ok(!JSON.stringify(seen).includes(secret), secret);
    });
});
