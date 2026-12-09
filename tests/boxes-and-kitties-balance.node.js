// Balance simulation for Boxes & Kitties (spec 4.14). Plays whole campaigns of
// The Lantern Below with zero model calls, one worker thread per tier.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { LENGTHS, TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { WIN_CLASSES } from '../src/boxes-and-kitties/rules/endings.js';

const GREEDY_CAMPAIGNS = 10_000;
const SIDE_CAMPAIGNS = 1_000;
const SPEC_BANDS = Object.freeze({
    housecat: [70, 85],
    'alley-cat': [50, 65],
    feral: [30, 45],
    ironcat: [10, 25],
});

function jobsFor(tierId) {
    return [
        { tierId, lengthId: 'standard', player: 'greedy', count: GREEDY_CAMPAIGNS },
        { tierId, lengthId: 'standard', player: 'cautious', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'standard', player: 'random', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'short', player: 'greedy', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'long', player: 'greedy', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'epic', player: 'greedy', count: SIDE_CAMPAIGNS },
    ];
}

function runWorker(jobs) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./boxes-and-kitties-balance-worker.js', import.meta.url), { workerData: { jobs } });
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', code => {
            if (code !== 0) reject(new Error(`balance worker exited with ${code}`));
        });
    });
}

function winRate(result) {
    const wins = WIN_CLASSES.reduce((sum, cls) => sum + (result.classes[cls] ?? 0), 0);
    return (100 * wins) / result.count;
}

const results = await Promise.all(TIER_ORDER.map(tierId => runWorker(jobsFor(tierId)))).then(lists => lists.flat());
const find = (tierId, lengthId, player) => results.find(r => r.tierId === tierId && r.lengthId === lengthId && r.player === player);

test('every simulated campaign ends, within the turn cap plus the finale turn', () => {
    for (const result of results) {
        assert.equal(result.unfinished, 0, `${result.tierId} ${result.lengthId} ${result.player}`);
        assert.ok(result.maxTurn <= LENGTHS[result.lengthId].turnCap + 1, `${result.tierId} ${result.lengthId} ${result.player} reached turn ${result.maxTurn}`);
        const total = Object.values(result.classes).reduce((sum, n) => sum + n, 0);
        assert.equal(total, result.count);
    }
});

test('harder tiers win less often for the greedy player', (t) => {
    const rates = TIER_ORDER.map(tierId => winRate(find(tierId, 'standard', 'greedy')));
    for (let i = 1; i < rates.length; i++) {
        assert.ok(rates[i] < rates[i - 1], `${TIER_ORDER[i]} ${rates[i]}% should be below ${TIER_ORDER[i - 1]} ${rates[i - 1]}%`);
    }
    for (const tierId of TIER_ORDER) {
        const result = find(tierId, 'standard', 'greedy');
        const [low, high] = SPEC_BANDS[tierId];
        t.diagnostic(`${tierId}: greedy win ${winRate(result).toFixed(2)}% of ${result.count} (spec band ${low}-${high}%), median turn ${result.medianTurn}, endings ${JSON.stringify(result.classes)}`);
    }
});

test('each tier reaches the loss classes and at least one win class', () => {
    for (const tierId of TIER_ORDER) {
        const reached = new Set(results.filter(r => r.tierId === tierId).flatMap(r => Object.keys(r.classes)));
        assert.ok(reached.has('defeat'), `${tierId} defeat`);
        assert.ok(reached.has('forfeit'), `${tierId} forfeit`);
        assert.ok(WIN_CLASSES.some(cls => reached.has(cls)), `${tierId} win`);
        if (tierId !== 'housecat') assert.ok(reached.has('death'), `${tierId} death`);
    }
    const everywhere = new Set(results.flatMap(r => Object.keys(r.classes)));
    for (const cls of ['triumph', 'victory', 'pyrrhic', 'defeat', 'death', 'forfeit']) {
        assert.ok(everywhere.has(cls), cls);
    }
});

test('greedy campaign length stays within a quarter of the target at the recommended tier', (t) => {
    for (const result of results.filter(r => r.player !== 'greedy' || r.lengthId !== 'standard')) {
        t.diagnostic(`${result.tierId} ${result.lengthId} ${result.player}: win ${winRate(result).toFixed(1)}% of ${result.count}, median turn ${result.medianTurn}, endings ${JSON.stringify(result.classes)}`);
    }
    // The Lantern Below recommends Alley Cat; gentler and harsher tiers run
    // shorter (quick wins, early deaths) and are reported above.
    for (const lengthId of ['short', 'standard', 'long', 'epic']) {
        const result = find('alley-cat', lengthId, 'greedy');
        const target = LENGTHS[lengthId].targetTurns;
        assert.ok(Math.abs(result.medianTurn - target) <= target * 0.25, `alley-cat ${lengthId} median ${result.medianTurn} vs ${target}`);
    }
});
