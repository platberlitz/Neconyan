import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    countActive,
    emptyRegister,
    mergeRegisters,
    mergeRows,
    readRegister,
    reconcileRegister,
    REGISTER_STATUSES,
    shadowPath,
    tombstone,
    updateRow,
    writeRegister,
} from '../src/boxes-and-kitties/store/register.js';
import { commitEvents } from '../src/boxes-and-kitties/store/campaign-store.js';
import { archiveDir, archiveRoot, campaignDir, registerPath } from '../src/boxes-and-kitties/store/paths.js';
import { sealCampaign } from '../src/boxes-and-kitties/store/seal.js';
import { AT, makeAccount, newCampaign, playTurn } from './boxes-and-kitties-store-fixture.js';

const ID_A = 'aaaaaaaaaaaaaaaaaaaa';
const ID_B = 'bbbbbbbbbbbbbbbbbbbb';
const ID_C = 'cccccccccccccccccccc';

function row(status, seq, headHash = `head-${status}-${seq}`) {
    return { status, seq, turn: seq, headHash, title: `${status} ${seq}` };
}

async function endCampaign(root, id, state, shadowDir) {
    commitEvents(root, id, state, [{
        type: 'ending.triggered',
        turn: state.turn,
        data: { class: 'forfeit', id: 'forfeit', title: 'Walked away', cause: 'Forfeited on turn 1', turn: state.turn, at: AT },
    }], { at: AT, shadowDir });
    return sealCampaign(root, id, { at: AT, shadowDir });
}

function importFolder(source, target) {
    fs.cpSync(source.root, target.root, { recursive: true, force: true });
}

test('merge rule: every combination of local and imported status', () => {
    const statuses = ['active', 'archived', 'removed'];
    const expected = {
        'active/active': 'imported',
        'active/archived': 'imported',
        'active/removed': 'imported',
        'archived/active': 'local',
        'archived/archived': 'imported',
        'archived/removed': 'imported',
        'removed/active': 'local',
        'removed/archived': 'local',
        'removed/removed': 'imported',
    };
    for (const local of statuses) {
        for (const imported of statuses) {
            const key = `${local}/${imported}`;
            const result = mergeRows(row(local, 5), row(imported, 7));
            assert.equal(result.winner, expected[key], key);
            assert.equal(result.diverged, false, key);
            assert.equal(result.row.status, expected[key] === 'local' ? local : imported, key);
        }
    }
    assert.equal(Object.keys(expected).length, 9);
});

test('merge rule: ended beats active, then the later revision, then local on a tie', () => {
    assert.equal(mergeRows(row('active', 40), row('ending', 3)).winner, 'imported');
    assert.equal(mergeRows(row('ending', 3), row('active', 40)).winner, 'local');
    assert.equal(mergeRows(row('active', 9), row('active', 4)).winner, 'local');

    const tie = mergeRows(row('active', 6, 'local-head'), row('active', 6, 'imported-head'));
    assert.deepEqual([tie.winner, tie.diverged, tie.row.headHash, tie.row.diverged], ['local', true, 'local-head', true]);

    const same = mergeRows(row('active', 6, 'same'), row('active', 6, 'same'));
    assert.deepEqual([same.winner, same.diverged], ['local', false]);

    assert.equal(mergeRows(null, row('active', 1)).winner, 'imported');
    assert.equal(mergeRows(row('active', 1), null).winner, 'local');
});

test('mergeRegisters keeps every row from both sides and ignores bad ids', () => {
    const local = { revision: 4, installId: 'here', writeId: 'w1', campaigns: { [ID_A]: row('active', 3), [ID_B]: row('archived', 9) } };
    const imported = { revision: 7, installId: 'there', writeId: 'w2', campaigns: { [ID_B]: row('active', 20), [ID_C]: row('removed', 2), '../evil': row('active', 1) } };
    const { register, decisions } = mergeRegisters(local, imported);
    assert.deepEqual(Object.keys(register.campaigns), [ID_A, ID_B, ID_C]);
    assert.equal(register.campaigns[ID_B].status, 'archived');
    assert.equal(register.campaigns[ID_C].status, 'removed');
    assert.equal(register.revision, 7);
    assert.equal(register.installId, 'here');
    assert.deepEqual(decisions[ID_B], { winner: 'local', diverged: false });
    assert.deepEqual(decisions[ID_C], { winner: 'imported', diverged: false });
});

test('rows never move back a lifecycle step and tombstones are final', () => {
    const register = emptyRegister();
    updateRow(register, ID_A, row('active', 1));
    updateRow(register, ID_A, { status: 'ending', seq: 8 });
    updateRow(register, ID_A, { status: 'active', seq: 9 });
    assert.equal(register.campaigns[ID_A].status, 'ending');
    assert.equal(register.campaigns[ID_A].seq, 9);

    updateRow(register, ID_A, { status: 'archived', ending: { class: 'death', id: 'death' }, endedAt: AT });
    const stone = tombstone(register, ID_A, { at: AT });
    assert.deepEqual(stone, {
        status: 'removed',
        seq: 9,
        turn: 1,
        headHash: 'head-active-1',
        endedAt: AT,
        ending: { class: 'death' },
        removedFromDevice: true,
        removedAt: AT,
    });
    assert.equal(register.campaigns[ID_A].title, undefined, 'the title leaves with the chronicle');

    const after = updateRow(register, ID_A, { status: 'active', seq: 50, title: 'Back again' });
    assert.equal(after.status, 'removed');
    assert.equal(register.campaigns[ID_A].seq, 9);

    assert.throws(() => updateRow(register, '../x', {}), error => error.status === 400 && error.code === 'bad_id');
    assert.deepEqual(REGISTER_STATUSES, ['active', 'ending', 'archived', 'removed']);
});

test('countActive counts active and ending campaigns still on this device', () => {
    const register = emptyRegister();
    register.campaigns = {
        [ID_A]: row('active', 1),
        [ID_B]: row('ending', 1),
        [ID_C]: { ...row('active', 1), removedFromDevice: true },
        dddddddddddddddddddd: row('archived', 1),
        eeeeeeeeeeeeeeeeeeee: row('removed', 1),
    };
    assert.equal(countActive(register), 2);
    assert.equal(countActive(null), 0);
});

test('writeRegister bumps the revision and keeps a shadow copy outside the account', t => {
    const account = makeAccount(t, 'bk-register-write-');
    const register = emptyRegister();
    updateRow(register, ID_A, row('active', 2));
    writeRegister(account.root, register, { shadowDir: account.shadowDir });
    writeRegister(account.root, register, { shadowDir: account.shadowDir });
    const onDisk = readRegister(account.root);
    assert.equal(onDisk.revision, 2);
    assert.match(onDisk.writeId, /^[0-9a-f]{24}$/);
    const shadowFile = shadowPath(account.root, account.shadowDir);
    assert.ok(!shadowFile.startsWith(account.accountRoot), 'the shadow lives outside the account folder');
    assert.deepEqual(JSON.parse(fs.readFileSync(shadowFile, 'utf8')), onDisk);
    assert.equal(shadowPath(account.root, null), null);
});

test('reconcile on a fresh account writes an empty register', t => {
    const account = makeAccount(t, 'bk-register-fresh-');
    const { register, actions } = reconcileRegister(account.root, { shadowDir: account.shadowDir });
    assert.deepEqual(register.campaigns, {});
    assert.deepEqual(actions, []);
    assert.equal(readRegister(account.root).revision, 1);
    const again = reconcileRegister(account.root, { shadowDir: account.shadowDir });
    assert.equal(again.register.revision, 1, 'nothing changed, nothing written');
});

test('first open after an import merges the imported register with the last local one', async t => {
    const local = makeAccount(t, 'bk-register-local-');
    const source = makeAccount(t, 'bk-register-source-');
    let mine = newCampaign(local.root, { id: ID_A, shadowDir: local.shadowDir });
    mine = { ...mine, state: playTurn(local.root, ID_A, mine.state, { shadowDir: local.shadowDir }) };
    let theirs = newCampaign(source.root, { id: ID_B, shadowDir: source.shadowDir, title: 'Imported tale' });
    theirs = { ...theirs, state: playTurn(source.root, ID_B, theirs.state, { shadowDir: source.shadowDir }) };
    await endCampaign(source.root, ID_B, theirs.state, source.shadowDir);

    importFolder(source, local);
    assert.equal(readRegister(local.root).campaigns[ID_A], undefined, 'the importer replaced register.json');

    const { register, actions } = reconcileRegister(local.root, { shadowDir: local.shadowDir });
    assert.ok(actions.some(action => action.action === 'imported-register-merged'));
    assert.equal(register.campaigns[ID_A].status, 'active');
    assert.equal(register.campaigns[ID_A].seq, mine.state.seq);
    assert.equal(register.campaigns[ID_B].status, 'archived');
    assert.equal(register.campaigns[ID_B].title, 'Imported tale');
    assert.deepEqual(readRegister(local.root).campaigns, register.campaigns);

    const quiet = reconcileRegister(local.root, { shadowDir: local.shadowDir });
    assert.deepEqual(quiet.actions, [], 'a second open has nothing left to do');
});

test('an imported copy at the same revision with another chain keeps the local row', t => {
    const local = makeAccount(t, 'bk-register-tie-local-');
    const source = makeAccount(t, 'bk-register-tie-source-');
    const mine = newCampaign(local.root, { id: ID_A, shadowDir: local.shadowDir });
    const theirs = newCampaign(source.root, { id: ID_A, shadowDir: source.shadowDir });
    assert.notEqual(mine.state.headHash, theirs.state.headHash);
    fs.copyFileSync(registerPath(source.root), registerPath(local.root));

    const { register, actions } = reconcileRegister(local.root, { shadowDir: local.shadowDir });
    assert.ok(actions.some(action => action.id === ID_A && action.action === 'tie-kept-local'));
    assert.equal(register.campaigns[ID_A].headHash, mine.state.headHash);
    assert.equal(register.campaigns[ID_A].diverged, true);
});

test('an import that replaces the campaign files at the same revision leaves the row matching the files', t => {
    const local = makeAccount(t, 'bk-register-swap-local-');
    const source = makeAccount(t, 'bk-register-swap-source-');
    const mine = newCampaign(local.root, { id: ID_A, shadowDir: local.shadowDir, title: 'My tale' });
    const theirs = newCampaign(source.root, { id: ID_A, shadowDir: source.shadowDir, title: 'Their tale', tierId: 'feral' });
    assert.equal(mine.state.seq, theirs.state.seq);
    assert.notEqual(mine.state.headHash, theirs.state.headHash);
    fs.cpSync(source.root, local.root, { recursive: true, force: true });

    const { register, actions } = reconcileRegister(local.root, { shadowDir: local.shadowDir });
    const row = register.campaigns[ID_A];
    assert.equal(row.headHash, theirs.state.headHash, 'the row follows the chain that is on disk');
    assert.equal(row.title, 'Their tale');
    assert.equal(row.tier, 'feral');
    assert.equal(row.seq, theirs.state.seq);
    assert.equal(row.diverged, undefined, 'nothing on disk is left to diverge from');
    assert.ok(actions.some(action => action.id === ID_A && action.action === 'tie-took-disk'));
    assert.deepEqual(JSON.parse(fs.readFileSync(registerPath(local.root), 'utf8')).campaigns[ID_A], row);

    const quiet = reconcileRegister(local.root, { shadowDir: local.shadowDir });
    assert.deepEqual(quiet.actions, []);
});

test('an imported archive beats the local live copy, which is filed as a diverged copy', async t => {
    const local = makeAccount(t, 'bk-register-archive-local-');
    const source = makeAccount(t, 'bk-register-archive-source-');
    const mine = newCampaign(local.root, { id: ID_A, shadowDir: local.shadowDir });
    playTurn(local.root, ID_A, mine.state, { shadowDir: local.shadowDir });
    const theirs = newCampaign(source.root, { id: ID_A, shadowDir: source.shadowDir });
    await endCampaign(source.root, ID_A, playTurn(source.root, ID_A, theirs.state, { shadowDir: source.shadowDir }), source.shadowDir);

    importFolder(source, local);
    assert.ok(fs.existsSync(campaignDir(local.root, ID_A)) && fs.existsSync(archiveDir(local.root, ID_A)));

    const { register, actions } = reconcileRegister(local.root, { shadowDir: local.shadowDir });
    assert.equal(register.campaigns[ID_A].status, 'archived');
    assert.ok(actions.some(action => action.action === 'diverged' && action.label === 'unsealed-copy'));
    assert.equal(fs.existsSync(campaignDir(local.root, ID_A)), false);
    assert.ok(fs.existsSync(path.join(archiveRoot(local.root), `${ID_A}-diverged-unsealed-copy`, 'events.jsonl')));
});

test('a removed campaign stays removed when an import brings its folder back', async t => {
    const local = makeAccount(t, 'bk-register-removed-');
    const source = makeAccount(t, 'bk-register-removed-source-');
    const theirs = newCampaign(source.root, { id: ID_A, shadowDir: source.shadowDir });
    fs.cpSync(campaignDir(source.root, ID_A), campaignDir(local.root, ID_A), { recursive: true });

    const register = emptyRegister();
    updateRow(register, ID_A, { ...row('archived', theirs.state.seq), headHash: theirs.state.headHash });
    tombstone(register, ID_A, { at: AT });
    writeRegister(local.root, register, { shadowDir: local.shadowDir });

    const result = reconcileRegister(local.root, { shadowDir: local.shadowDir });
    assert.equal(result.register.campaigns[ID_A].status, 'removed');
    assert.ok(result.actions.some(action => action.label === 'removed-copy'));
    assert.equal(fs.existsSync(campaignDir(local.root, ID_A)), false);
});

test('folders and rows that disagree are put right from the log', t => {
    const account = makeAccount(t, 'bk-register-disk-');
    const opts = { shadowDir: account.shadowDir };
    const a = newCampaign(account.root, { id: ID_A, ...opts });
    newCampaign(account.root, { id: ID_B, ...opts });
    const c = newCampaign(account.root, { id: ID_C, ...opts });

    const register = readRegister(account.root);
    delete register.campaigns[ID_A];
    register.campaigns[ID_B].seq = 99;
    register.campaigns.dddddddddddddddddddd = row('active', 4);
    writeRegister(account.root, register, opts);

    const events = path.join(campaignDir(account.root, ID_C), 'events.jsonl');
    fs.writeFileSync(events, fs.readFileSync(events, 'utf8').replace('"campaign.begun"', '"campaign.begun" '));
    fs.writeFileSync(events, fs.readFileSync(events, 'utf8').replace(c.state.headHash, 'f'.repeat(64)));

    const { register: fixed, actions } = reconcileRegister(account.root, opts);
    const byId = Object.fromEntries(actions.filter(action => action.id).map(action => [`${action.id}:${action.action}`, action]));
    assert.ok(byId[`${ID_A}:registered-from-disk`]);
    assert.equal(fixed.campaigns[ID_A].headHash, a.state.headHash);
    assert.ok(byId[`${ID_B}:corrected-from-log`]);
    assert.equal(fixed.campaigns[ID_B].seq, 1);
    assert.ok(byId[`${ID_C}:diverged`], 'a log whose chain fails is never trusted');
    assert.equal(fixed.campaigns[ID_C].removedFromDevice, true);
    assert.ok(byId['dddddddddddddddddddd:missing-folder']);
    assert.equal(fixed.campaigns.dddddddddddddddddddd.removedFromDevice, true);
});

test('a register row further along than its folder sets the stale folder aside', t => {
    const account = makeAccount(t, 'bk-register-stale-');
    const opts = { shadowDir: account.shadowDir };
    newCampaign(account.root, { id: ID_A, ...opts });
    const register = readRegister(account.root);
    register.campaigns[ID_A].status = 'archived';
    writeRegister(account.root, register, opts);

    const { register: fixed, actions } = reconcileRegister(account.root, opts);
    assert.ok(actions.some(action => action.id === ID_A && action.label === 'stale-copy'));
    assert.equal(fixed.campaigns[ID_A].status, 'archived');
    assert.equal(fixed.campaigns[ID_A].removedFromDevice, true);
});

test('an account reset starts a fresh register even when an old shadow exists', t => {
    const account = makeAccount(t, 'bk-register-reset-');
    const opts = { shadowDir: account.shadowDir };
    newCampaign(account.root, { id: ID_A, ...opts });
    fs.rmSync(account.root, { recursive: true, force: true });

    const { register, actions } = reconcileRegister(account.root, opts);
    assert.deepEqual(register.campaigns, {});
    assert.equal(actions.some(action => action.action === 'imported-register-merged'), false);
});

test('reconciling a stale row copies the parked flag from the log in both directions', t => {
    const account = makeAccount(t, 'bk-register-parked-');
    const opts = { shadowDir: account.shadowDir };
    const a = newCampaign(account.root, { id: ID_A, ...opts });
    newCampaign(account.root, { id: ID_B, ...opts });
    newCampaign(account.root, { id: ID_C, ...opts });
    // Park A in its log, then put back the row written before the park, as if
    // the register write after the append had been cut short.
    const staleA = readRegister(account.root).campaigns[ID_A];
    const parked = commitEvents(account.root, ID_A, a.state, [{ type: 'campaign.parked', turn: a.state.turn, data: { at: AT, reason: 'full-hall-load' } }], { at: AT, ...opts });
    assert.equal(parked.parked, true);
    const register = readRegister(account.root);
    register.campaigns[ID_A] = { ...staleA };
    // B is active in its log but its row claims it is parked.
    register.campaigns[ID_B] = { ...register.campaigns[ID_B], parked: true };
    writeRegister(account.root, register, opts);
    assert.equal(countActive(readRegister(account.root)), 2, 'the stale rows miscount the Hall');

    const first = reconcileRegister(account.root, opts);
    assert.equal(first.register.campaigns[ID_A].parked, true);
    assert.equal(first.register.campaigns[ID_B].parked, undefined);
    assert.equal(countActive(first.register), 2);
    const counted = Object.entries(first.register.campaigns).filter(([, entry]) => entry.status === 'active' && entry.parked !== true).map(([id]) => id).sort();
    assert.deepEqual(counted, [ID_B, ID_C].sort());

    const second = reconcileRegister(account.root, opts);
    assert.deepEqual(second.register.campaigns, first.register.campaigns, 'a second recovery changes nothing');
});
