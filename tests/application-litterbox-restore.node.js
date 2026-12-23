import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture, png } from './roleplay-transactions-fixture.js';
import { router as characterRouter } from '../src/endpoints/characters.js';
import { router as chatRouter } from '../src/endpoints/chats.js';
import { recoverLitterbox, router as litterboxRouter } from '../src/endpoints/litterbox.js';
import { write as writeCard } from '../src/character-card-parser.js';
import { acceptApplicationOperation, runOperation } from '../src/operations/jobs.js';
import { readOperation } from '../src/operations/store.js';
import '../src/operations/litterbox-restore.js';
import { getJob, recoverJobs, updateJob } from '../src/jobs/store.js';
import { readAllItems } from '../src/litterbox/store.js';
import { keyToEnv } from '../src/util.js';

const AVATAR = 'Nova.png';
const CHATS = 60;
const nameOf = index => `Chat ${String(index).padStart(2, '0')}`;

/** A character with sixty chats that has just gone to the Litterbox. */
async function trashed(t, owner, { tags = false } = {}) {
    const f = fixture(t, false, `litterbox-restore-${owner}`);
    const env = keyToEnv('litterbox.enabled');
    process.env[env] = 'true';
    t.after(() => { delete process.env[env]; });
    const { root } = f.scope.directories;
    const directories = { ...f.scope.directories, worlds: path.join(root, 'worlds'), thumbnailsAvatar: path.join(root, 'thumbs'), thumbnailsAvatarMobile: path.join(root, 'thumbs-mobile') };
    fs.mkdirSync(directories.worlds, { recursive: true });
    const base = { owner: f.scope.owner, directories };
    const fields = { name: 'Nova', description: 'Original', personality: '', scenario: '', first_mes: '', mes_example: '' };
    const card = path.join(directories.characters, AVATAR);
    fs.writeFileSync(card, writeCard(png, JSON.stringify({ ...fields, spec: 'chara_card_v2', spec_version: '2.0', data: { ...fields, extensions: {} } })));
    const folder = path.dirname(f.filename);
    fs.rmSync(f.filename);
    for (let i = 0; i < CHATS; i++) {
        fs.writeFileSync(path.join(folder, `${nameOf(i)}.jsonl`), [f.records[0], { name: 'User', is_user: true, mes: `Message ${i}` }].map(row => JSON.stringify(row)).join('\n'));
    }
    if (tags) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ tag_map: { [AVATAR]: ['tag-1'] } }));

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { profile: { handle: base.owner }, directories }; next(); });
    app.use('/api/characters', characterRouter);
    app.use('/api/chats', chatRouter);
    app.use('/api/litterbox', litterboxRouter);
    const listening = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    t.after(() => new Promise(resolve => { listening.closeAllConnections(); listening.close(resolve); }));
    const post = async (route, body = {}) => {
        const response = await fetch(`http://127.0.0.1:${listening.address().port}/api${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    };
    const { body: { litterbox } } = await post('/characters/delete', { avatar_url: AVATAR, delete_chats: true });
    assert.equal(fs.existsSync(card), false);
    const request = { user: { profile: { handle: base.owner }, directories }, get: () => undefined };
    const accept = key => acceptApplicationOperation(request, { key, kind: 'litterbox-restore', id: litterbox.id });
    const contextOf = (job, progress = async () => {}) => ({ ...base, job: getJob(directories, job.id), signal: new AbortController().signal, progress });
    const back = () => (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter(name => name.endsWith('.jsonl')).sort();
    return { base, directories, card, folder, post, litterbox, accept, contextOf, back, items: () => readAllItems(directories).items };
}

const all = Array.from({ length: CHATS }, (_, i) => `${nameOf(i)}.jsonl`);

test('a character with sixty chats comes back as a saved job, with other requests in between', async t => {
    const p = await trashed(t, 'whole', { tags: true });
    assert.equal(p.litterbox.large, true);
    assert.equal((await p.post('/litterbox/list')).body.items[0].large, true);
    const accepted = await p.accept('restore');
    const seen = [];
    let answered = 0;
    const started = performance.now();
    await runOperation(p.contextOf(accepted.job, async progress => {
        seen.push(progress);
        if (progress.completed === 30) {
            await p.post('/litterbox/settings/get');
            answered++;
        }
    }));
    t.diagnostic(`sixty chats in ${Math.round(performance.now() - started)} ms`);
    assert.equal(answered, 1);
    assert.equal(seen.at(-1).completed, seen.at(-1).total);
    assert.equal(seen[0].stage, 'Restoring Nova');
    assert.deepEqual(p.back(), all);
    assert.equal(fs.existsSync(p.card), true);
    const { state, result } = readOperation(p.base, 'restore');
    assert.equal(state, 'completed');
    assert.deepEqual([result.ok, result.id, result.name, result.linked.tags], [true, p.litterbox.id, 'Nova', ['tag-1']]);

    assert.equal(p.items().length, 1, 'it waits until the page has written the tags');
    assert.equal((await p.post('/litterbox/list')).body.total, 0);
    await p.post('/litterbox/restore/done', { id: p.litterbox.id });
    assert.equal(p.items().length, 0);
    const chat = await p.post('/chats/get', { avatar_url: AVATAR, ch_name: 'Nova', file_name: nameOf(42) });
    assert.equal(chat.body.at(-1).mes, 'Message 42');
});

test('a server that stops halfway goes on after the restart and repeats nothing', async t => {
    const p = await trashed(t, 'stopped');
    const accepted = await p.accept('restore');
    updateJob(p.directories, accepted.job.id, { state: 'running' });
    await assert.rejects(runOperation(p.contextOf(accepted.job, async ({ completed }) => {
        if (completed === 25) throw new Error('simulated process stop');
    })), /simulated process stop/);
    const halfway = p.back();
    assert.equal(halfway.length, 24, 'the card and 24 chats');
    const times = Object.fromEntries(halfway.map(name => [name, fs.statSync(path.join(p.folder, name)).ino]));

    recoverLitterbox(p.base);
    assert.equal(p.back().length, 24, 'recovery leaves the rest to the job');
    const { items: [row] } = (await p.post('/litterbox/list')).body;
    assert.equal(row.state, 'restoring');
    const refused = await p.post('/litterbox/delete', { id: row.id });
    assert.deepEqual([refused.status, refused.body.code], [409, 'LITTERBOX_RESTORING']);
    assert.deepEqual((await p.post('/litterbox/empty', { ids: [row.id] })).body, { ok: true, deleted: 0, kept: 1 });

    recoverJobs(p.directories);
    assert.equal(getJob(p.directories, accepted.job.id).state, 'queued', 'the restart queues it by itself');
    await runOperation(p.contextOf(accepted.job));
    assert.deepEqual(p.back(), all);
    for (const name of halfway) assert.equal(fs.statSync(path.join(p.folder, name)).ino, times[name], `${name} is not written again`);
    assert.equal(p.items().length, 0);
    assert.deepEqual(readOperation(p.base, 'restore').result.report, []);
});

test('a stop after the last step still gives the page its answer', async t => {
    const p = await trashed(t, 'answer');
    const accepted = await p.accept('restore');
    const rm = fs.rmSync;
    const mocked = t.mock.method(fs, 'rmSync', (target, ...rest) => {
        if (String(target).includes(`.purging-${p.litterbox.id}`)) throw new Error('simulated process stop');
        return rm(target, ...rest);
    });
    await assert.rejects(runOperation(p.contextOf(accepted.job)), /simulated process stop/);
    mocked.mock.restore();
    recoverLitterbox(p.base);
    assert.equal(p.items().length, 0);
    await runOperation(p.contextOf(accepted.job));
    const { state, result } = readOperation(p.base, 'restore');
    assert.deepEqual([state, result.name, result.ok], ['completed', 'Nova', true]);
    assert.deepEqual(p.back(), all);
});

test('a restore whose job is lost can be finished by asking again', async t => {
    const p = await trashed(t, 'lost');
    const accepted = await p.accept('restore');
    await assert.rejects(runOperation(p.contextOf(accepted.job, async ({ completed }) => {
        if (completed === 5) throw new Error('simulated process stop');
    })), /simulated process stop/);
    const answer = await p.post('/litterbox/restore', { id: p.litterbox.id });
    assert.equal(answer.status, 200);
    assert.deepEqual(p.back(), all);
    assert.equal(p.items().length, 0);
});

test('a refusal reaches the page before any job starts, with its code', async t => {
    const p = await trashed(t, 'refused');
    const request = { user: { profile: { handle: p.base.owner }, directories: p.directories }, get: () => undefined };
    await assert.rejects(acceptApplicationOperation(request, { key: 'gone', kind: 'litterbox-restore', id: '00000000-0000-4000-8000-000000000000' }),
        { code: 'LITTERBOX_ITEM_GONE' });
    await p.accept('restore');
    assert.equal(p.items()[0].manifest.state, 'committed', 'nothing has started yet');
});

test('two devices that restore the same item share the work', async t => {
    const p = await trashed(t, 'shared', { tags: true });
    const [first, second] = [await p.accept('first'), await p.accept('second')];
    await Promise.all([first, second].map(({ job }) => runOperation(p.contextOf(job))));
    assert.deepEqual(p.back(), all);
    for (const key of ['first', 'second']) assert.equal(readOperation(p.base, key).result.id, p.litterbox.id);
});
