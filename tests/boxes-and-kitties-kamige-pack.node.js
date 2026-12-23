import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { evaluateCondition } from '../src/boxes-and-kitties/rules/endings.js';
import { applyKamigeEffect, bondStage } from '../src/boxes-and-kitties/rules/kamige-conditions.js';
import { kamigeBeginEvents } from '../src/boxes-and-kitties/rules/kamige.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import { KAMIGE_RULES_HASH, kamigeTerms } from '../src/boxes-and-kitties/rules/version.js';
import { KAMIGE_HANDLERS } from '../src/boxes-and-kitties/store/kamige-reducer.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { cardsOf, newKamige, playKamige } from './boxes-and-kitties-kamige-fixture.js';

const BOTH = [{ id: 'heart', role: 'closeness' }, { id: 'trust', role: 'safety' }];

describe('Kamige rule pack', () => {
    it('has its own version and hash', () => {
        assert.deepEqual(kamigeTerms(), { version: 'bk-kamige/1', hash: KAMIGE_RULES_HASH });
        assert.match(KAMIGE_RULES_HASH, /^[0-9a-f]{64}$/);
    });

    it('holds the figures the owner settled', () => {
        assert.deepEqual(KAMIGE_TABLES.scenes, { short: 4, standard: 5, long: 7, epic: 9 });
        assert.deepEqual(KAMIGE_TABLES.goodEndingStage, { short: 'close', standard: 'close', long: 'intimate', epic: 'devoted' });
        assert.deepEqual([...KAMIGE_TABLES.tags].sort(), [
            'blunt', 'bold', 'careful', 'curious', 'flattering', 'forgiving', 'formal', 'generous', 'gentle', 'honest', 'humble', 'independent',
            'loyal', 'patient', 'playful', 'practical', 'protective', 'pushy', 'reckless', 'romantic', 'sarcastic', 'secretive', 'stubborn', 'teasing',
        ]);
    });

    it('switches on once, at the start, with the first scene open', () => {
        const { state, game, log } = newKamige();
        const enabled = log.find(event => event.type === 'kamige.enabled');
        assert.equal(enabled.data.source, 'begin');
        assert.equal(enabled.data.hash, KAMIGE_RULES_HASH);
        assert.equal(state.kamige.version, 'bk-kamige/1');
        assert.equal(state.kamige.scene.id, 'c1s1');
        assert.deepEqual(kamigeBeginEvents(state, game), []);
    });

    it('leaves a campaign as it was: no kamige events, state or view', () => {
        const play = playKamige(newKamige({ world: LANTERN_BELOW_WORLD }), cards => cards.find(card => card.kind !== 'talk'));
        assert.ok(play.log.some(event => event.type === 'ending.triggered'));
        assert.deepEqual(play.log.filter(event => Object.hasOwn(KAMIGE_HANDLERS, event.type)), []);
        assert.equal(Object.hasOwn(play.state, 'kamige'), false);
        assert.equal(Object.hasOwn(publicCampaign({ id: play.game.campaignId, frozen: {} }, play.game.world, play.state).state, 'kamige'), false);
        // A kamige condition never matches there.
        assert.equal(evaluateCondition({ scene: 'c1s1', done: false }, play.state), false);
        assert.equal(evaluateCondition({ telling: true, op: '>=', value: 1 }, play.state), false);
    });
});

describe('Kamige stages', () => {
    const stage = (heart, trust) => bondStage({ heart, trust }, BOTH);

    it('adds the two meters and asks for what the high stages also need', () => {
        assert.deepEqual([[0, 0], [1, 0], [2, 1], [3, 2], [4, 4], [6, 5], [8, 6], [9, 8], [10, 9]].map(([heart, trust]) => stage(heart, trust)),
            ['stranger', 'noticed', 'acquaintance', 'familiar', 'friendly', 'close', 'confidant', 'intimate', 'devoted']);
        assert.equal(stage(10, 5), 'close', 'Confidant also needs Trust 6');
        assert.equal(stage(7, 10), 'confidant', 'Intimate also needs Heart 8');
        assert.equal(stage(10, 8), 'intimate', 'Devoted also needs both at 9');
    });

    it('goes cold below nothing, whatever the Heart says', () => {
        assert.deepEqual([-1, -2, -3, -4, -5].map(trust => stage(10, trust)), ['wary', 'guarded', 'resentful', 'hostile', 'nemesis']);
    });

    it('counts a lone meter double, Trust as well as Heart', () => {
        const heart = value => bondStage({ heart: value }, [BOTH[0]]);
        const trust = value => bondStage({ trust: value }, [BOTH[1]]);
        assert.deepEqual([0, 1, 4, 7, 9, 10].map(heart), ['stranger', 'noticed', 'friendly', 'confidant', 'intimate', 'devoted']);
        assert.deepEqual([0, 1, 4, 7, 9, 10].map(trust), [0, 1, 4, 7, 9, 10].map(heart));
        assert.equal(trust(-2), 'guarded');
        assert.equal(bondStage({}, [{ id: 'rumour' }]), null);
    });
});

describe('Kamige conditions', () => {
    const state = {
        npcs: {}, flags: {}, kamige: {
            meters: [...BOTH, { id: 'rumour' }],
            story: { rumour: 3 },
            bonds: { ada: { values: { heart: 5, trust: 4 }, condition: null, known: { likes: [], dislikes: [] } } },
            chose: { door: 'open' },
            past: ['c1s1'],
            route: 'ada-route',
            carried: null,
        },
    };
    const holds = (condition, at = state) => evaluateCondition(condition, at);

    it('reads choices, meters, stages, routes and scenes', () => {
        for (const condition of [
            { chose: 'door:open' },
            { meter: 'rumour', op: '>=', value: 3 },
            { meter: 'heart', npc: 'ada', op: '==', value: 5 },
            { stage: true, npc: 'ada', op: '>=', value: 'friendly' },
            { stage: true, npc: 'ada', op: '<=', value: 'close' },
            { route: 'ada-route' },
            { scene: 'c1s1' },
            { scene: 'c1s2', done: false },
            { telling: true, op: '==', value: 1 },
            { all: [{ chose: 'door:open' }, { not: { route: 'solo' } }] },
        ]) assert.equal(holds(condition), true, JSON.stringify(condition));
    });

    it('never matches what it does not know', () => {
        for (const condition of [
            { chose: 'door:shut' }, { chose: 'door' }, { chose: 'constructor:x' },
            { meter: 'nothing', op: '>=', value: 0 },
            { stage: true, npc: 'ada', op: '>=', value: 'soulmate' },
            { stage: true, op: '>=', value: 'stranger' },
            { scene: 'c1s1', done: false },
            { testimony: 't1', solved: true },
            { seen: { ending: 'dawn' } },
            { carried: 'fact' },
        ]) assert.equal(holds(condition), false, JSON.stringify(condition));
    });

    it('remembers earlier tellings', () => {
        const again = { ...state, kamige: { ...state.kamige, carried: { telling: 3, endings: ['dawn'], routes: ['ada-route'], scenes: ['c1s1'], facts: ['bell'] } } };
        for (const condition of [
            { telling: true, op: '>=', value: 3 }, { seen: { ending: 'dawn' } }, { seen: { route: 'ada-route' } }, { seen: { scene: 'c1s1' } }, { carried: 'bell' },
        ]) assert.equal(holds(condition, again), true, JSON.stringify(condition));
    });

    it('keeps meters inside their range', () => {
        const at = structuredClone(state);
        applyKamigeEffect(at, { type: 'meter.add', meter: 'heart', npc: 'ada', amount: 99 });
        applyKamigeEffect(at, { type: 'meter.add', meter: 'trust', npc: 'ada', amount: -99 });
        applyKamigeEffect(at, { type: 'meter.add', meter: 'rumour', amount: -99 });
        applyKamigeEffect(at, { type: 'meter.add', meter: 'unknown', amount: 1 });
        assert.deepEqual(at.kamige.bonds.ada.values, { heart: 10, trust: -5 });
        assert.deepEqual(at.kamige.story, { rumour: 0 });
    });
});

it('gives every card an id of its own', () => {
    const ids = cardsOf(newKamige().state).map(card => card.id);
    assert.equal(new Set(ids).size, ids.length);
});
