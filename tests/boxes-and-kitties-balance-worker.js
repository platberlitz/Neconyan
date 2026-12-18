// Worker for the Boxes & Kitties balance simulation. Plays a slice of
// campaigns for one tier, length and player and reports the tallies.
import { parentPort, workerData } from 'node:worker_threads';

import { genreFor } from '../src/boxes-and-kitties/genres.js';
import { worldgenInput } from '../src/boxes-and-kitties/worldgen/run.js';
import { stockWorld } from '../src/boxes-and-kitties/worldgen/stock.js';
import { PLAYERS, newGame, playCampaign, withAdventure } from './boxes-and-kitties-play-harness.js';

const COSY_MYSTERY = Object.freeze({ signatureId: 'gentle-stakes', genreId: 'cosy-mystery' });

// A genre run plays that genre's stock world under its own signature rule,
// with a few world seeds so one lucky layout cannot carry the result.
function genreSetup(genreId, i) {
    const world = stockWorld(worldgenInput({ genreId, seed: `balance|${genreId}|${i % 8}` }));
    return { genreId, signatureId: genreFor(genreId).mechanics.signatureRule, world };
}

export function simulate({ tierId, lengthId, player, count, archetype = 'scout', cosy = false, genreId = null, adventure = false }) {
    const classes = {};
    const lengths = [];
    let unfinished = 0;
    const worlds = new Map();
    for (let i = 0; i < count; i++) {
        const seedText = `balance|${genreId ? `${genreId}|` : ''}${cosy ? 'cosy|' : ''}${adventure ? 'adventure|' : ''}${tierId}|${lengthId}|${player}|${i}`;
        let extra = cosy ? COSY_MYSTERY : {};
        if (genreId) {
            if (!worlds.has(i % 8)) worlds.set(i % 8, genreSetup(genreId, i));
            extra = worlds.get(i % 8);
        }
        const begun = newGame({ tierId, lengthId, archetype, seedText, ...extra });
        const state = playCampaign(adventure ? withAdventure(begun) : begun, PLAYERS[player]);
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
        genreId,
        adventure,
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
