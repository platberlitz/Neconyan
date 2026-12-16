import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    createCampaign,
    frozenHash,
    listLiveCampaignIds,
    loadCampaign,
    readCampaignMeta,
    writeCampaignMeta,
    commitEvents,
} from '../src/boxes-and-kitties/store/campaign-store.js';
import { armCrash, disarmCrashes, SimulatedCrash } from '../src/boxes-and-kitties/store/crash-points.js';
import { EVENT_SCHEMA, EVENT_TYPES } from '../src/boxes-and-kitties/store/event-types.js';
import { appendBatch, buildBatch, eventHash, genesisHash, readLog, truncateTorn, verifyChain } from '../src/boxes-and-kitties/store/events.js';
import { campaignDir, campaignsDir } from '../src/boxes-and-kitties/store/paths.js';
import { withLock } from '../src/boxes-and-kitties/store/lock.js';
import { readRegister } from '../src/boxes-and-kitties/store/register.js';
import { comparableState, eventsPath, statePath } from '../src/boxes-and-kitties/store/state.js';
import { readSecret, secretPath } from '../src/boxes-and-kitties/store/secret.js';
import { canonicalJson, sha256Hex } from '../src/boxes-and-kitties/rules/canonical.js';
import { AT, frozenTerms, makeAccount, newCampaign, playTurn, readLines } from './boxes-and-kitties-store-fixture.js';

test.afterEach(() => disarmCrashes());

test('a new campaign writes its files, a sealed seed commit and a register row', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, campaign, state } = newCampaign(root, { shadowDir });

    assert.match(id, /^[a-z2-7]{20}$/);
    assert.equal(dir, campaignDir(root, id));
    for (const name of ['campaign.json', 'world.json', 'persona.json', 'secret.json', 'events.jsonl', 'state.json']) {
        assert.ok(fs.existsSync(path.join(dir, name)), `${name} exists`);
    }
    const secret = readSecret(dir);
    assert.match(secret.seed, /^[0-9a-f]{64}$/);
    assert.equal(campaign.frozen.seedCommit, sha256Hex(Buffer.from(secret.seed, 'hex')));
    assert.ok(!JSON.stringify(campaign).includes(secret.seed), 'campaign.json never holds the seed');
    if (process.platform !== 'win32') {
        assert.equal(fs.statSync(secretPath(dir)).mode & 0o777, 0o600);
    }

    assert.equal(state.seq, 1);
    assert.equal(state.status, 'active');
    assert.equal(state.phase, 'awaiting-choice');
    const records = readLines(eventsPath(dir));
    assert.deepEqual(records.map(record => record.type), ['campaign.begun', 'batch.end']);
    assert.equal(records[0].prev, genesisHash(id));
    assert.equal(records[0].data.frozenHash, frozenHash(campaign.frozen));

    const register = readRegister(root);
    assert.equal(register.campaigns[id].status, 'active');
    assert.equal(register.campaigns[id].seq, 1);
    assert.equal(register.campaigns[id].headHash, state.headHash);
    assert.ok(fs.readdirSync(shadowDir, { recursive: true }).length > 0, 'register shadow copy written');
});

test('every record is hash-chained and every batch closes with batch.end', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    let next = state;
    for (let i = 0; i < 3; i++) {
        next = playTurn(root, id, next, { shadowDir });
    }
    const records = readLines(eventsPath(dir));
    let prev = genesisHash(id);
    let pending = [];
    for (const record of records) {
        assert.equal(record.schema, EVENT_SCHEMA);
        assert.ok(EVENT_TYPES.includes(record.type), record.type);
        assert.equal(record.prev, prev);
        assert.equal(record.hash, eventHash(prev, record));
        assert.equal(record.hash, sha256Hex(`${prev}\n${canonicalJson({ seq: record.seq, turn: record.turn, type: record.type, at: record.at, data: record.data })}`));
        prev = record.hash;
        if (record.type === 'batch.end') {
            assert.equal(record.data.count, pending.length);
            assert.ok(pending.every(item => item.seq === record.seq), 'a batch shares one seq');
            pending = [];
        } else {
            pending.push(record);
        }
    }
    assert.equal(pending.length, 0);
    assert.equal(next.headHash, prev);
    assert.equal(next.seq, records.at(-1).seq);
    assert.deepEqual(verifyChain(records, id), { ok: true, head: prev });

    const broken = structuredClone(records);
    broken[3].data = { ...broken[3].data, tampered: true };
    assert.equal(verifyChain(broken, id).ok, false);
    assert.equal(verifyChain(broken, id).at, 3);
});

test('a torn trailing batch is truncated on load and the state matches the last full batch', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    const live = playTurn(root, id, state, { shadowDir });
    const bytesBefore = fs.readFileSync(eventsPath(dir));

    armCrash('append:torn');
    assert.throws(
        () => commitEvents(root, id, live, [{ type: 'summary.updated', turn: live.turn, data: { text: 'So far', throughTurn: 1 } }], { at: AT, shadowDir }),
        error => error instanceof SimulatedCrash && error.point === 'append:torn',
    );
    assert.ok(fs.statSync(eventsPath(dir)).size > bytesBefore.length, 'half a batch reached the disk');

    const loaded = loadCampaign(root, id);
    assert.equal(loaded.truncated, true);
    assert.equal(loaded.rebuilt, false);
    assert.deepEqual(fs.readFileSync(eventsPath(dir)), bytesBefore);
    assert.deepEqual(comparableState(loaded.state), comparableState(live));

    // The campaign carries on from the repaired head.
    const after = commitEvents(root, id, loaded.state, [{ type: 'summary.updated', turn: live.turn, data: { text: 'So far', throughTurn: 1 } }], { at: AT, shadowDir });
    assert.equal(after.seq, live.seq + 1);
    assert.equal(after.summary.text, 'So far');
});

test('complete lines without a batch.end marker are a torn batch too', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    const live = playTurn(root, id, state, { shadowDir });
    const bytesBefore = fs.readFileSync(eventsPath(dir));
    const batch = buildBatch({
        head: { seq: live.seq, hash: live.headHash },
        events: [{ type: 'summary.updated', turn: live.turn, data: { text: 'x', throughTurn: 1 } }, { type: 'table.changed', turn: live.turn, data: { table: { voice: 'calm' } } }],
        at: AT,
    });
    const partial = batch.records.slice(0, 2).map(record => JSON.stringify(record)).join('\n') + '\n';
    fs.appendFileSync(eventsPath(dir), partial);

    const log = readLog(eventsPath(dir), id);
    assert.equal(log.tampered, null);
    assert.equal(log.tornBytes, Buffer.byteLength(partial));
    assert.equal(truncateTorn(eventsPath(dir), log), true);
    assert.deepEqual(fs.readFileSync(eventsPath(dir)), bytesBefore);
});

test('a missing or stale state.json is rebuilt from the log and equals the live state', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    let live = state;
    for (let i = 0; i < 4; i++) {
        live = playTurn(root, id, live, { shadowDir });
    }

    fs.rmSync(statePath(dir));
    const fromNothing = loadCampaign(root, id);
    assert.equal(fromNothing.rebuilt, true);
    assert.deepEqual(comparableState(fromNothing.state), comparableState(live));
    assert.ok(fs.existsSync(statePath(dir)), 'rebuilt state written back');

    const stale = JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
    stale.seq -= 1;
    stale.sheet.health.now = 1;
    fs.writeFileSync(statePath(dir), JSON.stringify(stale));
    const fromStale = loadCampaign(root, id);
    assert.equal(fromStale.rebuilt, true);
    assert.deepEqual(comparableState(fromStale.state), comparableState(live));

    const again = loadCampaign(root, id);
    assert.equal(again.rebuilt, false);
});

test('a crash between the append and the state write is repaired from the log', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    const live = playTurn(root, id, state, { shadowDir });
    const events = [{ type: 'summary.updated', turn: live.turn, data: { text: 'The lamp burns on', throughTurn: 1 } }];

    armCrash('state:before');
    assert.throws(() => commitEvents(root, id, live, events, { at: AT, shadowDir }), SimulatedCrash);
    const savedState = JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
    assert.equal(savedState.seq, live.seq, 'state.json still holds the old seq');

    const loaded = loadCampaign(root, id);
    assert.equal(loaded.rebuilt, true);
    assert.equal(loaded.state.seq, live.seq + 1);
    assert.equal(loaded.state.summary.text, 'The lamp burns on');
});

test('an invalid batch is refused before anything is written', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    const bytes = fs.readFileSync(eventsPath(dir));
    assert.throws(() => commitEvents(root, id, state, [], { at: AT, shadowDir }), { code: 'empty_batch' });
    assert.throws(() => commitEvents(root, id, state, [{ type: 'message.edited', turn: 1, data: {} }], { at: AT, shadowDir }), { code: 'unknown_event' });
    assert.throws(() => commitEvents(root, id, state, [{ type: 'effects.applied', turn: 1, data: { effects: [{ type: 'revive' }] } }], { at: AT, shadowDir }), { code: 'bad_effect' });
    assert.deepEqual(fs.readFileSync(eventsPath(dir)), bytes);
});

test('the frozen terms cannot change once the campaign has begun', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir } = newCampaign(root, { shadowDir });
    const campaign = readCampaignMeta(dir);

    writeCampaignMeta(dir, { ...campaign, voice: 'warm', art: 'ink' });
    assert.equal(readCampaignMeta(dir).voice, 'warm');

    assert.throws(
        () => writeCampaignMeta(dir, { ...campaign, frozen: { ...campaign.frozen, tier: 'housecat' } }),
        { status: 409, code: 'frozen_terms' },
    );
    assert.throws(
        () => writeCampaignMeta(dir, { ...campaign, frozen: { ...campaign.frozen, limits: { ...campaign.frozen.limits, rerollsPerTurn: 2 } } }),
        { status: 409, code: 'frozen_terms' },
    );
    assert.throws(() => writeCampaignMeta(dir, { ...campaign, id: 'bbbbbbbbbbbbbbbbbbbb' }), { code: 'frozen_terms' });
    assert.equal(readCampaignMeta(dir).frozen.tier, 'alley-cat');

    // A hand edit on disk is caught when the campaign loads.
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'campaign.json'), 'utf8'));
    raw.frozen.tier = 'housecat';
    fs.writeFileSync(path.join(dir, 'campaign.json'), JSON.stringify(raw));
    assert.throws(() => loadCampaign(root, id), { status: 500, code: 'frozen_altered' });
});

test('an edited event in the middle of the log is reported as a broken chain', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    let live = state;
    for (let i = 0; i < 2; i++) {
        live = playTurn(root, id, live, { shadowDir });
    }
    const lines = fs.readFileSync(eventsPath(dir), 'utf8').split('\n');
    const index = lines.findIndex(line => line.includes('"roll.resolved"'));
    const record = JSON.parse(lines[index]);
    record.data.roll = record.data.roll === 1 ? 2 : 1;
    lines[index] = JSON.stringify(record);
    fs.writeFileSync(eventsPath(dir), lines.join('\n'));

    assert.throws(() => loadCampaign(root, id), { status: 500, code: 'chain_broken' });
    const tolerated = readLog(eventsPath(dir), id, { tolerateTamper: true });
    assert.ok(tolerated.tampered);
    assert.equal(tolerated.tampered.problem, 'hash');
});

test('a crash before the staging folder is renamed leaves no live campaign', (t) => {
    const { root, shadowDir } = makeAccount(t);
    armCrash('create:before-rename');
    assert.throws(() => newCampaign(root, { shadowDir, id: 'abcdefghijklmnopqrst' }), SimulatedCrash);
    assert.deepEqual(listLiveCampaignIds(root), []);
    assert.ok(fs.existsSync(path.join(campaignsDir(root), '.creating-abcdefghijklmnopqrst')));
    assert.equal(readRegister(root), null);

    const created = newCampaign(root, { shadowDir, id: 'abcdefghijklmnopqrst' });
    assert.equal(created.state.seq, 1);
    assert.deepEqual(listLiveCampaignIds(root), ['abcdefghijklmnopqrst']);
    assert.ok(!fs.existsSync(path.join(campaignsDir(root), '.creating-abcdefghijklmnopqrst')));
    assert.throws(() => newCampaign(root, { shadowDir, id: 'abcdefghijklmnopqrst' }), { status: 409, code: 'campaign_exists' });
});

test('createCampaign refuses a missing initial state', (t) => {
    const { root, shadowDir } = makeAccount(t);
    assert.throws(() => createCampaign(root, { title: 'x', frozen: frozenTerms(), world: {}, at: AT, shadowDir }), { status: 400, code: 'bad_state' });
});

test('appendBatch writes the whole batch with one append', (t) => {
    const { base } = makeAccount(t);
    const file = path.join(base, 'events.jsonl');
    const id = 'abcdefghijklmnopqrst';
    const batch = buildBatch({ head: { seq: 0, hash: genesisHash(id) }, events: [{ type: 'campaign.begun', turn: 0, data: { state: {} } }], at: AT });
    appendBatch(file, batch);
    const log = readLog(file, id);
    assert.equal(log.eventCount, 2);
    assert.deepEqual(log.head, { seq: 1, hash: batch.hash });
    assert.equal(log.tornBytes, 0);
});

test('the register row follows every committed batch', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, state } = newCampaign(root, { shadowDir });
    const live = playTurn(root, id, playTurn(root, id, state, { shadowDir }), { shadowDir });
    const row = readRegister(root).campaigns[id];
    assert.equal(row.seq, live.seq);
    assert.equal(row.turn, live.turn);
    assert.equal(row.headHash, live.headHash);
    assert.equal(row.title, 'The Test Campaign');
    assert.equal(row.tier, 'alley-cat');
});

test('the keyed lock runs work for one key in order and other keys freely', async () => {
    const order = [];
    let release;
    const gate = new Promise(resolve => {
        release = resolve;
    });
    const first = withLock('bk:a:one', async () => {
        order.push('first:start');
        await gate;
        order.push('first:end');
    });
    const second = withLock('bk:a:one', async () => {
        order.push('second');
    });
    const other = withLock('bk:a:two', async () => {
        order.push('other');
    });
    await other;
    assert.deepEqual(order, ['first:start', 'other']);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(order, ['first:start', 'other', 'first:end', 'second']);

    await assert.rejects(withLock('bk:a:one', async () => {
        throw new Error('boom');
    }), /boom/);
    assert.equal(await withLock('bk:a:one', async () => 'still works'), 'still works');
});

test('appendBatch keeps writing after a short write, including in the middle of a multibyte character', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    const live = playTurn(root, id, state, { shadowDir });
    const original = fs.writeSync;
    const calls = [];
    // Each call accepts at most 7 bytes, so the batch lands in many short writes
    // and some of them end inside the UTF-8 bytes of 'é' and the cat emoji.
    fs.writeSync = (fd, buffer, offset = 0, length = buffer.length - offset, ...rest) => {
        const take = Math.min(7, length);
        calls.push(take);
        return original(fd, buffer, offset, take, ...rest);
    };
    let after;
    try {
        after = commitEvents(root, id, live, [{ type: 'summary.updated', turn: live.turn, data: { text: 'Café 🐈 so far', throughTurn: 1 } }], { at: AT, shadowDir });
    } finally {
        fs.writeSync = original;
    }
    assert.ok(calls.length > 10, 'the batch needed many short writes');
    const log = readLog(eventsPath(dir), id);
    assert.equal(log.tornBytes, 0);
    assert.equal(log.head.seq, after.seq);
    const reopened = loadCampaign(root, id);
    assert.equal(reopened.rebuilt, false);
    assert.equal(reopened.state.summary.text, 'Café 🐈 so far');
});

test('a short write followed by a failure publishes nothing and leaves the log as it was', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    const live = playTurn(root, id, state, { shadowDir });
    const bytesBefore = fs.readFileSync(eventsPath(dir));
    const stateBefore = fs.readFileSync(statePath(dir));
    const rowBefore = readRegister(root).campaigns[id];
    const original = fs.writeSync;
    let call = 0;
    fs.writeSync = (fd, buffer, offset = 0, length = buffer.length - offset, ...rest) => {
        call += 1;
        if (call === 1) return original(fd, buffer, offset, Math.min(5, length), ...rest);
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    };
    try {
        assert.throws(
            () => commitEvents(root, id, live, [{ type: 'summary.updated', turn: live.turn, data: { text: 'Lost', throughTurn: 1 } }], { at: AT, shadowDir }),
            { code: 'ENOSPC' },
        );
    } finally {
        fs.writeSync = original;
    }
    assert.deepEqual(fs.readFileSync(eventsPath(dir)), bytesBefore, 'the partial bytes were cut off again');
    assert.deepEqual(fs.readFileSync(statePath(dir)), stateBefore, 'no state was published');
    assert.deepEqual(readRegister(root).campaigns[id], rowBefore, 'no register row was published');
    const zero = fs.writeSync;
    fs.writeSync = () => 0;
    try {
        assert.throws(
            () => commitEvents(root, id, live, [{ type: 'summary.updated', turn: live.turn, data: { text: 'Stuck', throughTurn: 1 } }], { at: AT, shadowDir }),
            { code: 'short_write' },
        );
    } finally {
        fs.writeSync = zero;
    }
    assert.deepEqual(fs.readFileSync(eventsPath(dir)), bytesBefore);
    assert.equal(loadCampaign(root, id).state.seq, live.seq);
});

test('a damaged state.json is rebuilt from an intact log, but an unsupported one is still refused', (t) => {
    const { root, shadowDir } = makeAccount(t);
    const { id, dir, state } = newCampaign(root, { shadowDir });
    const live = playTurn(root, id, playTurn(root, id, state, { shadowDir }), { shadowDir });
    const text = fs.readFileSync(statePath(dir), 'utf8');
    fs.writeFileSync(statePath(dir), text.slice(0, Math.floor(text.length / 2)));

    const repaired = loadCampaign(root, id);
    assert.equal(repaired.rebuilt, true);
    assert.deepEqual(comparableState(repaired.state), comparableState(live));
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(statePath(dir), 'utf8')), 'the cache was replaced');
    assert.equal(loadCampaign(root, id).rebuilt, false);

    const newer = JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
    newer.schema = newer.schema.replace(/\/\d+$/, '/99');
    fs.writeFileSync(statePath(dir), JSON.stringify(newer));
    assert.throws(() => loadCampaign(root, id), { code: 'unsupported_schema' });
});
