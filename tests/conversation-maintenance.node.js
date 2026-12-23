import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { SETTINGS_FILE, CONVERSATION_STORE_KEY } = await import('../src/constants.js').then(async constants => ({
    ...constants, CONVERSATION_STORE_KEY: 'neconyan_conversation',
}));
const { acceptConversationSchedule, acceptConversationSummary, registerConversationMaintenanceJobs, buildConversationSummaryPrompt, finalizeConversationMaintenanceSubmission } = await import('../src/generation/conversation-maintenance.js');
const { commitConversationStoreEffect, wasConversationAutomaticOccurrenceAccepted } = await import('../src/generation/conversation-effects.js');
const { getConversationSummarySubmissionKey } = await import('../src/generation/conversation-auto-policy.js');
const { getJob, listJobs, mutateJobs, updateJob } = await import('../src/jobs/store.js');
const { runChatProfile } = await import('../src/generation/service.js');
const { testExports: { runJob }, setDirectoriesResolver } = await import('../src/jobs/runner.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
const { readArtifact, writeArtifact } = await import('../src/jobs/artifacts.js');
const { scanConversationAutonomy } = await import('../src/generation/conversation-worker.js');
const { write: writeCard } = await import('../src/character-card-parser.js');
const { prepareSettingsSave } = await import('../src/settings-version.js');
const { roleplayHash } = await import('../src/roleplay-store.js');

after(() => cancelAutoSaves());

function makeDirectories() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-maintenance-'));
    for (const name of ['characters', 'groups', 'userImages']) fs.mkdirSync(path.join(root, name), { recursive: true });
    return { root, characters: path.join(root, 'characters'), groups: path.join(root, 'groups'), userImages: path.join(root, 'userImages') };
}

function writeSettings(directories) {
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify({
        _version: 0,
        extension_settings: {
            connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'gpt-4o' }] },
            [CONVERSATION_STORE_KEY]: {
                version: 1,
                settings: { connection_profile: 'saved' },
                characters: {
                    'nova.png': {
                        settings: {}, activeBranchId: 'main',
                        branches: {
                            main: {
                                id: 'main', name: 'Main', createdAt: 1,
                                messages: [
                                    { id: 'm1', role: 'user', name: 'User', mes: 'hi' },
                                    { id: 'm2', role: 'character', name: 'Nova', mes: 'hello there' },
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
    return JSON.parse(fs.readFileSync(path.join(directories.root, SETTINGS_FILE), 'utf8'));
}

function readBranch(directories) {
    return JSON.parse(fs.readFileSync(path.join(directories.root, SETTINGS_FILE), 'utf8'))
        .extension_settings[CONVERSATION_STORE_KEY].characters['nova.png'];
}

test('a forced summary runs natively and is saved once with its cursor', async () => {
    const directories = makeDirectories();
    writeSettings(directories);
    const request = { user: { profile: { handle: 'tester' }, directories } };
    setDirectoriesResolver(() => directories);
    registerConversationMaintenanceJobs({ generate: async () => ({ text: '- Nova and the user are friendly.' }) });

    const accepted = await acceptConversationSummary(request, { submissionKey: 'summary-1', force: true, target: { avatar: 'nova.png', branchId: 'main' } }, { automatic: false });
    assert.equal(accepted.created, true);
    await runJob(getJob(directories, accepted.job.id));
    const character = readBranch(directories);
    assert.equal(character.branches.main.memorySummary, '- Nova and the user are friendly.');
    assert.equal(character.branches.main.memorySummaryThrough, 'm3');
    assert.equal(character.branches.main.memoryMessageCount, 3);
    assert.equal(character.memorySummary, '- Nova and the user are friendly.');
    assert.equal(character.memorySummaryThrough, 'm3');
    assert.equal(character.memoryMessageCount, 3);
    assert.equal(typeof character.memoryUpdatedAt, 'number');

    const duplicate = await acceptConversationSummary(request, { submissionKey: 'summary-1', force: true, target: { avatar: 'nova.png', branchId: 'main' } });
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.job.id, accepted.job.id);
});

test('a schedule runs natively and replaces the character schedule', async () => {
    const directories = makeDirectories();
    writeSettings(directories);
    const request = { user: { profile: { handle: 'tester' }, directories } };
    setDirectoriesResolver(() => directories);
    const schedule = { talkativeness: 40, inactivityThresholdMinutes: 90, generatedAt: 123, days: { 0: [{ time: '08:00-12:00', activity: 'working', status: 'dnd' }] } };
    registerConversationMaintenanceJobs({ generate: async () => ({ text: JSON.stringify(schedule) }) });

    const accepted = await acceptConversationSchedule(request, { submissionKey: 'schedule-1', target: { avatar: 'nova.png', branchId: 'main' } });
    assert.equal(accepted.created, true);
    await runJob(getJob(directories, accepted.job.id));
    const finished = getJob(directories, accepted.job.id);
    assert.equal(finished.state, 'completed', JSON.stringify(finished.error));
    const saved = JSON.parse(fs.readFileSync(path.join(directories.root, SETTINGS_FILE), 'utf8'));
    assert.deepEqual(readBranch(directories).schedule.days['0'][0], schedule.days['0'][0]);
    assert.equal(readBranch(directories).schedule.talkativeness, 40);
    const character = readBranch(directories);
    const autoSchedule = JSON.parse(character.settings.auto_schedule);
    assert.equal(autoSchedule.talkativeness, 40);
    assert.equal(autoSchedule.days['0'][0].status, 'dnd');
    assert.equal(typeof autoSchedule.generatedAt, 'number');
    assert.equal(character.settings.inactivity_threshold, 90);
    assert.equal(saved.extension_settings[CONVERSATION_STORE_KEY].settings.auto_schedule, undefined);
});

function addOwnedGroup(directories) {
    const file = path.join(directories.root, SETTINGS_FILE);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const store = saved.extension_settings[CONVERSATION_STORE_KEY];
    store.groups = [{ id: 'crew', personaId: '', name: 'Crew', members: ['nova.png', 'mira.png'], conversation_settings: { talkativeness: 10 }, createdAt: 1, updatedAt: 1 }];
    store.characters['group:crew:nova.png'] = { settings: {}, activeBranchId: 'main', branches: { main: { id: 'main', name: 'Main', createdAt: 5, messages: [] } } };
    fs.writeFileSync(file, JSON.stringify(saved));
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    for (const [avatar, name] of [['nova.png', 'Nova'], ['mira.png', 'Mira']]) {
        fs.writeFileSync(path.join(directories.characters, avatar), writeCard(png, JSON.stringify({ name })));
    }
}

function readStore(directories) {
    return JSON.parse(fs.readFileSync(path.join(directories.root, SETTINGS_FILE), 'utf8')).extension_settings[CONVERSATION_STORE_KEY];
}

test('a group schedule is saved where the character schedule is read and paces the owned group', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    writeSettings(directories);
    addOwnedGroup(directories);
    const request = { user: { profile: { handle: 'tester' }, directories } };
    setDirectoriesResolver(() => directories);
    const schedule = { talkativeness: 70, inactivityThresholdMinutes: 45, days: { 1: [{ time: '09:00-17:00', activity: 'studying', status: 'away' }] } };
    registerConversationMaintenanceJobs({ generate: async () => ({ text: JSON.stringify(schedule) }) });
    const accepted = await acceptConversationSchedule(request, { submissionKey: 'group-schedule', target: { avatar: 'nova.png', groupId: 'crew', branchId: 'main' } });
    await runJob(getJob(directories, accepted.job.id));
    assert.equal(getJob(directories, accepted.job.id).state, 'completed');
    const store = readStore(directories);
    assert.equal(store.characters['nova.png'].schedule.days['1'][0].activity, 'studying');
    assert.equal(store.characters['group:crew:nova.png'].schedule, undefined);
    assert.equal(JSON.parse(store.characters['group:crew:nova.png'].settings.auto_schedule).talkativeness, 70);
    assert.equal(store.characters['group:crew:nova.png'].settings.talkativeness, undefined);
    assert.equal(store.groups[0].conversation_settings.talkativeness, 70);
    assert.equal(store.groups[0].conversation_settings.inactivity_threshold, 45);
    assert.equal(store.characters['nova.png'].branches.main.messages.length, 3);
});

test('a hand-edited schedule is normalised and saved without a job or provider request', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    writeSettings(directories);
    addOwnedGroup(directories);
    const request = { user: { profile: { handle: 'tester' }, directories } };
    const edited = { talkativeness: 250, inactivityThresholdMinutes: 60, days: { 2: [
        { time: '18:00-20:00', activity: 'dinner', status: 'away' },
        { time: '07:00-08:00', activity: 'x'.repeat(400), status: 'online' },
    ] } };
    const solo = await acceptConversationSchedule(request, { submissionKey: 'edit-solo', target: { avatar: 'nova.png' }, schedule: edited });
    assert.equal(solo.applied, true);
    assert.equal(solo.schedule.talkativeness, 100);
    assert.deepEqual(solo.schedule.days['2'].map(block => block.time), ['07:00-08:00', '18:00-20:00']);
    assert.equal(solo.schedule.days['2'][0].activity.length, 200);
    let store = readStore(directories);
    assert.equal(store.characters['nova.png'].schedule.days['2'][1].activity, 'dinner');
    assert.equal(store.characters['nova.png'].settings.talkativeness, 100);
    await acceptConversationSchedule(request, { submissionKey: 'edit-group', target: { avatar: 'nova.png', groupId: 'crew' }, schedule: { ...edited, talkativeness: 30 } });
    store = readStore(directories);
    assert.equal(store.groups[0].conversation_settings.talkativeness, 30);
    assert.equal(store.characters['nova.png'].schedule.talkativeness, 30);
    await assert.rejects(acceptConversationSchedule(request, { submissionKey: 'edit-bad', target: { avatar: 'nova.png' }, schedule: { days: 'never' } }), /invalid/);
    await assert.rejects(acceptConversationSchedule(request, { submissionKey: 'edit-stranger', target: { avatar: 'nova.png', groupId: 'crew', personaId: 'other.png' }, schedule: edited }), /no longer available/);
    assert.equal(listJobs(directories, { owner: 'tester', includeDismissed: true }).length, 0);
});

test('automatic summaries require enabled server ownership and forced summaries still require history', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    const saved = writeSettings(directories);
    const store = saved.extension_settings[CONVERSATION_STORE_KEY];
    const thread = store.characters['nova.png'];
    const persist = () => fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(saved));
    const request = { user: { profile: { handle: 'tester' }, directories } };
    const body = { submissionKey: 'auto-enabled', target: { avatar: 'nova.png', branchId: 'main' } };
    thread.branches.main.messages = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, role: 'character', mes: 'Hello' }));
    store.automation = { mode: 'server' };
    thread.settings.enabled = false;
    persist();
    assert.equal((await acceptConversationSummary(request, body, { automatic: true })).skipped, 'disabled');
    thread.settings.enabled = true;
    delete store.automation;
    persist();
    assert.equal((await acceptConversationSummary(request, body, { automatic: true })).skipped, 'disabled');
    thread.branches.main.messages = [{ id: 'empty', role: 'system', mes: '' }];
    persist();
    assert.equal((await acceptConversationSummary(request, { ...body, force: true })).skipped, 'not-enough-messages');
    assert.equal(listJobs(directories, { owner: 'tester' }).length, 0);
    thread.branches.main.messages = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, role: 'character', mes: 'Hello' }));
    store.automation = { mode: 'server' };
    persist();
    assert.equal((await acceptConversationSummary(request, body, { automatic: true })).created, true);
});

test('automatic summaries wait quietly for image review and resume without consuming their occurrence', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    const saved = writeSettings(directories);
    const store = saved.extension_settings[CONVERSATION_STORE_KEY];
    store.automation = { mode: 'server' };
    store.userStatus = 'offline';
    const thread = store.characters['nova.png'];
    thread.settings.enabled = true;
    thread.branches.main.messages = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, role: 'user', mes: `Message ${i}` }));
    const quote = { messageId: 'missing-source', name: 'Nova', text: 'Unreviewed image description', attachmentSummary: '[Attachments: image]' };
    thread.branches.main.messages.at(-1).extra = { conversation_reply_to: quote };
    saved.power_user = { neconyan_prompt_media: { version: 1, images: 'display-only' } };
    const file = path.join(directories.root, SETTINGS_FILE);
    fs.writeFileSync(file, JSON.stringify(saved));
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png, JSON.stringify({ name: 'Nova' })));
    const request = { user: { profile: { handle: 'tester' }, directories } };
    const target = { avatar: 'nova.png', branchId: 'main' };
    const submissionKey = getConversationSummarySubmissionKey(target, 'm39');
    const errors = t.mock.method(console, 'error', () => {});
    const generate = t.mock.fn(async () => ({ text: 'Reviewed memory.' }));
    setDirectoriesResolver(() => directories);
    registerConversationMaintenanceJobs({ generate });

    for (const now of [Date.now(), Date.now() + 30000]) {
        const result = await scanConversationAutonomy({ owners: ['tester'], directoriesFor: () => directories, now });
        assert.deepEqual(result.accepted, []);
    }
    assert.equal(errors.mock.callCount(), 0);
    assert.deepEqual(await acceptConversationSummary(request, { submissionKey, target }, { automatic: true }), {
        created: false, skipped: 'image-review-required',
    });
    await assert.rejects(acceptConversationSummary(request, { submissionKey: 'manual-review', target, force: true }), {
        code: 'ROLEPLAY_IMAGE_INPUT', status: 409,
        imageIssue: { reason: 'mixed-reply-context', index: 39, mediaIndex: -1, actions: ['review', 'display-only', 'caption'] },
    });
    assert.equal(generate.mock.callCount(), 0);
    assert.deepEqual(listJobs(directories, { owner: 'tester', includeDismissed: true }), []);
    assert.equal(wasConversationAutomaticOccurrenceAccepted(readStore(directories), submissionKey), false);
    const before = readBranch(directories).branches.main;

    const current = JSON.parse(fs.readFileSync(file, 'utf8'));
    const reviewed = structuredClone(current);
    const extra = reviewed.extension_settings[CONVERSATION_STORE_KEY].characters['nova.png'].branches.main.messages.at(-1).extra;
    extra.neconyan_image_context = {
        version: 1, mode: 'omit', source_hash: roleplayHash([extra.conversation_attachment_context ?? '', extra.conversation_reply_to]),
    };
    const prepared = prepareSettingsSave(reviewed, current, { conversationOnly: true, trustedConversationEffects: true });
    assert.equal(prepared.ok, true);
    fs.writeFileSync(file, JSON.stringify(prepared.settings));
    const result = await scanConversationAutonomy({ owners: ['tester'], directoriesFor: () => directories });
    assert.equal(result.accepted.length, 1);
    const job = getJob(directories, result.accepted[0]);
    assert.equal(job.type, 'conversation.summary');
    assert.equal(job.submissionKey, submissionKey);
    assert.equal(buildConversationSummaryPrompt(readArtifact(directories, job.id, 'request')).includes(quote.text), false);
    await runJob(job);
    assert.equal(getJob(directories, job.id).state, 'completed');
    assert.equal(generate.mock.callCount(), 1);
    const after = readBranch(directories).branches.main;
    assert.equal(after.memorySummary, 'Reviewed memory.');
    assert.equal(after.memorySummaryThrough, 'm39');
    assert.equal(after.memoryMessageCount, 40);
    assert.deepEqual(after.messages.at(-1).extra.conversation_reply_to, before.messages.at(-1).extra.conversation_reply_to);
    assert.equal(wasConversationAutomaticOccurrenceAccepted(readStore(directories), submissionKey), true);
    assert.deepEqual((await scanConversationAutonomy({ owners: ['tester'], directoriesFor: () => directories })).accepted, []);
    assert.equal(errors.mock.callCount(), 0);
});

test('automatic summary scans still report connection errors', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    const saved = writeSettings(directories);
    const store = saved.extension_settings[CONVERSATION_STORE_KEY];
    store.automation = { mode: 'server' };
    store.userStatus = 'offline';
    store.characters['nova.png'].settings.enabled = true;
    store.characters['nova.png'].branches.main.messages = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, role: 'user', mes: 'Hello' }));
    saved.extension_settings.connectionManager.profiles = [];
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(saved));
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png, JSON.stringify({ name: 'Nova' })));
    const errors = t.mock.method(console, 'error', () => {});
    await scanConversationAutonomy({ owners: ['tester'], directoriesFor: () => directories });
    assert.equal(errors.mock.callCount(), 1);
    assert.equal(errors.mock.calls[0].arguments[0], '[Conversation] Could not accept automatic summary:');
    assert.match(errors.mock.calls[0].arguments[1], /profile/i);
});

test('accepted summaries cannot overwrite intervening handwritten memory or clear operations', async t => {
    for (const [legacy, summary] of [[false, ''], [true, 'Handwritten memory'], [true, '']]) {
        const directories = makeDirectories();
        t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
        writeSettings(directories);
        const request = { user: { profile: { handle: 'tester' }, directories } };
        setDirectoriesResolver(() => directories);
        registerConversationMaintenanceJobs({ generate: async () => ({ text: 'Old generated memory' }) });
        const target = { avatar: 'nova.png', branchId: 'main' };
        const accepted = await acceptConversationSummary(request, { submissionKey: 'pending-summary', force: true, target });
        if (legacy) {
            const snapshot = readArtifact(directories, accepted.job.id, 'request');
            delete snapshot.memoryFingerprint;
            writeArtifact(directories, accepted.job.id, 'request', snapshot);
        }
        await acceptConversationSummary(request, { submissionKey: 'manual', target, branchCreatedAt: 1, summary });
        await runJob(getJob(directories, accepted.job.id));
        const job = getJob(directories, accepted.job.id);
        assert.equal(job.state, 'interrupted', JSON.stringify(job.error));
        assert.match(job.error.message, /memory changed/);
        assert.equal(readBranch(directories).branches.main.memorySummary, summary);
    }
});

test('automatic summaries retain the frozen history before release and pruning', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    const saved = writeSettings(directories);
    const store = saved.extension_settings[CONVERSATION_STORE_KEY];
    store.automation = { mode: 'server' };
    store.characters['nova.png'].settings.enabled = true;
    store.characters['nova.png'].branches.main.messages = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, role: 'character', mes: 'Hello' }));
    const file = path.join(directories.root, SETTINGS_FILE);
    fs.writeFileSync(file, JSON.stringify(saved));
    const request = { user: { profile: { handle: 'tester' }, directories } };
    const target = { avatar: 'nova.png', branchId: 'main' };
    const scanKey = getConversationSummarySubmissionKey(target, 'm38');
    const frozenKey = getConversationSummarySubmissionKey(target, 'm39');
    const accepted = await acceptConversationSummary(request, { submissionKey: scanKey, target }, { automatic: true });
    const retained = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of [scanKey, frozenKey]) assert.ok(wasConversationAutomaticOccurrenceAccepted(retained.extension_settings[CONVERSATION_STORE_KEY], key));
    updateJob(directories, accepted.job.id, { state: 'waiting', stage: 'preparing' });
    fs.writeFileSync(file, '{');
    await assert.rejects(finalizeConversationMaintenanceSubmission(request, getJob(directories, accepted.job.id)));
    assert.equal(getJob(directories, accepted.job.id).state, 'waiting');
    fs.writeFileSync(file, JSON.stringify(retained));
    await finalizeConversationMaintenanceSubmission(request, getJob(directories, accepted.job.id));
    assert.equal(getJob(directories, accepted.job.id).state, 'queued');
    mutateJobs(directories, jobLog => { jobLog.jobs = {}; });
    assert.equal((await acceptConversationSummary(request, { submissionKey: frozenKey, target }, { automatic: true })).skipped, 'already-accepted');
    assert.equal(listJobs(directories, { owner: 'tester' }).length, 0);
});

test('attachment-only and mixed messages retain their descriptions in native memory', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    const saved = writeSettings(directories);
    const branch = saved.extension_settings[CONVERSATION_STORE_KEY].characters['nova.png'].branches.main;
    branch.messages = [
        { id: 'image', role: 'user', mes: '', extra: { image_url: 'selfie.png' } },
        { id: 'mixed', role: 'character', mes: 'Look', extra: { media: [{ url: 'a.png', type: 'image', title: 'Selfie' }] } },
        { id: 'file', role: 'user', mes: '', extra: { files: [{ url: 'f', name: 'notes.txt' }] } },
    ];
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(saved));
    const request = { user: { profile: { handle: 'tester' }, directories } };
    const target = { avatar: 'nova.png', branchId: 'main' };
    const accepted = await acceptConversationSummary(request, { submissionKey: 'attachments', force: true, target });
    const snapshot = readArtifact(directories, accepted.job.id, 'request');
    assert.equal(snapshot.count, 3);
    assert.equal(snapshot.throughId, 'file');
    const prompt = buildConversationSummaryPrompt(snapshot);
    assert.match(prompt, /\[Attachments: generated image\]/);
    assert.match(prompt, /Look \[Attachments: image: Selfie\]/);
    assert.match(prompt, /\[Attachments: file: notes.txt\]/);
    await acceptConversationSummary(request, { submissionKey: 'manual-attachments', target, branchCreatedAt: 1, summary: 'Seen' });
    assert.equal(readBranch(directories).branches.main.memoryMessageCount, 3);
    branch.messages = [branch.messages[0]];
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(saved));
    assert.equal((await acceptConversationSummary(request, { submissionKey: 'image-only', force: true, target })).created, true);
});

test('automatic scans summarise attachment-only history and use its new attachment cursor', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    const saved = writeSettings(directories);
    const store = saved.extension_settings[CONVERSATION_STORE_KEY];
    store.automation = { mode: 'server' };
    store.userStatus = 'offline';
    store.characters['nova.png'].settings.enabled = true;
    store.characters['nova.png'].branches.main.messages = [];
    const file = path.join(directories.root, SETTINGS_FILE);
    fs.writeFileSync(file, JSON.stringify(saved));
    const png = fs.readFileSync(new URL('../default/content/backgrounds/__transparent.png', import.meta.url));
    fs.writeFileSync(path.join(directories.characters, 'nova.png'), writeCard(png, JSON.stringify({ name: 'Nova' })));
    setDirectoriesResolver(() => directories);
    registerConversationMaintenanceJobs({ generate: async () => ({ text: 'Attachment memory.' }) });
    for (const round of [1, 2]) {
        const current = JSON.parse(fs.readFileSync(file, 'utf8'));
        const incoming = structuredClone(current);
        incoming.extension_settings[CONVERSATION_STORE_KEY].characters['nova.png'].branches.main.messages.push(
            ...Array.from({ length: 40 }, (_, i) => ({ id: `image-${round}-${i}`, role: 'user', mes: '', extra: { image_url: `data:image/png;base64,${png.toString('base64')}` } })),
        );
        const prepared = prepareSettingsSave(incoming, current, { conversationOnly: true, trustedConversationEffects: true });
        assert.equal(prepared.ok, true);
        fs.writeFileSync(file, JSON.stringify(prepared.settings));
        const result = await scanConversationAutonomy({ owners: ['tester'], directoriesFor: () => directories });
        assert.equal(result.accepted.length, 1);
        const job = getJob(directories, result.accepted[0]);
        assert.equal(job.type, 'conversation.summary');
        const snapshot = readArtifact(directories, job.id, 'request');
        assert.equal(snapshot.throughId, `image-${round}-39`);
        assert.equal(snapshot.count, round * 40);
        await runJob(job);
        assert.equal(getJob(directories, job.id).state, 'completed');
    }
});

test('manual memory text and clearing advance native summary coverage without a provider request', async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    const saved = writeSettings(directories);
    const branch = saved.extension_settings[CONVERSATION_STORE_KEY].characters['nova.png'].branches.main;
    branch.messages = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, role: 'character', mes: `Message ${i}` }));
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(saved));
    const request = { user: { profile: { handle: 'tester' }, directories } };
    const body = { submissionKey: 'manual-text', target: { avatar: 'nova.png', branchId: 'main' }, branchCreatedAt: 1, summary: 'Hand-written memory' };
    assert.deepEqual(await acceptConversationSummary(request, body), { created: false, applied: true });
    assert.equal(readBranch(directories).branches.main.memorySummaryThrough, 'm39');
    assert.equal(readBranch(directories).branches.main.memoryMessageCount, 40);
    assert.equal((await acceptConversationSummary(request, { submissionKey: 'auto-after-manual', target: body.target }, { automatic: true })).skipped, 'not-enough-messages');
    assert.deepEqual(await acceptConversationSummary(request, { ...body, submissionKey: 'clear', summary: '', clearAll: true }), { created: false, applied: true });
    assert.equal(readBranch(directories).memorySummary, '');
    assert.equal((await acceptConversationSummary(request, { submissionKey: 'auto-after-clear', target: body.target }, { automatic: true })).skipped, 'not-enough-messages');
    assert.equal(listJobs(directories, { owner: 'tester' }).length, 0);
    await assert.rejects(acceptConversationSummary(request, { ...body, branchCreatedAt: 2 }), /replaced/);
    const legacy = JSON.parse(fs.readFileSync(path.join(directories.root, SETTINGS_FILE), 'utf8'));
    delete legacy.extension_settings[CONVERSATION_STORE_KEY].characters['nova.png'].branches.main.memorySummaryThrough;
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(legacy));
    assert.equal((await acceptConversationSummary(request, { submissionKey: 'auto-after-legacy-manual', target: body.target }, { automatic: true })).skipped, 'not-enough-messages');
});

test('a store effect is applied once and remembered across retries', async () => {
    const directories = makeDirectories();
    writeSettings(directories);
    const request = { user: { profile: { handle: 'tester' }, directories } };
    setDirectoriesResolver(() => directories);
    registerConversationMaintenanceJobs({ generate: async () => ({ text: '{}' }) });
    const accepted = await acceptConversationSchedule(request, { submissionKey: 'schedule-effect', target: { avatar: 'nova.png', branchId: 'main' } });
    assert.equal(accepted.created, true);
    const context = { directories, owner: 'tester', job: { id: accepted.job.id } };
    let calls = 0;
    const apply = () => commitConversationStoreEffect(context, 'unit-effect', store => {
        calls += 1;
        store.settings = { ...(store.settings || {}), unit_marker: calls };
        return { calls };
    });
    assert.deepEqual(await apply(), { calls: 1 });
    assert.deepEqual(await apply(), { calls: 1 });
    assert.equal(calls, 1);
    const saved = JSON.parse(fs.readFileSync(path.join(directories.root, SETTINGS_FILE), 'utf8'));
    assert.equal(saved.extension_settings[CONVERSATION_STORE_KEY].settings.unit_marker, 1);
});

for (const kind of ['summary', 'schedule']) {
    test(`native ${kind} validates only its actual active text prompt before acceptance`, async t => {
        const directories = makeDirectories();
        t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
        const settings = writeSettings(directories);
        Object.assign(settings, { _settingsRevision: 7, main_api: 'textgenerationwebui', max_context: 8192,
            active_generation: { api: 'textgenerationwebui', source: 'llamacpp', model: '', serverUrl: 'http://127.0.0.1:6000' },
            textgenerationwebui_settings: { type: 'llamacpp', send_banned_tokens: true, banned_tokens: '[1{{getvar::ban}}]' },
            power_user: { experimental_macro_engine: true, instruct: { enabled: true, macro: true,
                input_sequence: '[USER]', output_sequence: '<assistant>', output_suffix: '{{setvar::ban::,oops}}', sequences_as_stop_strings: false } } });
        settings.extension_settings[CONVERSATION_STORE_KEY].settings.connection_profile = '';
        fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(settings));
        const request = { user: { profile: { handle: 'tester' }, directories } };
        const body = { submissionKey: `actual-text-${kind}`, force: true, target: { avatar: 'nova.png', branchId: 'main' },
            acknowledgement: { account: 'tester', settingsRevision: 7 } };
        const accept = kind === 'summary' ? acceptConversationSummary : acceptConversationSchedule;
        let calls = 0;
        setDirectoriesResolver(() => directories);
        registerConversationMaintenanceJobs({ generate: options => runChatProfile({ ...options, fetch: async (_url, init) => {
            calls++;
            assert.match(JSON.parse(init.body).prompt, /\[USER\]/);
            return new Response(JSON.stringify({ choices: [{ text: kind === 'summary' ? '- A useful summary.' : JSON.stringify({
                talkativeness: 40, inactivityThresholdMinutes: 90, days: { 0: [{ time: '08:00-12:00', activity: 'working', status: 'dnd' }] },
            }) }] }));
        } }) });
        const accepted = await accept(request, body);
        await runJob(getJob(directories, accepted.job.id));
        assert.equal(getJob(directories, accepted.job.id).state, 'completed');
        assert.equal(calls, 1);
        const changed = JSON.parse(fs.readFileSync(path.join(directories.root, SETTINGS_FILE), 'utf8'));
        changed.power_user.instruct.input_sequence = '{{setvar::ban::,oops}}';
        fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(changed));
        const before = listJobs(directories, { owner: 'tester', includeDismissed: true }).length;
        await assert.rejects(accept(request, { ...body, submissionKey: `invalid-text-${kind}` }), /token list is invalid/i);
        assert.equal(listJobs(directories, { owner: 'tester', includeDismissed: true }).length, before);
        assert.equal(calls, 1);
    });

    test(`native ${kind} captures acknowledged active settings and retains exact replay identity`, async t => {
        const directories = makeDirectories();
        t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
        const settings = writeSettings(directories);
        Object.assign(settings, { _settingsRevision: 7, name1: 'Captured user', main_api: 'openai',
            active_generation: { api: 'openai', source: 'custom', model: 'active-model' },
            oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'active-model' } });
        settings.extension_settings[CONVERSATION_STORE_KEY].settings.connection_profile = '';
        fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(settings));
        const request = { user: { profile: { handle: 'tester' }, directories } };
        const body = { submissionKey: `active-${kind}`, force: true, target: { avatar: 'nova.png', branchId: 'main' },
            acknowledgement: { account: 'tester', settingsRevision: 7 } };
        const accept = kind === 'summary' ? acceptConversationSummary : acceptConversationSchedule;
        await assert.rejects(accept(request, { ...body, acknowledgement: undefined }), error => error.apiError === 'active_settings_ack_required');
        let calls = 0;
        setDirectoriesResolver(() => directories);
        registerConversationMaintenanceJobs({ generate: async options => {
            calls++;
            assert.equal(options.binding.kind, 'active');
            assert.equal(options.userName, 'Captured user');
            assert.ok(options.rawOptions.systemPrompt);
            assert.equal(options.messages.some(message => message.role === 'system'), false);
            assert.equal(options.macroEnvironment.evaluate('{{user}}'), 'Captured user');
            assert.equal(options.macroEnvironment.extra.chat[0].is_user, true);
            return { text: kind === 'summary' ? '- A captured summary.' : JSON.stringify({ talkativeness: 40,
                inactivityThresholdMinutes: 90, days: { 0: [{ time: '08:00-12:00', activity: 'working', status: 'dnd' }] } }) };
        } });
        const accepted = await accept(request, body);
        await runJob(getJob(directories, accepted.job.id));
        assert.equal(getJob(directories, accepted.job.id).state, 'completed');
        const changed = JSON.parse(fs.readFileSync(path.join(directories.root, SETTINGS_FILE), 'utf8'));
        changed.main_api = 'unsupported';
        fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(changed));
        assert.equal((await accept(request, body)).job.id, accepted.job.id);
        await assert.rejects(accept(request, { ...body, acknowledgement: { ...body.acknowledgement, settingsRevision: 8 } }), /submission key/i);
        for (const anchors of [{ branchCreatedAt: 'replacement' }, { triggers: [{ messageId: 'source', revision: 'changed' }] },
            { replyTarget: { messageId: 'target', revision: 'changed' } }]) {
            await assert.rejects(accept(request, { ...body, ...anchors }), /submission key/i);
        }
        assert.equal(calls, 1);
    });
}

for (const mode of ['display-only', 'caption']) test(`native maintenance honours versioned ${mode} image input and keeps document context`, async t => {
    const directories = makeDirectories();
    t.after(() => fs.rmSync(directories.root, { recursive: true, force: true }));
    const saved = writeSettings(directories), branch = saved.extension_settings[CONVERSATION_STORE_KEY].characters['nova.png'].branches.main;
    const { roleplayHash } = await import('../src/roleplay-store.js');
    const { attachmentIdentity } = await import('../public/scripts/prompt-media-policy.js');
    const item = { type: 'image', url: 'data:image/png;base64,BROKEN', title: 'PRIVATE_IMAGE_TITLE', append_title: true };
    item.neconyan_prompt = { version: 1, mode, attachment_hash: roleplayHash(attachmentIdentity(item)),
        ...(mode === 'caption' ? { caption: { source: 'custom', text: 'Reviewed description' } } : {}) };
    branch.messages = [{ id: 'mixed', role: 'user', mes: 'Authored prose', extra: { media: [item], files: [{ url: 'f', name: 'notes.txt' }] } },
        { id: 'answer', role: 'character', mes: 'Existing answer' }];
    fs.writeFileSync(path.join(directories.root, SETTINGS_FILE), JSON.stringify(saved));
    const request = { user: { profile: { handle: 'tester' }, directories } };
    const accepted = await acceptConversationSummary(request, { submissionKey: 'image-maintenance', force: true, target: { avatar: 'nova.png', branchId: 'main' } });
    const snapshot = readArtifact(directories, accepted.job.id, 'request'), prompt = buildConversationSummaryPrompt(snapshot);
    assert.match(prompt, /Authored prose/); assert.match(prompt, /notes.txt/);
    assert.doesNotMatch(prompt, /PRIVATE_IMAGE_TITLE|BROKEN|image_url/);
    assert.equal((prompt.match(/Reviewed description/g) ?? []).length, mode === 'caption' ? 1 : 0);
});
