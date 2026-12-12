// Worker for the Boxes & Kitties battle balance simulation. Plays a slice of
// seeded battles for one tier and one encounter with the stock party and the
// harness card policy, and reports the tallies.
import { parentPort, workerData } from 'node:worker_threads';

import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { newGame, playBattle, startBattle } from './boxes-and-kitties-play-harness.js';

const ARCHETYPES = Object.freeze(['scout', 'bruiser', 'scholar']);

/** A lone boss for the boss marks: The Lantern Below ships none outside the finale. */
export const BOSS_ENCOUNTER = Object.freeze({
    id: 'balance-boss',
    title: 'The Thing Below the Lamp',
    act: 1,
    location: null,
    frame: 'fight',
    enemies: [{ template: 'boss', name: 'The Thing Below', count: 1, tags: ['drowned'], weak: [], resist: [] }],
    escape: 'severe',
    onYield: null,
    captureBranch: null,
    rewards: { objective: 1 },
    arena: { tags: ['indoors'], hazard: null, affordances: [] },
});

const BOSS_WORLD = Object.freeze({
    ...LANTERN_BELOW_WORLD,
    sealed: { ...LANTERN_BELOW_WORLD.sealed, encounters: [...LANTERN_BELOW_WORLD.sealed.encounters, BOSS_ENCOUNTER] },
});

export function simulateBattles({ tierId, encounterId, count, offset = 0 }) {
    const results = {};
    let rounds = 0;
    let secondWinds = 0;
    let deaths = 0;
    let unfinished = 0;
    const world = encounterId === BOSS_ENCOUNTER.id ? BOSS_WORLD : LANTERN_BELOW_WORLD;
    let frame = null;
    for (let i = offset; i < offset + count; i++) {
        const setup = newGame({
            tierId,
            world,
            archetype: ARCHETYPES[i % ARCHETYPES.length],
            seedText: `battle-balance|${tierId}|${encounterId}|${i}`,
            // Boss marks assume a full party, so Beau joins Tam for the boss.
            party: { companion: encounterId === BOSS_ENCOUNTER.id ? 'beau' : null },
        });
        const started = startBattle(setup, encounterId);
        frame = started.battle.frame;
        const winds = started.counters?.secondWindsUsed ?? 0;
        const { state } = playBattle({ game: setup.game, state: started });
        const summary = state.battles.at(-1);
        if (!summary) {
            unfinished++;
            continue;
        }
        results[summary.result] = (results[summary.result] ?? 0) + 1;
        rounds += summary.rounds;
        secondWinds += (state.counters?.secondWindsUsed ?? 0) - winds;
        deaths += state.party.fallen.length;
    }
    return { tierId, encounterId, frame, count, results, rounds, secondWinds, deaths, unfinished };
}

if (parentPort && workerData) {
    parentPort.postMessage(workerData.jobs.map(job => simulateBattles(job)));
}
