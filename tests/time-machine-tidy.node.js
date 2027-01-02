import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';
import { loadPage } from './time-machine-page.js';

const { acceptApplicationOperation, runOperation } = await import('../src/operations/jobs.js');
await import('../src/operations/time-machine.js');
const { tidyTimeMachineFiles } = await import('../src/operations/time-machine-tidy.js');
const { getJob, updateJob } = await import('../src/jobs/store.js');
const { router } = await import('../src/endpoints/operations.js');
const { captureAccountImport } = await import('../src/operations/account-import.js');
const { admitOperation, finalizeOperation, readOperation } = await import('../src/operations/store.js');
const { hashOf, validateSnapshotPayload } = await import('../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/core.js');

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
        dirs, base, scope: f.scope, request, context, accept, settings, settingsPath, taken,
        now: taken + 30 * DAY,
        rows: () => settings().extension_settings[MODULE].snapshots,
        edit(change) {
            const next = settings();
            change(next.extension_settings[MODULE], next);
            fs.writeFileSync(settingsPath, JSON.stringify(next));
        },
        /** What an interrupted sweep leaves: the same content as a listed snapshot, under a name no list mentions. */
        leftover(label, ts = taken - DAY, change = {}) {
            const name = `cardtm_preset_${label}_${ts}_${TOKEN}.json`;
            const payload = p.open(p.rows().find(row => row.target === 'openai/Moon').name);
            fs.writeFileSync(path.join(dirs.files, name), JSON.stringify({ ...payload, ts, ...change }));
            return name;
        },
        open: name => JSON.parse(fs.readFileSync(path.join(dirs.files, name), 'utf8')),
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

/** Every distinct thing that any snapshot file on disk still holds. */
async function contents(p) {
    const held = new Set();
    for (const name of p.files().filter(name => name.startsWith('cardtm_'))) {
        const { kind, target, data, tags } = p.open(name);
        held.add(`${kind}:${target}:${await hashOf({ data, tags })}`);
    }
    return held;
}

for (const [label, lose] of [
    ['damaged', module => { module.snapshots = 'damaged'; }],
    ['emptied', module => { module.snapshots = []; }],
    ['lost with its whole section', (_module, settings) => { delete settings.extension_settings[MODULE]; }],
    ['replaced by another account\'s', module => {
        const name = `cardtm_preset_other_${Date.now()}_${TOKEN}.json`;
        module.snapshots = [{ id: name, name, kind: 'preset', target: 'openai/Other', label: 'Other', ts: Date.now(), size: 1, hash: null, url: `/user/files/${name}` }];
    }],
]) {
    test(`older versions survive a list that was ${label}, after the page has built a new one`, async t => {
        const p = await captured(t);
        const account = { base: p.base, settingsPath: p.settingsPath, now: () => p.now };
        fs.writeFileSync(path.join(p.dirs.openAI_Settings, 'Moon.json'), JSON.stringify({ temperature: 0.9, name: 'Moon' }));
        assert.deepEqual(await loadPage(account), { deleted: 0, refused: null });
        const before = await contents(p);
        const lost = p.rows().map(row => row.name);
        const onlyCopy = lost.find(name => p.open(name).target === 'openai/Moon' && p.open(name).data.temperature === 0.5);
        p.edit(lose);
        // No settings backup is left that could still name the old files.
        assert.deepEqual(fs.readdirSync(p.dirs.backups), []);
        for (let load = 0; load < 2; load++) {
            assert.equal((await loadPage(account)).refused, null);
            const rows = p.rows().map(row => row.name);
            assert.ok(rows.some(name => name.startsWith('cardtm_preset_openai-Moon_')), 'the page built a healthy list again');
            assert.ok(!rows.includes(onlyCopy), 'the new list does not know the old version');
            assert.ok(p.files().includes(onlyCopy));
            assert.deepEqual(await contents(p), before);
        }
        // The versions that the new sweep saved again are the ones that can go.
        assert.ok(lost.some(name => !p.files().includes(name)));
    });
}

const BUNDLED = new URL('../default/content/presets/', import.meta.url);
function bundledPresets(p) {
    for (const [key, folder] of [['openAI_Settings', 'openai'], ['textGen_Settings', 'textgen'], ['koboldAI_Settings', 'kobold'], ['novelAI_Settings', 'novel'],
        ['instruct', 'instruct'], ['context', 'context'], ['sysprompt', 'sysprompt'], ['reasoning', 'reasoning']]) {
        p.dirs[key] ??= path.join(p.dirs.root, folder);
        fs.cpSync(new URL(folder, BUNDLED), p.dirs[key], { recursive: true });
    }
}

for (const [label, options] of [
    ['before its list was ever saved', { saveProgress: false, closeAfter: 100 }],
    ['between two saves of its progress', { closeAfter: 50 }],
]) {
    test(`an interrupted first sweep stopped ${label} leaves only what was edited since, once the next one is complete`, async t => {
        const p = await captured(t);
        bundledPresets(p);
        const account = { base: p.base, settingsPath: p.settingsPath, now: () => p.now };
        const start = new Set(p.files());
        assert.equal(await loadPage(account, options), null);
        const listed = new Set(p.rows().map(row => row.name));
        const leftovers = p.files().filter(name => !start.has(name) && !listed.has(name));
        assert.equal(leftovers.length, options.saveProgress === false ? 100 : 10);
        // One preset was edited in between, so the interrupted sweep holds its only earlier version.
        const edited = leftovers.find(name => p.open(name).target.startsWith('openai/')) ?? leftovers[0];
        const { target, data } = p.open(edited);
        const [apiId, ...rest] = target.split('/');
        const key = { openai: 'openAI_Settings', textgenerationwebui: 'textGen_Settings', kobold: 'koboldAI_Settings', novel: 'novelAI_Settings' }[apiId] ?? apiId;
        const file = fs.readdirSync(p.dirs[key]).find(name => name === `${rest.join('/')}.json`
            || JSON.parse(fs.readFileSync(path.join(p.dirs[key], name), 'utf8')).name === rest.join('/'));
        fs.writeFileSync(path.join(p.dirs[key], file), JSON.stringify({ ...data, edited: true }));
        const before = await contents(p);
        assert.deepEqual(await loadPage(account), { deleted: leftovers.length - 1, refused: null });
        t.diagnostic(`${leftovers.length} leftovers, ${leftovers.length - 1} deleted, 1 kept because its preset was edited in between`);
        assert.deepEqual(p.files().filter(name => leftovers.includes(name)), [edited]);
        const after = await contents(p);
        for (const held of before) assert.ok(after.has(held), held);
        for (const row of p.rows()) await validateSnapshotPayload(row, p.open(row.name));
    });
}

test('a leftover stays unless a readable listed snapshot holds exactly the same', async t => {
    const p = await captured(t);
    const { data, hash } = p.open(p.leftover('twin'));
    const kept = [
        p.leftover('other-content', undefined, { data: { ...data, temperature: 0.1 }, hash: await hashOf({ data: { ...data, temperature: 0.1 } }) }),
        p.leftover('false-hash', undefined, { data: { ...data, temperature: 0.2 }, hash }),
        p.leftover('no-hash-other-content', undefined, { data: { ...data, temperature: 0.3 }, hash: undefined }),
        p.leftover('other-target', undefined, { target: 'openai/Gone' }),
        p.leftover('other-kind', undefined, { kind: 'lorebook' }),
        p.leftover('extra', undefined, { tags: ['mine'], hash: await hashOf({ data, tags: ['mine'] }) }),
        p.leftover('other-format', undefined, { format: 2 }),
    ];
    const cut = p.leftover('cut-off');
    fs.truncateSync(path.join(p.dirs.files, cut), 40);
    const before = p.files();
    assert.deepEqual(await p.tidy(), { deleted: 1, refused: null });
    assert.deepEqual(p.files(), before.filter(name => !name.includes('_twin_')));
    for (const name of [...kept, cut]) assert.ok(p.files().includes(name), name);
});

test('a leftover without a stored hash goes when its content is the same', async t => {
    const p = await captured(t);
    p.leftover('older-format', undefined, { hash: undefined });
    assert.deepEqual(await p.tidy(), { deleted: 1, refused: null });
});

for (const [label, harm] of [
    ['missing', filename => fs.rmSync(filename)],
    ['cut off', filename => fs.truncateSync(filename, 40)],
    ['changed', filename => fs.writeFileSync(filename, fs.readFileSync(filename, 'utf8').replace('0.5', '0.6'))],
    ['a link', filename => { fs.renameSync(filename, filename + '.moved'); fs.symlinkSync(filename + '.moved', filename); }],
]) {
    test(`a leftover stays when the listed file it repeats is ${label}`, async t => {
        const p = await captured(t);
        const old = p.leftover('old');
        harm(path.join(p.dirs.files, p.rows().find(row => row.target === 'openai/Moon').name));
        assert.deepEqual(await p.tidy(), { deleted: 0, refused: null });
        assert.ok(p.files().includes(old));
    });
    test(`a leftover stays when the listed file it repeats becomes ${label} between batches`, async t => {
        const p = await captured(t);
        for (let index = 0; index < 4; index++) p.leftover(`old-${index}`);
        const twin = path.join(p.dirs.files, p.rows().find(row => row.target === 'openai/Moon').name);
        let harmed = false;
        const betweenBatches = () => { if (!harmed) harm(twin); harmed = true; };
        assert.deepEqual(await p.tidy({ batchSize: 2, betweenBatches }), { deleted: 2, refused: null });
    });
}

test('a leftover stays when its twin leaves the list, or it is rewritten itself, between batches', async t => {
    const p = await captured(t);
    for (let index = 0; index < 6; index++) p.leftover(`old-${index}`);
    let step = 0;
    const betweenBatches = () => {
        if (step++ === 0) {
            const filename = path.join(p.dirs.files, p.files().find(name => name.includes('_old-')));
            fs.writeFileSync(filename, JSON.stringify({ ...JSON.parse(fs.readFileSync(filename, 'utf8')), data: { mine: true } }));
        } else {
            p.edit(module => { module.snapshots = module.snapshots.filter(row => row.target !== 'openai/Moon'); });
        }
    };
    assert.deepEqual(await p.tidy({ batchSize: 2, betweenBatches }), { deleted: 3, refused: null });
});

test('nothing goes while an import is unfinished, and what it lists afterwards opens', async t => {
    const p = await captured(t);
    // The imported account has the same version of Moon, so its file repeats a listed one until its own list arrives.
    const source = path.join(path.dirname(p.dirs.root), 'source');
    const ts = p.taken - 20 * DAY;
    const name = `cardtm_preset_Moon_${ts}_${TOKEN}.json`;
    fs.mkdirSync(path.join(source, 'user/files'), { recursive: true });
    fs.mkdirSync(path.join(source, 'characters'), { recursive: true });
    const payload = { ...p.open(p.rows().find(row => row.target === 'openai/Moon').name), ts };
    fs.writeFileSync(path.join(source, 'user/files', name), JSON.stringify(payload));
    for (let index = 10; index < 40; index++) fs.writeFileSync(path.join(source, 'user/files', `z-${index}.txt`), 'x');
    const row = { id: name, name, kind: 'preset', target: 'openai/Moon', label: 'Moon', ts, size: 10, hash: payload.hash, url: `/user/files/${name}` };
    fs.writeFileSync(path.join(source, 'settings.json'), JSON.stringify({ extension_settings: { [MODULE]: { lastCommit: 'imported', snapshots: [row] } } }));
    const input = { mode: 'folder', path: source };
    const plan = await captureAccountImport(p.base, p.scope, input, { defaults: { directories: [], files: [] } });
    const { job } = admitOperation(p.base, p.scope, { key: 'import', kind: 'account-import', input, plan, label: 'Import', applyTarget: { kind: 'account', id: 'import' } });
    finalizeOperation({ ...p.base, job });
    await assertRefused(p, 'account-import-unfinished');
    await assert.rejects(runOperation(p.context(job), { afterImportPublication: ({ relative }) => {
        if (relative === 'user/files/z-30.txt') throw new Error('stopped');
    } }), /stopped/);
    assert.ok(p.files().includes(name));
    for (const state of ['running', 'interrupted', 'failed', 'cancelled']) {
        updateJob(p.dirs, job.id, current => ({ ...current, state }));
        await assertRefused(p, 'account-import-unfinished');
    }
    updateJob(p.dirs, job.id, current => ({ ...current, state: 'running' }));
    await runOperation(p.context(job));
    assert.equal(readOperation(p.base, 'import').state, 'completed');
    assert.ok(p.rows().some(item => item.name === name));
    await p.tidy();
    await validateSnapshotPayload(row, p.open(name));
});

test('a failed capture that can still be finished holds everything back', async t => {
    const p = await captured(t);
    p.leftover('old');
    fs.writeFileSync(path.join(p.dirs.openAI_Settings, 'Comet.json'), JSON.stringify({ temperature: 1 }));
    const { job } = await p.accept('second');
    await assert.rejects(runOperation(p.context(job), { afterTimeMachineIndex: () => { throw new Error('stopped'); } }), /stopped/);
    updateJob(p.dirs, job.id, current => ({ ...current, state: 'failed' }));
    await assertRefused(p, 'snapshot-capture-unfinished');
});

test('a file copied in with its old date counts as new', async t => {
    const p = await captured(t);
    const old = p.leftover('old', p.taken - 30 * DAY);
    fs.utimesSync(path.join(p.dirs.files, old), (p.taken - 30 * DAY) / 1000, (p.taken - 30 * DAY) / 1000);
    p.now = p.taken + 6 * DAY;
    assert.deepEqual(await p.tidy(), { deleted: 0, refused: null });
    assert.ok(p.files().includes(old));
    p.now = p.taken + 8 * DAY;
    assert.deepEqual(await p.tidy(), { deleted: 1, refused: null });
});
