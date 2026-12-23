import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DAY, HOUR, litterbox, litterboxAccount, START, sweepLitterbox } from './litterbox-timer-helpers.js';

const { acquireChatFileLock } = await import('../src/chat-file-lock.js');
const { acceptJob, setJobState } = await import('../src/jobs/store.js');
const { roleplayStoreDirectory } = await import('../src/roleplay-store.js');
const { startLitterboxSweeper } = await import('../src/litterbox/sweeper.js');
const { itemTiming, markLitterboxLocked, purgeDueItemLocked } = await import('../src/litterbox/timer.js');

test('an item leaves a day after its time is up, and not before', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START);
    assert.deepEqual(await f.sweep(START), { purged: 0, failed: 0, left: 0 });
    await f.sweep(START + 30 * DAY - 1);
    assert.equal(f.state().items[id].dueSince, undefined);
    const due = START + 30 * DAY;
    await f.sweep(due);
    assert.equal(f.state().items[id].dueSince, due, 'the 24 hours start when it is first found due');
    await f.sweep(due + DAY - 1);
    assert.deepEqual(f.ids(), [id]);
    assert.equal((await f.sweep(due + DAY)).purged, 1);
    assert.deepEqual(f.ids(), []);
    await f.sweep(due + DAY + HOUR);
    assert.deepEqual(f.state().items, {}, 'nothing is remembered about an item that left');
});

test('the time an item leaves is never shown earlier than it can happen', () => {
    const manifest = { deletedAt: START };
    const seen = { firstSeenAt: START };
    assert.equal(itemTiming(manifest, seen, 7, START).leavesAt, START + 8 * DAY);
    assert.equal(itemTiming(manifest, seen, 7, START + 20 * DAY).leavesAt, START + 21 * DAY);
    assert.equal(itemTiming(manifest, { ...seen, dueSince: START + 7 * DAY }, 7, START + 7 * DAY + HOUR).leavesAt, START + 8 * DAY);
    assert.equal(itemTiming(manifest, seen, null, START + 900 * DAY).leavesAt, null);
});

test('after a year with the server off, an item still gets its notice', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START);
    await f.sweep(START);
    const back = START + 365 * DAY;
    assert.equal((await f.sweep(back)).purged, 0);
    assert.equal(f.state().items[id].dueSince, back);
    assert.equal((await f.sweep(back + DAY)).purged, 1);
});

test('a clock that went back clears every mark and deletes nothing in that round', async t => {
    const f = await litterboxAccount(t);
    f.add('Atlas', START);
    await f.sweep(START);
    await f.sweep(START + 31 * DAY);
    const back = START + 31 * DAY - HOUR;
    assert.equal((await f.sweep(back)).purged, 0);
    assert.equal(Object.values(f.state().items)[0].dueSince, undefined);
    assert.equal(f.state().lastPassAt, back);
    await f.sweep(back + HOUR);
    assert.equal((await f.sweep(back + DAY)).purged, 0, 'the notice starts again');
    assert.equal((await f.sweep(back + HOUR + DAY)).purged, 1);
});

test('a clock that is years ahead for an hour deletes nothing, and the item keeps its full time', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START);
    await f.sweep(START);
    await f.sweep(START + 2000 * DAY);
    await f.sweep(START + HOUR);
    assert.deepEqual(f.state().items[id], { firstSeenAt: START });
    await f.sweep(START + 29 * DAY);
    await f.sweep(START + 30 * DAY - 1);
    assert.deepEqual(f.ids(), [id]);
});

test('a small correction of the clock keeps the notice running', async t => {
    const f = await litterboxAccount(t);
    f.add('Atlas', START);
    await f.sweep(START);
    const found = START + 30 * DAY + HOUR;
    await f.sweep(found);
    await f.sweep(found - 60_000);
    assert.equal(Object.values(f.state().items)[0].dueSince, found - 60_000);
    assert.equal((await f.sweep(found + DAY - HOUR)).purged, 0);
    assert.equal((await f.sweep(found + DAY)).purged, 1);
});

test('an item dated in the future counts from when it was first seen', async t => {
    const f = await litterboxAccount(t);
    f.add('Atlas', START + 4000 * DAY);
    await f.sweep(START);
    await f.sweep(START + 30 * DAY);
    assert.equal((await f.sweep(START + 31 * DAY)).purged, 1);
});

test('an old item that arrives with an imported account gets its full time here', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START - 400 * DAY);
    await f.sweep(START);
    assert.deepEqual(f.state().items[id], { firstSeenAt: START });
    await f.sweep(START + 29 * DAY);
    assert.deepEqual(f.ids(), [id]);
});

test('Never keeps everything and drops the marks', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START);
    await f.sweep(START);
    await f.sweep(START + 30 * DAY);
    f.setTimer(null);
    assert.equal((await f.sweep(START + 40 * DAY)).purged, 0);
    assert.deepEqual(f.state().items[id], { firstSeenAt: START });
    await f.sweep(START + 5000 * DAY);
    assert.deepEqual(f.ids(), [id]);
});

test('settings that cannot be read count as Never', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START);
    await f.sweep(START);
    fs.writeFileSync(path.join(litterbox.litterboxRoot(f.directories), 'settings.json'), '{ not json');
    await f.sweep(START + 90 * DAY);
    await f.sweep(START + 92 * DAY);
    assert.deepEqual(f.ids(), [id]);
});

test('a timer made longer after the notice saves the item, also in the moment of deleting', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START);
    await f.sweep(START);
    const due = START + 30 * DAY;
    await f.sweep(due);
    const { due: ready } = f.run(lease => markLitterboxLocked(lease, { now: due + DAY }));
    assert.deepEqual(ready, [id]);
    f.setTimer(90);
    assert.equal(f.run(lease => purgeDueItemLocked(lease, id, { now: due + DAY, kinds: {}, context: {} })), false);
    await f.sweep(due + DAY);
    assert.deepEqual(f.state().items[id], { firstSeenAt: START });
});

test('an item being restored is never deleted by the timer', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START);
    await f.sweep(START);
    const due = START + 30 * DAY;
    await f.sweep(due);
    f.run(lease => litterbox.beginRestoreLocked(lease, id, [{ role: 'record' }]));
    assert.equal(f.run(lease => purgeDueItemLocked(lease, id, { now: due + DAY, kinds: {}, context: {} })), false);
    assert.deepEqual(f.ids(), [id]);
});

test('the loser of a restore against the timer hears that the item is gone', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const id = f.add('Atlas', START);
    await f.sweep(START);
    await f.sweep(START + 30 * DAY);
    await f.sweep(START + 31 * DAY);
    const answer = await post('/restore', { id });
    assert.equal(answer.status, 404);
    assert.equal(answer.json.code, 'LITTERBOX_ITEM_GONE');
});

test('a damaged item is never deleted by the timer', async t => {
    const f = await litterboxAccount(t);
    const id = f.add('Atlas', START);
    await f.sweep(START);
    const folder = path.join(litterbox.litterboxRoot(f.directories), 'items', id);
    fs.writeFileSync(path.join(folder, 'manifest.json'), '{ not json');
    for (const days of [30, 31, 32, 400]) await f.sweep(START + days * DAY);
    assert.equal(fs.existsSync(path.join(folder, 'payload', 'worlds', 'Atlas.json')), true);
});

test('a round is limited in number and in time, and the rest waits for the next one', async t => {
    const f = await litterboxAccount(t);
    for (let i = 0; i < 5; i++) f.add(`Book ${i}`, START);
    await f.sweep(START);
    await f.sweep(START + 30 * DAY);
    const ready = START + 31 * DAY;
    assert.deepEqual(await f.sweep(ready, { limit: 2 }), { purged: 2, failed: 0, left: 3 });
    assert.equal((await f.sweep(ready + HOUR, { budgetMs: -1 })).purged, 0);
    assert.equal((await f.sweep(ready + 2 * HOUR)).purged, 3);
});

test('an account is left alone while its own files are being saved, replaced or cleaned', async t => {
    const f = await litterboxAccount(t);
    f.add('Atlas', START);
    await f.sweep(START);
    await f.sweep(START + 30 * DAY);
    for (const kind of ['account-backup', 'account-import', 'account-reset', 'maintenance-report', 'maintenance-delete']) {
        const { job } = acceptJob(f.directories, { owner: f.owner, type: `operations.${kind}`, submissionKey: kind, intent: {} });
        assert.deepEqual(await f.sweep(START + 31 * DAY), { skipped: 'busy' }, kind);
        setJobState(f.directories, job.id, 'running');
        assert.deepEqual(await f.sweep(START + 31 * DAY), { skipped: 'busy' }, kind);
        setJobState(f.directories, job.id, 'completed');
    }
    assert.equal((await f.sweep(START + 31 * DAY)).purged, 1);
});

test('a real Clean-Up scan is a job the timer waits for', async t => {
    const f = await litterboxAccount(t);
    const { acceptApplicationOperation } = await import('../src/operations/jobs.js');
    await import('../src/operations/maintenance.js');
    const request = { user: { directories: f.directories, profile: { handle: f.owner } }, get: () => undefined };
    await acceptApplicationOperation(request, { key: 'scan', kind: 'maintenance-report' });
    assert.deepEqual(await f.sweep(START), { skipped: 'busy' });
});

test('a busy account is skipped, and the other accounts still get their round', async t => {
    const first = await litterboxAccount(t, { owner: 'busy' });
    const second = await litterboxAccount(t, { owner: 'free' });
    second.add('Atlas', START);
    const accounts = { busy: first.directories, broken: null, free: second.directories };
    const round = now => sweepLitterbox({
        owners: async () => Object.keys(accounts), directoriesFor: owner => accounts[owner], now: () => now, recover: () => {}, kinds: {}, context: {},
    });
    const release = acquireChatFileLock(path.join(roleplayStoreDirectory(first.base), 'state.json'));
    try {
        const report = await round(START);
        assert.deepEqual(report.busy, { skipped: 'locked' });
        assert.ok(report.broken.skipped);
        assert.deepEqual(report.free, { purged: 0, failed: 0, left: 0 });
    } finally {
        release();
    }
    assert.deepEqual((await round(START)).busy, { purged: 0, failed: 0, left: 0 });
});

test('with the Litterbox off, nothing is marked or deleted', async t => {
    const f = await litterboxAccount(t, { enabled: false });
    const id = f.add('Atlas', START);
    for (const days of [0, 30, 31, 90]) assert.equal(await f.sweep(START + days * DAY), undefined);
    assert.deepEqual(f.run(lease => markLitterboxLocked(lease, { now: START + 90 * DAY })).due, []);
    assert.deepEqual(f.ids(), [id]);
    assert.deepEqual(f.state().items, {});
});

test('looking at the Litterbox shows the notice but never deletes', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const now = Date.now();
    const old = f.add('Old', now - 60 * DAY);
    const fresh = f.add('Fresh', now);
    f.run(lease => litterbox.writeLitterboxStateLocked(lease, {
        ...f.state(), lastPassAt: now - HOUR, items: { [old]: { firstSeenAt: now - 60 * DAY, dueSince: now - 3 * DAY } },
    }));
    for (let i = 0; i < 2; i++) {
        const { json } = await post('/list');
        assert.equal(json.total, 2);
        assert.equal(json.soon, 1);
        assert.deepEqual([...json.ids].sort(), [old, fresh].sort());
        const row = id => json.items.find(item => item.id === id);
        assert.equal(row(old).dueSince, now - 3 * DAY);
        assert.equal(row(fresh).dueSince, null);
        assert.ok(row(fresh).leavesAt >= now + 31 * DAY);
    }
    assert.equal(f.ids().length, 2);
});

test('a shorter timer asks first with a count, and deletes nothing at that moment', async t => {
    const f = await litterboxAccount(t);
    const post = await f.serve();
    const now = Date.now();
    const old = f.add('Old', now - 10 * DAY);
    f.add('Fresh', now);
    f.run(lease => litterbox.writeLitterboxStateLocked(lease, { ...f.state(), lastPassAt: now - HOUR, items: { [old]: { firstSeenAt: now - 10 * DAY } } }));
    const settings = async () => (await post('/settings/get')).json.retentionDays;

    const asked = await post('/settings/save', { retentionDays: 7 });
    assert.deepEqual(asked.json, { ok: false, needsConfirm: true, due: 1 });
    assert.equal(await settings(), 30);
    const saved = await post('/settings/save', { retentionDays: 7, confirmed: true });
    assert.deepEqual(saved.json, { ok: true, enabled: true, retentionDays: 7, soon: 1 });
    assert.equal(f.ids().length, 2);
    assert.ok(f.state().items[old].dueSince >= now);

    assert.deepEqual((await post('/settings/save', { retentionDays: null })).json, { ok: true, enabled: true, retentionDays: null, soon: 0 });
    assert.equal(f.state().items[old].dueSince, undefined);
    assert.equal((await post('/settings/save', { retentionDays: 90 })).json.ok, true, 'nothing would be due, so nothing is asked');
    for (const retentionDays of [0, 366, 1.5, '7', undefined]) {
        const refused = await post('/settings/save', { retentionDays, confirmed: true });
        assert.equal(refused.status, 400);
        assert.equal(refused.json.code, 'LITTERBOX_SETTINGS_INVALID');
    }
    assert.equal(await settings(), 90);
});

test('the rounds start after a delay, repeat, never overlap and can be stopped', async t => {
    process.env.SILLYTAVERN_LITTERBOX_ENABLED = 'true';
    t.after(() => { delete process.env.SILLYTAVERN_LITTERBOX_ENABLED; });
    let rounds = 0;
    let open = 0;
    let most = 0;
    let third;
    const reached = new Promise(resolve => { third = resolve; });
    const stop = startLitterboxSweeper({
        firstDelayMs: 5, intervalMs: 5,
        owners: async () => {
            most = Math.max(most, ++open);
            await new Promise(resolve => setTimeout(resolve, 15));
            open--;
            if (++rounds === 3) third();
            return [];
        },
    });
    const keepAlive = setInterval(() => {}, 50);
    await reached;
    clearInterval(keepAlive);
    stop();
    assert.equal(most, 1);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.ok(rounds <= 4, 'at most the round that was already running');
});
