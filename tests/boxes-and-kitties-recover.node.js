import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { commitEvents, loadCampaign, saveVolatileState } from '../src/boxes-and-kitties/store/campaign-store.js';
import { armCrash, disarmCrashes, SimulatedCrash } from '../src/boxes-and-kitties/store/crash-points.js';
import { archiveDir, campaignDir, campaignsDir } from '../src/boxes-and-kitties/store/paths.js';
import { ensureRecovered, recoverAccount, resetRecoveryMemo } from '../src/boxes-and-kitties/store/recover.js';
import { readRegister } from '../src/boxes-and-kitties/store/register.js';
import { sealCampaign, verifyArchive } from '../src/boxes-and-kitties/store/seal.js';
import { comparableState, eventsPath, statePath } from '../src/boxes-and-kitties/store/state.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { readCheckpoint, writeCheckpoint } from '../src/boxes-and-kitties/store/checkpoints.js';
import { makeWorld } from './boxes-and-kitties-fixtures.js';
import { AT, makeAccount, newCampaign, offerFor, playTurn, readLines } from './boxes-and-kitties-store-fixture.js';

const LATER = '2026-12-09T11:00:00.000Z';

test.afterEach(() => {
    disarmCrashes();
    resetRecoveryMemo();
});

function endingEvent(state) {
    return {
        type: 'ending.triggered',
        turn: state.turn,
        data: { class: 'forfeit', id: 'forfeit', title: 'Walked away', cause: `Forfeited on turn ${state.turn}`, turn: state.turn, at: AT },
    };
}

function lockEvent(state) {
    const choice = state.choices.offered[0];
    return {
        type: 'choice.locked',
        turn: state.turn,
        data: { turn: state.turn, set: state.choices.set, choiceId: choice.id, spokenDialogue: null, speechGuard: null },
    };
}

function offered(account, created) {
    // One played turn, then turn 2's set is offered and waiting for a choice.
    const afterOne = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });
    return commitEvents(account.root, created.id, afterOne, [{
        type: 'choices.offered',
        turn: afterOne.turn,
        data: {
            turn: afterOne.turn,
            set: 0,
            source: 'template',
            finale: false,
            choices: offerFor(afterOne, makeWorld(), { id: created.id, seed: campaignSeed(created.dir) }),
        },
    }], { at: AT, shadowDir: account.shadowDir });
}

test('a clean account needs nothing', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, []);
    assert.deepEqual(report.needsJob, []);
    assert.equal(report.register.campaigns[created.id].status, 'active');
});

test('an account with no Boxes & Kitties folder recovers to an empty register', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, []);
    assert.deepEqual(report.needsJob, []);
    assert.deepEqual(report.register.campaigns, {});
});

test('a half-built campaign folder is removed', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    armCrash('create:before-rename');
    assert.throws(() => newCampaign(account.root, { shadowDir: account.shadowDir, id: 'abcdefghijklmnopqrst' }), SimulatedCrash);
    assert.ok(fs.existsSync(path.join(campaignsDir(account.root), '.creating-abcdefghijklmnopqrst')));

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [{ id: 'abcdefghijklmnopqrst', action: 'removed-staging' }]);
    assert.deepEqual(fs.readdirSync(campaignsDir(account.root)), []);
    assert.deepEqual(report.register.campaigns, {});
});

test('a torn batch is truncated and the campaign plays on', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const state = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });
    const file = eventsPath(created.dir);
    const before = fs.readFileSync(file);

    armCrash('append:torn');
    assert.throws(() => playTurn(account.root, created.id, state, { shadowDir: account.shadowDir }), SimulatedCrash);
    assert.ok(fs.readFileSync(file).length > before.length);

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [{ id: created.id, action: 'truncated-torn-batch' }]);
    assert.deepEqual(fs.readFileSync(file), before);

    const loaded = loadCampaign(account.root, created.id);
    assert.equal(loaded.rebuilt, false);
    assert.deepEqual(comparableState(loaded.state), comparableState(state));
    const next = playTurn(account.root, created.id, loaded.state, { shadowDir: account.shadowDir });
    assert.equal(next.turn, 3);
});

test('a missing or stale state file is rebuilt from the log', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const live = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });

    fs.rmSync(statePath(created.dir));
    let report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [{ id: created.id, action: 'rebuilt-state' }]);
    assert.deepEqual(comparableState(loadCampaign(account.root, created.id).state), comparableState(live));

    const stale = JSON.parse(fs.readFileSync(statePath(created.dir), 'utf8'));
    stale.seq = 1;
    stale.turn = 1;
    fs.writeFileSync(statePath(created.dir), JSON.stringify(stale));
    report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [{ id: created.id, action: 'rebuilt-state' }]);
    assert.deepEqual(comparableState(loadCampaign(account.root, created.id).state), comparableState(live));
});

test('a crash after the choice was logged but before the state was written asks for a fresh turn job', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const state = offered(account, created);
    assert.equal(state.phase, 'awaiting-choice');

    armCrash('state:before');
    assert.throws(() => commitEvents(account.root, created.id, state, [lockEvent(state)], { at: AT, shadowDir: account.shadowDir }), SimulatedCrash);

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [
        { id: created.id, action: 'rebuilt-state' },
        { id: created.id, action: 'corrected-from-log' },
    ]);
    assert.deepEqual(report.needsJob, [{ id: created.id, kind: 'turn', phase: 'narrating', seq: state.seq + 1 }]);
    assert.equal(report.register.campaigns[created.id].seq, state.seq + 1);
});

test('a campaign whose register write crashed is corrected from its log', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const state = offered(account, created);

    armCrash('register:before');
    assert.throws(() => commitEvents(account.root, created.id, state, [lockEvent(state)], { at: AT, shadowDir: account.shadowDir }), SimulatedCrash);
    assert.equal(readRegister(account.root).campaigns[created.id].seq, state.seq);

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [{ id: created.id, action: 'corrected-from-log' }]);
    assert.equal(readRegister(account.root).campaigns[created.id].seq, state.seq + 1);
    assert.deepEqual(report.needsJob, [{ id: created.id, kind: 'turn', phase: 'narrating', seq: state.seq + 1 }]);
});

test('a reroll waiting on a job asks for a fresh reroll job unless its job is still live', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const state = offered(account, created);
    let next = commitEvents(account.root, created.id, state, [{ type: 'choices.reroll-spent', turn: state.turn, data: { set: 0 } }], { at: AT, shadowDir: account.shadowDir });
    assert.equal(next.phase, 'rerolling');

    let report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.needsJob, [{ id: created.id, kind: 'reroll', phase: 'rerolling', seq: next.seq }]);

    next = { ...next, pending: { ...next.pending, jobId: 'job-live' } };
    saveVolatileState(account.root, created.id, next);
    report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir, isJobLive: jobId => jobId === 'job-live' });
    assert.deepEqual(report.needsJob, []);
    assert.deepEqual(report.actions, []);

    report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir, isJobLive: () => false });
    assert.deepEqual(report.needsJob, [{ id: created.id, kind: 'reroll', phase: 'rerolling', seq: next.seq }]);
});

test('an ending that never got its epilogue is sealed with the template epilogue', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const state = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });
    commitEvents(account.root, created.id, state, [endingEvent(state)], { at: AT, shadowDir: account.shadowDir });

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [{ id: created.id, action: 'sealed' }]);
    assert.equal(fs.existsSync(campaignDir(account.root, created.id)), false);
    assert.equal(report.register.campaigns[created.id].status, 'archived');

    const archived = archiveDir(account.root, created.id);
    const types = readLines(eventsPath(archived)).map(record => record.type);
    assert.equal(types.filter(type => type === 'epilogue.narrated').length, 1);
    assert.equal(types.filter(type => type === 'campaign.sealed').length, 1);
    const chronicle = JSON.parse(fs.readFileSync(path.join(archived, 'chronicle.json'), 'utf8'));
    assert.equal(chronicle.epilogue.source, 'template');
    assert.equal(verifyArchive(account.root, created.id).status, 'verified');
});

for (const point of ['seal:after-epilogue', 'seal:after-event', 'seal:after-chronicle', 'seal:before-rename']) {
    test(`a seal interrupted at ${point} is finished on recovery`, t => {
        const account = makeAccount(t, 'neconyan-bk-recover-');
        const created = newCampaign(account.root, { shadowDir: account.shadowDir });
        const state = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });
        commitEvents(account.root, created.id, state, [endingEvent(state)], { at: AT, shadowDir: account.shadowDir });

        armCrash(point);
        assert.throws(() => sealCampaign(account.root, created.id, { at: AT, shadowDir: account.shadowDir }), SimulatedCrash);

        const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
        assert.deepEqual(report.actions, [{ id: created.id, action: 'sealed' }]);
        assert.equal(report.register.campaigns[created.id].status, 'archived');
        const result = verifyArchive(account.root, created.id);
        assert.deepEqual(result, { verified: true, status: 'verified', problems: [] });
        const types = readLines(eventsPath(archiveDir(account.root, created.id))).map(record => record.type);
        assert.equal(types.filter(type => type === 'campaign.sealed').length, 1);
    });
}

test('a seal interrupted after the rename only needs its register row corrected', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const state = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });
    commitEvents(account.root, created.id, state, [endingEvent(state)], { at: AT, shadowDir: account.shadowDir });

    armCrash('seal:after-rename');
    assert.throws(() => sealCampaign(account.root, created.id, { at: AT, shadowDir: account.shadowDir }), SimulatedCrash);
    assert.equal(readRegister(account.root).campaigns[created.id].status, 'ending');

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [{ id: created.id, action: 'corrected-from-log' }]);
    assert.equal(report.register.campaigns[created.id].status, 'archived');
    assert.equal(verifyArchive(account.root, created.id).status, 'verified');
});

test('a live copy beside its own archive is deferred, then set aside as a diverged copy', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const state = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });
    commitEvents(account.root, created.id, state, [endingEvent(state)], { at: AT, shadowDir: account.shadowDir });
    const unsealed = path.join(account.base, 'unsealed');
    fs.cpSync(campaignDir(account.root, created.id), unsealed, { recursive: true });
    sealCampaign(account.root, created.id, { at: AT, shadowDir: account.shadowDir });
    fs.cpSync(unsealed, campaignDir(account.root, created.id), { recursive: true });

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions[0], { id: created.id, action: 'seal-deferred', code: 'archive_exists' });
    assert.deepEqual(report.actions[1], { id: created.id, action: 'diverged', label: 'unsealed-copy' });
    assert.equal(fs.existsSync(campaignDir(account.root, created.id)), false);
    assert.ok(fs.existsSync(path.join(account.root, 'archive', `${created.id}-diverged-unsealed-copy`)));
    assert.equal(report.register.campaigns[created.id].status, 'archived');
    assert.equal(verifyArchive(account.root, created.id).status, 'verified');
});

test('a campaign whose log was altered is reported unreadable and set aside', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const state = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });
    playTurn(account.root, created.id, state, { shadowDir: account.shadowDir });
    const file = eventsPath(created.dir);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const index = lines.findIndex(line => line.includes('"roll.resolved"'));
    const record = JSON.parse(lines[index]);
    record.data.roll = record.data.roll === 1 ? 2 : 1;
    lines[index] = JSON.stringify(record);
    fs.writeFileSync(file, lines.join('\n'));

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions[0], { id: created.id, action: 'unreadable', code: 'chain_broken' });
    assert.deepEqual(report.actions[1], { id: created.id, action: 'diverged', label: 'unverified' });
    assert.equal(report.register.campaigns[created.id].removedFromDevice, true);
    assert.equal(fs.existsSync(campaignDir(account.root, created.id)), false);
    assert.deepEqual(report.needsJob, []);
});

test('ensureRecovered runs once per account until the memo is reset', async t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    newCampaign(account.root, { shadowDir: account.shadowDir });

    const first = ensureRecovered(account.root, { at: LATER, shadowDir: account.shadowDir });
    const second = ensureRecovered(`${account.root}${path.sep}.`, { at: LATER, shadowDir: account.shadowDir });
    assert.equal(first, second);
    assert.deepEqual((await first).actions, []);

    const staging = path.join(campaignsDir(account.root), '.creating-zzzzzzzzzzzzzzzzzzzz');
    fs.mkdirSync(staging);
    await ensureRecovered(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.ok(fs.existsSync(staging), 'a memoised account is not scanned again');

    resetRecoveryMemo(account.root);
    const again = await ensureRecovered(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(again.actions, [{ id: 'zzzzzzzzzzzzzzzzzzzz', action: 'removed-staging' }]);
    assert.equal(fs.existsSync(staging), false);
});

test('a failed recovery is not memoised', async t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    fs.mkdirSync(account.root, { recursive: true });
    fs.writeFileSync(path.join(account.root, 'register.json'), '{not json');

    await assert.rejects(ensureRecovered(account.root, { at: LATER, shadowDir: account.shadowDir }), error => error.code === 'bad_json');
    fs.rmSync(path.join(account.root, 'register.json'));
    const report = await ensureRecovered(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, []);
});

test('a state file damaged to invalid JSON is rebuilt from an intact log instead of being skipped', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const live = playTurn(account.root, created.id, created.state, { shadowDir: account.shadowDir });
    fs.writeFileSync(statePath(created.dir), '{"schema":"bk.state/1","seq":');

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, [{ id: created.id, action: 'rebuilt-state' }]);
    assert.deepEqual(comparableState(loadCampaign(account.root, created.id).state), comparableState(live));
    assert.deepEqual(recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir }).actions, []);
});

test('an interrupted opening with a valid checkpoint is reported for one fresh opening job', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    const opened = commitEvents(account.root, created.id, created.state, [
        { type: 'opening.narrated', turn: created.state.turn, data: { narration: 'The lamp gutters.', source: 'template' } },
    ], { at: AT, shadowDir: account.shadowDir });
    writeCheckpoint(account.root, created.id, { operation: 'opening', baseSeq: opened.seq, jobId: 'bkjob_gone', status: 'running', acceptedParts: {} });

    const report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.needsJob.map(need => [need.id, need.kind]), [[created.id, 'opening']]);
    assert.equal(report.needsJob[0].checkpoint.operation, 'opening');

    // Once play has moved past the template opening the checkpoint is stale and dropped.
    const advanced = commitEvents(account.root, created.id, opened, [
        { type: 'opening.narrated', turn: opened.turn, data: { narration: 'The GM opening.', source: 'model' } },
    ], { at: AT, shadowDir: account.shadowDir });
    assert.equal(advanced.opening.source, 'model');
    const again = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(again.needsJob, []);
    assert.equal(readCheckpoint(account.root, created.id), null);
});

test('a run published with only its first batch is reported so Begin can finish it', t => {
    const account = makeAccount(t, 'neconyan-bk-recover-');
    const created = newCampaign(account.root, { shadowDir: account.shadowDir });
    let report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.needsJob, [], 'a run without Begin powers is not a Begin');
    fs.writeFileSync(path.join(created.dir, 'powers.json'), JSON.stringify({ schema: 'bk.powers/1', cards: [], hash: 'h', budget: 0 }));
    report = recoverAccount(account.root, { at: LATER, shadowDir: account.shadowDir });
    assert.deepEqual(report.needsJob.map(need => [need.id, need.kind]), [[created.id, 'begin']]);
});
