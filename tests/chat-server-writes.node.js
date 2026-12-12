/* eslint playwright/expect-expect: off -- Uses node:assert against a real router and disposable storage. */
// The page's own save chain against the real chat router, with the server writing to the chat between two saves.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { parse } from 'acorn';
import express from 'express';
import { fixture } from './roleplay-transactions-fixture.js';
import { prepareBrowserChatWrite, prepareNativeChatWrite, roleplayNativeHost, router } from '../src/endpoints/chats.js';
import { captureRoleplayStorageSource } from '../src/generation/roleplay-source.js';
import { commitSingleChatWrite } from '../src/roleplay-lifecycle.js';
import { rememberServerWrite, serverWritesBetween } from '../src/roleplay-server-writes.js';
import { restoreMewmoryHidden } from '../src/mewmory/visibility.js';
import { snapshotChatMessages } from '../public/scripts/chat-patch-save.js';
import { applySettings, describeServerWrite, mergeServerWrites, setVisibility } from '../public/scripts/chat-server-writes.js';
import { beginRoleplaySave, bindRoleplayAccount, confirmRoleplayOverwrite, finishRoleplaySave, parseRoleplayRead, rememberRoleplayRead, sendRoleplaySave } from '../public/scripts/roleplay-save-chain.js';

const row = (id, mes, extra = {}) => ({ name: id % 2 ? 'Nova' : 'User', is_user: id % 2 === 0, is_system: false, mes, send_date: `2026-01-0${id + 1}`, extra, mewmory_id: `m${id}` });
const hidden = (id, mes) => ({ ...row(id, mes, { mewmoryKeepHidden: true }), is_system: true });

async function start(t, group, name) {
    const f = fixture(t, group, name);
    fs.writeFileSync(f.filename, [f.records[0], hidden(0, 'Old one.'), hidden(1, 'Old two.'), row(2, 'Where to?'), row(3, 'The river.')].map(record => JSON.stringify(record)).join('\n'));
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => { request.user = { profile: { handle: f.scope.owner }, directories: f.scope.directories }; next(); });
    app.use('/api/chats', router);
    const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const fields = group ? { id: f.locator.chat } : { avatar_url: f.locator.avatar, file_name: f.locator.chat };
    const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}/api/chats/${group ? 'group/' : ''}${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Neconyan-Account': f.scope.owner }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const read = await post('get', fields);
    bindRoleplayAccount(f.scope.owner, { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch });
    const [header, ...messages] = await read.clone().json();
    rememberRoleplayRead(f.locator, parseRoleplayRead(read, f.locator));
    const page = { metadata: header.chat_metadata, messages };
    const catchUp = writes => {
        if (page.carry) return page.carry(writes);
        const merged = mergeServerWrites(page, writes);
        if (!merged) return false;
        applySettings(page.metadata, merged.settings);
        for (const [index, state] of merged.flags) setVisibility(page.messages[index], state);
        page.messages.push(...merged.appended);
        return true;
    };
    /** Takes the snapshot now, as the page does, and sends it when called. */
    const take = () => {
        const token = beginRoleplaySave(f.locator, { operationKey: crypto.randomUUID() });
        const payload = { ...fields, chat: [{ ...header, chat_metadata: structuredClone(page.metadata) }, ...snapshotChatMessages(page.messages)] };
        return async () => {
            const result = await sendRoleplaySave(token, payload, (body, _stamp, kind) => post(kind === 'patch' ? 'patch' : 'save', body), undefined, { catchUp });
            await finishRoleplaySave(token);
            return result;
        };
    };
    const serverWrite = change => {
        const source = captureRoleplayStorageSource(f.scope, f.locator);
        const records = fs.readFileSync(f.filename, 'utf8').split('\n').map(line => JSON.parse(line));
        return commitSingleChatWrite(f.scope, { operationKey: crypto.randomUUID(), sourceKind: 'storage', mode: 'update', source,
            records: change(records), backup: { deferBackup: true } }, roleplayNativeHost);
    };
    const disk = () => {
        const [first, ...rest] = fs.readFileSync(f.filename, 'utf8').split('\n').map(line => JSON.parse(line));
        return { metadata: first.chat_metadata, messages: rest };
    };
    const otherTab = async change => {
        const reply = await post('get', fields);
        const { account, source } = JSON.parse(reply.headers.get('x-neconyan-roleplay'));
        const saved = await post('save', { ...fields, chat: change(await reply.json()), roleplay: { account, source, operationKey: crypto.randomUUID() } });
        assert.equal(saved.status, 200);
    };
    return { f, page, take, serverWrite, disk, otherTab, post, fields };
}

/** The open chat with the page's own `carryServerWrites` and `holdServerWrites`, cut out of script.js as they stand. */
function realPage(page, state = {}) {
    const script = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
    const names = ['isBrowserReplyRunning', 'chatCopyHolds', 'serverWriteWatches', 'holdServerWrites', 'carryServerWrites', 'caughtUpRead'];
    const pieces = parse(script, { ecmaVersion: 'latest', sourceType: 'module' }).body.map(item => item.declaration ?? item)
        .filter(item => names.includes(item.id?.name ?? item.declarations?.[0]?.id?.name)).map(item => script.slice(item.start, item.end));
    const host = vm.createContext({ chat: page.messages, chat_metadata: page.metadata, applySettings, mergeServerWrites, setVisibility, savedChatRedraw: null,
        swipeState: 'none', SWIPE_STATE: { NONE: 'none' }, document: {}, activeGenerationRun: null, activeRoleplayJob: null, isGenerating: () => false,
        chatElement: { children: () => ({ get: () => [] }) }, changeRowsForReader: (_chat, _rows, change) => change(), refreshSwipeButtons: () => {}, ...state });
    vm.runInContext(pieces.join('\n'), host);
    return host;
}

const unhide = records => restoreMewmoryHidden(records).records;
const reply = { name: 'Nova', is_user: false, is_system: false, mes: 'A server reply.', send_date: 'now', extra: {} };

for (const group of [false, true]) {
    const kind = group ? 'group' : 'solo';
    test(`${kind}: a note saved after Mewmory un-hid messages keeps both`, async t => {
        const { page, take, serverWrite, disk } = await start(t, group, `carry-note-${group}`);
        serverWrite(unhide);
        page.metadata.note_prompt = 'Keep it rainy.';
        page.messages[0].mes = 'Old one, edited.';
        const result = await take()();
        assert.equal(result.ok, true, JSON.stringify(result.data));
        assert.equal(disk().metadata.note_prompt, 'Keep it rainy.');
        assert.deepEqual(disk().messages.map(message => message.is_system), [false, false, false, false]);
        assert.deepEqual(disk().messages, page.messages);
        assert.equal(disk().messages[0].mes, 'Old one, edited.');
        serverWrite(records => { records[0].chat_metadata.variables = { mood: 'calm' }; return [...records, reply]; });
        assert.equal((await take()()).ok, true, 'the next save follows the next server write too');
        assert.equal(disk().messages.length, 5);
        assert.deepEqual([disk().metadata.variables, page.metadata.variables], [{ mood: 'calm' }, { mood: 'calm' }]);
    });

    test(`${kind}: an edit and a save queued behind it both keep a reply the server wrote`, async t => {
        const { page, take, serverWrite, disk } = await start(t, group, `carry-queue-${group}`);
        page.messages[2].mes = 'Where to, then?';
        const first = take();
        page.metadata.note_prompt = 'Second save.';
        const second = take();
        serverWrite(records => [...records, reply]);
        serverWrite(unhide);
        const results = await Promise.all([first(), second()]);
        assert.deepEqual(results.map(result => result.ok), [true, true]);
        assert.equal(disk().messages.filter(message => message.mes === reply.mes).length, 1);
        assert.equal(disk().messages[2].mes, 'Where to, then?');
        assert.equal(disk().metadata.note_prompt, 'Second save.');
        assert.deepEqual(disk().messages.map(message => message.is_system), [false, false, false, false, false]);
        assert.deepEqual(disk().messages, page.messages);
    });

    test(`${kind}: a deletion keeps its place, and one of a message the server showed is refused`, async t => {
        const { f, page, take, serverWrite, disk } = await start(t, group, `carry-delete-${group}`);
        serverWrite(records => { records[1].is_system = false; delete records[1].extra.mewmoryKeepHidden; return records; });
        const [shown] = page.messages.splice(1, 1);
        assert.equal((await take()()).ok, true);
        assert.deepEqual(disk().messages.map(message => [message.mewmory_id, message.is_system]), [['m0', false], ['m2', false], ['m3', false]]);
        page.messages.splice(1, 0, shown);
        assert.equal((await take()()).ok, true);
        serverWrite(unhide);
        page.messages.splice(1, 1);
        const before = fs.readFileSync(f.filename, 'utf8');
        assert.equal((await take()()).data.error, 'integrity', 'an Undo would bring it back hidden');
        assert.equal(fs.readFileSync(f.filename, 'utf8'), before);
    });

    test(`${kind}: a queued deletion of a message the server showed is refused behind a save that carried it`, async t => {
        const { f, page, take, serverWrite, disk } = await start(t, group, `carry-queued-delete-${group}`);
        page.metadata.note_prompt = 'First save.';
        const first = take();
        const [gone] = page.messages.splice(0, 1);
        const second = take();
        page.messages.unshift(gone);
        serverWrite(unhide);
        assert.equal((await first()).ok, true);
        assert.deepEqual(disk().messages.map(message => message.is_system), [false, false, false, false]);
        const before = fs.readFileSync(f.filename, 'utf8');
        assert.equal((await second()).data.error, 'integrity');
        assert.equal(fs.readFileSync(f.filename, 'utf8'), before);
    });

    test(`${kind}: putting back a copy of the chat taken before Mewmory's change was met hides nothing again`, async t => {
        const { f, page, take, serverWrite, disk } = await start(t, group, `carry-copy-${group}`);
        const host = realPage(page, { activeGenerationRun: { type: 'regenerate' } });
        page.carry = host.carryServerWrites;
        serverWrite(unhide);
        const before = fs.readFileSync(f.filename, 'utf8');
        // Guided Correction and Deep Swipe: copy the chat, let the reply save it, put the copy back and save that.
        const copy = structuredClone(page.messages);
        const release = host.holdServerWrites();
        page.metadata.note_prompt = 'Saved before the reply is asked for.';
        const answers = [await take()()];
        page.messages.splice(0, page.messages.length, ...copy);
        answers.push(await take()());
        release();
        assert.deepEqual(disk().messages.filter(message => message.is_system || message.extra.mewmoryKeepHidden), [], 'nothing is hidden again');
        assert.deepEqual(answers.map(answer => answer.data.error), ['integrity', 'integrity']);
        assert.equal(fs.readFileSync(f.filename, 'utf8'), before);
        // With the copy put back, the open chat is all there is: the next save carries the change again.
        assert.equal((await take()()).ok, true);
        assert.deepEqual(disk().messages.map(message => message.is_system), [false, false, false, false]);
        assert.deepEqual(page.messages.map(message => message.is_system), [false, false, false, false]);
        assert.equal(disk().metadata.note_prompt, 'Saved before the reply is asked for.');
    });

    test(`${kind}: a catch-up leaves one line in the page's log and one in the server's, with nothing of the chat in them`, async t => {
        const { page, take, serverWrite, disk } = await start(t, group, `carry-log-${group}`);
        const info = t.mock.method(console, 'info', () => {});
        const warn = t.mock.method(console, 'warn', () => {});
        const lines = prefix => info.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith(prefix));
        const note = 'A note only this chat may hold.';
        assert.equal((await take()()).ok, true, 'nothing to catch up with');
        assert.deepEqual([lines('Neconyan carried'), lines('Chat save caught up')], [[], []]);
        serverWrite(unhide);
        page.metadata.note_prompt = note;
        assert.equal((await take()()).ok, true);
        const [server] = lines('Chat save caught up');
        assert.equal(lines('Chat save caught up').length, 1);
        assert.equal(lines('Neconyan carried').length, 1);
        assert.match(lines('Neconyan carried')[0], /carried 1 of its own writes .*\(round 1\)/);
        const instance = disk().metadata.neconyan_roleplay.instanceId;
        for (const field of [`instance="${instance}"`, 'round=1', 'writes=1', 'hiddenState=2', 'added=0']) assert.ok(server.includes(field), `${field} in ${server}`);
        assert.match(server, /^Chat save caught up with Neconyan's own writes: at="\d{4}-\d\d-\d\dT[^"]+Z" /);
        assert.equal(server.includes(' character="'), !group, 'a solo chat names its character, as the refusal line does');
        const [, from, to, saved] = server.match(/ from=(\d+) to=(\d+) saved=(\d+)/).map(Number);
        assert.ok(from < to && to < saved, server);
        assert.ok(warn.mock.calls.some(call => call.arguments[1]?.offered === 1 && call.arguments[1]?.code === 'ROLEPLAY_SOURCE_CHANGED'), 'the refusal says what it offered');
        const logged = JSON.stringify([...info.mock.calls, ...warn.mock.calls].map(call => call.arguments));
        for (const text of [note, 'Old one.', 'Old two.', 'Where to?', 'The river.']) assert.ok(!logged.includes(text), `${text} was logged`);
    });

    test(`${kind}: a catch-up over a reply and a setting names the setting and logs neither the reply nor the value`, async t => {
        const { take, serverWrite, disk } = await start(t, group, `carry-log-reply-${group}`);
        const info = t.mock.method(console, 'info', () => {});
        const warn = t.mock.method(console, 'warn', () => {});
        const text = 'A reply only the server wrote.';
        const value = 'a tide only this chat knows';
        serverWrite(records => { records[0].chat_metadata.variables = { mood: value }; return [...records, { ...reply, mes: text }]; });
        assert.equal((await take()()).ok, true, 'the resend is accepted');
        assert.equal(disk().messages.filter(message => message.mes === text).length, 1);
        const [server, ...more] = info.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith('Chat save caught up'));
        assert.deepEqual(more, []);
        for (const field of ['writes=1', 'added=1', 'settings="variables"']) assert.ok(server.includes(field), `${field} in ${server}`);
        const logged = JSON.stringify([...info.mock.calls, ...warn.mock.calls].map(call => call.arguments));
        for (const secret of [text, value]) assert.ok(!logged.includes(secret), `${secret} was logged`);
    });

    test(`${kind}: an overwrite after a catch-up is not logged as one`, async t => {
        const { f, page, serverWrite, post, fields } = await start(t, group, `carry-overwrite-${group}`);
        const info = t.mock.method(console, 'info', () => {});
        const warn = t.mock.method(console, 'warn', () => {});
        const caughtUp = () => info.mock.calls.filter(call => String(call.arguments[0]).startsWith('Chat save caught up')).length;
        let rounds = 0;
        // The first write is carried; a second lands before the resend, and the page declines it.
        page.carry = writes => {
            if (rounds++) return false;
            const merged = mergeServerWrites(page, writes);
            applySettings(page.metadata, merged.settings);
            for (const [index, state] of merged.flags) setVisibility(page.messages[index], state);
            serverWrite(records => [...records, reply]);
            return true;
        };
        serverWrite(unhide);
        page.metadata.note_prompt = 'Kept by the overwrite.';
        const [header] = await (await post('get', fields)).json();
        const payload = { ...fields, chat: [{ ...header, chat_metadata: structuredClone(page.metadata) }, ...snapshotChatMessages(page.messages)] };
        const sent = [];
        const send = (body, _stamp, kind) => { sent.push(JSON.parse(body)); return post(kind === 'patch' ? 'patch' : 'save', body); };
        const token = beginRoleplaySave(f.locator, { operationKey: crypto.randomUUID() });
        assert.equal((await sendRoleplaySave(token, payload, send, undefined, { catchUp: page.carry })).data?.error, 'integrity');
        assert.equal(sent.at(-1).roleplay.catchUp?.round, 1, 'the refused resend had caught up once');
        confirmRoleplayOverwrite(token, crypto.randomUUID());
        assert.equal((await sendRoleplaySave(token, { ...payload, force: true }, send, undefined, { catchUp: page.carry })).ok, true);
        await finishRoleplaySave(token);
        assert.equal(sent.at(-1).force, true);
        assert.equal(sent.at(-1).roleplay.catchUp, undefined, 'the page does not mark an overwrite');
        // A page that marked it anyway is not believed: the server decides.
        const reply2 = await post('get', fields);
        const { account, source } = JSON.parse(reply2.headers.get('x-neconyan-roleplay'));
        const marked = await post('save', { ...fields, force: true, chat: await reply2.json(),
            roleplay: { account, source, operationKey: crypto.randomUUID(), catchUp: { round: 1, from: sent[0].roleplay.source } } });
        assert.equal(marked.status, 200);
        assert.equal(caughtUp(), 0);
        assert.equal(warn.mock.calls.filter(call => call.arguments[1]?.code === 'ROLEPLAY_SOURCE_CHANGED').length, 2, 'both refusals are still logged');
    });

    test(`${kind}: a save that says it caught up when it cannot be checked is saved as before and logs no catch-up`, async t => {
        const { f, post, fields, disk } = await start(t, group, `carry-mark-${group}`);
        const info = t.mock.method(console, 'info', () => {});
        for (const catchUp of [{ round: 'one' }, { round: 1, from: { instanceId: crypto.randomUUID(), revision: 1, rawHash: 'a'.repeat(64) } }, null]) {
            const reply = await post('get', fields);
            const { account, source } = JSON.parse(reply.headers.get('x-neconyan-roleplay'));
            const chat = await reply.json();
            chat[0].chat_metadata.mood = JSON.stringify(catchUp);
            const saved = await post('save', { ...fields, chat, roleplay: { account, source, operationKey: crypto.randomUUID(), catchUp } });
            assert.equal(saved.status, 200, JSON.stringify(catchUp));
            assert.equal(disk().metadata.mood, JSON.stringify(catchUp));
        }
        assert.equal(info.mock.calls.filter(call => String(call.arguments[0]).startsWith('Chat save caught up')).length, 0);
        assert.ok(fs.existsSync(f.filename));
    });

    test(`${kind}: what a page may not carry is refused and changes nothing`, async t => {
        const changes = {
            'the last message said something else': records => { records[4].mes = 'The server rewrote this.'; return records; },
            'an older message got a detail': records => { records[1].extra.tracker = 1; return records; },
            'a setting no reply writes': records => { records[0].chat_metadata.note_prompt = 'From the server.'; return records; },
            'a message was removed': records => records.slice(0, -1),
        };
        for (const [why, change] of Object.entries(changes)) {
            const { f, page, take, serverWrite } = await start(t, group, `carry-never-${group}-${Object.keys(changes).indexOf(why)}`);
            serverWrite(unhide);
            serverWrite(change);
            const before = fs.readFileSync(f.filename, 'utf8');
            const view = structuredClone(page);
            page.metadata.mood = view.metadata.mood = 'calm';
            assert.equal((await take()()).data.error, 'integrity', why);
            assert.equal(fs.readFileSync(f.filename, 'utf8'), before, why);
            assert.deepEqual(page, view, why);
        }
    });

    test(`${kind}: a page that added a message or met another tab's save is refused`, async t => {
        const { f, page, take, serverWrite, otherTab } = await start(t, group, `carry-clash-${group}`);
        const refused = async why => {
            const before = fs.readFileSync(f.filename, 'utf8');
            const view = structuredClone(page);
            assert.equal((await take()()).data.error, 'integrity', why);
            assert.equal(fs.readFileSync(f.filename, 'utf8'), before, why);
            assert.deepEqual(page, view, why);
        };
        page.messages.push({ ...row(4, 'A message of the page.') });
        serverWrite(records => [...records, reply]);
        await refused('two new last messages');
        page.messages.pop();
        await otherTab(records => { records[1].is_system = false; return records; });
        serverWrite(unhide);
        await refused('another tab saved in between, even though it only showed a message');
    });
}

const header = chat_metadata => ({ chat_metadata });

// The rule is written at the top of public/scripts/chat-server-writes.js. Carrying anything more must fail here first.
test('the server changes a chat behind an open page in three ways only', () => {
    const saved = () => [header({ variables: { mood: 'calm' } }), { ...row(0, 'One.'), swipes: ['One.'], swipe_id: 0 }, row(1, 'Two.')];
    const change = edit => {
        const records = saved();
        edit(records);
        return describeServerWrite(saved(), records);
    };
    const carried = {
        'a message hidden': records => { records[1].is_system = true; },
        'a message hidden and kept for Mewmory': records => { records[1].is_system = true; records[1].extra.mewmoryKeepHidden = true; },
        'a message added at the end': records => { records.push(row(2, 'Three.')); },
        ...Object.fromEntries(['variables', 'timedWorldInfo', 'MacroEnhanced'].map(key => [`the setting ${key}`, records => { records[0].chat_metadata[key] = { changed: true }; }])),
    };
    const never = {
        ...Object.fromEntries(['mes', 'name', 'is_user', 'send_date', 'swipe_id', 'mewmory_id', 'gen_started'].map(field => [`a message's ${field}`, records => { records[1][field] = 'changed'; }])),
        'a message\'s swipes': records => { records[1].swipes.push('Another.'); },
        'a detail of a message': records => { records[1].extra.reasoning = 'changed'; },
        ...Object.fromEntries(['note_prompt', 'note_depth', 'scenario', 'mewmory', 'quickReply'].map(key => [`the setting ${key}`, records => { records[0].chat_metadata[key] = 'changed'; }])),
        'the header': records => { records[0].user_name = 'changed'; },
        'a message added before the end': records => { records.splice(2, 0, row(2, 'Between.')); },
        'a message removed': records => { records.pop(); },
    };
    for (const [why, edit] of Object.entries(carried)) assert.notEqual(change(edit), null, why);
    for (const [why, edit] of Object.entries(never)) assert.equal(change(edit), null, why);
    // A page's own save is never recorded as one of the server's writes.
    const before = Buffer.from(saved().map(record => JSON.stringify(record)).join('\n'));
    const marker = { schema: 1, revision: 2, instanceId: crypto.randomUUID(), writeId: crypto.randomUUID() };
    assert.equal(prepareBrowserChatWrite([...saved(), row(2, 'Three.')], { beforeBytes: before, marker }).serverWrite, undefined);
});
const bare = (mes, send_date) => ({ name: 'Nova', is_user: false, mes, send_date, extra: {} });
const merge = (messages, writes, metadata = {}) => mergeServerWrites({ metadata, messages }, writes);

test('a message the reader hid by hand, or no longer has, is not shown by a Mewmory un-hide', () => {
    const write = describeServerWrite([header({}), hidden(0, 'Old one.')], unhide([header({}), hidden(0, 'Old one.')]));
    assert.deepEqual([...merge([hidden(0, 'Old one.')], [write]).flags], [[0, [false, false]]]);
    assert.equal(merge([{ ...hidden(0, 'Old one.'), extra: {} }], [write]), null);
    assert.equal(merge([], [write]), null);
    assert.equal(merge([row(1, 'New first.'), hidden(0, 'Old one.'), hidden(0, 'Old one.')], [write]), null, 'a repeated id is not guessed at');
});

test('a message without an id is found only where it was', () => {
    const [first, second] = [{ ...bare('One.', '1'), is_system: true }, bare('Two.', '2')];
    const write = describeServerWrite([header({}), first, second], [header({}), { ...first, is_system: false }, second]);
    assert.deepEqual([...merge([{ ...first, mewmory_id: 'page' }, second], [write]).flags.keys()], [0]);
    assert.equal(merge([second, first], [write]), null);
    assert.equal(merge([first], [write]), null);
});

test('only the settings a reply writes are carried, and only over the value the server saw', () => {
    const saved = mood => [header({ variables: { mood } }), bare('One.', '1')];
    const write = describeServerWrite(saved('calm'), saved('tense'));
    const messages = [bare('One.', '1')];
    assert.deepEqual(merge(messages, [write], { variables: { mood: 'calm' } }).settings.get('variables'), [{ mood: 'tense' }]);
    assert.equal(merge(messages, [write], { variables: { mood: 'merry' } }), null);
    assert.equal(describeServerWrite([header({ note_prompt: 'a' })], [header({ note_prompt: 'b' })]), null);
});

test('a reply the server added and then hid arrives once, as it is now', () => {
    const [first, added] = [bare('One.', '1'), bare('Reply.', '2')];
    const writes = [describeServerWrite([header({}), first], [header({}), first, added]),
        describeServerWrite([header({}), first, added], [header({}), first, { ...added, is_system: true }])];
    const merged = merge([first], writes);
    assert.deepEqual([merged.appended, merged.flags.size], [[{ ...added, is_system: true }], 0]);
    assert.equal(merge([], writes), null, 'nothing follows a message the page no longer has');
});

test('a long chat whose messages all moved is looked through once', () => {
    const rows = Array.from({ length: 3000 }, (_, index) => ({ ...hidden(0, `Message ${index}.`), mewmory_id: `long-${index}` }));
    const write = describeServerWrite([header({}), ...rows], unhide([header({}), ...rows]));
    let reads = 0;
    const merged = mergeServerWrites({ metadata: {}, messages: rows.slice(1) }, [{ ...write, rows: write.rows.slice(1) }], message => { reads++; return message; });
    assert.equal(merged.flags.size, 2999);
    assert.ok(reads <= 4 * rows.length, `${reads} reads`);
});

test('a write that removed messages or met a repeated id is not described', () => {
    const [first, second] = [{ ...bare('One.', '1'), mewmory_id: 'a' }, { ...bare('Two.', '2'), mewmory_id: 'a' }];
    assert.equal(describeServerWrite([header({}), first, second], [header({}), first]), null);
    assert.equal(describeServerWrite([header({}), first, second], [header({}), { ...first, is_system: true }, second]), null);
});

test('a change to the chat header outside the table is not described', () => {
    const [first, second] = [bare('One.', '1'), bare('Two.', '2')];
    assert.notEqual(describeServerWrite([header({}), first, second], [header({}), first, second, bare('Three.', '3')]), null);
    assert.equal(describeServerWrite([{ ...header({}), user_name: 'Ann' }, first, second], [{ ...header({}), user_name: 'Bea' }, first, second, bare('Three.', '3')]), null);
    assert.equal(describeServerWrite([header({}), first, second], [{ ...header({}), user_name: 'Bea' }, first, second]), null);
});

test('a forced write, such as an import or a device sync, is never described as a server write', () => {
    const [first, second] = [bare('One.', '1'), bare('Two.', '2')];
    const before = Buffer.from([header({}), first].map(record => JSON.stringify(record)).join('\n'));
    const marker = { schema: 1, revision: 2, instanceId: crypto.randomUUID(), writeId: crypto.randomUUID() };
    const records = () => [header({}), first, second];
    assert.deepEqual(prepareNativeChatWrite(records(), { beforeBytes: before, marker }).serverWrite.append, [second]);
    assert.equal(prepareNativeChatWrite(records(), { beforeBytes: before, marker, force: true }).serverWrite, null);
});

test('only an unbroken run of server writes is handed to a page', () => {
    const at = revision => ({ instanceId: 'log-chat', revision, rawHash: `hash-${revision}` });
    rememberServerWrite('log-account', 'log-chat', at(1), at(2), { n: 1 });
    rememberServerWrite('log-account', 'log-chat', at(2), at(3), { n: 2 });
    assert.deepEqual(serverWritesBetween('log-account', at(1), at(3)), [{ n: 1 }, { n: 2 }]);
    assert.deepEqual(serverWritesBetween('log-account', at(2), at(3)), [{ n: 2 }]);
    assert.equal(serverWritesBetween('log-account', at(1), at(4)), null, 'a save by a page came last');
    assert.equal(serverWritesBetween('log-account', { ...at(1), instanceId: 'other' }, at(3)), null);
    assert.equal(serverWritesBetween('other-account', at(1), at(3)), null);
    rememberServerWrite('log-account', 'log-chat', at(4), at(5), { n: 4 });
    assert.equal(serverWritesBetween('log-account', at(1), at(5)), null, 'a save by a page came in between');
    assert.deepEqual(serverWritesBetween('log-account', at(4), at(5)), [{ n: 4 }]);
});

test('a write too big to keep is forgotten without pushing out other chats', () => {
    const at = (instanceId, revision) => ({ instanceId, revision, rawHash: `hash-${revision}` });
    rememberServerWrite('big-account', 'small-chat', at('small-chat', 1), at('small-chat', 2), { n: 1 });
    rememberServerWrite('big-account', 'big-chat', at('big-chat', 1), at('big-chat', 2), { text: 'x'.repeat(9 * 1024 * 1024) });
    assert.equal(serverWritesBetween('big-account', at('big-chat', 1), at('big-chat', 2)), null);
    assert.deepEqual(serverWritesBetween('big-account', at('small-chat', 1), at('small-chat', 2)), [{ n: 1 }]);
});
