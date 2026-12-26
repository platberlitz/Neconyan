// Heart events: what somebody shares in free time once the bond has got that far.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { bondContext, bondLines } from '../src/boxes-and-kitties/prompts/kamige-bonds.js';
import { heartFor } from '../src/boxes-and-kitties/rules/hearts.js';
import { answerLines } from '../src/boxes-and-kitties/rules/script.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { newKamige, nextCard, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';

const TOBY = 'tobias-toby-penhallow';
const world = bundledKamige().entries['kneading-you'].world;
const { kamige } = world.sealed;
const FIRST = kamige.chart.scenes.find(scene => scene.kind === 'free-time');
const TITLES = kamige.people[TOBY].events.map(entry => entry.title);
const last = (cards, state) => nextCard(state, world, offered => offered.at(-1));
const offers = state => state.choices.offered.find(card => card.decision
    && kamige.chart.scenes.find(scene => scene.id === card.decision.scene).decisions
        .find(entry => entry.id === card.decision.decision).options.find(option => option.id === card.decision.option).npc === TOBY);

/** The first free hour, with Toby at this word and these figures. */
function freeHour(stage, values) {
    const play = playKamige(newKamige({ world, lengthId: 'standard' }), last, {
        until: state => state.kamige.scene?.id === FIRST.id && state.phase === 'awaiting-choice' && Boolean(offers(state)),
    });
    Object.assign(play.state.kamige.bonds[TOBY], { stage, values: { ...values } });
    return play;
}
const optionOf = card => FIRST.decisions.find(entry => entry.id === card.decision.decision).options.find(option => option.id === card.decision.option);

describe('Heart events', () => {
    it('gives an ordinary hour until the bond has got that far', () => {
        const play = freeHour('noticed', { heart: 2, trust: 1 });
        press(play, offers(play.state));
        assert.deepEqual(play.state.kamige.bonds[TOBY].values, { heart: 3, trust: 1 });
        assert.equal(play.log.some(entry => entry.type === 'heart.opened'), false);
    });

    it('opens the first event at its word, worth more than the hour, and tells it after the answer', () => {
        const play = freeHour('familiar', { heart: 3, trust: 1 });
        const card = offers(play.state);
        press(play, card);
        assert.deepEqual(play.state.kamige.bonds[TOBY].values, { heart: 5, trust: 2 });
        assert.equal(play.log.filter(entry => entry.type === 'heart.opened').length, 1);
        const told = answerLines(play.state, world, card.decision).map(line => line.text);
        const words = kamige.scripts.hearts[kamige.people[TOBY].events[0].id].map(line => line.text);
        assert.deepEqual(told.slice(-words.length), words);
        assert.ok(told.length > words.length, 'the answer keeps its own words too');
        playKamige(play, last, { until: state => state.kamige.scene?.id !== FIRST.id });
        const shown = publicKamige(play.state, world);
        assert.equal(shown.bonds.find(bond => bond.npc === TOBY).last.heart, TITLES[0]);
        for (const title of TITLES.slice(1)) assert.equal(JSON.stringify(shown).includes(title), false, `ahead: ${title}`);
    });

    it('plays each event once and in order, and none for a severed bond', () => {
        const { state } = freeHour('close', { heart: 7, trust: 3 });
        const option = optionOf(offers(state));
        const bond = state.kamige.bonds[TOBY];
        for (const entry of kamige.people[TOBY].events) {
            assert.equal(heartFor(state, world, FIRST, option).id, entry.id);
            bond.events = [...(bond.events ?? []), { id: entry.id, scene: entry.id, decision: 'x' }];
        }
        assert.equal(heartFor(state, world, FIRST, option), null);
        bond.events = [];
        assert.equal(heartFor(state, world, { ...FIRST, kind: 'story' }, option), null, 'free time only');
        bond.values.trust = -5;
        assert.equal(heartFor(state, world, FIRST, option), null);
    });

    it('tells the storyteller of the event this answer opened, and of no other', () => {
        const { state } = freeHour('familiar', { heart: 3, trust: 1 });
        const card = offers(state);
        state.current = { choiceId: card.id };
        assert.equal(bondContext(state, world).heart, null);
        const [first] = kamige.people[TOBY].events;
        state.kamige.bonds[TOBY].events = [{ id: first.id, scene: FIRST.id, decision: card.decision.decision }];
        const text = bondLines(bondContext(state, world)).join('\n');
        assert.ok(text.includes(first.title) && text.includes(first.goal));
        for (const title of TITLES.slice(1)) assert.equal(text.includes(title), false);
    });
});
