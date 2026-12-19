import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { rollFor, seedCommitFor } from '../src/boxes-and-kitties/rules/dice.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { armCrash, disarmCrashes, SimulatedCrash } from '../src/boxes-and-kitties/store/crash-points.js';
import { eventHash } from '../src/boxes-and-kitties/store/events.js';
import { archiveDir, campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { readRegister, reconcileRegister } from '../src/boxes-and-kitties/store/register.js';
import { buildChronicle, readArchive, sealCampaign, verifyArchive } from '../src/boxes-and-kitties/store/seal.js';
import { AT, makeAccount, newCampaign, playTurn, readLines } from './boxes-and-kitties-store-fixture.js';

test.afterEach(() => disarmCrashes());

function endingEvent(state) {
    return {
        type: 'ending.triggered',
        turn: state.turn,
        data: { class: 'forfeit', id: 'forfeit', title: 'Walked away', cause: `Forfeited on turn ${state.turn}`, turn: state.turn, at: AT },
    };
}

function endedCampaign(t, turns = 3, { check = false, edges = [] } = {}) {
    const account = makeAccount(t, 'neconyan-bk-seal-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    let state = created.state;
    for (let turn = 0; turn < turns; turn++) {
        state = playTurn(account.root, created.id, state, { shadowDir: account.shadowDir, check, edge: edges[turn] ?? null });
    }
    state = commitEvents(account.root, created.id, state, [endingEvent(state)], { at: AT, shadowDir: account.shadowDir });
    return { ...account, id: created.id, campaign: created.campaign, state };
}

function sealedCampaign(t, turns = 3) {
    const ended = endedCampaign(t, turns);
    const sealed = sealCampaign(ended.root, ended.id, { at: AT, shadowDir: ended.shadowDir });
    return { ...ended, sealed };
}

function eventTypes(dir) {
    return readLines(path.join(dir, 'events.jsonl')).map(record => record.type);
}

test('sealing moves the campaign into the archive with a verified chronicle', (t) => {
    const { root, id, sealed, shadowDir } = sealedCampaign(t);
    const archived = archiveDir(root, id);

    assert.equal(fs.existsSync(campaignDir(root, id)), false);
    for (const name of ['chronicle.json', 'seal.json', 'events.jsonl', 'campaign.json', 'world.json', 'secret.json', 'state.json']) {
        assert.ok(fs.existsSync(path.join(archived, name)), `${name} moved to the archive`);
    }
    assert.equal(sealed.dir, archived);
    assert.equal(sealed.state.status, 'archived');
    assert.equal(sealed.state.phase, 'sealed');

    const { chronicle, seal } = readArchive(root, id);
    assert.equal(chronicle.schema, 'bk.chronicle/1');
    assert.equal(chronicle.campaignId, id);
    assert.equal(chronicle.turns.length, 3);
    assert.deepEqual(chronicle.turns.map(turn => turn.n), [1, 2, 3]);
    assert.equal(chronicle.ending.class, 'forfeit');
    assert.equal(chronicle.epilogue.source, 'template');
    assert.equal(chronicle.summary.turns, 3);
    assert.equal(chronicle.seal.headHash, seal.headHash);
    assert.equal(seal.schema, 'bk.seal/1');
    assert.equal(seal.campaignId, id);
    assert.equal(seal.sealedAt, AT);
    assert.deepEqual(Object.keys(seal.files).sort(), ['campaign.json', 'chronicle.json', 'events.jsonl', 'world.json']);

    const types = eventTypes(archived);
    assert.equal(types.filter(type => type === 'epilogue.narrated').length, 1);
    assert.equal(types.filter(type => type === 'campaign.sealed').length, 1);
    assert.equal(types.at(-2), 'campaign.sealed');
    assert.equal(types.at(-1), 'batch.end');

    assert.deepEqual(verifyArchive(root, id), { verified: true, status: 'verified', problems: [] });

    const row = readRegister(root).campaigns[id];
    assert.equal(row.status, 'archived');
    assert.equal(row.headHash, seal.headHash);
    assert.equal(row.endedAt, AT);
    assert.deepEqual(row.ending, { class: 'forfeit', id: 'forfeit' });
    assert.equal(reconcileRegister(root, { shadowDir }).actions.length, 0);
});

test('the turn total counts every Chronicle entry, rolled or not, with an inherited prefix once', (t) => {
    const { root, id, sealed } = sealedCampaign(t, 4);
    const archived = archiveDir(root, id);
    const records = readLines(path.join(archived, 'events.jsonl'));
    const campaign = JSON.parse(fs.readFileSync(path.join(archived, 'campaign.json'), 'utf8'));
    const world = JSON.parse(fs.readFileSync(path.join(archived, 'world.json'), 'utf8'));
    const build = list => buildChronicle({ campaign, world, records: list, seedReveal: 'reveal' });
    const { chronicle } = readArchive(root, id);
    assert.equal(sealed.state.status, 'archived');
    assert.equal(chronicle.summary.turns, 4);

    const unrolled = build(records.filter(record => record.type !== 'roll.resolved'));
    assert.equal(unrolled.turns.length, 4);
    assert.equal(unrolled.summary.turns, 4);

    const continued = structuredClone(records);
    const begun = continued.find(record => record.type === 'campaign.begun');
    begun.data.prefixTurns = structuredClone(chronicle.turns.slice(0, 2));
    begun.data.prefixResolvedTurns = 7;
    const next = build(continued);
    assert.equal(next.turns.length, 6);
    assert.equal(next.summary.turns, 6);
});

test('the revealed seed reproduces every roll and matches the commitment made at the start', (t) => {
    const { root, id, campaign } = sealedCampaign(t, 4);
    const { chronicle, seal } = readArchive(root, id);

    assert.match(seal.seedReveal, /^[0-9a-f]{64}$/);
    assert.equal(seedCommitFor(seal.seedReveal), campaign.frozen.seedCommit);
    assert.equal(seal.seedCommit, campaign.frozen.seedCommit);
    assert.equal(chronicle.seal.seedReveal, seal.seedReveal);

    const rolls = readLines(path.join(archiveDir(root, id), 'events.jsonl')).filter(record => record.type === 'roll.resolved');
    assert.equal(rolls.length, 4);
    for (const record of rolls) {
        assert.equal(rollFor(seal.seedReveal, id, record.data.turn, record.data.slot), record.data.roll);
    }
    assert.deepEqual(chronicle.turns.map(turn => turn.roll), rolls.map(record => record.data.roll));
});

test('changing any byte of a sealed file marks the archive Altered', (t) => {
    const { root, id } = sealedCampaign(t, 2);
    const archived = archiveDir(root, id);
    let checked = 0;

    for (const name of ['events.jsonl', 'campaign.json', 'world.json', 'chronicle.json', 'seal.json']) {
        const file = path.join(archived, name);
        const original = fs.readFileSync(file);
        const step = Math.max(1, Math.floor(original.length / 25));
        for (let at = 0; at < original.length; at += step) {
            const changed = Buffer.from(original);
            changed[at] = changed[at] === 0x61 ? 0x62 : 0x61;
            fs.writeFileSync(file, changed);
            const result = verifyArchive(root, id);
            assert.equal(result.status, 'altered', `${name} byte ${at} changed`);
            assert.equal(result.verified, false);
            assert.ok(result.problems.length > 0);
            checked += 1;
        }
        fs.writeFileSync(file, original);
        assert.equal(verifyArchive(root, id).status, 'verified', `${name} restored`);
    }
    assert.ok(checked >= 100);
});

test('a different signing key, an extra seal field or a missing seal is caught', (t) => {
    const { root, id } = sealedCampaign(t, 1);
    const archived = archiveDir(root, id);

    const secretFile = path.join(archived, 'secret.json');
    const secretText = fs.readFileSync(secretFile, 'utf8');
    const secret = JSON.parse(secretText);
    fs.writeFileSync(secretFile, `${JSON.stringify({ ...secret, signKey: 'f'.repeat(64) }, null, 2)}\n`);
    assert.ok(verifyArchive(root, id).problems.includes('signature'));
    fs.writeFileSync(secretFile, secretText);

    const sealFile = path.join(archived, 'seal.json');
    const sealText = fs.readFileSync(sealFile, 'utf8');
    fs.writeFileSync(sealFile, `${JSON.stringify({ ...JSON.parse(sealText), note: 'hello' }, null, 2)}\n`);
    assert.ok(verifyArchive(root, id).problems.includes('seal_fields'));

    fs.rmSync(sealFile);
    assert.deepEqual(verifyArchive(root, id), { verified: false, status: 'altered', problems: ['seal_missing'] });
    fs.writeFileSync(sealFile, sealText);
    assert.equal(verifyArchive(root, id).status, 'verified');
});

test('a rewritten roll is caught even when the hash chain is rebuilt around it', (t) => {
    const { root, id } = sealedCampaign(t, 2);
    const file = path.join(archiveDir(root, id), 'events.jsonl');
    const records = readLines(file);
    const target = records.findIndex(record => record.type === 'roll.resolved');
    records[target].data.roll = records[target].data.roll === 1 ? 2 : 1;

    let prev = records[0].prev;
    for (const record of records) {
        record.prev = prev;
        record.hash = eventHash(prev, { seq: record.seq, turn: record.turn, type: record.type, at: record.at, data: record.data });
        prev = record.hash;
    }
    fs.writeFileSync(file, `${records.map(record => JSON.stringify(record)).join('\n')}\n`);

    const result = verifyArchive(root, id);
    assert.equal(result.status, 'altered');
    assert.ok(result.problems.includes('roll_mismatch'));
    assert.ok(result.problems.includes('head_mismatch'));
    assert.ok(!result.problems.includes('chain_broken'));
});

test('sealing refuses live play, a second seal and two copies of one campaign', (t) => {
    const account = makeAccount(t, 'neconyan-bk-seal-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    assert.throws(() => sealCampaign(account.root, created.id, { at: AT, shadowDir: account.shadowDir }), { status: 409, code: 'not_ending' });

    const { root, id, shadowDir } = sealedCampaign(t, 1);
    assert.throws(() => sealCampaign(root, id, { at: AT, shadowDir }), { status: 409, code: 'campaign_sealed' });

    fs.cpSync(archiveDir(root, id), campaignDir(root, id), { recursive: true });
    assert.throws(() => sealCampaign(root, id, { at: AT, shadowDir }), { status: 409, code: 'archive_exists' });

    assert.throws(() => verifyArchive(root, 'aaaaaaaaaaaaaaaaaaaa'), { status: 404, code: 'not_found' });
    assert.throws(() => verifyArchive(root, '../escape'), { status: 400, code: 'bad_id' });
});

for (const point of ['seal:after-epilogue', 'seal:after-event', 'seal:after-chronicle', 'seal:before-rename']) {
    test(`a crash at ${point} finishes cleanly on the next seal`, (t) => {
        const { root, id, shadowDir } = endedCampaign(t, 2);
        armCrash(point);
        assert.throws(() => sealCampaign(root, id, { at: AT, shadowDir }), SimulatedCrash);
        assert.ok(fs.existsSync(campaignDir(root, id)), 'still live after the crash');
        assert.equal(fs.existsSync(archiveDir(root, id)), false);

        const later = '2026-12-10T08:00:00.000Z';
        const sealed = sealCampaign(root, id, { at: later, shadowDir });
        assert.equal(sealed.state.status, 'archived');
        assert.deepEqual(verifyArchive(root, id), { verified: true, status: 'verified', problems: [] });

        const types = eventTypes(archiveDir(root, id));
        assert.equal(types.filter(type => type === 'epilogue.narrated').length, 1);
        assert.equal(types.filter(type => type === 'campaign.sealed').length, 1);
        const expectedSealedAt = point === 'seal:after-epilogue' ? later : AT;
        assert.equal(sealed.seal.sealedAt, expectedSealedAt);
        assert.equal(readRegister(root).campaigns[id].status, 'archived');
    });
}

test('a crash after the rename leaves a verified archive and reconciliation fixes the register', (t) => {
    const { root, id, shadowDir } = endedCampaign(t, 2);
    armCrash('seal:after-rename');
    assert.throws(() => sealCampaign(root, id, { at: AT, shadowDir }), SimulatedCrash);

    assert.equal(fs.existsSync(campaignDir(root, id)), false);
    assert.equal(verifyArchive(root, id).status, 'verified');
    assert.equal(readRegister(root).campaigns[id].status, 'ending');
    assert.throws(() => sealCampaign(root, id, { at: AT, shadowDir }), { status: 409, code: 'campaign_sealed' });

    const { register, actions } = reconcileRegister(root, { shadowDir });
    assert.equal(register.campaigns[id].status, 'archived');
    assert.ok(actions.some(action => action.id === id && action.action === 'corrected-from-log'));
    assert.equal(readRegister(root).campaigns[id].status, 'archived');
});

test('the same sealed campaign rebuilds the same chronicle and seal bytes', (t) => {
    const { root, id, shadowDir } = endedCampaign(t, 2);
    armCrash('seal:before-rename');
    assert.throws(() => sealCampaign(root, id, { at: AT, shadowDir }), SimulatedCrash);
    const live = campaignDir(root, id);
    const first = {
        chronicle: fs.readFileSync(path.join(live, 'chronicle.json'), 'utf8'),
        seal: fs.readFileSync(path.join(live, 'seal.json'), 'utf8'),
    };

    const loaded = loadCampaign(root, id);
    assert.equal(loaded.state.status, 'archived');
    sealCampaign(root, id, { at: '2026-12-11T00:00:00.000Z', shadowDir });
    const archived = archiveDir(root, id);
    assert.equal(fs.readFileSync(path.join(archived, 'chronicle.json'), 'utf8'), first.chronicle);
    assert.equal(fs.readFileSync(path.join(archived, 'seal.json'), 'utf8'), first.seal);
});

test('rolls with a check record seal and verify, and older archives rebuild without one', (t) => {
    const fresh = endedCampaign(t, 2, { check: true });
    sealCampaign(fresh.root, fresh.id, { at: AT, shadowDir: fresh.shadowDir });
    assert.deepEqual(verifyArchive(fresh.root, fresh.id), { verified: true, status: 'verified', problems: [] });
    const freshArchive = readArchive(fresh.root, fresh.id);
    assert.equal(freshArchive.chronicle.turns.length, 2);
    for (const turn of freshArchive.chronicle.turns) {
        assert.equal(turn.check.die, 'd100');
        assert.equal(turn.check.dice[0], turn.roll);
        assert.equal(turn.check.margin, turn.target - turn.roll);
    }
    assert.ok(!fs.readFileSync(path.join(archiveDir(fresh.root, fresh.id), 'chronicle.json'), 'utf8').includes('"sealed"'));

    const older = endedCampaign(t, 2);
    sealCampaign(older.root, older.id, { at: AT, shadowDir: older.shadowDir });
    assert.deepEqual(verifyArchive(older.root, older.id), { verified: true, status: 'verified', problems: [] });
    const archived = archiveDir(older.root, older.id);
    const text = fs.readFileSync(path.join(archived, 'chronicle.json'), 'utf8');
    assert.ok(!text.includes('"check"'));
    const { chronicle, seal } = readArchive(older.root, older.id);
    const campaign = JSON.parse(fs.readFileSync(path.join(archived, 'campaign.json'), 'utf8'));
    const world = JSON.parse(fs.readFileSync(path.join(archived, 'world.json'), 'utf8'));
    const rebuilt = buildChronicle({ campaign, world, records: readLines(path.join(archived, 'events.jsonl')), seedReveal: seal.seedReveal });
    assert.equal(JSON.stringify(rebuilt), JSON.stringify(chronicle));
});

test('an Edge or Setback roll keeps both dice, verifies from the revealed seed and catches either die rewritten', (t) => {
    const ended = endedCampaign(t, 2, { edges: ['edge', 'setback'] });
    sealCampaign(ended.root, ended.id, { at: AT, shadowDir: ended.shadowDir });
    const verified = verifyArchive(ended.root, ended.id);
    assert.equal(verified.status, 'verified', JSON.stringify(verified.problems));

    const file = path.join(archiveDir(ended.root, ended.id), 'events.jsonl');
    const pristine = readLines(file);
    const rolled = pristine.filter(record => record.type === 'roll.resolved');
    assert.deepEqual(rolled.map(record => record.data.pair.keep), ['lower', 'higher']);
    for (const record of rolled) {
        const { rolls, keep } = record.data.pair;
        assert.equal(record.data.roll, keep === 'lower' ? Math.min(...rolls) : Math.max(...rolls));
        assert.deepEqual(record.data.check.dice, rolls);
        assert.equal(record.data.check.dice[record.data.check.kept], record.data.roll);
    }

    const tamper = change => {
        const records = structuredClone(pristine);
        change(records.find(record => record.type === 'roll.resolved').data);
        let prev = records[0].prev;
        for (const record of records) {
            record.prev = prev;
            record.hash = eventHash(prev, { seq: record.seq, turn: record.turn, type: record.type, at: record.at, data: record.data });
            prev = record.hash;
        }
        fs.writeFileSync(file, `${records.map(record => JSON.stringify(record)).join('\n')}\n`);
        return verifyArchive(ended.root, ended.id);
    };
    const other = value => (value === 1 ? 2 : 1);
    for (const change of [
        data => { data.pair.rolls[1] = other(data.pair.rolls[1]); },
        data => { data.pair.rolls[0] = other(data.pair.rolls[0]); },
        data => { data.pair.keep = 'middle'; },
        data => { data.pair.slots = ['check', 'check:c']; },
    ]) {
        const result = tamper(change);
        assert.equal(result.status, 'altered');
        assert.ok(result.problems.includes('roll_mismatch'), `${change} ${JSON.stringify(result.problems)}`);
    }
    // Swapping Edge for Setback with its kept die is a fair pair of dice, so the sealed log head catches it instead.
    const flipped = tamper(data => { data.pair.keep = 'higher'; data.roll = Math.max(...data.pair.rolls); });
    assert.equal(flipped.status, 'altered');
    assert.ok(flipped.problems.includes('head_mismatch'), JSON.stringify(flipped.problems));
});
