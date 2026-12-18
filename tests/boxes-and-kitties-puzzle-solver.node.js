// Every generated lead can be finished: for each pattern, many seeded leads
// on many worlds are played to the end by a scripted solver through the real
// item rules, and none ever needs a key that was used up or never handed out.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { loadBundledScenarios } from '../src/boxes-and-kitties/scenarios.js';
import { checkPuzzle, leadCards } from '../src/boxes-and-kitties/rules/puzzles.js';
import { PUZZLE_PATTERNS } from '../src/boxes-and-kitties/rules/tables/adventure-v1.js';
import { buildPuzzles, NPC_PATTERNS } from '../src/boxes-and-kitties/worldgen/puzzles.js';
import { stockWorld } from '../src/boxes-and-kitties/worldgen/stock.js';
import { adventureGame, author, goTo, solveByItems } from './boxes-and-kitties-puzzle-helpers.js';

// Leads per pattern. The plan asks for 10,000 where that runs in well under a
// minute; one lead plays about 1 ms of committed batches, so 10,000 a pattern
// takes about 85 s here. 2,500 keeps the file near 22 s; set
// BK_PUZZLE_SOLVER_RUNS=10000 for the full count.
const PER_PATTERN = Number(process.env.BK_PUZZLE_SOLVER_RUNS) || 2500;
const GENRES = ['cosmic-horror', 'high-fantasy', 'cyberpunk', 'weird-west', 'cosy-mystery', 'space-opera'];

function bases() {
    const worlds = Object.values(loadBundledScenarios().entries).map(entry => entry.world);
    for (const genreId of GENRES) {
        for (const seed of ['solver-a', 'solver-b']) worlds.push(stockWorld({ genreId, seed: `${genreId}:${seed}` }));
    }
    return worlds.map((world, index) => ({ world, ...adventureGame({ world, seedText: `solver-${index}` }) }));
}

/** A lead of this pattern on this world, trying each act in turn from a seeded start. */
function leadFor(world, pattern, n) {
    for (let shift = 0; shift < 3; shift += 1) {
        const act = ((n + shift) % 3) + 1;
        const built = buildPuzzles(world.sealed, { seed: `${pattern}:${n}`, words: [{ pattern, act }], count: 1 });
        if (!built.errors.length && built.puzzles.length) return built.puzzles[0];
    }
    return null;
}

describe('Boxes & Kitties puzzle solver', () => {
    const worlds = bases();

    for (const pattern of PUZZLE_PATTERNS) {
        it(`a scripted solver finishes ${PER_PATTERN} seeded ${pattern} leads, never needing a used-up key`, () => {
            let solved = 0;
            for (let n = 0; n < PER_PATTERN; n += 1) {
                const base = worlds[n % worlds.length];
                const def = leadFor(base.world, pattern, n);
                if (!def) {
                    assert.ok(NPC_PATTERNS.includes(pattern), `${pattern} needs no person, so every world takes it`);
                    continue;
                }
                const verdict = checkPuzzle(def, base.world);
                assert.ok(verdict.ok, `${pattern} #${n}: ${verdict.errors.join(', ')}`);
                assert.equal(def.pattern, pattern);
                const lock = def.steps[def.steps.length - 1];
                assert.notEqual(lock.trigger.type, 'arrive', 'the lock is a real action');
                assert.equal(def.routes.skill.step, lock.id);
                assert.equal(def.routes.costly.step, lock.id);
                const started = author(base.state, base.game, [def]);
                const done = solveByItems(started, base.game, def.id);
                assert.equal(done.adventure.puzzles[def.id].status, 'solved');
                if (n % 50 === 0) {
                    // The other two routes are on offer at the lock while it is open.
                    const at = goTo(started, base.game, def.routes.skill.site);
                    const open = { ...at, adventure: { ...at.adventure, puzzles: { [def.id]: { ...at.adventure.puzzles[def.id], status: 'open' } } } };
                    assert.deepEqual(leadCards(open, base.game).map(card => card.lead.route), ['skill', 'costly'], `${pattern} #${n} routes`);
                }
                solved += 1;
            }
            assert.ok(solved >= PER_PATTERN / 2, `${pattern}: ${solved} leads solved`);
        });
    }
});
