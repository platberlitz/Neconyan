import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';

const { commitSingleChatWrite } = await import('../src/roleplay-lifecycle.js');
const { readRoleplayAccount, roleplayPathKey } = await import('../src/roleplay-store.js');
const { readAllItems } = await import('../src/litterbox/store.js');
const { router: litterboxRouter } = await import('../src/endpoints/litterbox.js');
const { captureRoleplaySource } = await import('../src/generation/roleplay-source.js');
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
    app.use('/api/litterbox', litterboxRouter);
    const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    return async (route, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disposal: 'for-good', ...body }),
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

// Names that are freed and taken again, and chats that moved before they went.
const LATER = 12_000;
// Without a choice a delete goes to the Litterbox.
const LITTERBOX = null;

/** Lets time pass for everything on disk and for the clock of this process. */
function timeMachine(t, f) {
    const now = performance.now.bind(performance);
    let offset = 0;
    t.mock.method(performance, 'now', () => now() + offset);
    return () => {
        offset += LATER;
        for (const folder of [f.scope.directories.backups, path.dirname(f.filename)]) {
            for (const name of fs.readdirSync(folder).filter(file => file.endsWith('.jsonl'))) {
                const filename = path.join(folder, name);
                const date = new Date(fs.statSync(filename).mtimeMs - LATER);
                fs.utimesSync(filename, date, date);
            }
        }
    };
}

const at = (f, chat, avatar = f.locator.avatar) => ({ ...f, locator: { ...f.locator, chat, ...(avatar ? { avatar } : {}) },
    filename: path.join(f.locator.group ? path.dirname(f.filename) : path.join(f.scope.directories.chats, path.parse(avatar).name), `${chat}.jsonl`) });
const replyIn = (chat, mes, host = chats.roleplayBrowserHost) => {
    const { accountId, dataEpoch, instanceId, revision, rawHash, locator } = captureRoleplaySource(chat.scope,
        { locator: chat.locator, ...(chat.locator.group ? { groupId: 'group' } : {}) });
    return commitSingleChatWrite(chat.scope, {
        operationKey: `delete-copies-${++operation}`, sourceKind: 'storage', mode: 'update', backup: { deferBackup: false },
        records: [...readRows(chat.filename), { name: 'Nova', is_user: false, mes }],
        source: { kind: 'storage', accountId, dataEpoch, instanceId, revision, rawHash, locator, dependencies: [] },
    }, host);
};
const rename = (post, f, from, to, chatIdHash = 1234567) => post('/api/chats/rename', { is_group: Boolean(f.locator.group), avatar_url: f.locator.avatar,
    original_file: `${from}.jsonl`, renamed_file: `${to}.jsonl`, ...(chatIdHash ? { chat_id_hash: chatIdHash } : {}) });
const removeChat = (post, f, chat, disposal = 'for-good') => f.locator.group ? post('/api/chats/group/delete', { id: chat, disposal })
    : post('/api/chats/delete', { avatar_url: f.locator.avatar, chatfile: `${chat}.jsonl`, disposal });
const ok = async answer => { const { status, body } = await answer; assert.equal(status, 200, body); return body; };

for (const group of [false, true]) {
    const kind = group ? 'group' : 'character';
    for (const [when, host] of [['in the same run', chats.roleplayBrowserHost], ['after a restart', beforeRestart.roleplayBrowserHost]]) {
        test(`a ${kind} chat renamed and then deleted ${when} keeps its last text`, async t => {
            const f = fixture(t, group);
            const later = timeMachine(t, f);
            const post = await serve(t, f);
            replyIn(f, 'First reply', host);
            replyIn(f, 'Last reply', host);
            assert.deepEqual(copiesWith(f, 'Last reply'), []);
            later();
            await ok(rename(post, f, 'Source', 'Trip'));
            later();
            await ok(removeChat(post, f, 'Trip'));
            assert.equal(copiesWith(f, 'Last reply').length, 1, 'once, although the rename changed the first line');
        });
    }

    test(`a ${kind} chat that has its copy takes no other place when it is renamed and deleted`, async t => {
        const f = fixture(t, group);
        const later = timeMachine(t, f);
        const post = await serve(t, f);
        replyIn(f, 'Only reply');
        const before = backupsOf(f);
        later();
        await ok(rename(post, f, 'Source', 'Trip'));
        await ok(removeChat(post, f, 'Trip'));
        assert.deepEqual(backupsOf(f), before);
    });

    const ways = {
        'deleted for good': (post, f) => removeChat(post, f, 'Trip'),
        'moved to the Litterbox': (post, f) => removeChat(post, f, 'Trip', LITTERBOX),
        'renamed away': (post, f) => rename(post, f, 'Trip', 'Away', null),
    };
    for (const [way, free] of Object.entries(ways)) {
        test(`a ${kind} chat under a name that was ${way} keeps its own last text`, async t => {
            const f = fixture(t, group);
            const post = await serve(t, f);
            const trip = at(f, 'Trip');
            // It has the identity a rename would otherwise add first, so the rename does not touch its text.
            const [header, ...messages] = f.records;
            fs.writeFileSync(trip.filename, [{ ...header, chat_metadata: { ...header.chat_metadata, chat_id_hash: 7654321 } }, ...messages].map(row => JSON.stringify(row)).join('\n'));
            if (group) fs.writeFileSync(path.join(f.scope.directories.groups, 'group.json'), JSON.stringify({ id: 'group', members: ['Nova.png'], chats: ['Source', 'Trip'] }));
            replyIn(trip, 'Reply in the first Trip');
            await ok(free(post, f));
            assert.equal(fs.existsSync(trip.filename), false);
            replyIn(f, 'First reply');
            replyIn(f, 'Last reply');
            await ok(rename(post, f, 'Source', 'Trip'));
            await ok(removeChat(post, f, 'Trip'));
            assert.equal(copiesWith(f, 'Last reply').length, 1);
        });
    }
}

test('a chat restored from the Litterbox under a name used in between keeps its own last text', async t => {
    const f = fixture(t);
    const post = await serve(t, f);
    replyIn(f, 'First reply');
    replyIn(f, 'Last reply');
    await ok(removeChat(post, f, 'Source', LITTERBOX));
    const [item] = readAllItems(f.scope.directories).items;
    const account = readRoleplayAccount(f.scope);
    commitSingleChatWrite(f.scope, {
        operationKey: 'chat-in-between', mode: 'create', sourceKind: 'storage', destination: f.locator,
        expectedVacancy: account.paths[roleplayPathKey(account, 'chat', f.locator)].generation,
        records: [{ user_name: 'User', character_name: 'Nova', chat_metadata: {} }, { name: 'User', is_user: true, mes: 'In between' }],
        backup: { deferBackup: false },
    }, chats.roleplayBrowserHost);
    await ok(removeChat(post, f, 'Source'));
    const restored = JSON.parse(await ok(post('/api/litterbox/restore', { id: item.id })));
    assert.equal(restored.name, 'Source');
    await ok(removeChat(post, f, 'Source'));
    assert.equal(copiesWith(f, 'Last reply').length, 1);
});

test('a chat moved to the Litterbox leaves its last text in the backups', async t => {
    const f = fixture(t);
    const post = await serve(t, f);
    replyIn(f, 'First reply');
    replyIn(f, 'Last reply');
    await ok(removeChat(post, f, 'Source', LITTERBOX));
    assert.equal(copiesWith(f, 'Last reply').length, 1);
});

test('a renamed character keeps the last text of a chat that is deleted afterwards', async t => {
    const f = fixture(t);
    const later = timeMachine(t, f);
    const post = await serve(t, f);
    replyIn(f, 'First reply');
    replyIn(f, 'Last reply');
    later();
    const { avatar } = JSON.parse(await ok(post('/api/characters/rename', { avatar_url: 'Nova.png', new_name: 'Stella' })));
    await ok(post('/api/chats/delete', { avatar_url: avatar, chatfile: 'Source.jsonl' }));
    assert.equal(copiesWith(f, 'Last reply').length, 1);
});
