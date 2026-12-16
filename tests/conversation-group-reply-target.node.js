// A reply to a message from a pal who is no longer an active member of the group goes to ordinary selection instead of failing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { nanoTransport, samplerEvidence, saveActiveNano } from './fixtures/nanogpt-sampler.js';
import { fixture, png } from './roleplay-transactions-fixture.js';

const { readConversationTarget, prepareConversationTarget } = await import('../src/generation/conversation-effects.js');
const { acceptConversationSubmission, preflightConversationBindings, registerConversationReplyJob } = await import('../src/generation/conversation-jobs.js');
const { readConversationStoreForWrite, saveConversationStore, readUserSettingsWithStatus } = await import('../src/endpoints/conversation-store.js');
const { normalizeConversationGroupRecord } = await import('../src/endpoints/conversation-groups.js');
const { normalizeConversationSettings } = await import('../src/endpoints/conversation-generation.js');
const { getSettingsVersion } = await import('../src/settings-version.js');
const { getJob } = await import('../src/jobs/store.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
const { write: writeCard } = await import('../src/character-card-parser.js');
const { getConversationMessageRevision } = await import('../public/scripts/neconyan-conversation/message-identity-utils.js');

const A = 'Nova.png';
const B = 'Kit.png';
const C = 'Zed.png';
const KEY = `group:G:${A}`;
const target = { avatar: A, groupId: 'G', personaId: '', branchId: 'main' };

function seed(t) {
    const f = fixture(t);
    t.after(() => cancelAutoSaves());
    const { directories, owner } = f.scope;
    for (const [file, name] of [[B, 'Kit'], [C, 'Zed']]) {
        fs.writeFileSync(path.join(directories.characters, file), writeCard(png, JSON.stringify({ name, description: name })));
    }
    const messages = [
        { id: 'm1', role: 'user', name: 'User', mes: 'Hello all', created_at: 1, extra: {} },
        { id: 'm2', role: 'character', name: 'Nova', mes: 'Hi there', created_at: 2, extra: {} },
        { id: 'm3', role: 'partner', name: 'Kit', mes: 'Hello from Kit', created_at: 3, extra: { partner_avatar: B } },
    ];
    const store = {
        version: 1, settings: { connection_profile: 'saved' }, automation: { mode: 'off', timeZone: 'UTC' }, reminders: [], legacyThreadPersonaAssignments: {},
        groups: [{ id: 'G', personaId: '', name: 'Crew', members: [A, B, C], disabled_members: [], conversation_settings: { multi_char: true }, createdAt: 5, updatedAt: 5 }],
        characters: {
            [KEY]: { threadAvatar: A, groupId: 'G', settings: {}, activeBranchId: 'main', branches: { main: { id: 'main', name: 'Main', createdAt: 1, lastActivity: 3, messages } } },
            [A]: { settings: {}, activeBranchId: 'main', branches: { main: { id: 'main', name: 'Main', createdAt: 1, lastActivity: 2, messages: messages.slice(0, 2) } } },
        },
    };
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({
        _version: 0,
        extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'gpt-4o' }] }, neconyan_conversation: store },
        oai_settings: { chat_completion_source: 'openai' },
    }));
    return { directories, owner, request: { user: { directories, profile: { handle: owner } } } };
}

/** A plain save, as an ordinary page save would write it. */
async function plainSave(request, mutate) {
    const version = getSettingsVersion(readUserSettingsWithStatus(request).data);
    const context = readConversationStoreForWrite(request, version, group => normalizeConversationGroupRecord(group, normalizeConversationSettings));
    assert.equal(context.ok, true);
    mutate(context.store);
    const saved = await saveConversationStore(request, context.store, version);
    assert.equal(saved.ok, true, JSON.stringify(saved.body ?? null));
}

/** The reply body a page would send for a quoted message: its id and revision as they are saved. */
async function replyBody(request, key, messageId, scope = target) {
    await prepareConversationTarget(request, scope);
    const message = readConversationTarget(request, scope).branch.messages.find(item => item.id === messageId);
    return { submissionKey: key, mode: 'send', target: scope, messages: [{ mes: 'Still there?' }], replyTarget: { messageId, revision: getConversationMessageRevision(message) } };
}

for (const [label, drop] of [
    ['removed', store => { store.groups[0].members = [A, C]; }],
    ['muted', store => { store.groups[0].disabled_members = [B]; }],
]) {
    test(`a reply to a ${label} pal's old message is accepted and goes to ordinary selection`, async t => {
        const seeded = seed(t);
        await plainSave(seeded.request, drop);
        const accepted = await acceptConversationSubmission(seeded.request, await replyBody(seeded.request, `reply-${label}`, 'm3'));
        const job = getJob(seeded.directories, accepted.job.id);
        const speakers = Object.keys(job.config?.participantBindings || {});
        assert.ok(speakers.length > 0, 'someone still in the group answers');
        assert.equal(speakers.includes(B), false, `B is not a speaker: ${speakers.join(', ')}`);
        const saved = JSON.parse(fs.readFileSync(path.join(seeded.directories.root, 'settings.json'), 'utf8')).extension_settings.neconyan_conversation;
        assert.ok(saved.characters[KEY].branches.main.messages.some(message => message.role === 'user' && message.mes === 'Still there?'), 'the user message is saved');
    });
}

for (const pinned of [true, false]) test(`Conversation retains the accepted NanoGPT ${pinned ? 'pin' : 'Auto exclusion'} in the participant job`, async t => {
    const { runChatProfile } = await import('../src/generation/service.js');
    const { setDirectoriesResolver, testExports: { runJob } } = await import('../src/jobs/runner.js');
    const { directories, request, owner } = seed(t);
    const settings = JSON.parse(fs.readFileSync(path.join(directories.root, 'settings.json'), 'utf8'));
    settings.extension_settings.neconyan_conversation.settings.connection_profile = '';
    saveActiveNano(directories, pinned, settings);
    const scope = { mode: 'reply', force: true, target: { ...target, groupId: '' } };
    await prepareConversationTarget(request, scope.target);
    const evidence = samplerEvidence(pinned);
    const acknowledgement = { account: owner, settingsRevision: 7, samplerEvidence: evidence };
    const bindingRequest = await preflightConversationBindings(request, { ...scope, acknowledgement });
    assert.deepEqual(bindingRequest.participants[A].samplerMetadata, evidence.metadata);
    assert.doesNotMatch(JSON.stringify(bindingRequest), /nano-fixture-key/);
    const body = { ...scope, submissionKey: 'samplers', bindingRequest };
    const stale = structuredClone(body);
    stale.bindingRequest.participants[A].fingerprint = '0'.repeat(64);
    await assert.rejects(acceptConversationSubmission(request, stale), /participant connections changed/);
    const { job } = await acceptConversationSubmission(request, body);
    assert.deepEqual(job.config.participantBindings[A].samplerMetadata, evidence.metadata);
    evidence.metadata = samplerEvidence(!pinned).metadata;
    assert.equal((await acceptConversationSubmission(request, body)).job.id, job.id);
    const wire = nanoTransport();
    registerConversationReplyJob({ generate: options => runChatProfile({ ...options, fetch: wire.fetch }), sleep: async () => {} });
    setDirectoriesResolver(() => directories);
    await runJob(getJob(directories, job.id));
    const [child] = getJob(directories, job.id).children;
    assert.ok(child, JSON.stringify(getJob(directories, job.id).error));
    await runJob(getJob(directories, child));
    assert.equal(wire.bodies.length, 1, JSON.stringify(getJob(directories, child).error));
    assert.equal(wire.bodies[0].top_k, pinned ? 17 : undefined);
    assert.equal(wire.bodies[0].temperature, undefined);
    assert.equal(wire.bodies[0].model_sampler_metadata, undefined);
});

test('a named Conversation connection does not adopt active sampler metadata', async t => {
    const { request, owner } = seed(t);
    const scope = { mode: 'reply', target: { ...target, groupId: '' } };
    await prepareConversationTarget(request, scope.target);
    const result = await preflightConversationBindings(request, { ...scope,
        acknowledgement: { account: owner, settingsRevision: 7, samplerEvidence: samplerEvidence() } });
    assert.equal(result.participants[A].profileId, 'saved');
    assert.equal(result.participants[A].samplerMetadata, undefined);
});

test('controls: a changed reply target and a reply to a user message are still refused', async t => {
    const seeded = seed(t);
    const body = await replyBody(seeded.request, 'control-changed', 'm2');
    await assert.rejects(acceptConversationSubmission(seeded.request, { ...body, replyTarget: { ...body.replyTarget, revision: 'changed' } }),
        error => error.message === 'The message you replied to changed. Try again.');
    const userReply = await replyBody(seeded.request, 'control-user', 'm1');
    await assert.rejects(acceptConversationSubmission(seeded.request, userReply), error => error.message === 'That message cannot be replied to.');
});
