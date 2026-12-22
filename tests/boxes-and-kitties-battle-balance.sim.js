// Battle balance simulation for Boxes & Kitties (spec 14.16.2). Plays seeded
// battles per tier and per frame with the stock party and a simple card policy,
// one worker thread per tier, and reports the numbers beside the marks. The
// marks are targets for tuning, so only the shape is asserted here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

import { BATTLE_OUTCOMES } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';

const PER_FRAME = Number(process.env.BK_BATTLE_BALANCE_COUNT ?? 10_000);
const BOSS_BATTLES = Math.max(1, Math.round(PER_FRAME / 5));
const ENCOUNTERS = Object.freeze({ fight: 'quay-wreckers', showdown: 'stair-faithful', chase: 'cave-pursuit' });
const WINS = new Set(['victory', 'yielded']);
const MARKS = Object.freeze({
    standard: { housecat: [85, 95], 'alley-cat': [75, 85], feral: [60, 75], ironcat: [45, 60] },
    boss: { housecat: [70, 85], 'alley-cat': [55, 70], feral: [40, 55], ironcat: [25, 40] },
});

function jobsFor(tierId) {
    return [
        ...Object.values(ENCOUNTERS).map(encounterId => ({ tierId, encounterId, count: PER_FRAME })),
        { tierId, encounterId: 'balance-boss', count: BOSS_BATTLES },
    ];
}

function runWorker(jobs) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./boxes-and-kitties-battle-balance-worker.js', import.meta.url), { workerData: { jobs } });
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', code => {
            if (code !== 0) reject(new Error(`battle balance worker exited with ${code}`));
        });
    });
}

function winRate(result) {
    const wins = Object.entries(result.results).reduce((sum, [key, n]) => sum + (WINS.has(key) ? n : 0), 0);
    return (100 * wins) / result.count;
}

function describe(result) {
    const share = key => ((100 * (result.results[key] ?? 0)) / result.count).toFixed(1);
    const mark = result.encounterId === 'balance-boss' ? MARKS.boss[result.tierId] : MARKS.standard[result.tierId];
    return [
        `${result.tierId} ${result.frame} ${result.encounterId} x${result.count}:`,
        `won ${winRate(result).toFixed(1)}% (mark ${mark[0]}-${mark[1]}),`,
        `rounds ${(result.rounds / result.count).toFixed(2)},`,
        `escaped ${share('escaped')}%, broken off ${share('broken-off')}%, defeat ${share('defeat')}%,`,
        `second winds ${(result.secondWinds / result.count).toFixed(3)},`,
        `member deaths ${(result.deaths / result.count).toFixed(3)} per battle`,
    ].join(' ');
}

const results = await Promise.all(TIER_ORDER.map(tierId => runWorker(jobsFor(tierId)))).then(lists => lists.flat());
const find = (tierId, encounterId) => results.find(item => item.tierId === tierId && item.encounterId === encounterId);

test('every simulated battle ends with a known result', t => {
    for (const result of results) {
        t.diagnostic(describe(result));
        assert.equal(result.unfinished, 0, `${result.tierId} ${result.encounterId}`);
        const total = Object.values(result.results).reduce((sum, n) => sum + n, 0);
        assert.equal(total, result.count);
        for (const key of Object.keys(result.results)) assert.ok(BATTLE_OUTCOMES.includes(key), key);
    }
});

test('Housecat wins each frame at least as often as Ironcat', () => {
    for (const encounterId of [...Object.values(ENCOUNTERS), 'balance-boss']) {
        assert.ok(winRate(find('housecat', encounterId)) >= winRate(find('ironcat', encounterId)), encounterId);
    }
});

test('no tier walls the boss off, and the hard tiers stay lethal', () => {
    const rates = TIER_ORDER.map(tierId => winRate(find(tierId, 'balance-boss')));
    for (const [index, tierId] of TIER_ORDER.entries()) {
        assert.ok(rates[index] >= 5, `${tierId} boss won ${rates[index].toFixed(1)}%`);
        if (index > 0) assert.ok(rates[index] < rates[index - 1], `${tierId} boss is harder than ${TIER_ORDER[index - 1]}`);
    }
    assert.ok(find('feral', 'balance-boss').deaths > 0);
    assert.ok(find('ironcat', 'balance-boss').deaths > 0);
});

test('Housecat never loses a party member, and chases and showdowns never kill', () => {
    for (const encounterId of [...Object.values(ENCOUNTERS), 'balance-boss']) {
        assert.equal(find('housecat', encounterId).deaths, 0, encounterId);
    }
    for (const tierId of TIER_ORDER) {
        assert.equal(find(tierId, ENCOUNTERS.showdown).deaths, 0, tierId);
        assert.equal(find(tierId, ENCOUNTERS.chase).deaths, 0, tierId);
    }
});
