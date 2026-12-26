import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const {
    buildAvailabilityAutoResponderText, chooseGroupReplyCandidates, getConversationAvailabilityDecision,
    getInitialAvailabilityDelayMs, getReplyDelayMsForStatus, isBroadGroupAddress,
} = await import('../src/generation/conversation-participants.js');
const { acceptChildJobs, acceptJob, dismissJob, getJob, releaseChildJobs, requestCancellation, retryConversationFamily, updateJob } = await import('../src/jobs/store.js');
const { reconcileConversationJob } = await import('../src/generation/conversation-worker.js');
const { finalizeConversationSubmission, shownErrorText } = await import('../src/generation/conversation-jobs.js');
const { SecretManager } = await import('../src/endpoints/secrets.js');

const candidate = (avatar, status = 'online', name = avatar) => ({ avatar, name, status });

test('group selection prefers mentions, then the previous speaker, and honours offline/force', () => {
    const messages = [
        { role: 'user', mes: 'hello' },
        { role: 'character', mes: 'hi', extra: {} },
    ];
    const candidates = [candidate('a.png'), candidate('b.png'), candidate('c.png', 'offline')];

    const mentioned = chooseGroupReplyCandidates({ candidates, threadAvatar: 'a.png', messages,
        latestUserText: 'hey @b.png what do you think', random: () => 0.5 });
    assert.deepEqual(mentioned.avatars, ['b.png']);

    const previous = chooseGroupReplyCandidates({ candidates, threadAvatar: 'a.png', messages,
        latestUserText: 'continue', random: () => 0 });
    assert.equal(previous.avatars[0], 'a.png');

    // Offline candidates are skipped when anyone is available, but the pool
    // falls back to everyone rather than answering nobody.
    const offlinePool = [candidate('a.png'), candidate('c.png', 'offline'), candidate('d.png', 'offline')];
    const preferOnline = chooseGroupReplyCandidates({ candidates: offlinePool, threadAvatar: 'a.png',
        messages: [], latestUserText: 'ping', random: () => 0 });
    assert.deepEqual(preferOnline.avatars, ['a.png']);
    const allOffline = chooseGroupReplyCandidates({ candidates: [candidate('c.png', 'offline')], threadAvatar: 'x',
        messages: [], latestUserText: 'ping', random: () => 0 });
    assert.deepEqual(allOffline.avatars, ['c.png']);
    const forced = chooseGroupReplyCandidates({ candidates: [candidate('c.png', 'offline')], threadAvatar: 'x',
        messages: [], latestUserText: 'ping', force: true, random: () => 0 });
    assert.deepEqual(forced.avatars, ['c.png']);
});

test('a broad address does not fall back to the previous speaker, and a second draw stays under one third', () => {
    const messages = [{ role: 'character', mes: 'hi' }, { role: 'user', mes: 'everyone?' }];
    const candidates = [candidate('a.png'), candidate('b.png')];
    const broad = chooseGroupReplyCandidates({ candidates, threadAvatar: 'a.png', messages,
        latestUserText: 'everyone?', random: () => 0 });
    // Two draws both at random 0 -> deterministic weighted picks, unique names.
    assert.equal(broad.avatars.length, 2);
    assert.deepEqual([...new Set(broad.avatars)].sort(), ['a.png', 'b.png']);

    const noSecond = chooseGroupReplyCandidates({ candidates, threadAvatar: 'a.png', messages: [],
        latestUserText: 'go', random: () => 0.5 });
    // 0.5 is above the 0.3 second-draw threshold, so only the first pick is returned.
    assert.equal(noSecond.avatars.length, 1);
    assert.equal(isBroadGroupAddress('hello everyone'), true);
    assert.equal(isBroadGroupAddress('hello eveyone'), false);
    assert.equal(isBroadGroupAddress('y’all around?'), true);
    assert.equal(isBroadGroupAddress('you  all there?'), true);

    // A mention of an offline member loses to an available one.
    const offlineMention = chooseGroupReplyCandidates({ candidates: [candidate('a.png'), candidate('c.png', 'offline')],
        threadAvatar: 'a.png', messages: [], latestUserText: '@c.png are you there?', random: () => 0.5 });
    assert.deepEqual(offlineMention.avatars, ['a.png']);
});

test('availability mirrors the browser order and coexists with force', () => {
    assert.deepEqual(getConversationAvailabilityDecision({ settings: { availability: 'offline' }, activity: { status: 'offline' } }), { action: 'skip', status: 'offline' });
    assert.deepEqual(getConversationAvailabilityDecision({ settings: { availability: 'offline' }, activity: { status: 'offline' }, force: true }), { action: 'reply', status: 'offline' });
    // Raw manual dnd triggers the autoresponder even when a schedule says online.
    assert.equal(getConversationAvailabilityDecision({ settings: { availability: 'dnd' }, activity: { status: 'online' }, solo: true }).action, 'autoresponder');
    // A group thread does not run the solo autoresponder.
    assert.equal(getConversationAvailabilityDecision({ settings: { availability: 'dnd' }, activity: { status: 'online' }, solo: false }).action, 'reply');
    assert.equal(getConversationAvailabilityDecision({ settings: { availability: 'online' }, activity: { status: 'idle' } }).action, 'delay');
    assert.equal(getInitialAvailabilityDelayMs('idle', () => 0), 1500);
    assert.equal(getInitialAvailabilityDelayMs('dnd', () => 0), 3000);
    assert.equal(getReplyDelayMsForStatus('hello', { reply_delay_multiplier: 0 }, 'online'), 0);
    assert.match(buildAvailabilityAutoResponderText({ offline_message: '[{{char}} is away for {{user}}]' }, 'Nova', 'Sam'), /Nova is away for Sam/);
});

test('a failed family tells its root why and who, without keys, addresses, server paths or bare codes', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-reason-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directories = { root };
    const secrets = new SecretManager(directories);
    // The first key is no longer the active one, but a connection profile can still use it. 'none' stands in for a key some local servers ask for.
    for (const value of ['plainwordsasakey', 'cs-0192837465abcdef', 'none']) secrets.writeSecret('api_key_custom', value);

    const accept = (key, mode = 'send') => acceptJob(directories, {
        owner: 'tester', type: 'conversation.reply', submissionKey: key, paused: true, intent: { mode, target: { avatar: 'a.png', branchId: 'main' } }, config: {}, credentialRef: null,
        target: { kind: 'conversation', id: key, branchId: 'main' },
    }).job;
    let count = 0;
    const settle = (failures, mode) => {
        const key = `reason-${count += 1}`;
        const { id } = accept(key, mode);
        const kin = acceptChildJobs(directories, id, failures.map(({ name, purpose = 'reply' }) => ({
            participantKey: `${name}.png`, intent: { purpose }, config: { speakerName: name }, target: { kind: 'conversation', id: key, branchId: 'main' },
        })));
        failures.forEach(({ state = 'failed', error = null }, index) => updateJob(directories, kin[index].id, { state, error }));
        reconcileConversationJob(directories, getJob(directories, id));
        const { state, error } = getJob(directories, id);
        return { state, error };
    };
    const empty = { message: 'The model sent an empty reply.', code: 'CONVERSATION_EMPTY_REPLY', status: 502 };
    const busy = { message: 'Overloaded', code: 'JOB_FAILED', status: 502 };
    assert.deepEqual(settle([{ name: 'Alice', error: empty }]), { state: 'failed', error: { ...empty, speakers: ['Alice'] } });
    // Only the member who did not answer is named. Two who failed alike share the reason; two who did not are named without one.
    assert.deepEqual(settle([{ name: 'Alice', state: 'completed' }, { name: 'Bob', error: empty }]).error, { ...empty, speakers: ['Bob'] });
    assert.deepEqual(settle([{ name: 'Alice', error: busy }, { name: 'Bob', error: busy }]).error, { ...busy, speakers: ['Alice', 'Bob'] });
    assert.deepEqual(settle([{ name: 'Alice', error: busy }, { name: 'Bob', error: empty }]).error, { ...busy, message: '', speakers: ['Alice', 'Bob'] });
    // Nobody asked for a chime, and a stopped reply is no news.
    assert.deepEqual(settle([{ name: 'Alice', state: 'completed' }, { name: 'Bob', purpose: 'chime', error: empty }]), { state: 'failed', error: null });
    assert.deepEqual(settle([{ name: 'Alice', state: 'cancelled' }]), { state: 'cancelled', error: null });
    // An automatic message raises no image notice, and still keeps any other reason.
    const image = { message: 'The image cannot be sent.', code: 'ROLEPLAY_IMAGE_INPUT', status: 409 };
    assert.deepEqual(settle([{ name: 'Alice', error: image }]).error, { ...image, speakers: ['Alice'] });
    assert.deepEqual(settle([{ name: 'Alice', error: image }], 'auto'), { state: 'failed', error: null });
    assert.deepEqual(settle([{ name: 'Alice', error: image }, { name: 'Bob', error: busy }], 'auto').error, { ...busy, speakers: ['Bob'] });

    const shown = (message, code = 'JOB_FAILED') => shownErrorText(directories, { message, code });
    // A key named in prose is hidden whatever its format; model names, addresses and counts elsewhere are not.
    for (const [message, safe] of [
        ['Invalid API key: gsk_abcdefghijklmnop1234.', 'Invalid API key: [redacted]'],
        ['Incorrect API key provided: 0a1b2c3d4e5f60718293a4b5. Check it.', 'Incorrect API key provided: [redacted] Check it.'],
        ['The token "hf_abcdefgh12345678" is not active.', 'The token "[redacted]" is not active.'],
    ]) assert.equal(shown(message), safe);
    // A key with a well-known beginning is hidden anywhere, although the account has not saved it.
    const run = 'Qm7TzR4vLp9XwYb2NcK8dHs6JfG3aE5uVtB1nMoP';
    for (const prefix of ['gsk_', 'hf_', 'r8_', 'fw_', 'xai-', 'pplx-', 'AIza', 'nvapi-']) {
        assert.equal(shown(`${prefix}${run} was rejected by the gateway`), '[redacted] was rejected by the gateway');
        assert.equal(shown(`Refused "${prefix}${run}", sent:${prefix}${run} (${prefix}${run}) [${prefix}${run}].`), 'Refused "[redacted]", sent:[redacted] ([redacted]) [[redacted]].');
    }
    assert.equal(shown('AIzaSyD-9tSrke72_PouQMnMX-a7eZSW0jkFMBWY was refused'), '[redacted] was refused');
    assert.equal(shown(`gsk_${run}`), '');
    assert.equal(shown(`${'word '.repeat(97)}gsk_${run} was refused`), `${'word '.repeat(97)}[redacted] was`);
    // A long text is cut again on the way out, and must not end in part of a key.
    assert.equal(shown(`${'word '.repeat(97)}key: 0a1b2c3d4e5f60718293a4b5 was refused`), `${'word '.repeat(97)}key:`);
    assert.equal(shown('plainwordsasakey was refused, none of cs-0192837465abcdef worked'), '[redacted] was refused, none of [redacted] worked');
    assert.equal(shown('No route to https://user:pass@example.invalid/v1?key=zzz'), 'No route to https://[redacted]@example.invalid/v1?[redacted]');
    assert.equal(shown(`${'word '.repeat(98)}cs-0192837465abcdef`.slice(0, 500)), 'word '.repeat(98).trim());
    for (const [message, code] of [['ENOSPC: no space left on device, write \'/tmp/x\'', 'ENOSPC'], [`Refused to replace ${root}/settings.json`]]) {
        assert.equal(shown(message, code), 'The server could not complete this file operation.');
    }
    for (const code of ['settings_conflict', 'JOB_FAILED']) assert.equal(shown(code), '');
    for (const ordinary of ['Overloaded', 'terminated', 'ECONNRESET', 'ERROR: try again, please', 'The model claude-sonnet-4-20250514 is not available for this key.',
        'API key not valid. Please pass a valid API key.', 'This key has no access to gpt-4o-mini-search-preview-2025-03-11.',
        'Your key cannot use claude-sonnet-4-20250514.', 'The token count 140000 exceeds the limit of 131072 tokens.',
        'Make a key at https://example.invalid/account/keys2 first.', 'No route to hf_inference_provider_endpoint_2025 or fw_disabled.',
        'Use pplx-70b-online, xai-grok-4-fast-reasoning-2025-07-09 or hf:meta-llama/Llama-3.3-70B-Instruct.', 'AIza and gsk_ keys are not accepted.']) {
        assert.equal(shown(ordinary), ordinary);
    }

    // Text that cannot be shown is blamed on the provider only when nothing says otherwise.
    const quoted = { message: 'Unexpected token d in {"messages": damaged' };
    assert.equal(shownErrorText(directories, quoted), 'The model provider could not complete the reply.');
    assert.equal(shownErrorText(directories, quoted, 'The reply could not be prepared.'), 'The reply could not be prepared.');

    // A reply that could not even be prepared marks its reason as safe to show, and names nobody.
    fs.writeFileSync(path.join(root, 'settings.json'), 'damaged');
    const unprepared = await finalizeConversationSubmission({ user: { profile: { handle: 'tester' }, directories } }, accept('unprepared'));
    assert.deepEqual(unprepared.error, { message: 'The Conversation settings could not be read.', code: null, status: 409, speakers: [] });
    // Without the saved keys nothing can vouch for the text, and the job still ends.
    fs.writeFileSync(path.join(root, 'secrets.json'), 'damaged');
    assert.deepEqual(settle([{ name: 'Alice', error: busy }]), { state: 'failed', error: { ...busy, message: '', speakers: ['Alice'] } });
});

test('a root parks at waiting/children and its sibling participants dispatch, complete and cancel as one family', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-family-'));
    const directories = { root };
    const parent = acceptJob(directories, {
        owner: 'tester', type: 'conversation.reply', submissionKey: 'root', paused: true, intent: {}, config: {}, credentialRef: null,
        target: { kind: 'conversation', id: 'thread', branchId: 'main' },
    }).job;
    const children = acceptChildJobs(directories, parent.id, [
        { participantKey: 'a.png', intent: {}, target: { kind: 'conversation', id: 'thread', branchId: 'main' }, config: {}, credentialRef: null },
        { participantKey: 'b.png', intent: {}, target: { kind: 'conversation', id: 'thread', branchId: 'main' }, config: {}, credentialRef: null },
    ]);
    assert.equal(children.length, 2);
    assert.equal(getJob(directories, parent.id).children.length, 2);
    assert.ok(children.every(child => child.parentId === parent.id && child.state === 'waiting' && child.stage === 'preparing'));
    // Re-materialising the same keys returns the same children.
    const again = acceptChildJobs(directories, parent.id, [
        { participantKey: 'a.png', intent: {}, target: { kind: 'conversation', id: 'thread', branchId: 'main' } },
    ]);
    assert.equal(again[0].id, children[0].id);

    releaseChildJobs(directories, parent.id);
    assert.match(getJob(directories, parent.id).stage, /children/);
    assert.ok(children.every(child => getJob(directories, child.id).state === 'queued'));

    updateJob(directories, children[0].id, { state: 'completed' });
    updateJob(directories, children[1].id, { state: 'completed' });
    assert.equal(reconcileConversationJob(directories, getJob(directories, parent.id)), true);
    const finished = getJob(directories, parent.id);
    assert.equal(finished.state, 'completed');
    assert.equal(finished.result.participants.length, 2);

    // A participant refused for its Reasoning Effort tells the reply the person is watching why.
    const refused = acceptJob(directories, {
        owner: 'tester', type: 'conversation.reply', submissionKey: 'root-refused', paused: true, intent: {}, config: {}, credentialRef: null,
        target: { kind: 'conversation', id: 'thread-refused', branchId: 'main' },
    }).job;
    const [refusedChild] = acceptChildJobs(directories, refused.id, [
        { participantKey: 'a.png', intent: {}, target: { kind: 'conversation', id: 'thread-refused', branchId: 'main' } },
    ]);
    const refusal = { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'Extra High is not available for this model.', status: 400 };
    updateJob(directories, refusedChild.id, { state: 'failed', error: refusal });
    assert.equal(reconcileConversationJob(directories, getJob(directories, refused.id)), true);
    assert.equal(getJob(directories, refused.id).state, 'failed');
    assert.deepEqual(getJob(directories, refused.id).error, refusal);

    // Cancelling an unfinished family marks the child in the same write.
    const second = acceptJob(directories, {
        owner: 'tester', type: 'conversation.reply', submissionKey: 'root-2', paused: true, intent: {}, config: {}, credentialRef: null,
        target: { kind: 'conversation', id: 'thread2', branchId: 'main' },
    }).job;
    const cancelChildren = acceptChildJobs(directories, second.id, [
        { participantKey: 'a.png', intent: {}, target: { kind: 'conversation', id: 'thread2', branchId: 'main' } },
    ]);
    releaseChildJobs(directories, second.id);
    requestCancellation(directories, second.id, { reason: 'test' });
    assert.equal(getJob(directories, cancelChildren[0].id).state, 'cancelled');

    // A cancellation that lands during preparation must stop the children when
    // they are released rather than dispatch already-cancelled work.
    const third = acceptJob(directories, {
        owner: 'tester', type: 'conversation.reply', submissionKey: 'root-3', paused: true, intent: {}, config: {}, credentialRef: null,
        target: { kind: 'conversation', id: 'thread3', branchId: 'main' },
    }).job;
    const thirdChildren = acceptChildJobs(directories, third.id, [
        { participantKey: 'a.png', intent: {}, target: { kind: 'conversation', id: 'thread3', branchId: 'main' } },
    ]);
    requestCancellation(directories, third.id, { reason: 'race' });
    releaseChildJobs(directories, third.id);
    assert.equal(getJob(directories, thirdChildren[0].id).state, 'cancelled');
    assert.equal(getJob(directories, third.id).state, 'cancelled');

    // Retry requeues only the failed participant and reopens the root.
    const fourth = acceptJob(directories, {
        owner: 'tester', type: 'conversation.reply', submissionKey: 'root-4', paused: true, intent: {}, config: {}, credentialRef: null,
        target: { kind: 'conversation', id: 'thread4', branchId: 'main' },
    }).job;
    const fourthChildren = acceptChildJobs(directories, fourth.id, [
        { participantKey: 'a.png', intent: {}, target: { kind: 'conversation', id: 'thread4', branchId: 'main' } },
        { participantKey: 'b.png', intent: {}, target: { kind: 'conversation', id: 'thread4', branchId: 'main' } },
    ]);
    releaseChildJobs(directories, fourth.id);
    updateJob(directories, fourthChildren[0].id, { state: 'completed' });
    updateJob(directories, fourthChildren[1].id, { state: 'failed' });
    updateJob(directories, fourth.id, { state: 'failed' });
    retryConversationFamily(directories, fourth.id);
    assert.equal(getJob(directories, fourthChildren[0].id).state, 'completed');
    assert.equal(getJob(directories, fourthChildren[1].id).state, 'queued');
    assert.equal(getJob(directories, fourth.id).stage, 'children');

    // Dismissing the root also dismisses its participants so the family can prune.
    dismissJob(directories, fourth.id);
    assert.equal(getJob(directories, fourthChildren[1].id).dismissed, true);
    assert.ok(Number.isFinite(getJob(directories, parent.id).finishedAt));
    fs.rmSync(root, { recursive: true, force: true });
});
