import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateEnding } from '../src/boxes-and-kitties/rules/endings.js';
import { OUTCOMES } from '../src/boxes-and-kitties/rules/outcome.js';
import { resolveEffects } from '../src/boxes-and-kitties/rules/effects.js';
import { earnedRoute, routeOpen, ROUTE_WARNING, routeStory, settledRoute } from '../src/boxes-and-kitties/rules/routes.js';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { ENDINGS, othersThan, player, start, worldOf } from './boxes-and-kitties-kamige-reader.js';

const atLock = world => state => state.kamige.scene?.id === world.sealed.kamige.routes.lock.scene;

const TITLES = { bryony: 'The Shop With the Lamp On', kit: 'What the Sexton Buried', own: 'Nobody Walks You Home' };


describe('Kamige routes', () => {
    it('says on the question itself that it decides whose story you follow', () => {
        for (const id of Object.keys(ENDINGS)) {
            const world = worldOf(id);
            const play = playKamige(start(id), player(world), { solve: true, until: atLock(world) });
            assert.ok(publicKamige(play.state, world).decision.prompt.includes(ROUTE_WARNING), id);
            assert.equal(publicKamige(play.state, world).route, null, 'nothing is settled yet');
            assert.equal(routeStory(play.state, world), null);
        }
    });

    for (const [id, endings] of Object.entries(ENDINGS)) {
        for (const [ending, { route, npc, prefer = [], avoid, carried }] of Object.entries(endings)) {
            it(`plays ${id} to '${ending}'`, () => {
                const world = worldOf(id);
                const play = playKamige(start(id, { carried }), player(world, { npc, prefer: avoid ? othersThan(world, avoid) : prefer }), { solve: true });
                assert.equal(play.state.kamige.route, route);
                assert.equal(play.log.filter(event => event.type === 'route.locked').length, 1);
                const chart = new Map(world.sealed.kamige.chart.scenes.map(scene => [scene.id, scene.route]));
                const opened = play.log.filter(event => event.type === 'scene.opened').map(event => chart.get(event.data.scene));
                assert.ok(opened.every(name => name === 'common' || name === route), String(opened));
                assert.equal(play.log.find(event => event.type === 'ending.triggered').data.id, ending);
                const title = id === 'twelve-for-supper' ? TITLES[route] : null;
                assert.deepEqual(publicKamige(play.state, world).route, { npc: npc ?? null, title });
                const name = world.sealed.cast.find(member => member.id === npc)?.name ?? null;
                assert.deepEqual(routeStory(play.state, world), { name, title });
            });
        }
    }

    const TOBY = 'tobias-toby-penhallow';
    const BILLIE = 'billie-oduya';
    const NOOR = 'noor-castellan';
    /** Kneading You with these figures, and the words the scenes behind them would have reached. */
    function standing(figures, carried = null) {
        const { state } = start('kneading-you', { carried });
        for (const [npc, [heart, trust, stage = 'friendly']] of Object.entries(figures)) {
            Object.assign(state.kamige.bonds[npc], { values: { heart, trust }, stage });
        }
        return state;
    }
    const follows = state => earnedRoute(worldOf('kneading-you').sealed.kamige, state).id;

    it('follows the closest of those who are friendly, then the most trusted, then the first in the story', () => {
        assert.equal(follows(standing({ [TOBY]: [5, 3], [BILLIE]: [6, 0] })), 'billie');
        assert.equal(follows(standing({ [TOBY]: [5, 1], [BILLIE]: [5, 2] })), 'billie');
        assert.equal(follows(standing({ [TOBY]: [5, 2], [BILLIE]: [5, 2] })), 'toby');
        assert.equal(follows(standing({ [TOBY]: [4, 1], [BILLIE]: [9, 3, 'familiar'] })), 'toby', 'the word counts, not the figures alone');
        assert.equal(follows(standing({ [TOBY]: [3, 1, 'familiar'], [BILLIE]: [2, 0, 'noticed'] })), 'own');
        assert.equal(follows(standing({})), 'own');
    });

    it('keeps a route closed until an earlier telling opened it', () => {
        const fond = { [NOOR]: [8, 3, 'close'], [TOBY]: [5, 2] };
        assert.equal(follows(standing(fond)), 'toby');
        assert.equal(follows(standing(fond, { telling: 2, routes: ['own'], endings: [], scenes: [], facts: [] })), 'toby');
        assert.equal(follows(standing(fond, { telling: 2, routes: ['toby'], endings: [], scenes: [], facts: [] })), 'noor');
    });

    it('offers only the open routes of a chosen lock, and the player\'s own whatever happened', () => {
        const world = worldOf('twelve-for-supper');
        const play = playKamige(start('twelve-for-supper'), player(world, { prefer: ['bryony-lamp:stand', 'kit-bag:carry', 'hour-before-dark:alone', 'at-the-table:help', 'bryony-believes:careful', 'petals:alone'] }), { solve: true, until: atLock(world) });
        const asked = state => state.choices.offered.filter(card => card.decision?.decision === 'route').map(card => card.decision.option);
        assert.deepEqual(asked(play.state), ['own']);
        const { kamige } = world.sealed;
        assert.equal(settledRoute(kamige, { ...play.state, kamige: { ...play.state.kamige, chose: { route: 'kit' } } }).id, 'own', 'a closed route cannot be taken by name');
    });

    it('says which stories have to be finished before a closed one opens', () => {
        const closed = options => {
            const { state } = start('kneading-you', options);
            return Object.fromEntries(publicKamige(state, worldOf('kneading-you')).bonds.map(bond => [bond.npc, bond.closed]));
        };
        const open = { 'tobias-toby-penhallow': null, 'billie-oduya': null, 'noor-castellan': null };
        assert.deepEqual(closed({}), { ...open, 'noor-castellan': ['tobias-toby-penhallow', 'billie-oduya'] });
        assert.deepEqual(closed({ carried: { telling: 2, routes: ['toby'], endings: [], scenes: [], facts: [] } }), open);
    });

    it('puts Toby\'s offer in the Journal when the letter is read, not when he is asked', () => {
        const world = worldOf('kneading-you');
        const { options } = world.sealed.kamige.chart.scenes.find(scene => scene.id === 'toby-the-good-knife').decisions[0];
        for (const { id } of options) {
            const { log, state } = playKamige(start('kneading-you'), player(world, { npc: TOBY, prefer: [`good-knife:${id}`] }), { until: at => at.kamige.chose['good-knife'] !== undefined });
            const asked = log.findIndex(entry => entry.type === 'dialogue.line' && entry.data.topic === 'line-toby-rival');
            const read = log.findIndex(entry => entry.type === 'effects.applied' && entry.data.effects.some(effect => effect.id === 'toby-has-an-offer'));
            assert.ok(asked >= 0 && read > asked, id);
            assert.ok(read > log.findIndex(entry => entry.type === 'choice.locked' && log.indexOf(entry) > asked), `${id}: only with the answer that lets the letter fall`);
            assert.ok(state.revealedFacts.includes('toby-has-an-offer'), id);
        }
    });

    it('has Kit give his warning to everybody on his route, before the scene that remembers it', () => {
        const world = worldOf('twelve-for-supper');
        const KIT = 'kit-arkwright';
        const prefer = ['kit-bag:thank', 'at-the-table:kit', 'route:kit', 'hour-before-dark:alone', 'petals:alone'];
        const at = id => state => state.kamige.scene?.id === id;
        const play = playKamige(start('twelve-for-supper'), player(world, { prefer }), { solve: true, until: at('clean-boots') });
        assert.equal(play.state.kamige.bonds[KIT].values.trust, 3, 'the least his route asks for');
        const later = playKamige(start('twelve-for-supper'), player(world, { prefer }), { solve: true, until: at('an-honest-spade') });
        const said = later.log.findIndex(entry => entry.type === 'dialogue.replied' && /If I ever stop humming, walk away/.test(entry.data.text));
        const opened = later.log.findIndex(entry => entry.type === 'scene.opened' && entry.data.scene === 'an-honest-spade');
        assert.ok(said > 0 && said < opened, `${said} before ${opened}`);
    });

    it('lets the route decide the ending, whatever the last roll was', () => {
        const world = worldOf('kneading-you');
        const { state } = start('kneading-you');
        Object.assign(state.kamige, { route: 'own', chose: { 'own-purpose': 'open' } });
        for (const outcome of Object.values(OUTCOMES)) {
            assert.equal(evaluateEnding(state, world, { finale: { outcome } }).id, 'the-light-in-the-window', outcome);
        }
        state.kamige.chose['own-purpose'] = 'quiet';
        const ending = evaluateEnding(state, world, { finale: { outcome: OUTCOMES.CRITICAL_SUCCESS } });
        assert.equal(ending.id, 'lease-expired-cat-retained');
        assert.match(ending.cause, /^Ended the story in /);
    });

    it('ends a bond at the lowest Trust: its route closes, nothing moves it, and the person leaves the page', () => {
        const world = worldOf('kneading-you');
        const play = start('kneading-you');
        const { state } = play;
        state.kamige.bonds[TOBY].values = { heart: 9, trust: -4 };
        const hurt = { type: 'meter.add', meter: 'trust', npc: TOBY, amount: -1 };
        const move = effect => {
            const resolved = resolveEffects(play.state, [effect], { seed: play.game.seed, campaignId: play.game.campaignId, turn: play.state.turn, world, tierId: play.game.tierId });
            play.state = resolved.state;
            return resolved.effects;
        };
        const toby = () => publicKamige(play.state, world).bonds.find(bond => bond.npc === TOBY);
        const route = world.sealed.kamige.routes.routes.find(entry => entry.npc === TOBY);
        assert.equal(routeOpen(route, play.state), true);
        move(hurt);
        assert.equal(routeOpen(route, play.state), false);
        assert.equal(toby().condition, 'Severed', 'shown once more');
        move({ ...hurt, amount: 2 });
        assert.equal(play.state.kamige.bonds[TOBY].values.trust, -5);
        play.state.kamige.moved = {};
        play.state.kamige.bonds[TOBY].history = [-1];
        assert.ok(toby(), 'still there in the next scene');
        play.state.kamige.bonds[TOBY].history = [-1, 0];
        assert.equal(toby(), undefined);
    });
});
