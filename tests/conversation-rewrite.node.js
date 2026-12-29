import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MAX_THREAD_MESSAGES } from '../public/scripts/neconyan-conversation/constants.js';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { SETTINGS_FILE } = await import('../src/constants.js');
const CONVERSATION_STORE_KEY = 'neconyan_conversation';
const { acceptConversationRewrite, registerConversationRewriteJobs, finalizeConversationRewriteSubmission } = await import('../src/generation/conversation-rewrite.js');
const { preflightConversationBindings } = await import('../src/generation/conversation-jobs.js');
const { getJob, listJobs } = await import('../src/jobs/store.js');
const { testExports: { runJob }, setDirectoriesResolver } = await import('../src/jobs/runner.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
const { readArtifact } = await import('../src/jobs/artifacts.js');
const { prepareSettingsSave } = await import('../src/settings-version.js');
const { write: writeCard } = await import('../src/character-card-parser.js');
const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');
const { getConversationMessageRevision } = await import('../public/scripts/neconyan-conversation/message-identity-utils.js');
const { readConversationPreview } = await import('../src/generation/conversation-preview.js');

after(() => cancelAutoSaves());

const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));

function makeDirectories() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-rewrite-'));
    for (const name of ['characters', 'groups', 'userImages']) fs.mkdirSync(path.join(root, name), { recursive: true });
    const directories = { root, characters: path.join(root, 'characters'), groups: path.join(root, 'groups'), userImages: path.join(root, 'userImages') };
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png, JSON.stringify({ name: 'Nova' })));
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify({
        _version: 0,
        extension_settings: {
            connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'gpt-4o' }] },
            [CONVERSATION_STORE_KEY]: {
                version: 1,
                settings: { connection_profile: 'saved', schedule_command_enabled: true, selfie_command_enabled: true },
                characters: {
                    'nova.png': {
                        settings: {}, activeBranchId: 'main',
                        branches: {
                            main: {
                                id: 'main', name: 'Main', createdAt: 1,
                                messages: [
                                    { id: 'm1', role: 'user', name: 'User', mes: 'hi' },
                                    { id: 'm2', role: 'character', name: 'Nova', mes: 'hello there', extra: { conversation_commands: { selfieRequests: ['old'] } } },
                                    { id: 'm3', role: 'user', name: 'User', mes: 'how are you' },
                                ],
                            },
                        },
                    },
                },
                groups: [], reminders: [], legacyThreadPersonaAssignments: {},
            },
        },
        oai_settings: { chat_completion_source: 'openai' },
    }));
    setDirectoriesResolver(() => directories);
    return directories;
}

const file = directories => path.join(directories.root, SETTINGS_FILE);
const readStore = directories => JSON.parse(fs.readFileSync(file(directories), 'utf8')).extension_settings[CONVERSATION_STORE_KEY];
const readMessages = directories => readStore(directories).characters['nova.png'].branches.main.messages;

/** Save the way the page does, so the server stamps edit revisions. */
function saveStore(directories, mutate) {
    const current = JSON.parse(fs.readFileSync(file(directories), 'utf8'));
    const incoming = structuredClone(current);
    mutate(incoming.extension_settings[CONVERSATION_STORE_KEY]);
    const prepared = prepareSettingsSave(incoming, current, { conversationOnly: true });
    assert.equal(prepared.ok, true);
    fs.writeFileSync(file(directories), JSON.stringify(prepared.settings));
}

async function submission(directories, { mode = 'regenerate', messageId = 'm2', through = 2, key = `${mode}-1`, extra = {} } = {}) {
    const request = { user: { profile: { handle: 'tester' }, directories } };
    const messages = readMessages(directories).slice(0, through);
    const body = {
        submissionKey: key, mode, messageId,
        target: { avatar: 'nova.png', groupId: '', personaId: '', branchId: 'main' },
        branchCreatedAt: '1', speakerAvatar: 'nova.png',
        triggers: messages.map(message => ({ messageId: message.id, revision: getConversationMessageRevision(message) })),
        options: { prompt: [{ role: 'user', content: 'Rewrite it' }], systemPrompt: 'Be Nova.', responseLength: 200 },
        timeZone: 'Europe/London',
        ...extra,
    };
    body.bindingRequest = await preflightConversationBindings(request, { ...body, bindingOnly: false });
    return { request, body };
}

test('a polish replaces only the reply text, once, even after an unrelated message arrives', async () => {
    const directories = makeDirectories();
    let calls = 0;
    registerConversationRewriteJobs({ generate: async () => { calls += 1; return { text: '  "Hello there, friend!"  ' }; } });
    const { request, body } = await submission(directories, { mode: 'polish', through: 2, extra: { triggers: undefined } });
    body.triggers = [{ messageId: 'm2', revision: getConversationMessageRevision(readMessages(directories)[1]) }];
    body.bindingRequest = await preflightConversationBindings(request, { ...body, bindingOnly: false });

    const accepted = await acceptConversationRewrite(request, body);
    assert.equal(accepted.created, true);
    assert.equal((await acceptConversationRewrite(request, body)).job.id, accepted.job.id);
    saveStore(directories, store => store.characters['nova.png'].branches.main.messages.push({ id: 'm4', role: 'user', name: 'User', mes: 'still there?' }));
    await runJob(getJob(directories, accepted.job.id));

    assert.equal(getJob(directories, accepted.job.id).state, 'completed');
    const messages = readMessages(directories);
    assert.equal(messages[1].mes, 'Hello there, friend!');
    assert.deepEqual(messages[1].extra.conversation_commands, { selfieRequests: ['old'] });
    assert.ok(messages[1].extra.token_count > 0);
    assert.equal(messages[1].extra.reasoning_tokens, 0);
    assert.equal(messages[3].mes, 'still there?');
    await runJob(getJob(directories, accepted.job.id));
    assert.equal(calls, 1);
});

test('a regeneration saves the reply, its commands and reminders in one write', async () => {
    const directories = makeDirectories();
    registerConversationRewriteJobs({ generate: async options => {
        assert.equal(options.stream, true);
        const typing = readConversationPreview('tester', options.context.job.id).participants[0];
        assert.equal(typing.avatar, 'nova.png', 'the speaker is shown as typing before any text arrives');
        assert.equal(typing.token_count, undefined);
        assert.equal(typing.text, '');
        options.onStream({ text: 'Fresh', reasoning: 'Choose a new reply.' });
        const preview = readConversationPreview('tester', options.context.job.id).participants[0];
        assert.equal(preview.avatar, 'nova.png');
        assert.ok(preview.token_count > 0);
        assert.ok(preview.reasoning_tokens > 0);
        return { text: 'Fresh reply [selfie: context="at the park"] [reminder: 10 minutes | tea]',
            response: { choices: [{ message: { reasoning_content: 'Choose a new reply.' } }] } };
    } });
    const { request, body } = await submission(directories);
    const accepted = await acceptConversationRewrite(request, body);
    await runJob(getJob(directories, accepted.job.id));

    assert.equal(getJob(directories, accepted.job.id).state, 'completed');
    const store = readStore(directories);
    const message = store.characters['nova.png'].branches.main.messages[1];
    assert.equal(message.mes, 'Fresh reply');
    assert.ok(message.extra.token_count > 0);
    assert.ok(message.extra.reasoning_tokens > 0);
    assert.deepEqual(readConversationPreview('tester', accepted.job.id), { participants: [] });
    assert.deepEqual(message.extra.conversation_commands.selfieRequests, ['at the park']);
    assert.equal(typeof message.extra.regenerated_at, 'number');
    assert.equal(store.reminders.length, 1);
    assert.equal(store.reminders[0].text, 'tea');
    assert.equal(store.reminders[0].avatar, 'nova.png');
    assert.deepEqual(readArtifact(directories, accepted.job.id, 'result'), { messageId: 'm2', text: 'Fresh reply' });
});

test('a regenerated reply with line breaks becomes separate messages in the reply\'s place', async () => {
    const directories = makeDirectories();
    registerConversationRewriteJobs({ generate: async () => ({ text: 'Fresh first line\n[schedule_update: status="dnd"]\nFresh second line',
        response: { choices: [{ message: { reasoning_content: 'Choose a new reply.' } }] } }) });
    const { request, body } = await submission(directories);
    const accepted = await acceptConversationRewrite(request, body);
    await runJob(getJob(directories, accepted.job.id));
    await runJob(getJob(directories, accepted.job.id));

    assert.equal(getJob(directories, accepted.job.id).state, 'completed');
    const messages = readMessages(directories);
    assert.deepEqual(messages.map(message => [message.id, message.mes]), [
        ['m1', 'hi'], ['m2', 'Fresh first line'], [messages[2].id, 'Fresh second line'], ['m3', 'how are you'],
    ]);
    assert.match(messages[2].id, /^job_[0-9a-f]{32}$/);
    assert.equal(messages[2].role, 'character');
    assert.equal(messages[2].name, 'Nova');
    assert.equal(messages[2].send_date, messages[1].send_date);
    assert.deepEqual(messages[1].extra.conversation_commands, { scheduleUpdates: ['status="dnd"'] });
    assert.equal(Object.hasOwn(messages[2].extra, 'conversation_commands'), false);
    assert.equal(Object.hasOwn(messages[2].extra, 'regenerated_at'), false);
    assert.ok(messages[1].extra.reasoning_tokens > 0);
    assert.equal(messages[2].extra.reasoning_tokens, 0);
    assert.equal(messages[2].extra.conversation_rewrite_of, 'm2');
    assert.equal(Object.hasOwn(messages[2], 'swipes'), false);
    assert.ok(messages[1].extra.token_count > 0 && messages[2].extra.token_count > 0);
    assert.deepEqual(readArtifact(directories, accepted.job.id, 'result'), { messageId: 'm2', text: 'Fresh first line\n\nFresh second line' });
});

test('rewriting the same reply again replaces the bubbles the earlier rewrite added', async () => {
    const directories = makeDirectories();
    saveStore(directories, store => {
        Object.assign(store.characters['nova.png'].branches.main.messages[1], { send_date: '1 Jan 2026', created_at: 1700000000002 });
    });
    const ids = [];
    const replies = ['Fresh one\nFresh two\nFresh three', 'Next one\nNext two', 'Only line'];
    registerConversationRewriteJobs({ generate: async () => ({ text: replies[ids.length] }) });
    for (const [attempt, text] of replies.entries()) {
        const { request, body } = await submission(directories, { key: `again-${attempt}` });
        const accepted = await acceptConversationRewrite(request, body);
        await runJob(getJob(directories, accepted.job.id));
        await runJob(getJob(directories, accepted.job.id));
        const messages = readMessages(directories);
        const expected = text.split('\n').length;
        assert.deepEqual(messages.map(message => message.mes), ['hi', ...text.split('\n'), 'how are you']);
        assert.equal(messages.length, 2 + expected);
        assert.ok(messages.slice(2, 1 + expected).every(message => message.extra.conversation_rewrite_of === 'm2'));
        assert.ok(messages.slice(2, 1 + expected).every(message => message.send_date === '1 Jan 2026' && message.created_at === 1700000000002));
        ids.push(messages.slice(2, 1 + expected).map(message => message.id));
        assert.equal(messages.some(message => message.id === 'm2'), true);
    }
    assert.equal(new Set(ids.flat()).size, 2 + 1, 'each rewrite gives its bubbles their own ids');
    assert.deepEqual(readMessages(directories).map(message => [message.id, message.mes]), [['m1', 'hi'], ['m2', 'Only line'], ['m3', 'how are you']]);
});

/** Rewrite one message with a fixed reply and run the job twice, as a resumed worker would. */
async function rewriteLine(directories, { messageId, text }) {
    let reply = '';
    registerConversationRewriteJobs({ generate: async () => ({ text: reply }) });
    reply = text;
    const { request, body } = await submission(directories, { messageId, through: readMessages(directories).length, key: `line-${messageId}-${text}` });
    const accepted = await acceptConversationRewrite(request, body);
    await runJob(getJob(directories, accepted.job.id));
    await runJob(getJob(directories, accepted.job.id));
    assert.equal(getJob(directories, accepted.job.id).state, 'completed');
}

const lines = directories => readMessages(directories).map(message => [message.mes, message.extra?.conversation_rewrite_of ?? null]);

test('rewriting the last line of a split reply leaves its other lines alone', async () => {
    const directories = makeDirectories();
    await rewriteLine(directories, { messageId: 'm2', text: 'First\nSecond\nThird' });
    const third = readMessages(directories)[3];
    assert.equal(third.mes, 'Third');

    await rewriteLine(directories, { messageId: third.id, text: 'New third\nFourth' });

    const messages = readMessages(directories);
    assert.deepEqual(lines(directories), [
        ['hi', null], ['First', null], ['Second', 'm2'], ['New third', 'm2'], ['Fourth', third.id], ['how are you', null],
    ]);
    assert.equal(messages[3].id, third.id, 'the rewritten line keeps its id');
});

test('rewriting a line of a split reply twice replaces only the bubbles added to that line', async () => {
    const directories = makeDirectories();
    await rewriteLine(directories, { messageId: 'm2', text: 'First\nSecond\nThird' });
    const second = readMessages(directories)[2];

    await rewriteLine(directories, { messageId: second.id, text: 'New second\nSecond again' });
    const messages = readMessages(directories);
    assert.deepEqual(lines(directories), [
        ['hi', null], ['First', null], ['New second', 'm2'], ['Second again', second.id], ['Third', 'm2'], ['how are you', null],
    ]);
    assert.equal(messages[2].id, second.id);
    const added = messages[3].id;

    await rewriteLine(directories, { messageId: second.id, text: 'Only second' });
    assert.deepEqual(lines(directories), [
        ['hi', null], ['First', null], ['Only second', 'm2'], ['Third', 'm2'], ['how are you', null],
    ]);
    assert.equal(readMessages(directories)[2].id, second.id);
    assert.equal(readMessages(directories).some(message => message.id === added), false, 'the bubble added to the line is gone');
});

test('rewriting a reply removes the lines added to it and the lines added to those lines', async () => {
    const directories = makeDirectories();
    await rewriteLine(directories, { messageId: 'm2', text: 'First\nSecond\nThird' });
    const second = readMessages(directories)[2];
    await rewriteLine(directories, { messageId: second.id, text: 'New second\nSecond again' });
    assert.equal(readMessages(directories).length, 6);

    await rewriteLine(directories, { messageId: 'm2', text: 'Only line' });

    assert.deepEqual(lines(directories), [['hi', null], ['Only line', null], ['how are you', null]]);
    assert.equal(readMessages(directories)[1].id, 'm2');
});

test('bubbles added by a rewrite carry no picture, pin, reaction or reminder of the selected reply', async () => {
    const directories = makeDirectories();
    saveStore(directories, store => {
        const selected = store.characters['nova.png'].branches.main.messages[1];
        Object.assign(selected, { image_url: 'user-images/pic.png', swipes: ['hello there', 'other'], swipe_id: 1, is_system: false, send_date: '1 Jan 2026', created_at: 1700000000002 });
        Object.assign(selected.extra, { conversation_mode_image: { prompt: 'cat' }, conversation_pinned: true, conversation_reactions: { '❤️': ['u'] },
            conversation_mode_reminder: { label: 'Call' }, token_count: 99, reasoning_tokens: 5 });
    });
    registerConversationRewriteJobs({ generate: async () => ({ text: 'New first\nNew second\nNew third' }) });
    const { request, body } = await submission(directories, { key: 'extras' });
    const accepted = await acceptConversationRewrite(request, body);
    await runJob(getJob(directories, accepted.job.id));

    const [, leader, ...rest] = readMessages(directories);
    const added = rest.slice(0, -1);
    assert.equal(leader.image_url, 'user-images/pic.png');
    assert.equal(leader.extra.conversation_pinned, true);
    assert.deepEqual(added.map(message => message.mes), ['New second', 'New third']);
    for (const message of added) {
        assert.deepEqual(Object.keys(message).sort(), ['created_at', 'extra', 'id', 'mes', 'name', 'role', 'send_date'].sort());
        assert.deepEqual(Object.keys(message.extra).sort(), ['conversation_rewrite_of', 'reasoning_tokens', 'token_count']);
        assert.equal(message.role, 'character');
        assert.equal(message.name, 'Nova');
        assert.ok(message.extra.token_count > 0);
    }
    const partner = makeDirectories();
    saveStore(partner, store => {
        Object.assign(store.characters['nova.png'].branches.main.messages[1].extra, { partner_avatar: 'kit.png', groupId: 'g1' });
    });
    registerConversationRewriteJobs({ generate: async () => ({ text: 'Kit first\nKit second' }) });
    const kit = await submission(partner, { key: 'partner', mode: 'polish' });
    const kitJob = await acceptConversationRewrite(kit.request, kit.body);
    await runJob(getJob(partner, kitJob.job.id));
    assert.deepEqual(Object.keys(readMessages(partner)[2].extra).sort(), ['conversation_rewrite_of', 'partner_avatar', 'reasoning_tokens', 'token_count']);
});

test('rewriting the oldest message of a full thread keeps the rewritten message', async () => {
    const directories = makeDirectories();
    saveStore(directories, store => {
        const first = store.characters['nova.png'].branches.main.messages[1];
        first.mes = 'the oldest reply';
        store.characters['nova.png'].branches.main.messages = [first,
            ...Array.from({ length: MAX_THREAD_MESSAGES - 1 }, (_, at) => ({ id: `later-${at}`, role: 'user', name: 'User', mes: `later ${at}` }))];
    });
    registerConversationRewriteJobs({ generate: async () => ({ text: 'Rewritten one\nRewritten two\nRewritten three' }) });
    const { request, body } = await submission(directories, { key: 'full-thread', through: 1 });
    const accepted = await acceptConversationRewrite(request, body);
    await runJob(getJob(directories, accepted.job.id));

    const messages = readMessages(directories);
    assert.equal(messages.length, MAX_THREAD_MESSAGES);
    assert.deepEqual(messages.slice(0, 4).map(message => [message.id, message.mes]), [
        ['m2', 'Rewritten one'], [messages[1].id, 'Rewritten two'], [messages[2].id, 'Rewritten three'], ['later-2', 'later 2'],
    ]);
    assert.ok(messages.some(message => message.id === readArtifact(directories, accepted.job.id, 'result').messageId));
});

test('an edit during the provider call keeps the original reply and never repeats the paid call', async () => {
    const directories = makeDirectories();
    let calls = 0;
    registerConversationRewriteJobs({ generate: async () => {
        calls += 1;
        saveStore(directories, store => { store.characters['nova.png'].branches.main.messages[0].mes = 'hi (edited)'; });
        return { text: 'Replacement' };
    } });
    const { request, body } = await submission(directories);
    const accepted = await acceptConversationRewrite(request, body);
    await runJob(getJob(directories, accepted.job.id));

    const job = getJob(directories, accepted.job.id);
    assert.notEqual(job.state, 'completed');
    assert.match(job.error.message, /original reply was kept/);
    assert.equal(readMessages(directories)[1].mes, 'hello there');
    assert.deepEqual(readArtifact(directories, accepted.job.id, 'reply'), { text: 'Replacement' });
    assert.equal(calls, 1);
});

test('a regeneration refuses before the provider call when its context already changed', async () => {
    const directories = makeDirectories();
    let calls = 0;
    registerConversationRewriteJobs({ generate: async () => { calls += 1; return { text: 'Nope' }; } });
    const { request, body } = await submission(directories);
    const accepted = await acceptConversationRewrite(request, body);
    saveStore(directories, store => { store.characters['nova.png'].branches.main.messages[1].mes = 'hand edited'; });
    await runJob(getJob(directories, accepted.job.id));

    assert.notEqual(getJob(directories, accepted.job.id).state, 'completed');
    assert.equal(calls, 0);
    assert.equal(readMessages(directories)[1].mes, 'hand edited');
});

test('a deleted reply is not recreated', async () => {
    const directories = makeDirectories();
    registerConversationRewriteJobs({ generate: async () => {
        saveStore(directories, store => { store.characters['nova.png'].branches.main.messages.splice(1, 1); });
        return { text: 'Ghost' };
    } });
    const { request, body } = await submission(directories);
    const accepted = await acceptConversationRewrite(request, body);
    await runJob(getJob(directories, accepted.job.id));

    assert.notEqual(getJob(directories, accepted.job.id).state, 'completed');
    assert.equal(readMessages(directories).some(message => message.mes === 'Ghost'), false);
});

test('an empty provider reply fails honestly and leaves the reply alone', async () => {
    const directories = makeDirectories();
    registerConversationRewriteJobs({ generate: async () => ({ text: '   ' }) });
    const { request, body } = await submission(directories, { mode: 'polish', extra: {} });
    const accepted = await acceptConversationRewrite(request, body);
    await runJob(getJob(directories, accepted.job.id));

    const job = getJob(directories, accepted.job.id);
    assert.equal(job.state, 'failed');
    assert.equal(job.error.message, 'Could not rewrite the reply. The model returned no text.');
    assert.equal(readMessages(directories)[1].mes, 'hello there');
});

test('submissions that cannot be rewritten are refused without a job', async () => {
    const directories = makeDirectories();
    registerConversationRewriteJobs({ generate: async () => ({ text: 'x' }) });
    const user = await submission(directories, { messageId: 'm1', through: 1, key: 'user-message' });
    await assert.rejects(acceptConversationRewrite(user.request, user.body), /Only a character reply/);
    const outside = await submission(directories, { messageId: 'm2', through: 1, key: 'outside' });
    await assert.rejects(acceptConversationRewrite(outside.request, outside.body), /part of the captured context/);
    const mode = await submission(directories, { key: 'mode' });
    await assert.rejects(acceptConversationRewrite(mode.request, { ...mode.body, mode: 'translate' }), /mode is invalid/);
    const zone = await submission(directories, { key: 'zone' });
    await assert.rejects(acceptConversationRewrite(zone.request, { ...zone.body, timeZone: 'Mars/Olympus' }), /timezone is invalid/);
    assert.equal(listJobs(directories, { owner: 'tester', includeDismissed: true }).length, 0);

    const reused = await submission(directories, { key: 'reused' });
    await acceptConversationRewrite(reused.request, reused.body);
    await assert.rejects(acceptConversationRewrite(reused.request, { ...reused.body, options: { ...reused.body.options, responseLength: 300 } }), /another operation/);
});

test('a paused rewrite without its saved request fails for a deliberate retry after a crash', async () => {
    const directories = makeDirectories();
    const { request, body } = await submission(directories);
    const accepted = await acceptConversationRewrite(request, body);
    fs.rmSync(path.join(directories.root, 'jobs', 'artifacts'), { recursive: true, force: true });
    assert.equal(readArtifact(directories, accepted.job.id, 'request'), undefined);
    const job = await finalizeConversationRewriteSubmission(request, getJob(directories, accepted.job.id));
    assert.equal(job.state, 'failed');
    assert.equal(job.recoverability, 'needs-retry');
});

test('marked assistant rewrite uses declared context limit without subtracting responseLength', async () => {
    const directories = makeDirectories();
    initialiseRoleplayAccount({ owner: path.basename(directories.root), directories });
    const card = fs.readFileSync(new URL('../default/content/assistants/miso-neutral/card.json', import.meta.url), 'utf8');
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png, card));
    registerConversationRewriteJobs({ generate: async () => ({ text: 'Updated assistant reply' }) });
    const setMaxContext = maxContext => {
        const current = JSON.parse(fs.readFileSync(file(directories), 'utf8'));
        current._version += 1;
        current.oai_settings = { ...current.oai_settings, openai_max_context: maxContext };
        fs.writeFileSync(file(directories), JSON.stringify(current));
    };
    const rewriteOptions = { prompt: [{ role: 'user', content: 'Rewrite it' }], systemPrompt: 'Be Miso.', responseLength: 16000 };
    for (const maxContext of [8192, 16384]) {
        setMaxContext(maxContext);
        const { request, body } = await submission(directories, { key: `assistant-${maxContext}`, extra: { options: rewriteOptions } });
        const accepted = await acceptConversationRewrite(request, body);
        assert.equal(accepted.created, true);
    }
    setMaxContext(50);
    const tiny = await submission(directories, { key: 'assistant-50', extra: { options: rewriteOptions } });
    await assert.rejects(acceptConversationRewrite(tiny.request, tiny.body), /does not fit/);
});
