// Worker for the Boxes & Kitties balance simulation. Plays a slice of
// campaigns for one tier, length and player and reports the tallies.
import { parentPort, workerData } from 'node:worker_threads';

import { PLAYERS, newGame, playCampaign } from './boxes-and-kitties-play-harness.js';

const COSY_MYSTERY = Object.freeze({ signatureId: 'gentle-stakes', genreId: 'cosy-mystery' });

export function simulate({ tierId, lengthId, player, count, archetype = 'scout', cosy = false }) {
    const classes = {};
    const lengths = [];
    let unfinished = 0;
    for (let i = 0; i < count; i++) {
        const seedText = `balance|${cosy ? 'cosy|' : ''}${tierId}|${lengthId}|${player}|${i}`;
        const game = newGame({ tierId, lengthId, archetype, seedText, ...(cosy ? COSY_MYSTERY : {}) });
        const state = playCampaign(game, PLAYERS[player]);
        if (state.status !== 'ending' || !state.ending || !state.epilogue) {
            unfinished++;
            continue;
        }
        classes[state.ending.class] = (classes[state.ending.class] ?? 0) + 1;
        lengths.push(state.ending.turn);
    }
    lengths.sort((a, b) => a - b);
    return {
        tierId,
        lengthId,
        player,
        cosy,
        count,
        classes,
        unfinished,
        maxTurn: lengths.at(-1) ?? 0,
        medianTurn: lengths.length ? lengths[Math.floor(lengths.length / 2)] : 0,
    };
}

if (parentPort && workerData) {
    const results = workerData.jobs.map(job => simulate(job));
    parentPort.postMessage(results);
}
