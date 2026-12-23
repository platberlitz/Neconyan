import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { A, B, C, KEY, isScheduleOnly, seedA0 } from './conversation-delete-helpers.js';
import { keyToEnv } from '../src/util.js';

const { router: characterRouter } = await import('../src/endpoints/characters.js');
const { router: conversationRouter } = await import('../src/endpoints/neconyan-conversation.js');
const { recoverLitterbox, router: litterboxRouter } = await import('../src/endpoints/litterbox.js');
const { scanConversationAutonomy } = await import('../src/generation/conversation-worker.js');
const { listItems } = await import('../src/litterbox/store.js');
const { selectConversationIdleMessage, selectConversationScheduledMessage, selectNextConversationThreadAutomation, restartConversationAutomation } = await import('../src/generation/conversation-auto-policy.js');

const HOUR = 3_600_000;

async function prepared(t, { enabled = true } = {}) {
    const seed = await seedA0(t);
    const { owner } = seed;
    const directories = {
        ...seed.directories,
        thumbnailsAvatar: path.join(seed.directories.root, 'thumbs'), thumbnailsAvatarMobile: path.join(seed.directories.root, 'thumbs-mobile'),
    };
    if (enabled) process.env[keyToEnv('litterbox.enabled')] = 'true';
    const app = express();
    app.use(express.json({ limit: '20mb' }));
    app.use((request, _response, next) => { request.user = { directories, profile: { handle: owner } }; next(); });
    app.use('/api/neconyan-conversation', conversationRouter);
    app.use('/api/characters', characterRouter);
    app.use('/api/litterbox', litterboxRouter);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => { delete process.env[keyToEnv('litterbox.enabled')]; server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const post = async (url, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${url}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const text = await response.text();
        let data = null;
        try { data = JSON.parse(text); } catch { /* Plain status text. */ }
        return { status: response.status, body: data };
    };
    const settingsPath = path.join(directories.root, 'settings.json');
    const edit = mutate => {
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        mutate(settings.extension_settings.neconyan_conversation, settings);
        settings._version = (settings._version || 0) + 1;
        fs.writeFileSync(settingsPath, JSON.stringify(settings));
    };
    return {
        ...seed, directories, post, edit, settingsPath,
        base: { owner, directories },
        items: () => listItems(directories, {}).items,
        folders: () => { try { return fs.readdirSync(path.join(directories.root, 'litterbox', 'items')); } catch { return []; } },
        remove: (avatar, extra = {}) => post('neconyan-conversation/thread/delete', { avatar_url: avatar, avatar, ...extra }),
        removeGroup: (groupId, extra = {}) => post('neconyan-conversation/group/delete', { groupId, group_id: groupId, ...extra }),
        restore: id => post('litterbox/restore', { id }),
        scan: async (now = Date.now()) => (await scanConversationAutonomy({ owners: [owner], directoriesFor: () => directories, now })).accepted,
    };
}

const texts = record => {
    const all = Object.values(record.branches).flatMap(branch => branch.messages.map(message => message.mes));
    assert.ok(all.length && all.every(text => typeof text === 'string' && text));
    return all;
};
const reminder = (id, extra = {}) => ({ id, avatar: A, groupId: '', personaId: '', branchId: 'main', triggerAt: Date.now() + HOUR, text: id, fired: false, createdAt: 1, ...extra });
const thread = text => ({ activeBranchId: 'main', settings: { enabled: true }, branches: { main: { id: 'main', name: 'Main', createdAt: 1, messages: [{ id: text, role: 'user', mes: text, timestamp: 1 }] } } });

test('a deleted DM waits in the Litterbox and comes back with its messages, settings and memory', async t => {
    const p = await prepared(t);
    const before = p.disk().characters[A];
    const deleted = await p.remove(A);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.litterbox.kind, 'conversation-dm');
    assert.ok(isScheduleOnly(p.disk().characters[A]));
    const [row] = p.items();
    assert.equal(row.counts.messages, 1);
    assert.equal(row.counts.branches, 1);
    const restored = await p.restore(row.id);
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.deepEqual(restored.body.report, []);
    const after = p.disk().characters[A];
    assert.deepEqual(texts(after), texts(before));
    assert.deepEqual(after.settings, before.settings);
    assert.equal(after.memorySummary, before.memorySummary);
    assert.deepEqual(after.schedule, before.schedule);
    assert.deepEqual(restored.body.conversation.scope.keys, [A]);
    assert.equal(restored.body.conversation.version, JSON.parse(fs.readFileSync(p.settingsPath, 'utf8'))._version);
    assert.ok(restored.body.conversation.store.characters[A]);
    assert.deepEqual(p.folders(), []);
});

test('a DM without a schedule comes back to its empty place', async t => {
    const p = await prepared(t);
    const before = p.disk().characters[C];
    await p.remove(C);
    assert.equal(p.disk().characters[C], undefined);
    await p.restore(p.items()[0].id);
    assert.deepEqual(texts(p.disk().characters[C]), texts(before));
});

test('a schedule changed since the delete is kept', async t => {
    const p = await prepared(t);
    await p.remove(A);
    p.edit(store => { store.characters[A].schedule.generatedAt = 99; });
    await p.restore(p.items()[0].id);
    assert.equal(p.disk().characters[A].schedule.generatedAt, 99);
    assert.equal(texts(p.disk().characters[A]).length, 1);
});

test('a DM started since the delete keeps its place and gets the old branches beside it', async t => {
    const p = await prepared(t);
    p.edit(store => { store.reminders.push(reminder('later', { avatar: C })); });
    const old = texts(p.disk().characters[C]);
    await p.remove(C);
    p.edit(store => { store.characters[C] = { ...thread('new'), settings: { enabled: false } }; });
    const { body } = await p.restore(p.items()[0].id);
    assert.deepEqual(body.report, [{ code: 'conversation-merged' }]);
    const record = p.disk().characters[C];
    assert.equal(record.activeBranchId, 'main');
    assert.equal(record.settings.enabled, false);
    assert.deepEqual(record.branches.main.messages.map(message => message.mes), ['new']);
    const added = Object.values(record.branches).find(branch => branch.id !== 'main');
    assert.match(added.name, / \(restored\)$/);
    assert.deepEqual(added.messages.map(message => message.mes), old);
    assert.equal(p.disk().reminders.find(({ id }) => id === 'later').branchId, added.id);
});

test('future reminders come back, overdue ones are dropped and counted', async t => {
    const p = await prepared(t);
    p.edit(store => { store.reminders.push(reminder('soon'), reminder('past-1'), reminder('past-2')); });
    await p.remove(A);
    assert.deepEqual(p.disk().reminders, []);
    const [row] = p.items();
    const file = path.join(p.directories.root, 'litterbox', 'items', row.id);
    assert.ok(fs.existsSync(path.join(file, 'payload', 'conversation', 'threads.json')));
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * HOUR });
    const late = await p.restore(row.id);
    assert.deepEqual(late.body.report, [{ code: 'reminders-dropped', count: 3 }]);
    assert.deepEqual(p.disk().reminders, []);
    t.mock.timers.reset();
    p.edit(store => { store.reminders.push(reminder('future'), reminder('overdue', { triggerAt: Date.now() + 40 })); });
    await p.remove(A);
    await new Promise(resolve => setTimeout(resolve, 60));
    const mixed = await p.restore(p.items()[0].id);
    assert.deepEqual(mixed.body.report, [{ code: 'reminders-dropped', count: 1 }]);
    assert.deepEqual(p.disk().reminders.map(({ id }) => id), ['future']);
});

test('a group DM comes back with its group, threads and past reminders', async t => {
    const p = await prepared(t);
    p.edit(store => {
        store.characters[`group:g1:${A}`] = thread('group-a');
        store.reminders.push(reminder('fired', { groupId: 'g1', fired: true, triggerAt: 5 }), reminder('next', { groupId: 'g1' }));
    });
    const solo = texts(p.disk().characters[A]);
    const deleted = await p.removeGroup('g1');
    assert.equal(deleted.body.litterbox.kind, 'conversation-group');
    assert.equal(p.disk().groups.length, 0);
    const [row] = p.items();
    assert.equal(row.counts.members, 2);
    const { status, body } = await p.restore(row.id);
    assert.equal(status, 200, JSON.stringify(body));
    const store = p.disk();
    assert.deepEqual(store.groups.map(({ id }) => id), ['g1']);
    assert.deepEqual(texts(store.characters[`group:g1:${A}`]), ['group-a']);
    assert.deepEqual(store.reminders.map(({ id }) => id).sort(), ['fired', 'next']);
    assert.deepEqual(texts(store.characters[A]), solo);
});

test('a legacy thread comes back with the persona it belonged to', async t => {
    const p = await prepared(t);
    p.edit(store => { store.legacyThreadPersonaAssignments = { [C]: 'me.png' }; });
    await p.post('neconyan-conversation/thread/delete', { avatar_url: C, avatar: C, personaId: 'me.png', persona_id: 'me.png' });
    assert.equal(p.disk().characters[C], undefined);
    await p.restore(p.items()[0].id);
    assert.equal(p.disk().legacyThreadPersonaAssignments[C], 'me.png');
    assert.equal(texts(p.disk().characters[C]).length, 1);
});

test('the DM of a deleted character waits for the character', async t => {
    const p = await prepared(t);
    const dm = (await p.remove(C)).body.litterbox;
    const character = (await p.post('characters/delete', { avatar_url: C, delete_chats: false })).body.litterbox;
    const refused = await p.restore(dm.id);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'LITTERBOX_OWNER_IN_LITTERBOX');
    assert.equal(refused.body.owner, character.id);
    assert.equal((await p.restore(character.id)).status, 200);
    assert.equal((await p.restore(dm.id)).status, 200);
    assert.equal(texts(p.disk().characters[C]).length, 1);
});

test('the DM of a character that is gone for good is refused and kept', async t => {
    const p = await prepared(t);
    await p.remove(C);
    fs.rmSync(path.join(p.directories.characters, C));
    const { status, body } = await p.restore(p.items()[0].id);
    assert.equal(status, 409);
    assert.equal(body.code, 'LITTERBOX_OWNER_GONE');
    assert.equal(p.items().length, 1);
});

test('a full reminder list refuses the restore and keeps the item', async t => {
    const p = await prepared(t);
    p.edit(store => { store.reminders.push(reminder('one')); });
    await p.remove(A);
    p.edit(store => { store.reminders = Array.from({ length: 1000 }, (_, n) => reminder(`r${n}`, { avatar: B })); });
    const { status, body } = await p.restore(p.items()[0].id);
    assert.equal(status, 409);
    assert.equal(body.code, 'LITTERBOX_CONVERSATION_FULL');
    assert.equal(p.items().length, 1);
    assert.ok(isScheduleOnly(p.disk().characters[A]));
});

test('a delete that cannot be saved deletes nothing and leaves no item', async t => {
    const p = await prepared(t);
    const before = fs.readFileSync(p.settingsPath, 'utf8');
    const rename = fs.renameSync;
    const mock = t.mock.method(fs, 'renameSync', (from, to) => {
        if (path.resolve(String(to)) === path.resolve(p.settingsPath)) throw Object.assign(new Error('stopped'), { code: 'EIO' });
        return rename(from, to);
    });
    const { status } = await p.remove(A);
    mock.mock.restore();
    assert.ok(status >= 400);
    assert.equal(fs.readFileSync(p.settingsPath, 'utf8'), before);
    assert.deepEqual(p.folders(), []);
});

test('a full disk refuses the delete before anything is removed', async t => {
    const p = await prepared(t);
    const before = fs.readFileSync(p.settingsPath, 'utf8');
    const mock = t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
    const { status, body } = await p.remove(A);
    mock.mock.restore();
    assert.equal(status, 507);
    assert.equal(body.code, 'LITTERBOX_NO_ROOM');
    assert.equal(fs.readFileSync(p.settingsPath, 'utf8'), before);
});

/** Every manifest write from the nth on fails, as when the server stops there. */
function stopAtManifestWrite(t, nth) {
    const rename = fs.renameSync;
    let count = 0;
    return t.mock.method(fs, 'renameSync', (from, to) => {
        if (String(to).endsWith('manifest.json') && ++count >= nth) throw Object.assign(new Error('stopped'), { code: 'EIO' });
        return rename(from, to);
    });
}

test('a server that stopped after the delete still keeps the threads', async t => {
    const p = await prepared(t);
    const old = texts(p.disk().characters[A]);
    const mock = stopAtManifestWrite(t, 3);
    await p.remove(A);
    mock.mock.restore();
    assert.ok(isScheduleOnly(p.disk().characters[A]));
    recoverLitterbox(p.base);
    assert.equal(p.items().length, 1);
    await p.restore(p.items()[0].id);
    assert.deepEqual(texts(p.disk().characters[A]), old);
});

test('a server that stopped before the delete drops the spare copy', async t => {
    const p = await prepared(t);
    const before = fs.readFileSync(p.settingsPath, 'utf8');
    const mock = stopAtManifestWrite(t, 3);
    await p.remove(A);
    mock.mock.restore();
    fs.writeFileSync(p.settingsPath, before);
    recoverLitterbox(p.base);
    assert.deepEqual(p.folders(), []);
    assert.equal(fs.readFileSync(p.settingsPath, 'utf8'), before);
});

test('a restore cut short after the save is finished without adding anything twice', async t => {
    const p = await prepared(t);
    await p.remove(C);
    p.edit(store => { store.characters[C] = thread('new'); });
    const mock = stopAtManifestWrite(t, 2);
    await p.restore(p.items()[0].id);
    mock.mock.restore();
    const cut = p.disk();
    assert.equal(Object.keys(cut.characters[C].branches).length, 2);
    recoverLitterbox(p.base);
    assert.deepEqual(p.disk(), cut);
    assert.deepEqual(p.folders(), []);
});

test('for good and a switched-off Litterbox keep nothing', async t => {
    const p = await prepared(t);
    assert.equal((await p.remove(A, { disposal: 'for-good' })).body.litterbox, undefined);
    assert.equal((await p.remove(C, { disposal: 'nonsense' })).status, 400);
    delete process.env[keyToEnv('litterbox.enabled')];
    assert.equal((await p.remove(C)).body.litterbox, undefined);
    assert.deepEqual(p.folders(), []);
});

test('no automatic message follows a restore until the thread has waited again', async t => {
    const p = await prepared(t);
    p.edit(store => { for (const avatar of [B, C]) store.characters[avatar].settings.enabled = false; });
    await p.remove(A);
    await p.restore(p.items()[0].id);
    assert.deepEqual(await p.scan(), []);
    const later = await p.scan(Date.now() + 2 * 60_000);
    assert.equal(later.length, 1);
    assert.notEqual(later[0], KEY(A));
});

test('every automatic rule counts from the restart', () => {
    const now = Date.UTC(2026, 0, 5, 12, 2);
    const target = { avatar: A, groupId: '', personaId: '', branchId: 'main' };
    const old = () => ({ id: 'main', lastActivity: 1, lastAutoMessageAt: 0, followupCount: 0, updatedAt: 1, createdAt: 1, scheduleTriggers: {}, sessionMarkers: {}, messages: [{ id: 'm', role: 'user', mes: 'Hello?', timestamp: 1 }] });
    const partners = [{ avatar: B, name: 'Kit' }];
    const cases = {
        proactive: { proactive_messaging: true },
        idle: { idle_followup: true, idle_spontaneous: true, idle_limit: 10 },
        'character chat': { auto_character_chat: true, auto_chat_cooldown: 5 },
        relative: { auto_message: true, ai_schedule: '0 - now\n1 - soon' },
        clock: { auto_message: true, ai_schedule: '12:00 - lunch' },
    };
    for (const [name, rule] of Object.entries(cases)) {
        const settings = { enabled: true, cooldown: 0, ...rule };
        const select = (branch, at) => selectNextConversationThreadAutomation({ settings, branch, target, partners, characters: {}, personaId: '', now: at, timeZone: 'UTC', random: () => 0, taken: () => false });
        const branch = old();
        if (name !== 'character chat') assert.ok(select(old(), now), `${name} is due before the restart`);
        restartConversationAutomation(branch, { settings, target, timeZone: 'UTC', now });
        assert.equal(select(branch, now + 1000), null, `${name} waits after the restart`);
        assert.equal(branch.updatedAt, 1);
    }
    const idle = { idle_followup: true, idle_limit: 10 };
    const branch = old();
    restartConversationAutomation(branch, { settings: idle, target, now });
    assert.ok(selectConversationIdleMessage({ settings: idle, branch, target, now: now + 11 * 60_000 }));
    assert.equal(selectConversationScheduledMessage({ settings: cases.clock, branch: { ...branch, scheduleTriggers: {} }, target, now: now + HOUR, timeZone: 'UTC' }), null);
});
