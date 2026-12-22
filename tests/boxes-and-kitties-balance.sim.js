// Balance simulation for Boxes & Kitties (spec 4.14). Plays whole campaigns of
// The Lantern Below with zero model calls, one worker thread per tier, then
// every genre's stock world under its own signature rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { LENGTHS, TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { WIN_CLASSES } from '../src/boxes-and-kitties/rules/endings.js';
import { BUNDLED_GENRE_IDS } from '../src/boxes-and-kitties/genres.js';

const GREEDY_CAMPAIGNS = 10_000;
const SIDE_CAMPAIGNS = 1_000;
// Greedy win rates on The Lantern Below at the standard length.
const SPEC_BANDS = Object.freeze({
    housecat: [70, 85],
    'alley-cat': [50, 65],
    feral: [30, 45],
    ironcat: [10, 25],
});

const GENRE_GREEDY = 400;
const GENRE_SIDE = 100;
// Agreed band for a genre's stock world at the recommended tier: wider than
// the Lantern band because each pack changes one rule on purpose.
const GENRE_BAND = Object.freeze([30, 75]);
const GENRE_WORKERS = 4;

function genreJobs(genreId) {
    return [
        { tierId: 'alley-cat', lengthId: 'standard', player: 'greedy', count: GENRE_GREEDY, genreId },
        { tierId: 'alley-cat', lengthId: 'standard', player: 'random', count: GENRE_SIDE, genreId },
        { tierId: 'feral', lengthId: 'standard', player: 'greedy', count: GENRE_SIDE, genreId },
        { tierId: 'housecat', lengthId: 'short', player: 'cautious', count: GENRE_SIDE, genreId },
    ];
}

function jobsFor(tierId) {
    return [
        { tierId, lengthId: 'standard', player: 'greedy', count: GREEDY_CAMPAIGNS },
        { tierId, lengthId: 'standard', player: 'cautious', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'standard', player: 'random', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'short', player: 'greedy', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'long', player: 'greedy', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'epic', player: 'greedy', count: SIDE_CAMPAIGNS },
        { tierId, lengthId: 'standard', player: 'greedy', count: SIDE_CAMPAIGNS, cosy: true },
        { tierId, lengthId: 'standard', player: 'cautious', count: SIDE_CAMPAIGNS, cosy: true },
        { tierId, lengthId: 'standard', player: 'random', count: SIDE_CAMPAIGNS, cosy: true },
        // Adventure rules on, with the lead each new act adds in play: a player
        // who leaves the leads alone, and one who solves them.
        { tierId, lengthId: 'standard', player: 'greedy', count: SIDE_CAMPAIGNS, adventure: true },
        { tierId, lengthId: 'standard', player: 'leads', count: SIDE_CAMPAIGNS, adventure: true },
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

const genreSlices = Array.from({ length: GENRE_WORKERS }, (_, n) => BUNDLED_GENRE_IDS.filter((_, i) => i % GENRE_WORKERS === n).flatMap(genreJobs));
const everything = await Promise.all([
    ...TIER_ORDER.map(tierId => runWorker(jobsFor(tierId))),
    ...genreSlices.map(jobs => runWorker(jobs)),
]).then(lists => lists.flat());
const results = everything.filter(r => r.genreId == null);
const genreResults = everything.filter(r => r.genreId != null);
const find = (tierId, lengthId, player, cosy = false, adventure = false) => results.find(r => r.tierId === tierId && r.lengthId === lengthId && r.player === player && r.cosy === cosy && r.adventure === adventure);
const winsOf = result => WIN_CLASSES.reduce((sum, cls) => sum + (result.classes[cls] ?? 0), 0);

test('every simulated campaign ends, within the turn cap plus the finale turn', () => {
    for (const result of everything) {
        const label = `${result.genreId ?? 'lantern'} ${result.tierId} ${result.lengthId} ${result.player}`;
        assert.equal(result.unfinished, 0, label);
        assert.ok(result.maxTurn <= LENGTHS[result.lengthId].turnCap + 1, `${label} reached turn ${result.maxTurn}`);
        const total = Object.values(result.classes).reduce((sum, n) => sum + n, 0);
        assert.equal(total, result.count);
    }
});

test('harder tiers win less often for the greedy player, each inside its spec band', (t) => {
    const rates = TIER_ORDER.map(tierId => winRate(find(tierId, 'standard', 'greedy')));
    for (let i = 1; i < rates.length; i++) {
        assert.ok(rates[i] < rates[i - 1], `${TIER_ORDER[i]} ${rates[i]}% should be below ${TIER_ORDER[i - 1]} ${rates[i - 1]}%`);
    }
    for (const tierId of TIER_ORDER) {
        const result = find(tierId, 'standard', 'greedy');
        const rate = winRate(result);
        const [low, high] = SPEC_BANDS[tierId];
        t.diagnostic(`${tierId}: greedy win ${rate.toFixed(2)}% of ${result.count} (spec band ${low}-${high}%), median turn ${result.medianTurn}, endings ${JSON.stringify(result.classes)}`);
        assert.ok(rate >= low && rate <= high, `${tierId} greedy win ${rate.toFixed(2)}% outside ${low}-${high}%`);
    }
});

test('every tier, Feral and Ironcat included, still wins real Epic campaigns', () => {
    for (const tierId of TIER_ORDER) {
        const result = find(tierId, 'epic', 'greedy');
        // At least half a percent, and at least one clean victory rather than only pyrrhic scrapes.
        assert.ok(winsOf(result) >= result.count / 200, `${tierId} epic wins ${winsOf(result)} of ${result.count}`);
        assert.ok((result.classes.victory ?? 0) + (result.classes.triumph ?? 0) > 0, `${tierId} epic has no victory or triumph`);
    }
});

test('Cosy Mystery never kills: no death ending, and the broken ending stays reachable', (t) => {
    for (const tierId of TIER_ORDER) {
        const cosy = results.filter(r => r.tierId === tierId && r.cosy);
        assert.equal(cosy.length, 3);
        for (const result of cosy) {
            t.diagnostic(`cosy ${tierId} ${result.player}: win ${winRate(result).toFixed(1)}%, endings ${JSON.stringify(result.classes)}`);
            assert.equal(result.classes.death ?? 0, 0, `cosy ${tierId} ${result.player} death`);
        }
        assert.ok(cosy.some(result => (result.classes.broken ?? 0) > 0), `cosy ${tierId} broken`);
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
    for (const result of results.filter(r => !r.cosy && !r.adventure && (r.player !== 'greedy' || r.lengthId !== 'standard'))) {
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

test('all sixteen genres end cleanly on their stock worlds, inside the agreed band', (t) => {
    assert.equal(new Set(genreResults.map(r => r.genreId)).size, BUNDLED_GENRE_IDS.length);
    const [low, high] = GENRE_BAND;
    for (const genreId of BUNDLED_GENRE_IDS) {
        const runs = genreResults.filter(r => r.genreId === genreId);
        assert.equal(runs.length, 4, genreId);
        for (const result of runs) {
            t.diagnostic(`${genreId} ${result.tierId} ${result.lengthId} ${result.player}: win ${winRate(result).toFixed(1)}% of ${result.count}, median turn ${result.medianTurn}, endings ${JSON.stringify(result.classes)}`);
        }
        const greedy = runs.find(r => r.tierId === 'alley-cat' && r.player === 'greedy');
        const rate = winRate(greedy);
        assert.ok(rate >= low && rate <= high, `${genreId} alley-cat greedy win ${rate.toFixed(1)}% outside ${low}-${high}%`);
        const feral = runs.find(r => r.tierId === 'feral');
        assert.ok(winRate(feral) < rate, `${genreId} feral should win less than alley-cat`);
        const reached = new Set(runs.flatMap(r => Object.keys(r.classes)));
        assert.ok(reached.has('defeat') || reached.has('death') || reached.has('broken'), `${genreId} never loses`);
    }
});

test('Cosy Mystery stays non-lethal on its own stock world, and broken stays reachable', () => {
    const cosy = genreResults.filter(r => r.genreId === 'cosy-mystery');
    for (const result of cosy) assert.equal(result.classes.death ?? 0, 0, `${result.tierId} ${result.player}`);
    assert.ok(cosy.some(result => (result.classes.broken ?? 0) > 0), 'broken unreachable');
    for (const result of genreResults.filter(r => r.genreId !== 'cosy-mystery' && r.tierId === 'feral')) {
        assert.ok(Object.keys(result.classes).length > 1, `${result.genreId} feral has a single outcome`);
    }
});

test('with the adventure rules on, leads ignored or solved, every campaign ends and every tier stays in its band', (t) => {
    const players = ['greedy', 'leads'];
    for (const player of players) {
        const rates = TIER_ORDER.map(tierId => winRate(find(tierId, 'standard', player, false, true)));
        for (const [i, tierId] of TIER_ORDER.entries()) {
            const result = find(tierId, 'standard', player, false, true);
            const plain = winRate(find(tierId, 'standard', 'greedy'));
            t.diagnostic(`adventure ${tierId} ${player}: win ${rates[i].toFixed(1)}% of ${result.count} (plain greedy ${plain.toFixed(1)}%, spec band ${SPEC_BANDS[tierId].join('-')}%), median turn ${result.medianTurn}, endings ${JSON.stringify(result.classes)}`);
            assert.equal(result.unfinished, 0, `${tierId} ${player}`);
            if (i > 0) assert.ok(rates[i] < rates[i - 1], `adventure ${player}: ${tierId} ${rates[i]}% should be below ${TIER_ORDER[i - 1]} ${rates[i - 1]}%`);
        }
        for (const tierId of TIER_ORDER) {
            const [low, high] = SPEC_BANDS[tierId];
            const rate = winRate(find(tierId, 'standard', player, false, true));
            assert.ok(rate >= low && rate <= high, `adventure ${tierId} ${player} win ${rate.toFixed(1)}% outside ${low}-${high}%`);
        }
    }
    // Solving leads is the faster road: the median campaign is shorter than ignoring them.
    for (const tierId of TIER_ORDER) {
        assert.ok(find(tierId, 'standard', 'leads', false, true).medianTurn < find(tierId, 'standard', 'greedy', false, true).medianTurn, tierId);
    }
});
