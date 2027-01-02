import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { acceptApplicationOperation, runOperation } = await import('../src/operations/jobs.js');
await import('../src/operations/time-machine.js');
const { tidyTimeMachineFiles } = await import('../src/operations/time-machine-tidy.js');
const { getJob, updateJob } = await import('../src/jobs/store.js');
const { router } = await import('../src/endpoints/operations.js');
const { validateSnapshotPayload } = await import('../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/core.js');

const MODULE = 'NeconyanCardTimeMachine';
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = '0123456789abcdef';

/** An account whose two presets were captured by the real server job, seen from thirty days later. */
async function captured(t) {
    const f = fixture(t, false, 'fixture');
    const dirs = f.scope.directories;
    for (const [key, folder] of [['worlds', 'worlds'], ['files', 'user/files'], ['openAI_Settings', 'OpenAI Settings'], ['backups', 'backups']]) {
        dirs[key] ??= path.join(dirs.root, folder);
        fs.mkdirSync(dirs[key], { recursive: true });
    }
    for (const name of ['Moon', 'Star']) fs.writeFileSync(path.join(dirs.openAI_Settings, `${name}.json`), JSON.stringify({ temperature: 0.5, name }));
    const settingsPath = path.join(dirs.root, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({ _version: 3, _settingsRevision: 5, extension_settings: { [MODULE]: { snapshots: [] } } }));
    const base = { owner: 'fixture', directories: dirs };
    const request = { user: { profile: { handle: 'fixture' }, directories: dirs } };
    const context = job => ({ ...base, job: getJob(dirs, job.id), signal: new AbortController().signal, progress: async () => {} });
    const accept = key => acceptApplicationOperation(request, { key, kind: 'time-machine-capture' });
    await runOperation(context((await accept('first')).job));
    const settings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const taken = Date.now();
    const p = {
        dirs, base, request, context, accept, settings, settingsPath, taken,
        now: taken + 30 * DAY,
        rows: () => settings().extension_settings[MODULE].snapshots,
        edit(change) {
            const next = settings();
            change(next.extension_settings[MODULE], next);
            fs.writeFileSync(settingsPath, JSON.stringify(next));
        },
        leftover(label, ts = taken - DAY) {
            const name = `cardtm_preset_${label}_${ts}_${TOKEN}.json`;
            fs.writeFileSync(path.join(dirs.files, name), '{}');
            return name;
        },
        files: () => fs.readdirSync(dirs.files).sort(),
        tidy: (options = {}, lastCommit = settings().extension_settings[MODULE].lastCommit) =>
            tidyTimeMachineFiles(base, { lastCommit }, { now: () => p.now, ...options }),
    };
    return p;
}

async function assertRefused(p, reason, ...input) {
    const before = p.files();
    assert.deepEqual(await p.tidy(...input), { deleted: 0, refused: reason });
    assert.deepEqual(p.files(), before);
}

test('leftover files go, and every listed snapshot still opens', async t => {
    const p = await captured(t);
    for (let index = 0; index < 45; index++) p.leftover(`old-${index}`);
    fs.writeFileSync(path.join(p.dirs.files, 'holiday.json'), '{}');
    const settings = fs.readFileSync(p.settingsPath);
    let pauses = 0;
    assert.deepEqual(await p.tidy({ betweenBatches: () => { pauses++; } }), { deleted: 45, refused: null });
    assert.equal(pauses, 2);
    const rows = p.rows();
    assert.ok(rows.length >= 2);
    assert.deepEqual(p.files(), [...rows.map(row => row.name), 'holiday.json'].sort());
    for (const row of rows) await validateSnapshotPayload(row, JSON.parse(fs.readFileSync(path.join(p.dirs.files, row.name), 'utf8')));
    assert.deepEqual(fs.readFileSync(p.settingsPath), settings);
    assert.deepEqual(await p.tidy(), { deleted: 0, refused: null });
});

test('the page route tidies the signed-in account', async t => {
    const p = await captured(t);
    const old = p.leftover('old');
    const route = router.stack.find(layer => layer.route?.path === '/time-machine/tidy').route.stack[0].handle;
    const response = { set() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await route({ ...p.request, body: { lastCommit: 'older' } }, response);
    assert.deepEqual(response.body, { deleted: 0, refused: 'snapshot-list-changed' });
    await route({ ...p.request, body: { lastCommit: p.settings().extension_settings[MODULE].lastCommit } }, response);
    // The file was written a moment ago, so the real clock treats it as an upload in progress.
    assert.deepEqual(response.body, { deleted: 0, refused: 'snapshot-upload-recent' });
    assert.ok(p.files().includes(old));
});

test('nothing goes when the saved list is missing, damaged or empty', async t => {
    const p = await captured(t);
    p.leftover('old');
    const good = fs.readFileSync(p.settingsPath, 'utf8');
    const commit = p.settings().extension_settings[MODULE].lastCommit;
    for (const [reason, change] of [
        ['snapshot-list-unreadable', module => { delete module.snapshots; }],
        ['snapshot-list-unreadable', module => { module.snapshots = {}; }],
        ['snapshot-list-unreadable', (_module, settings) => { delete settings.extension_settings[MODULE]; }],
        ['snapshot-list-unreadable', (_module, settings) => { settings.extension_settings = []; }],
        ['snapshot-list-empty', module => { module.snapshots = []; }],
        ['snapshot-list-empty', module => { module.snapshots = [{ name: 'damaged' }]; }],
    ]) {
        p.edit(change);
        await assertRefused(p, reason, {}, commit);
        fs.writeFileSync(p.settingsPath, good);
    }
    fs.writeFileSync(p.settingsPath, good.slice(0, -20));
    await assertRefused(p, 'snapshot-list-unreadable', {}, commit);
    fs.rmSync(p.settingsPath);
    await assertRefused(p, 'snapshot-list-unreadable', {}, commit);
});

test('nothing goes when the page knows an older list than the server', async t => {
    const p = await captured(t);
    p.leftover('old');
    await assertRefused(p, 'snapshot-list-changed', {}, 'older-token');
    await assertRefused(p, 'snapshot-list-changed', {}, '');
    await assertRefused(p, 'snapshot-list-changed', {}, null);
    p.edit(module => { delete module.lastCommit; });
    await assertRefused(p, 'snapshot-list-changed', {}, 'older-token');
});

test('nothing goes while any device is uploading', async t => {
    const p = await captured(t);
    p.leftover('old');
    const uploading = p.leftover('uploading', p.now - 1000);
    fs.utimesSync(path.join(p.dirs.files, uploading), p.now / 1000, p.now / 1000);
    await assertRefused(p, 'snapshot-upload-recent');
});

test('nothing goes while a server capture waits, runs or can be finished', async t => {
    const p = await captured(t);
    p.leftover('old');
    fs.writeFileSync(path.join(p.dirs.openAI_Settings, 'Comet.json'), JSON.stringify({ temperature: 1 }));
    const { job } = await p.accept('second');
    await assertRefused(p, 'snapshot-capture-unfinished');
    updateJob(p.dirs, job.id, current => ({ ...current, state: 'running' }));
    await assertRefused(p, 'snapshot-capture-unfinished');
    await assert.rejects(runOperation(p.context(job), { afterTimeMachineIndex: () => { throw new Error('stopped'); } }), /stopped/);
    updateJob(p.dirs, job.id, current => ({ ...current, state: 'interrupted' }));
    await assertRefused(p, 'snapshot-capture-unfinished');
});

test('a capture cancelled before it wrote anything does not block the tidy for good', async t => {
    const p = await captured(t);
    p.leftover('old');
    const { job } = await p.accept('second');
    updateJob(p.dirs, job.id, current => ({ ...current, state: 'cancelled' }));
    assert.deepEqual(await p.tidy(), { deleted: 1, refused: null });
});

test('young, newer, oddly named and linked files stay', async t => {
    const p = await captured(t);
    const old = p.leftover('old');
    const copied = p.leftover('copied');
    fs.utimesSync(path.join(p.dirs.files, copied), (p.now - 6 * DAY) / 1000, (p.now - 6 * DAY) / 1000);
    p.leftover('young-name', p.now - 6 * DAY);
    p.leftover('after-newest', p.taken + DAY);
    for (const name of ['cardtm_preset_undated.json', 'cardtm_theme_x_1700000000000.json', 'cardtm_preset_x_1700000000000.json.bak']) {
        fs.writeFileSync(path.join(p.dirs.files, name), '{}');
    }
    fs.symlinkSync(path.join(p.dirs.files, old), path.join(p.dirs.files, 'cardtm_preset_link_1700000000000.json'));
    const before = p.files();
    assert.deepEqual(await p.tidy(), { deleted: 1, refused: null });
    assert.deepEqual(p.files(), before.filter(name => name !== old));
});

test('files mentioned anywhere in the settings or in a settings backup stay', async t => {
    const p = await captured(t);
    const [quarantined, attached, damaged, backedUp, unused] = ['quarantined', 'attached', 'damaged', 'backed-up', 'unused'].map(label => p.leftover(label));
    p.edit((module, settings) => {
        module.quarantinedSnapshots = [{ name: quarantined }];
        module.snapshots.push({ name: damaged });
        settings.extension_settings.character_attachments.someone = [{ url: `/user/files/${attached}` }];
    });
    const backup = path.join(p.dirs.backups, 'settings_fixture_20270101-000000.json');
    fs.writeFileSync(backup, JSON.stringify({ rows: [{ name: backedUp }] }));
    assert.deepEqual(await p.tidy(), { deleted: 1, refused: null });
    for (const name of [quarantined, attached, damaged, backedUp]) assert.ok(p.files().includes(name), name);
    assert.ok(!p.files().includes(unused));
    fs.rmSync(backup);
    fs.mkdirSync(backup);
    await assertRefused(p, 'settings-backup-unreadable');
});

test('a list that changes between batches stops the rest', async t => {
    const p = await captured(t);
    const names = Array.from({ length: 6 }, (_, index) => p.leftover(`old-${index}`));
    const betweenBatches = () => p.edit(module => { module.lastCommit = 'another-device'; });
    assert.deepEqual(await p.tidy({ batchSize: 2, betweenBatches }), { deleted: 2, refused: 'snapshot-list-changed' });
    assert.equal(p.files().filter(name => names.includes(name)).length, 4);
});

test('a file that gains a mention between batches stays', async t => {
    const p = await captured(t);
    const names = Array.from({ length: 4 }, (_, index) => p.leftover(`old-${index}`));
    let kept;
    const betweenBatches = () => {
        kept ??= p.files().find(name => names.includes(name));
        p.edit(module => { module.quarantinedSnapshots = [{ name: kept }]; });
    };
    assert.deepEqual(await p.tidy({ batchSize: 2, betweenBatches }), { deleted: 3, refused: null });
    assert.ok(p.files().includes(kept));
});

test('two tidies at once delete each file once and nothing else', async t => {
    const p = await captured(t);
    for (let index = 0; index < 30; index++) p.leftover(`old-${index}`);
    const results = await Promise.all([p.tidy(), p.tidy()]);
    assert.deepEqual(results.map(result => result.refused), [null, null]);
    assert.equal(results[0].deleted + results[1].deleted, 30);
    assert.deepEqual(p.files(), p.rows().map(row => row.name).sort());
});
