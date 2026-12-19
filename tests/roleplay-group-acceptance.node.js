import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, png } from './roleplay-transactions-fixture.js';

const { write: writeCard } = await import('../src/character-card-parser.js');
const { acceptRoleplayGroupTurn } = await import('../src/generation/roleplay-acceptance.js');
const { getJob } = await import('../src/jobs/store.js');

function saved(t, { disabled = [] } = {}) {
    const f = fixture(t, true);
    const dirs = f.scope.directories;
    f.records[1].extra = {};
    f.records.push({ name: 'User', is_user: true, mes: 'Hello, both of you.', extra: {} });
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    fs.writeFileSync(path.join(dirs.characters, 'Other.png'), writeCard(png,
        JSON.stringify({ name: 'Other', description: 'Second member', data: { name: 'Other', description: 'Second member' } })));
    fs.writeFileSync(path.join(dirs.groups, 'group.json'), JSON.stringify({ id: 'group', members: ['Nova.png', 'Other.png'],
        disabled_members: disabled, chats: ['Source', 'New'], activation_strategy: 0, generation_mode: 0 }));
    dirs.openAI_Settings = path.join(dirs.root, 'openai-presets');
    fs.mkdirSync(dirs.openAI_Settings);
    fs.writeFileSync(path.join(dirs.openAI_Settings, 'Main.json'), JSON.stringify({ openai_max_context: 4096 }));
    fs.writeFileSync(path.join(dirs.root, 'settings.json'), JSON.stringify({
        _settingsRevision: 7,
        world_info_settings: { world_info: { globalSelect: [] } },
        main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18000/v1', openai_max_context: 4096, openai_max_tokens: 512 },
    }));
    const account = { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch };
    const request = () => ({ user: { profile: { handle: f.scope.owner }, directories: dirs } });
    const body = (rest = {}) => ({ key: 'group-turn', name: 'group.reply',
        source: { locator: { chat: f.locator.chat, group: true, groupId: 'group' } },
        messageCount: f.records.length - 1, forcedAvatars: ['Other.png', 'Nova.png'], generationId: 99, account,
        acknowledgement: { account: f.scope.owner, settingsRevision: 7 }, ...rest });
    return { f, dirs, request, body };
}

test('a whole group turn is accepted once with the speakers the page chose, in order', async t => {
    const s = saved(t);
    const first = await acceptRoleplayGroupTurn(s.request(), s.body());
    assert.equal(first.created, true);
    const job = getJob(s.dirs, first.jobId);
    assert.deepEqual(job.intent.request.group.speakers.map(speaker => speaker.avatar), ['Other.png', 'Nova.png']);
    assert.equal(job.intent.request.group.generationId, 99);
    const second = await acceptRoleplayGroupTurn(s.request(), s.body());
    assert.equal(second.jobId, first.jobId);
    assert.equal(second.created, false);
});

test('a group turn carries only bounded browser-local macro names to every speaker', async t => {
    const s = saved(t);
    const rejected = ['privateGreeting', [1], [null], [''], [' private greeting '], ['1private'],
        ['{{privateGreeting}}'], ['a'.repeat(513)], Array.from({ length: 513 }, (_, index) => `macro${index}`)];
    for (const [index, browserMacros] of rejected.entries()) {
        await assert.rejects(acceptRoleplayGroupTurn(s.request(), s.body({ key: `bad-browser-${index}`, browserMacros })),
            error => error.status === 400 && error.apiError === 'roleplay_workflow_invalid', String(browserMacros).slice(0, 40));
    }
    const accepted = await acceptRoleplayGroupTurn(s.request(), s.body({
        key: 'browser-names', browserMacros: [' PrivateGreeting ', 'privategreeting', 'ME-PrivateGreeting'],
    }));
    const job = getJob(s.dirs, accepted.jobId);
    assert.deepEqual(job.intent.request.worldInfo.browserMacros, ['privategreeting', 'me-privategreeting']);
    for (const speaker of job.intent.request.group.speakers) {
        assert.deepEqual(speaker.worldInfo.browserMacros, ['privategreeting', 'me-privategreeting']);
    }
});

test('a group turn is refused when the chat moved on or a chosen speaker is disabled', async t => {
    const s = saved(t, { disabled: ['Other.png'] });
    await assert.rejects(acceptRoleplayGroupTurn(s.request(), s.body({ key: 'moved', messageCount: 1 })),
        error => error.status === 409 && error.apiError === 'roleplay_workflow_anchor');
    await assert.rejects(acceptRoleplayGroupTurn(s.request(), s.body({ key: 'disabled' })), error => error.status >= 400);
    await assert.rejects(acceptRoleplayGroupTurn(s.request(), s.body({ key: 'empty', forcedAvatars: [] })), error => error.status === 400);
    await assert.rejects(acceptRoleplayGroupTurn(s.request(), s.body({ key: 'stale', acknowledgement: { account: s.f.scope.owner, settingsRevision: 3 } })),
        error => error.status === 409);
});

test('a group turn is refused when a chosen speaker is away, and a first speaker who missed the line hears it', async t => {
    const s = saved(t);
    const rewrite = edit => {
        const records = fs.readFileSync(s.f.filename, 'utf8').split('\n').map(line => JSON.parse(line));
        edit(records);
        fs.writeFileSync(s.f.filename, records.map(record => JSON.stringify(record)).join('\n'));
    };
    rewrite(records => {
        records.at(-1).extra.group_scene = { present: ['Nova.png', 'Other.png'], whisper_to: [] };
        records[0].chat_metadata = { ...records[0].chat_metadata, group_scene: { away: ['Other.png'], location: '', whisper_to: [] } };
    });
    await assert.rejects(acceptRoleplayGroupTurn(s.request(), s.body({ key: 'away' })),
        error => error.status === 409 && error.apiError === 'roleplay_group_scene');
    rewrite(records => { records[0].chat_metadata.group_scene.away = []; });
    const heard = getJob(s.dirs, (await acceptRoleplayGroupTurn(s.request(), s.body({ key: 'heard' }))).jobId);
    assert.deepEqual(heard.intent.request.group.speakers.map(speaker => speaker.hears ?? null), [null, null]);

    const m = saved(t);
    const records = fs.readFileSync(m.f.filename, 'utf8').split('\n').map(line => JSON.parse(line));
    records.at(-1).extra.group_scene = { present: ['Nova.png'], whisper_to: [] };
    fs.writeFileSync(m.f.filename, records.map(record => JSON.stringify(record)).join('\n'));
    const missed = getJob(m.dirs, (await acceptRoleplayGroupTurn(m.request(), m.body({ key: 'missed' }))).jobId);
    assert.deepEqual(missed.intent.request.group.speakers.map(speaker => speaker.hears ?? null), [records.length - 2, null]);
    assert.equal(missed.intent.request.group.speakers[0].worldInfo.groupHears, records.length - 2);
});

test('a whispered group turn is written by the server for the members the whisper is for', async t => {
    const s = saved(t);
    const rewrite = edit => {
        const records = fs.readFileSync(s.f.filename, 'utf8').split('\n').map(line => JSON.parse(line));
        edit(records);
        fs.writeFileSync(s.f.filename, records.map(record => JSON.stringify(record)).join('\n'));
    };
    rewrite(records => {
        records.at(-1).extra.group_scene = { present: ['Nova.png'], whisper_to: ['Nova.png'] };
        records[0].chat_metadata = { ...records[0].chat_metadata, group_scene: { away: [], location: 'The archive', whisper_to: ['Nova.png'], sees_all: ['Other.png'] } };
    });
    await assert.rejects(acceptRoleplayGroupTurn(s.request(), s.body({ key: 'whisper-other' })),
        error => error.status === 409 && /not distinct enabled members/.test(error.message));
    const job = getJob(s.dirs, (await acceptRoleplayGroupTurn(s.request(), s.body({ key: 'whisper', forcedAvatars: ['Nova.png'] }))).jobId);
    const [speaker] = job.intent.request.group.speakers;
    assert.equal(job.intent.request.group.speakers.length, 1);
    assert.deepEqual(speaker.whisper, ['Nova']);
    assert.deepEqual(speaker.audience, { present: ['Nova.png', 'Other.png'], whisper_to: ['Nova.png'] });
});

function directed(t) {
    const s = saved(t);
    const group = path.join(s.dirs.groups, 'group.json');
    fs.writeFileSync(group, JSON.stringify({ ...JSON.parse(fs.readFileSync(group, 'utf8')), activation_strategy: 4 }));
    return s;
}

test('a Scene Director turn is accepted with the Director\'s note for every chosen speaker', async t => {
    const s = directed(t);
    for (const [index, directorReason] of [7, ['note'], 'x'.repeat(1001)].entries()) {
        await assert.rejects(acceptRoleplayGroupTurn(s.request(), s.body({ key: `bad-director-${index}`, directorReason })),
            error => error.status === 400, String(directorReason).slice(0, 20));
    }
    const job = getJob(s.dirs, (await acceptRoleplayGroupTurn(s.request(),
        s.body({ key: 'director', directorReason: ' Other heard the question first. ' }))).jobId);
    assert.equal(job.intent.request.group.directorReason, 'Other heard the question first.');
    assert.deepEqual(job.intent.request.group.speakers.map(speaker => speaker.worldInfo.groupTurn.directorReason),
        ['Other heard the question first.', 'Other heard the question first.']);
    const b = directed(t);
    const blank = getJob(b.dirs, (await acceptRoleplayGroupTurn(b.request(), b.body({ key: 'director-blank', directorReason: '  ' }))).jobId);
    assert.equal(Object.hasOwn(blank.intent.request.group, 'directorReason'), false);
});

test('a group turn with a Narrator is accepted for the server and the Narrator keeps its role', async t => {
    const s = saved(t);
    const group = path.join(s.dirs.groups, 'group.json');
    fs.writeFileSync(group, JSON.stringify({ ...JSON.parse(fs.readFileSync(group, 'utf8')), member_roles: { 'Other.png': 'narrator' } }));
    const job = getJob(s.dirs, (await acceptRoleplayGroupTurn(s.request(), s.body({ key: 'narrator' }))).jobId);
    assert.deepEqual(job.intent.request.group.speakers.map(speaker => [speaker.avatar, speaker.narrator ?? false]),
        [['Other.png', true], ['Nova.png', false]]);
    assert.equal(job.intent.request.group.speakers[0].worldInfo.groupTurn.narrator, true);
});
