// 1,000 seeded kamige games per length, played by the rules alone: every one
// must reach an ending, and none may miss or repeat a scene of its path.
// Run with `npm run test:bk-balance`; NECONYAN_BK_KAMIGE_GAMES sets a smaller count while working.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { kamigeWorld, newKamige, playKamige, SCENES_PER_CHAPTER } from './boxes-and-kitties-kamige-fixture.js';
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
            console.log(JSON.stringify({ lengthId, games: GAMES, reachedFinale: finished, mostPresses: most, endings }));
        });
    }
});
