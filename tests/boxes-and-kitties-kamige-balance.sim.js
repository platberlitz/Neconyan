// 1,000 seeded kamige games per length, played by the rules alone: every one
// must reach an ending, and none may miss or repeat a scene of its path.
// Run with `npm run test:bk-balance`; NECONYAN_BK_KAMIGE_GAMES sets a smaller count while working.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import { checkKamige, kamigeSkeleton } from '../src/boxes-and-kitties/worldgen/kamige.js';
import { kamigeWorld, newKamige, nextChapter, playKamige, SCENES_PER_CHAPTER, toNextScene } from './boxes-and-kitties-kamige-fixture.js';
import { seedFrom } from './boxes-and-kitties-play-harness.js';

const GAMES = Number(process.env.NECONYAN_BK_KAMIGE_GAMES) || 1000;

const at = (seed, step, count) => parseInt(seedFrom(`${seed}:${step}`).slice(0, 8), 16) % count;

/**
 * Ways to play: any card, never talking by choice, and always the last card.
 * The last one leaves a talk only when nothing else is on offer: a player who
 * always walks away before the line a scene needs stays in that scene, by
 * choice (pinned in the scenes test).
 */
const PLAYERS = [
    seed => (cards, state, step) => cards[at(seed, step, cards.length)],
    seed => (cards, state, step) => {
        const quiet = cards.filter(card => card.kind !== 'talk');
        return (quiet.length ? quiet : cards)[at(seed, step, (quiet.length ? quiet : cards).length)];
    },
    () => cards => cards.findLast(card => card.kind !== 'leave') ?? cards.at(-1),
];

describe('Kamige simulation', () => {
    for (const [lengthId, perChapter] of Object.entries(SCENES_PER_CHAPTER)) {
        it(`${GAMES} ${lengthId} games all reach an ending`, () => {
            const world = kamigeWorld(lengthId);
            const endings = {};
            let finished = 0;
            let most = 0;
            for (let n = 0; n < GAMES; n++) {
                const seed = `kamige-${lengthId}-${n}`;
                const play = playKamige(newKamige({ lengthId, seedText: seed, tierId: TIER_ORDER[n % TIER_ORDER.length], world }), PLAYERS[n % PLAYERS.length](seed));
                const ends = play.log.filter(event => event.type === 'ending.triggered');
                assert.equal(ends.length, 1, seed);
                endings[ends[0].data.class] = (endings[ends[0].data.class] ?? 0) + 1;
                most = Math.max(most, play.steps);
                const opened = play.log.filter(event => event.type === 'scene.opened').map(event => event.data.scene);
                assert.equal(new Set(opened).size, opened.length, `${seed} opened a scene twice`);
                if (play.state.kamige.scene.kind === 'finale') {
                    finished++;
                    assert.equal(opened.length, perChapter * 3, `${seed} missed a scene`);
                }
            }
            assert.ok(finished > 0);
            // A long story must not wear the hero out before its end, even with nobody thinking. Too few games say nothing.
            if (GAMES >= 100) assert.ok(finished >= GAMES * 0.8, `only ${finished} of ${GAMES} reached the finale`);
            console.log(JSON.stringify({ lengthId, games: GAMES, reachedFinale: finished, mostPresses: most, endings }));
        });
    }
});

const STORY_METERS = [{ id: 'rumour', name: 'Rumour', icon: 'eye' }, { id: 'dread', name: 'Dread', icon: 'moon' }];
const rankOf = stage => KAMIGE_TABLES.stages.findIndex(entry => entry.id === stage);
const LOCK = rankOf(KAMIGE_TABLES.routeLock.stage);
const BONDS = Math.max(4, Math.ceil(GAMES / 10));

/** The stock story with as many routes as the length allows, and one, two or four meters. */
function bondStory(lengthId, meterCount) {
    const world = structuredClone(kamigeWorld(lengthId));
    const { sealed } = world;
    const cast = sealed.cast.slice(0, KAMIGE_TABLES.routesWithPerson[lengthId]);
    while (cast.length < KAMIGE_TABLES.routesWithPerson[lengthId]) {
        const id = `guest-${cast.length + 1}`;
        cast.push({ ...structuredClone(cast[0]), id, name: `Guest ${cast.length + 1}` });
        sealed.cast.push(cast.at(-1));
    }
    const { endings, ...kamige } = kamigeSkeleton({ lengthId, people: cast.map(({ id, name }) => ({ id, name })), places: sealed.locations.map(place => place.id) });
    Object.assign(sealed.kamige, kamige, { testimonies: [], deductions: [] });
    sealed.endings = endings;
    sealed.kamige.meters = [...kamige.meters.slice(0, Math.min(2, meterCount)), ...STORY_METERS.slice(0, Math.max(0, meterCount - 2))];
    const kept = new Set(sealed.kamige.meters.map(meter => meter.id));
    for (const option of kamige.chart.scenes.flatMap(scene => scene.decisions.flatMap(decision => decision.options))) {
        option.effects = option.effects.filter(effect => kept.has(effect.meter));
        // A lone meter counts double, so one point is already a good scene.
        if (meterCount === 1) option.effects.forEach(effect => { effect.amount = Math.sign(effect.amount); });
    }
    kamige.chart.scenes.filter(scene => scene.kind === 'story').forEach((scene, turn) => {
        const story = STORY_METERS.filter(meter => kept.has(meter.id));
        if (story.length) scene.decisions[0].options.at(-1).effects.push({ type: 'meter.add', meter: story[turn % story.length].id, amount: 1 });
    });
    // Only a story the game would accept says anything about the figures.
    assert.deepEqual(checkKamige(world, { lengthId }).errors, []);
    return { world, people: cast.map(person => person.id) };
}

/** Which answer a player gives: always for one person, missing two chances with them, or sharing free time out. */
const BONDERS = {
    'devoted': () => () => true,
    'careless': (seed, chances) => {
        const first = at(seed, 'miss-1', chances);
        const second = (first + 1 + at(seed, 'miss-2', chances - 1)) % chances;
        return chance => chance !== first && chance !== second;
    },
    'even-handed': () => () => true,
};

/** Plays up to the route lock for one person, and tells how far the bond came. */
function playBond({ world, people }, lengthId, style, n) {
    const seed = `bond-${lengthId}-${style}-${n}`;
    const target = people[n % people.length];
    const { scenes } = world.sealed.kamige.chart;
    const shared = scenes.filter(scene => scene.act < 3 && scene.kind !== 'route-lock');
    const offers = scene => scene.decisions[0].options.some(option => option.id === target);
    const takes = BONDERS[style](seed, shared.filter(offers).length);
    const half = scenes.filter(scene => !scene.route || scene.route === 'common' || scene.route === target).length / 2;
    const play = newKamige({ lengthId, seedText: seed, tierId: TIER_ORDER[n % TIER_ORDER.length], world });
    let chance = 0;
    let free = 0;
    let given = 0;
    let topEarly = false;
    for (let index = 0; index < shared.length; index++) {
        const scene = shared.find(entry => entry.id === play.state.kamige.scene.id);
        assert.equal(scene?.id, shared[index].id, `${seed} left the path`);
        const wanted = style === 'even-handed' && scene.kind === 'free-time' ? people[(n + free++) % people.length]
            : offers(scene) && takes(chance++) ? target : null;
        // The devoted player also brings a gift in every chapter.
        if (style === 'devoted' && scene.act !== given) {
            const { values } = play.state.kamige.bonds[target];
            values.heart = Math.min(10, (values.heart ?? 0) + 1);
            given = scene.act;
        }
        toNextScene(play, cards => cards.find(card => card.decision.option === wanted) ?? cards.at(-1));
        assert.equal(play.state.status, 'active', `${seed} ended before the lock`);
        if (index + 1 < half) {
            topEarly ||= play.state.kamige.bonds[target].stage === 'devoted';
        }
        if (play.state.phase === 'awaiting-advance') nextChapter(play);
    }
    return { stage: play.state.kamige.bonds[target].stage, topEarly };
}

describe('Kamige bond simulation', () => {
    for (const lengthId of Object.keys(SCENES_PER_CHAPTER)) {
        for (const meterCount of [1, 2, 4]) {
            it(`${lengthId}, ${KAMIGE_TABLES.routesWithPerson[lengthId]} routes, ${meterCount} meters: devoted always and careless mostly reach the lock stage`, () => {
                const story = bondStory(lengthId, meterCount);
                const reached = {};
                for (const style of Object.keys(BONDERS)) {
                    const games = Array.from({ length: BONDS }, (_, n) => playBond(story, lengthId, style, n));
                    assert.equal(games.some(game => game.topEarly), false, `${style} reaches the top stage before half the game is over`);
                    reached[style] = games.filter(game => rankOf(game.stage) >= LOCK).length;
                }
                console.log(JSON.stringify({ lengthId, meters: meterCount, games: BONDS, reachedLockStage: reached }));
                assert.equal(reached.devoted, BONDS);
                assert.ok(reached.careless >= BONDS * 0.9, `careless: ${reached.careless} of ${BONDS}`);
            });
        }
    }
});
