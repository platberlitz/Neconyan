// Campaigns begun before persona sheets replay to exactly the state they had
// (plan 8.9 and P1). The golden file was recorded at HEAD a2c0b6b74, before the
// sheet rules existed: a campaign played for eight turns with the store
// fixture's turn loop, its whole event log and the state the reducer built.
// Today's code must write the same log byte for byte from the same seed (so
// every target, roll and effect is unchanged for a campaign without
// sheet.enabled) and replay the recorded log to the recorded state. The two
// openings recorded for the opening golden test (also from before sheets)
// replay to their recorded states too.
//
// To record again (only when the old rules are meant to change, which they never are):
// BK_SHEET_REPLAY_WRITE=1 node --test tests/boxes-and-kitties-sheet-replay.node.js

import crypto from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let counter = 0;
const realRandomBytes = crypto.randomBytes;
crypto.randomBytes = (size, callback) => {
    const out = Buffer.alloc(size);
    for (let offset = 0; offset < size; offset += 32) {
        crypto.createHash('sha256').update(`sheet-replay:${counter++}`).digest().copy(out, offset);
    }
    if (typeof callback === 'function') {
        queueMicrotask(() => callback(null, out));
        return undefined;
    }
    return out;
};
process.on('exit', () => {
    crypto.randomBytes = realRandomBytes;
});

const { featureRoot } = await import('../src/boxes-and-kitties/store/paths.js');
const { loadCampaign } = await import('../src/boxes-and-kitties/store/campaign-store.js');
const { reduceAll } = await import('../src/boxes-and-kitties/store/reducer.js');
const { newCampaign, playTurn } = await import('./boxes-and-kitties-store-fixture.js');

const GOLDEN = fileURLToPath(new URL('./fixtures/boxes-and-kitties/pre-sheet-campaign.json', import.meta.url));
const OPENINGS = fileURLToPath(new URL('./fixtures/boxes-and-kitties/opening-golden.json', import.meta.url));
const WRITE = process.env.BK_SHEET_REPLAY_WRITE === '1';
const PICKS = [1, 0, 2, 1, 1, 0, 2, 1];
const CAMPAIGN = 'sheetreplayfixtureab';

function play() {
    counter = 0;
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-sheet-replay-'));
    try {
        const accountRoot = path.join(base, 'default-user');
        fs.mkdirSync(accountRoot, { recursive: true });
        const root = featureRoot(accountRoot);
        const shadowDir = path.join(base, '_cache', 'boxes-and-kitties');
        const created = newCampaign(root, { id: CAMPAIGN, shadowDir, tierId: 'feral' });
        let state = created.state;
        for (const pick of PICKS) {
            if (state.status !== 'active') break;
            state = playTurn(root, CAMPAIGN, state, { shadowDir, pick, check: true });
        }
        const loaded = loadCampaign(root, CAMPAIGN);
        return { events: loaded.log.events, state: loaded.state };
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
}

if (WRITE) {
    fs.writeFileSync(GOLDEN, `${JSON.stringify(play(), null, 2)}\n`);
}

const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));

test('a campaign played today writes the same log, rolls and targets as before persona sheets', () => {
    const now = play();
    assert.ok(golden.events.length > 20, 'the fixture holds a played campaign');
    assert.ok(golden.events.some(record => record.type === 'roll.resolved'), 'the fixture holds rolls');
    assert.equal(golden.events.some(record => record.type === 'sheet.enabled'), false);
    assert.deepEqual(now.events, golden.events);
    assert.deepEqual(now.state, golden.state);
    const targets = record => record.data.choices.map(choice => [choice.skill, choice.target, choice.modifiers]);
    assert.deepEqual(
        now.events.filter(record => record.type === 'choices.offered').map(targets),
        golden.events.filter(record => record.type === 'choices.offered').map(targets),
    );
});

test('the recorded pre-sheet log replays to the recorded state', () => {
    assert.deepEqual(reduceAll(golden.events), golden.state);
    assert.equal(Object.hasOwn(reduceAll(golden.events), 'sheetPack'), false);
});

test('the recorded openings of a bundled scenario and a campaign build replay unchanged', () => {
    const openings = JSON.parse(fs.readFileSync(OPENINGS, 'utf8'));
    for (const key of ['bundled', 'build']) {
        const { events, state } = openings[key];
        if (!Array.isArray(events) || !state || !Number.isInteger(events[0]?.seq)) continue;
        assert.deepEqual(reduceAll(events), state, key);
    }
});
