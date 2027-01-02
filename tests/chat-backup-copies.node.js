import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture, png } from './roleplay-transactions-fixture.js';

const { commitSingleChatWrite, settleRoleplayPendingLocked } = await import('../src/roleplay-lifecycle.js');
const { withRoleplayAccount } = await import('../src/roleplay-store.js');
const { patchFor, savedMessageLines } = await import('./chat-patch-helpers.js');
const { roleplayBrowserHost, backupUncopiedChat } = await import('../src/endpoints/chats.js');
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

test('a copy an edit relies on lasts as long as one written by that edit', t => {
    const f = fixture(t);
    const chat = chatOf(f);
    const pass = clock(t, f);
    reply(chat, 'Good reply');
    pass(3600 * SECOND);
    for (let index = 0; index < 24; index++) fakeCopy(f, `chat_other_${stamp(index)}.jsonl`, { ageSeconds: 60 });
    edit(chat, 'Bad edit');
    for (let index = 0; index < 20; index++) {
        pass(20 * SECOND);
        reply(chatOf(f, `Other ${index}`), `Other reply ${index}`);
    }
    assert.ok(holds(f, 'Good reply'), 'saves in other chats do not push it out before their time');
});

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

/** Files matching `limited` share `room` bytes. Like a nearly full disk, it takes part of a write and refuses the next. */
function withDiskRoom(room, limited, operation) {
    const { openSync, writeSync } = fs;
    const open = new Map();
    let left = room;
    fs.openSync = (filename, ...rest) => {
        const descriptor = openSync(filename, ...rest);
        open.set(descriptor, String(filename));
        return descriptor;
    };
    fs.writeSync = (descriptor, data, ...rest) => {
        if (!limited(open.get(descriptor) ?? '')) return writeSync(descriptor, data, ...rest);
        const text = typeof data === 'string';
        const bytes = text ? Buffer.from(data, rest[1]) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        const offset = text ? 0 : rest[0] ?? 0;
        const length = text ? bytes.byteLength : rest[1] ?? bytes.byteLength - offset;
        if (length > 0 && left <= 0) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
        const written = writeSync(descriptor, bytes, offset, Math.min(length, left), text ? rest[0] : rest[2]);
        left -= written;
        return written;
    };
    try {
        return operation();
    } finally {
        Object.assign(fs, { openSync, writeSync });
    }
}

const contentsOf = f => Object.fromEntries(backupsOf(f).sort().map(name => [name, fs.readFileSync(path.join(f.scope.directories.backups, name), 'utf8')]));
const inBackups = f => filename => filename.startsWith(f.scope.directories.backups + path.sep);

/** A chat in an account whose regular copies already take all 25 places. */
function fullFolder(t) {
    const f = fixture(t);
    for (let index = 0; index < 25; index++) fakeCopy(f, `chat_nova_${stamp(index)}.jsonl`, { rows: [f.records[0], { mes: `Old ${index}` }] });
    return { f, chat: chatOf(f) };
}

/** What the page sends for an ordinary save: only the rows that changed. */
function patchSave(chat, change) {
    const records = readRows(chat.filename);
    change(records);
    return save(chat, () => {}, { records: undefined, patch: patchFor(savedMessageLines(chat.filename), records) });
}

for (const [label, change] of [
    ['an edit', chat => edit(chat, 'Bad edit')],
    ['an edit sent as a patch', chat => patchSave(chat, records => { records.at(-1).mes = 'Bad edit'; })],
    ['a deletion', chat => save(chat, records => records.pop())],
    ['a deletion sent as a patch', chat => patchSave(chat, records => records.pop())],
    ['a forced overwrite', chat => edit(chat, 'Wrong overwrite', { force: true })],
]) {
    test(`${label} is refused when its copy of the old text only partly fits on the disk`, t => {
        const size = fs.statSync(fullFolder(t).chat.filename).size;
        for (const room of [0, 1, size >> 1, size - 1]) {
            const { f, chat } = fullFolder(t);
            const copies = contentsOf(f);
            const before = fs.readFileSync(chat.filename, 'utf8');
            assert.throws(() => withDiskRoom(room, inBackups(f), () => change(chat)), `${room} bytes free`);
            assert.equal(fs.readFileSync(chat.filename, 'utf8'), before);
            assert.deepEqual(contentsOf(f), copies);
            assert.deepEqual(fs.readdirSync(f.scope.directories.backups).filter(name => name.endsWith('.tmp')), []);
        }
    });
}

for (const [label, add] of [
    ['a whole save', (chat, mes) => reply(chat, mes)],
    ['a patch', (chat, mes) => patchSave(chat, records => records.push({ name: 'Nova', is_user: false, mes }))],
]) {
    test(`a message added by ${label} is saved even when no backup fits on the disk`, t => {
        const { f, chat } = fullFolder(t);
        const pass = clock(t, f);
        const copies = contentsOf(f);
        for (const [index, pause] of [0, SECOND, 60 * SECOND].entries()) {
            pass(pause);
            for (const room of [0, 100]) {
                const mes = `Reply ${index} with ${room} bytes free`;
                withDiskRoom(room, inBackups(f), () => add(chat, mes));
                assert.equal(readRows(chat.filename).at(-1).mes, mes);
                assert.deepEqual(contentsOf(f), copies);
            }
        }
        // With room again, the text that had no copy is kept before anything replaces it.
        edit(chat, 'Bad edit');
        assert.ok(holds(f, 'Reply 2 with 100 bytes free'));
    });
}

test('an edit goes through on a full disk when a whole copy of the old text is already there', t => {
    const { f, chat } = fullFolder(t);
    reply(chat, 'Good reply');
    assert.ok(holds(f, 'Good reply'));
    withDiskRoom(0, inBackups(f), () => edit(chat, 'Edited'));
    assert.equal(readRows(chat.filename).at(-1).mes, 'Edited');
    assert.ok(holds(f, 'Good reply'));
});

test('wherever in a save the disk fills up, the chat comes back whole and no older copy is lost', t => {
    let refused = 0;
    for (let room = 0, done = false; !done; room += 400) {
        const { f, chat } = fullFolder(t);
        const copies = contentsOf(f);
        const before = readRows(chat.filename).slice(1).map(row => row.mes);
        try {
            withDiskRoom(room, filename => filename.startsWith(f.root + path.sep), () => edit(chat, 'Bad edit'));
            done = true;
        } catch {
            refused++;
        }
        // What the server does once there is room again, before it touches the account.
        withRoleplayAccount(f.scope, null, lease => settleRoleplayPendingLocked(lease, roleplayBrowserHost));
        const after = readRows(chat.filename).slice(1).map(row => row.mes);
        const applied = after.at(-1) === 'Bad edit';
        assert.deepEqual(after, applied ? [...before.slice(0, -1), 'Bad edit'] : before, `${room} bytes free`);
        if (applied) assert.ok(holds(f, before.at(-1)), `${room} bytes free`);
        const left = contentsOf(f);
        const gone = Object.keys(copies).filter(name => left[name] !== copies[name]).length;
        const added = Object.keys(left).filter(name => !copies[name]);
        // An older copy only makes way for a new one that is whole.
        assert.ok(gone <= added.length, `${room} bytes free`);
        for (const name of added) assert.doesNotThrow(() => readRows(path.join(f.scope.directories.backups, name)), name);
    }
    assert.ok(refused > 3, `${refused} saves ran out of room`);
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
    backupUncopiedChat(base, chat.locator);
    assert.equal(backupsOf(f).length, 1, 'A chat whose copy is up to date needs no other');
    reply(chat, 'Last reply');
    assert.equal(holds(f, 'Last reply'), false);
    backupUncopiedChat(base, chat.locator);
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
