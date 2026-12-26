// A hand-made hearing and question on the kamige fixture, shared by the testimony tests.

import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { kamigeWorld, newKamige, press } from './boxes-and-kitties-kamige-fixture.js';

export const HEARING = {
    id: 'the-lamp',
    npc: 'ada',
    title: 'What Ada saw',
    act: 1,
    scene: 'c1s1',
    pattern: 'slip',
    statements: [
        { id: 's1', text: 'I lit the lamp at six.', press: { gist: 'She says it twice.' } },
        { id: 's2', text: 'Nobody came up the stair.', press: { gist: 'She looks at the stair.' } },
        { id: 's3', text: 'I slept until morning.', press: { gist: 'She slept badly.', reveals: 'lb-f3' } },
        { id: 's4', text: 'The boat never left the quay.', later: true, press: { gist: 'She did not look.' } },
    ],
    contradictions: [
        { statement: 's2', evidence: { fact: 'lb-f1' }, effects: [{ type: 'meter.add', meter: 'trust', npc: 'ada', amount: 1 }], reveal: 'Somebody did.', next: 's4', hints: ['Mind the stair.', 'One of them is about the stair.'] },
        { statement: 's4', evidence: { item: 'slip' }, effects: [{ type: 'flag.set', id: 'journal_read' }], reveal: 'It left at nine.', next: 'solved', hints: ['Mind the boat.', 'Paper remembers.', 'Show the slip.'] },
    ],
    rewards: [{ type: 'fact.reveal', id: 'lb-f2' }],
    routes: {
        skill: { text: 'Press her hard about the stair', skill: 'persuade', band: 'easy', risk: 'low', stakes: ['nerve'] },
        costly: { text: 'Tell her what people say of her', effects: [{ type: 'meter.add', meter: 'rumour', amount: 2 }] },
    },
};
export const QUESTION = {
    id: 'who-rowed', scene: 'c1s1', question: 'Who rowed the boat?', answer: { npc: 'martin' }, effects: [{ type: 'flag.set', id: 'journal_read' }], reveal: 'Martin did.', missed: 'You cannot say.', hints: ['Think of the oars.', 'He has the hands for it.'],
};

/** A kamige whose first scene (or its finale) holds the hearing, with its evidence given by the needed line. */
export function hearingGame({ decisive = false, question = false, named = true, hearing = true, seedText = 'hearing', edit = null } = {}) {
    const world = structuredClone(kamigeWorld('short'));
    const { kamige } = world.sealed;
    const scene = kamige.chart.scenes.find(entry => entry.id === 'c1s1');
    kamige.testimonies = [{ ...structuredClone(HEARING), ...(decisive ? { decisive: true } : {}) }];
    kamige.deductions = [structuredClone(QUESTION)];
    if (hearing) scene.testimony = HEARING.id;
    if (question) scene.deduction = QUESTION.id;
    kamige.talks.c1s1.find(line => line.id === 'c1s1-must').effects = [
        { type: 'fact.reveal', id: 'lb-f1' },
        { type: 'item.add', item: { key: 'slip', name: 'Tide slip', tags: ['key'], kind: 'key' } },
        { type: 'item.add', item: { key: 'spoon', name: 'Bent spoon', tags: ['key'], kind: 'key' } },
    ];
    if (question && named) {
        // Martin is not in this scene, so a fact has to name him before he can be the answer.
        const { name } = world.sealed.cast.find(person => person.id === 'martin');
        world.sealed.facts.push({ id: 'oars', text: `${name} keeps the oars.` });
        kamige.talks.c1s1.find(line => line.id === 'c1s1-must').effects.push({ type: 'fact.reveal', id: 'oars' });
    }
    edit?.(world.sealed, scene);
    const play = newKamige({ lengthId: 'short', world, seedText });
    press(play, play.state.choices.talks[0]);
    press(play, play.state.choices.offered.find(entry => entry.line?.topic === 'line-c1s1-must'));
    while (play.state.mode === 'dialogue') press(play, play.state.choices.offered.at(-1));
    return play;
}

export const cardOf = (play, test) => play.state.choices.offered.find(test);
export const live = play => play.state.kamige.testimony;
let asked = 0;

/** Shows evidence and plays what the rules answer; returns the outcome. */
export function show(play, statement, evidence) {
    const result = tm.present(play.state, play.game, { requestId: `r${asked += 1}`, statement, evidence });
    play.state = play.step(play.state, result.events);
    return result.outcome;
}

export function open(play) {
    press(play, cardOf(play, entry => entry.kind === 'hearing'));
    return play;
}
