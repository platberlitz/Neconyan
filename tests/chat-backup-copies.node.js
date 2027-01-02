import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture, png } from './roleplay-transactions-fixture.js';

const { commitSingleChatWrite } = await import('../src/roleplay-lifecycle.js');
const { roleplayBrowserHost, backupChatBeforeDelete } = await import('../src/endpoints/chats.js');
const { captureRoleplaySource } = await import('../src/generation/roleplay-source.js');
const { write: writeCard } = await import('../src/character-card-parser.js');

const SECOND = 1000;
let operation = 0;

const readRows = filename => fs.readFileSync(filename, 'utf8').split('\n').filter(Boolean).map(row => JSON.parse(row));
const backupsOf = f => fs.readdirSync(f.scope.directories.backups).filter(name => name.startsWith('chat_'));
const ofKind = (f, prefix) => backupsOf(f).filter(name => name.startsWith(prefix));
const textsOf = (f, name) => {
    try {
        return readRows(path.join(f.scope.directories.backups, name)).slice(1).map(row => row.mes);
    } catch {
        return [];
    }
};
const holds = (f, text) => backupsOf(f).some(name => textsOf(f, name).includes(text));

/** A chat of a character, the first one of the fixture unless told otherwise. */
function chatOf(f, chat = 'Source', avatar = 'Nova.png') {
    const locator = { group: false, chat, avatar };
    const filename = path.join(f.scope.directories.chats, path.parse(avatar).name, `${chat}.jsonl`);
    if (!fs.existsSync(filename)) {
        fs.mkdirSync(path.dirname(filename), { recursive: true });
        fs.writeFileSync(filename, f.records.map(row => JSON.stringify(row)).join('\n'));
    }
    return { f, locator, filename };
}

function save(chat, change, extra = {}) {
    const { accountId, dataEpoch, instanceId, revision, rawHash, locator } = captureRoleplaySource(chat.f.scope, { locator: chat.locator });
    const records = readRows(chat.filename);
    change(records);
    return commitSingleChatWrite(chat.f.scope, {
        operationKey: `copies-${++operation}`, sourceKind: 'storage', mode: 'update', records, backup: { deferBackup: false },
        source: { kind: 'storage', accountId, dataEpoch, instanceId, revision, rawHash, locator, dependencies: [] }, ...extra,
    }, roleplayBrowserHost);
}

const reply = (chat, mes) => save(chat, records => records.push({ name: 'Nova', is_user: false, mes }));
const edit = (chat, mes, extra) => save(chat, records => { records.at(-1).mes = mes; }, extra);

function shiftDates(f, milliseconds) {
    for (const name of backupsOf(f)) {
        const filename = path.join(f.scope.directories.backups, name);
        const date = new Date(fs.statSync(filename).mtimeMs + milliseconds);
        fs.utimesSync(filename, date, date);
    }
}

/** Lets time pass: the copies get older and the process's own clock moves on. */
function clock(t, f) {
    const now = performance.now.bind(performance);
    let offset = 0;
    t.mock.method(performance, 'now', () => now() + offset);
    return milliseconds => {
        offset += milliseconds;
        shiftDates(f, -milliseconds);
    };
}

function fakeCopy(f, name, { ageSeconds = 3600, rows = f.records } = {}) {
    const filename = path.join(f.scope.directories.backups, name);
    fs.writeFileSync(filename, rows.map(row => JSON.stringify(row)).join('\n'));
    const date = new Date(Date.now() - ageSeconds * SECOND);
    fs.utimesSync(filename, date, date);
    return name;
}

const stamp = index => `20260101-${String(index).padStart(6, '0')}_00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

test('a reply saved without its own copy survives a later bad edit and the quick edits after it', t => {
    const f = fixture(t);
    const pass = clock(t, f);
    const chat = chatOf(f);
    reply(chat, 'First reply');
    pass(8 * SECOND);
    reply(chat, 'Good reply');
    assert.equal(holds(f, 'Good reply'), false, 'The reply is too recent to get a copy of its own');
    pass(60 * SECOND);
    edit(chat, 'Bad edit');
    for (const mes of ['Quick edit 1', 'Quick edit 2', 'Quick edit 3', 'Quick edit 4', 'Quick edit 5']) {
        pass(SECOND);
        edit(chat, mes);
        assert.ok(holds(f, 'Good reply'), mes);
    }
    assert.ok(['Quick edit 2', 'Quick edit 3', 'Quick edit 4'].every(mes => holds(f, mes)), 'The last three steps are kept');
});

test('bursts in another chat of the same character do not push that reply out', t => {
    const f = fixture(t);
    const pass = clock(t, f);
    const [chat, other] = [chatOf(f), chatOf(f, 'Second')];
    reply(chat, 'First reply');
    pass(8 * SECOND);
    reply(chat, 'Good reply');
    pass(60 * SECOND);
    edit(chat, 'Bad edit');
    reply(other, 'Other good reply');
    for (let index = 0; index < 6; index++) {
        pass(SECOND);
        edit(chat, `Edit ${index}`);
        edit(other, `Other edit ${index}`);
        assert.ok(holds(f, 'Good reply') && holds(f, 'Other good reply'), `step ${index}`);
    }
});

test('the copy a save relies on is not trimmed by that save when the limit is full', t => {
    const f = fixture(t);
    const chat = chatOf(f);
    const pass = clock(t, f);
    reply(chat, 'Good reply');
    const [relied] = ofKind(f, 'chat_nova_');
    pass(7200 * SECOND);
    for (let index = 0; index < 24; index++) fakeCopy(f, `chat_other_${stamp(index)}.jsonl`);
    edit(chat, 'Bad edit');
    assert.ok(backupsOf(f).includes(relied), 'The oldest copy of all is the one holding the replaced text');
    assert.ok(holds(f, 'Bad edit'));
    assert.equal(backupsOf(f).length, 25);
    assert.equal(ofKind(f, 'chat_pre_write_').length, 0);
});

test('the spacing of copies belongs to one chat file', t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.characters, 'Nova1.png'), writeCard(png, JSON.stringify({ name: 'Nova', description: 'Namesake' })));
    const chats = [chatOf(f), chatOf(f, 'Second'), chatOf(f, 'Source', 'Nova1.png')];
    chats.forEach((chat, index) => {
        reply(chat, `Reply ${index}`);
        assert.ok(holds(f, `Reply ${index}`), 'A recent copy of another chat does not count');
        edit(chat, `Edit ${index}`);
        assert.ok(holds(f, `Reply ${index}`));
    });
});

for (const [name, shift] of [['back', 3600], ['forward', -86400]]) {
    test(`a system clock set ${name} leads to more copies, never to a missing one`, t => {
        const f = fixture(t);
        const chat = chatOf(f);
        reply(chat, 'Good reply');
        for (let index = 0; index < 24; index++) fakeCopy(f, `chat_other_${stamp(index)}.jsonl`, { ageSeconds: 1 });
        shiftDates(f, shift * SECOND);
        edit(chat, 'Edit 1');
        assert.ok(holds(f, 'Good reply') && holds(f, 'Edit 1'));
        edit(chat, 'Edit 2');
        assert.ok(holds(f, 'Edit 1'));
    });
}

test('a cut-off newest copy never counts as the old text', t => {
    const f = fixture(t);
    const chat = chatOf(f);
    reply(chat, 'Good reply');
    const filename = path.join(f.scope.directories.backups, ofKind(f, 'chat_nova_')[0]);
    fs.truncateSync(filename, fs.statSync(filename).size - 20);
    edit(chat, 'Bad edit');
    assert.ok(holds(f, 'Good reply'));
});

test('a copy that was not written completely refuses the save and removes nothing', t => {
    const f = fixture(t);
    const chat = chatOf(f);
    for (let index = 0; index < 25; index++) fakeCopy(f, `chat_nova_${stamp(index)}.jsonl`, { rows: [f.records[0], { mes: `Old ${index}` }] });
    const before = backupsOf(f);
    const chatBefore = fs.readFileSync(chat.filename);
    const statSync = fs.statSync;
    const mock = t.mock.method(fs, 'statSync', (filename, ...rest) => {
        const stats = statSync(filename, ...rest);
        const name = path.basename(String(filename));
        if (stats && name.startsWith('chat_nova_') && !before.includes(name)) stats.size -= 1;
        return stats;
    });
    assert.throws(() => edit(chat, 'Bad edit'));
    mock.mock.restore();
    assert.deepEqual(backupsOf(f).sort(), before.sort());
    assert.deepEqual(fs.readFileSync(chat.filename), chatBefore);
});

test('a forced overwrite keeps exactly one copy of the old text', t => {
    const f = fixture(t);
    const chat = chatOf(f);
    edit(chat, 'Wrong overwrite', { force: true });
    assert.equal(ofKind(f, 'chat_forced_overwrite_').length, 1);
    assert.equal(ofKind(f, 'chat_pre_write_').length, 0);
    assert.ok(textsOf(f, ofKind(f, 'chat_forced_overwrite_')[0]).includes('Answer'));
});

test('trimming one name leaves names that start the same way and unclear files alone', t => {
    const f = fixture(t);
    const chat = chatOf(f);
    const others = [0, 1, 2].map(index => fakeCopy(f, `chat_pre_write_nova_2_${stamp(index)}.jsonl`));
    others.push(fakeCopy(f, 'chat_pre_write_nova_notes.jsonl'));
    reply(chat, 'Good reply');
    for (let index = 0; index < 6; index++) edit(chat, `Edit ${index}`);
    const kept = ofKind(f, 'chat_pre_write_');
    assert.ok(others.every(name => kept.includes(name)));
    assert.equal(kept.length, others.length + 3);
});

test('the final text of a chat is copied before it is deleted for good', t => {
    const f = fixture(t);
    const chat = chatOf(f);
    reply(chat, 'First reply');
    const base = { owner: f.scope.owner, directories: f.scope.directories };
    backupChatBeforeDelete(base, chat.locator, { onlyIfBehind: true });
    assert.equal(backupsOf(f).length, 1, 'A chat whose copy is up to date needs no other');
    reply(chat, 'Last reply');
    assert.equal(holds(f, 'Last reply'), false);
    backupChatBeforeDelete(base, chat.locator, { onlyIfBehind: true });
    assert.ok(holds(f, 'Last reply'));
});

// The limits are read once at start-up, so each setting gets a process of its own.
const scenario = process.env.CHAT_BACKUP_COPIES_SCENARIO;
if (!scenario) {
    const run = (name, settings) => {
        const env = { ...process.env, CHAT_BACKUP_COPIES_SCENARIO: name, ...settings };
        delete env.NODE_TEST_CONTEXT;
        const result = spawnSync(process.execPath, ['--test-name-pattern', `^setting: ${name}$`, fileURLToPath(import.meta.url)], { env, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.match(result.stdout, /pass 1\b/);
    };
    test('throttleInterval 0 copies every save', () => run('no spacing', { SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL: '0' }));
    test('a much higher throttleInterval does not widen the gap', () => run('wide spacing', { SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL: '3600000' }));
    test('backups switched off write nothing and still save', () => run('switched off', { SILLYTAVERN_BACKUPS_CHAT_ENABLED: 'false' }));
    test('a limit of one copy still keeps the replaced text', () => run('one copy', { SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS: '1' }));
    test('a small limit per name leaves names that start the same way alone', () => run('small name limit', { SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS: '2' }));
} else {
    test(`setting: ${scenario}`, t => {
        const f = fixture(t);
        const chat = chatOf(f);
        const pass = clock(t, f);
        if (scenario === 'no spacing') {
            const texts = ['Reply', 'Edit 1', 'Edit 2', 'Edit 3', 'Edit 4', 'Edit 5'];
            reply(chat, texts[0]);
            texts.slice(1).forEach(mes => edit(chat, mes));
            assert.ok(texts.every(mes => holds(f, mes)));
        } else if (scenario === 'wide spacing') {
            reply(chat, 'Reply 1');
            pass(11 * SECOND);
            reply(chat, 'Reply 2');
            assert.ok(holds(f, 'Reply 2'));
        } else if (scenario === 'switched off') {
            reply(chat, 'Reply');
            edit(chat, 'Edit');
            assert.equal(readRows(chat.filename).at(-1).mes, 'Edit');
            assert.equal(backupsOf(f).length, 0);
        } else if (scenario === 'one copy') {
            reply(chat, 'Reply');
            pass(60 * SECOND);
            edit(chat, 'Edit');
            assert.ok(holds(f, 'Reply'));
        } else {
            const others = [0, 1, 2, 3].map(index => fakeCopy(f, `chat_nova_2_${stamp(index)}.jsonl`));
            for (const mes of ['Reply', 'Edit 1', 'Edit 2', 'Edit 3']) {
                (mes === 'Reply' ? reply : edit)(chat, mes);
                pass(60 * SECOND);
            }
            const kept = ofKind(f, 'chat_nova_');
            assert.ok(others.every(name => kept.includes(name)));
            assert.equal(kept.length, others.length + 2);
        }
    });
}
