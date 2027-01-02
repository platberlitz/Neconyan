import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';

const { commitSingleChatWrite } = await import('../src/roleplay-lifecycle.js');
const chats = await import('../src/endpoints/chats.js');
const { router: characterRouter } = await import('../src/endpoints/characters.js');
const { router: groupRouter } = await import('../src/endpoints/groups.js');
// A second instance keeps its own memory of the copies, so what it saved is unknown to the routes, as after a restart.
const beforeRestart = await import('../src/endpoints/chats.js?before-restart');

let operation = 0;

const readRows = filename => fs.readFileSync(filename, 'utf8').split('\n').filter(Boolean).map(row => JSON.parse(row));
const backupsOf = f => fs.readdirSync(f.scope.directories.backups).filter(name => name.startsWith('chat_')).sort();
const copiesWith = (f, text) => backupsOf(f).filter(name => readRows(path.join(f.scope.directories.backups, name)).some(row => row.mes === text));

function reply(f, mes, host) {
    const { accountId, dataEpoch, instanceId, revision, rawHash, locator } = f.source();
    return commitSingleChatWrite(f.scope, {
        operationKey: `delete-copies-${++operation}`, sourceKind: 'storage', mode: 'update', backup: { deferBackup: false },
        records: [...readRows(f.filename), { name: 'Nova', is_user: false, mes }],
        source: { kind: 'storage', accountId, dataEpoch, instanceId, revision, rawHash, locator, dependencies: [] },
    }, host);
}

/** Chats nobody touched for a day, which already had their copies and must not take up any more places. */
function addQuietChats(f, count) {
    const day = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const names = Array.from({ length: count }, (_, index) => `Quiet ${index}`);
    for (const name of names) {
        const filename = path.join(path.dirname(f.filename), `${name}.jsonl`);
        fs.writeFileSync(filename, f.records.map(row => JSON.stringify(row)).join('\n'));
        fs.utimesSync(filename, day, day);
    }
    if (f.locator.group) {
        fs.writeFileSync(path.join(f.scope.directories.groups, 'group.json'),
            JSON.stringify({ id: 'group', members: ['Nova.png'], chats: ['Source', ...names] }));
    }
}

async function serve(t, f) {
    const directories = { ...f.scope.directories, thumbnailsAvatar: path.join(f.root, 'thumbs'), thumbnailsAvatarMobile: path.join(f.root, 'thumbs-mobile') };
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => { request.user = { profile: { handle: f.scope.owner }, directories }; next(); });
    app.use('/api/characters', characterRouter);
    app.use('/api/groups', groupRouter);
    app.use('/api/chats', chats.router);
    const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    return async (route, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, disposal: 'for-good' }),
        });
        return { status: response.status, body: await response.text() };
    };
}

const deletions = [
    { name: 'a character with its chats', group: false, whole: 'characters/Nova.png', route: '/api/characters/delete', body: { avatar_url: 'Nova.png', delete_chats: true } },
    { name: 'a group', group: true, whole: 'groups/group.json', route: '/api/groups/delete', body: { id: 'group' } },
    { name: 'a character chat', group: false, route: '/api/chats/delete', body: { avatar_url: 'Nova.png', chatfile: 'Source.jsonl' } },
    { name: 'a group chat', group: true, route: '/api/chats/group/delete', body: { id: 'Source' } },
];

const assertDeleted = (f, { whole }) => {
    assert.equal(fs.existsSync(f.filename), false, 'the chat is gone');
    if (!whole) return;
    assert.equal(fs.existsSync(path.join(f.scope.directories.root, whole)), false, 'the card or group is gone');
    const folder = path.dirname(f.filename);
    assert.deepEqual(fs.existsSync(folder) ? fs.readdirSync(folder).filter(name => name.endsWith('.jsonl')) : [], [], 'no chat is left behind');
};

for (const deletion of deletions) {
    for (const [when, host] of [['in the same run', chats.roleplayBrowserHost], ['after a restart', beforeRestart.roleplayBrowserHost]]) {
        test(`deleting ${deletion.name} ${when} keeps the last text of a chat whose copy was skipped`, async t => {
            const f = fixture(t, deletion.group);
            addQuietChats(f, 30);
            const post = await serve(t, f);
            reply(f, 'First reply', host);
            reply(f, 'Last reply', host);
            const before = backupsOf(f);
            assert.deepEqual(copiesWith(f, 'Last reply'), [], 'the second save wrote no copy');

            const answer = await post(deletion.route, deletion.body);
            assert.equal(answer.status, 200, answer.body);
            assertDeleted(f, deletion);
            assert.equal(copiesWith(f, 'Last reply').length, 1);
            assert.equal(backupsOf(f).length, before.length + 1, 'the quiet chats took no place');

            const after = backupsOf(f);
            await post(deletion.route, deletion.body);
            assert.deepEqual(backupsOf(f), after, 'a repeated request adds nothing');
        });

        test(`deleting ${deletion.name} ${when} adds no copy when the last text already has one`, async t => {
            const f = fixture(t, deletion.group);
            addQuietChats(f, 30);
            const post = await serve(t, f);
            reply(f, 'Last reply', host);
            const before = backupsOf(f);
            assert.equal(copiesWith(f, 'Last reply').length, 1);

            const answer = await post(deletion.route, deletion.body);
            assert.equal(answer.status, 200, answer.body);
            assertDeleted(f, deletion);
            assert.deepEqual(backupsOf(f), before);
        });
    }

    test(`deleting ${deletion.name} finishes when the last copy cannot be written`, async t => {
        const f = fixture(t, deletion.group);
        addQuietChats(f, 3);
        const post = await serve(t, f);
        reply(f, 'First reply', chats.roleplayBrowserHost);
        reply(f, 'Last reply', chats.roleplayBrowserHost);
        const before = backupsOf(f);
        const statSync = fs.statSync;
        let cutOff = 0;
        const mock = t.mock.method(fs, 'statSync', (filename, ...rest) => {
            const stats = statSync(filename, ...rest);
            const name = path.basename(String(filename));
            if (stats && name.startsWith('chat_') && !before.includes(name)) {
                stats.size -= 1;
                cutOff++;
            }
            return stats;
        });

        const answer = await post(deletion.route, deletion.body);
        mock.mock.restore();
        assert.ok(cutOff > 0, 'a copy was tried');
        assert.equal(answer.status, 200, answer.body);
        assertDeleted(f, deletion);
        assert.deepEqual(backupsOf(f), before, 'the incomplete copy is gone and the older ones are kept');
    });
}

// A folder and a dangling link under a copy's name fail the way a damaged disk and a copy removed a moment ago do.
for (const [what, spoil] of [
    ['cannot be read', filename => fs.mkdirSync(filename)],
    ['has just been removed', filename => fs.symlinkSync(`${filename}.gone`, filename)],
]) {
    for (const deletion of deletions) {
        test(`deleting ${deletion.name} after a restart keeps its last text when an older copy ${what}`, async t => {
            const f = fixture(t, deletion.group);
            const post = await serve(t, f);
            reply(f, 'First reply', beforeRestart.roleplayBrowserHost);
            reply(f, 'Last reply', beforeRestart.roleplayBrowserHost);
            const spoiled = backupsOf(f)[0].replace(/_[0-9a-f-]+\.jsonl$/, '_00000000-0000-4000-8000-000000000000.jsonl');
            spoil(path.join(f.scope.directories.backups, spoiled));

            const answer = await post(deletion.route, deletion.body);
            assert.equal(answer.status, 200, answer.body);
            assertDeleted(f, deletion);
            const saved = backupsOf(f).filter(name => name !== spoiled)
                .filter(name => readRows(path.join(f.scope.directories.backups, name)).some(row => row.mes === 'Last reply'));
            assert.equal(saved.length, 1);
        });
    }
}
