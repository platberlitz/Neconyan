import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { nativeAgentDefinition } = await import('../src/generation/agent-definition.js');
const { reconcileAgentTrackerMetadata } = await import('../src/generation/agent-message-state.js');
const { recentCompanionContext } = await import('../src/generation/companion-context.js');
const { captureRoleplayAgents, readRoleplayAgents, readRoleplayAgentsLocked } = await import('../src/generation/roleplay-agents-source.js');
const { readRoleplaySettingsJson } = await import('../src/generation/settings-cache.js');
const { ROLEPLAY_SETTINGS_MAX_BYTES } = await import('../src/settings-read-limit.js');
const { runAgentModelStep } = await import('../src/generation/agent-model-step.js');
const { runChatProfile } = await import('../src/generation/service.js');
const { prepareRoleplayAgentContributions, runRoleplayAgentInterceptors, runRoleplayAgentPostprocessing, roleplayAgentDisplaySnapshot } = await import('../src/generation/roleplay-agent-processing.js');
const { decideJobApproval } = await import('../src/generation/job-approvals.js');
const { cacheAgentRegexScripts, resolveRegexScriptsForSnapshot } = await import('../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
const { writeAgentRecordLocked } = await import('../src/in-chat-agent-storage.js');
const { roleplayAccountStamp, roleplayHash, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { captureChatProfile } = await import('../src/generation/profiles.js');
const { createProviderScope, providerStep, readArtifact, writeArtifact } = await import('../src/jobs/artifacts.js');
const { acceptJob, explicitRetryRecovery, getJob, recoverJobs, updateJob } = await import('../src/jobs/store.js');
const { cancelAutoSaves } = await import('../src/endpoints/settings.js');
after(() => cancelAutoSaves());

function prepared(t, agents = [], global = {}) {
    const f = fixture(t);
    const directories = f.scope.directories;
    const account = roleplayAccountStamp(f.scope);
    const locked = operation => withRoleplayAccount(f.scope, account, operation);
    const settings = { oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18000/v1' },
        extension_settings: { connectionManager: { profiles: ['main', 'aux'].map(id => ({ id, api: 'custom', model: `${id}-fixture`,
            'api-url': 'http://127.0.0.1:18000/v1' })) }, inChatAgents: { globalSettings: { enabled: true, ...global } } } };
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify(settings));
    for (const agent of agents) locked(lease => writeAgentRecordLocked(lease, 'agent', agent));
    const binding = { kind: 'profile', ...captureChatProfile(directories, 'main') };
    const { job } = acceptJob(directories, { owner: f.scope.owner, type: 'agent-fixture', submissionKey: 'agents', intent: { binding } });
    updateJob(directories, job.id, { state: 'running' });
    const context = { directories, job, owner: f.scope.owner, signal: new AbortController().signal };
    return { ...f, directories, account, locked, settings, binding, job, context };
}

function phases(f) {
    const snapshot = { account: f.account, maxContext: 4000, tokenizer: 'o200k_base', experimentalMacroEngine: true,
        speakerNames: { character: 'Nova', user: 'Ari' }, agents: f.locked(lease => captureRoleplayAgents(lease, f.settings)) };
    return { base: f.scope, snapshot, records: f.records, binding: f.binding, generationType: 'normal', assistantName: 'Nova',
        macros: { names: { char: 'Nova', user: 'Ari' }, variables: { local: { count: '7' }, global: {} } },
        assertCurrent: () => f.locked(lease => readRoleplayAgentsLocked(lease, snapshot.agents)) };
}

function modelResponse(handler) {
    return async args => {
        const name = createHash('sha256').update(JSON.stringify([args.stepNamespace, args.messages])).digest('hex');
        args.onProviderStep(`provider:${name}`);
        return providerStep(args.jobContext, name, async () => { args.beforeDispatch(); return handler(args); });
    };
}

test('Agents sharing a connection read it once per capture and still reject later settings changes', t => {
    const f = prepared(t, Array.from({ length: 12 }, (_, index) => ({ id: `companion-${index}`, enabled: true,
        category: 'companion', prompt: 'Write a note' })), { connectionProfile: 'main' });
    const filename = path.join(f.directories.root, 'settings.json');
    // Replace settings through a rename so the shared parsed-settings cache is
    // invalidated before the capture; the spy then sees only this capture.
    const replacement = filename + '.capture-test';
    fs.writeFileSync(replacement, JSON.stringify(f.settings));
    fs.renameSync(replacement, filename);
    const original = fs.statSync;
    let stats = 0;
    t.mock.method(fs, 'statSync', function (file, ...args) {
        if (file === filename) stats++;
        return original.call(this, file, ...args);
    });
    const policy = f.locked(lease => captureRoleplayAgents(lease, f.settings));
    assert.equal(policy.agents.length, 12);
    assert.equal(stats, 1, 'one shared connection read rather than a settings-file read per Agent');
    assert.ok(policy.agents.every(agent => agent.binding.fingerprint === policy.agents[0].binding.fingerprint));
    f.settings.extension_settings.connectionManager.profiles[0].model = 'changed-model';
    fs.writeFileSync(filename, JSON.stringify(f.settings));
    assert.throws(() => f.locked(lease => readRoleplayAgentsLocked(lease, policy)), { code: 'ROLEPLAY_AGENT_SOURCE_CHANGED' });
});

test('Agent activation and scoped pre-prompts freeze probability, keywords and macros before any model call', t => {
    const f = prepared(t, [
        { id: 'scan', enabled: true, prompt: '{{agentName}} for {{char}} {{getvar::count}}', name: 'Scanner', injection: { order: 1, scan: true }, conditions: { triggerProbability: 50, triggerKeywords: ['Answer'] } },
        { id: 'not-last', enabled: true, prompt: 'Wrong source', injection: { order: 2 }, conditions: { triggerKeywords: ['Original'] } },
        { id: 'companion', enabled: true, category: 'companion', prompt: 'A note', conditions: { triggerKeywords: ['/original/i'] } },
    ]);
    const options = phases(f);
    let draws = 0;
    const pre = prepareRoleplayAgentContributions(f.context, { ...options, random: () => { draws++; return 0.25; } });
    assert.deepEqual(pre.activeIds, ['scan', 'companion']);
    assert.equal(pre.extensions[0].content, 'Scanner for Nova 7');
    assert.equal(pre.extensions[0].scan, true);
    assert.equal(pre.extensions[0].role, 'system');
    assert.equal(draws, 1);
    assert.deepEqual(prepareRoleplayAgentContributions(f.context, { ...options, random: () => assert.fail('Activation rerolled') }), pre);
});

test('saved Agent execution order retains large and fractional values rather than merging distinct priorities', t => {
    const f = prepared(t, [
        { id: 'later-name-first', enabled: true, prompt: 'First', injection: { order: 100001.25 } },
        { id: 'earlier-name-second', enabled: true, prompt: 'Second', injection: { order: 100001.75 } },
    ]);
    const options = phases(f);
    assert.deepEqual(options.snapshot.agents.agents.map(agent => agent.id), ['later-name-first', 'earlier-name-second']);
    assert.deepEqual(f.locked(lease => readRoleplayAgentsLocked(lease, options.snapshot.agents))
        .map(agent => agent.injection.order), [100001.25, 100001.75]);
    const pre = prepareRoleplayAgentContributions(f.context, options);
    assert.deepEqual(pre.extensions.map(extension => extension.key),
        ['inchat_agent_later-name-first', 'inchat_agent_earlier-name-second']);
});

test('live display scripts use frozen activation before postprocessing and match the saved reply', async t => {
    const regexScripts = [{ id: 'display', findRegex: String.raw`/\[MOOD\|([^\]]+)\]/g`, replaceString: '<em>$1</em>', placement: [2], markdownOnly: true }];
    const f = prepared(t, [
        { id: 'active', enabled: true, phase: 'post', regexScripts, conditions: { triggerProbability: 50 } },
        { id: 'inactive', enabled: true, phase: 'post', regexScripts, conditions: { triggerKeywords: ['absent'] } },
        { id: 'companion', enabled: true, category: 'companion', regexScripts },
    ]);
    const options = phases(f);
    assert.equal(roleplayAgentDisplaySnapshot(f.context, { ...options, savedOnly: true }), undefined);
    assert.throws(() => roleplayAgentDisplaySnapshot(f.context, options), { code: 'ROLEPLAY_AGENT_RECOVERY' });
    prepareRoleplayAgentContributions(f.context, { ...options, random: () => 0.25 });
    const live = roleplayAgentDisplaySnapshot(f.context, options);
    assert.deepEqual(live.nativeRegexScripts.map(item => item.agentId), ['active']);
    assert.equal(resolveRegexScriptsForSnapshot(live).length, 1);
    const result = await runRoleplayAgentPostprocessing(f.context, { ...options, value: '[MOOD|Curious]', generate: () => assert.fail('No model call needed') });
    assert.deepEqual(result.extra.inChatAgents, live);
    assert.equal(result.text, '[MOOD|Curious]', 'display-only rules do not change the saved text');
    f.locked(lease => writeAgentRecordLocked(lease, 'agent', { id: 'active', enabled: true, regexScripts: [] }));
    assert.deepEqual(roleplayAgentDisplaySnapshot(f.context, options), live, 'display survives an edit without rereading live definitions');
    assert.throws(() => options.assertCurrent(), { code: 'ROLEPLAY_AGENT_SOURCE_CHANGED' }, 'frozen display never authorises another paid call');
});

for (const damage of ['hash', 'identity', 'intent']) test(`saved display recovery rejects a changed ${damage}`, t => {
    const f = prepared(t, [{ id: 'active', enabled: true, phase: 'post' }]);
    const options = phases(f);
    prepareRoleplayAgentContributions(f.context, options);
    roleplayAgentDisplaySnapshot(f.context, options);
    const data = readArtifact(f.directories, f.job.id, 'roleplay-agent-display');
    delete data.hash;
    if (damage === 'identity') data.identity = roleplayHash('another generation');
    if (damage === 'intent') data.intentHash = roleplayHash('another request');
    writeArtifact(f.directories, f.job.id, 'roleplay-agent-display', { ...data, hash: damage === 'hash' ? 'broken' : roleplayHash(data) });
    assert.throws(() => roleplayAgentDisplaySnapshot(f.context, options), { code: 'ROLEPLAY_AGENT_RECOVERY' });
});

test('identical parallel Agent requests retain distinct provider receipts and never expose their step identity to the provider', async t => {
    const f = prepared(t);
    const context = { ...f.context, providerScope: createProviderScope(f.context) };
    let requests = 0;
    const generate = args => runChatProfile({ ...args, fetch: async (_url, init) => {
        requests++;
        assert.equal(Object.hasOwn(JSON.parse(init.body), 'stepNamespace'), false);
        return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `Answer ${requests}` }, finish_reason: 'stop' }] }),
            { headers: { 'Content-Type': 'application/json' } });
    } });
    const run = name => runAgentModelStep(context, { base: f.scope, account: f.account, binding: f.binding, name,
        identity: roleplayHash(name), maxTokens: 64, macros: {}, assertCurrent() {}, generate,
        buildMessages: () => [{ role: 'user', content: 'Identical instructions' }] });
    const results = await Promise.all(['first', 'second'].map(run));
    assert.equal(requests, 2);
    assert.notEqual(results[0].text, results[1].text);
    assert.notEqual(readArtifact(f.directories, f.job.id, 'agent-model:first:provider').step,
        readArtifact(f.directories, f.job.id, 'agent-model:second:provider').step);
    await Promise.all(['first', 'second'].map(run));
    assert.equal(requests, 2);
});

function tokenLimitStep(t, options = { companion: true }) {
    const f = prepared(t);
    const limits = [];
    const run = interruption => runAgentModelStep({ ...f.context, providerScope: createProviderScope(f.context) }, {
        base: f.scope, account: f.account, binding: f.binding, name: 'note', identity: roleplayHash('note'), ...options,
        maxTokens: 64000, fallbackContext: 128000, macros: {}, buildMessages: () => [{ role: 'user', content: 'Write a note' }],
        generate: async args => {
            const result = await runChatProfile({ ...args, onProviderStep(step) {
                args.onProviderStep(step);
                if (interruption === 'reference' && args.maxTokens === 37918) throw new Error('Paused before retry');
            }, fetch: async (_url, init) => {
                const limit = JSON.parse(init.body).max_tokens;
                limits.push(limit);
                if (limits.length === 1 || !interruption) return Response.json({ error: {
                    message: `request exceeds the context window: prompt (2074 tokens) + max tokens (${limit}) exceeds the context (40000); requests are never truncated. Send a smaller max_tokens (at most ${limits.length === 1 ? 37918 : 12000} here), or start the server with --fit-max-tokens`,
                } }, { status: 400 });
                if (interruption === 'drop') throw new Error('Connection dropped');
                return Response.json({ choices: [{ message: { role: 'assistant', content: 'Saved note' }, finish_reason: 'stop' }] });
            } });
            if (interruption === 'receipt') throw new Error('Paused after receipt');
            return result;
        },
    });
    return { f, limits, run };
}

test('Companion token limit resumes a pending retry at its exact limit and never reduces it twice', async t => {
    const { run, limits } = tokenLimitStep(t);
    await assert.rejects(run('reference'), /Paused before retry/);
    assert.deepEqual(limits, [64000]);
    await assert.rejects(run(), { providerStatus: 400 });
    assert.deepEqual(limits, [64000, 37918]);
});

test('Companion token limit rejects a damaged retry limit before dispatch', async t => {
    const { f, run, limits } = tokenLimitStep(t);
    await assert.rejects(run('reference'), /Paused before retry/);
    const key = 'agent-model:note:provider';
    const reference = readArtifact(f.directories, f.job.id, key);
    assert.equal(reference.reducedMaxTokens, 37918);
    writeArtifact(f.directories, f.job.id, key, { ...reference, reducedMaxTokens: 64000 });
    await assert.rejects(run(), { code: 'ROLEPLAY_AGENT_RECOVERY' });
    assert.deepEqual(limits, [64000]);
});

test('Companion token limit reuses the saved reduced receipt on resume', async t => {
    const { run, limits } = tokenLimitStep(t);
    await assert.rejects(run('receipt'), /Paused after receipt/);
    assert.equal((await run()).text, 'Saved note');
    assert.deepEqual(limits, [64000, 37918]);
});

test('Companion token limit never repeats a reduced call with an uncertain outcome', async t => {
    const { run, limits } = tokenLimitStep(t);
    await assert.rejects(run('drop'));
    assert.deepEqual(limits, [64000, 37918]);
    await assert.rejects(run(), { code: 'ROLEPLAY_AGENT_RECOVERY' });
    assert.deepEqual(limits, [64000, 37918]);
});

test('Agent token limit retries an inline Agent once and then reports the provider error', async t => {
    const { run, limits } = tokenLimitStep(t, {});
    await assert.rejects(run(), { providerStatus: 400 });
    assert.deepEqual(limits, [64000, 37918]);
});

for (const beforeReply of [true, false]) test(`Agent token limit after an explicit Retry of an uncertain reduced call (before the reply: ${beforeReply})`, async t => {
    const { f, run, limits } = tokenLimitStep(t, { beforeReply });
    updateJob(f.directories, f.job.id, { type: 'roleplay.reply' });
    f.context.job = getJob(f.directories, f.job.id);
    await assert.rejects(run('drop'));
    await assert.rejects(run(), { code: 'ROLEPLAY_AGENT_RECOVERY' });
    assert.deepEqual(limits, [64000, 37918]);
    updateJob(f.directories, f.job.id, current => explicitRetryRecovery(current));
    // The automatic pass after a reply clears uncertain steps the same way, so only an Agent before the reply may send again.
    await assert.rejects(run(), beforeReply ? { providerStatus: 400 } : { code: 'ROLEPLAY_AGENT_RECOVERY' });
    assert.deepEqual(limits, beforeReply ? [64000, 37918, 37918] : [64000, 37918]);
});

test('parallel append passes share one baseline, retain tracker state and freeze rendered regex scripts', async t => {
    const transform = { enabled: true, promptTransformEnabled: true, promptTransformMode: 'append' };
    const f = prepared(t, [
        { id: 'a', enabled: true, name: 'A', phase: 'post', prompt: 'Append A', injection: { order: 1 }, postProcess: transform },
        { id: 'b', enabled: true, name: 'B', phase: 'post', prompt: 'Append B', injection: { order: 2 }, postProcess: transform },
        { id: 'utility', enabled: true, phase: 'post', injection: { order: 3 }, postProcess: { enabled: true, type: 'append', appendText: '!' },
            regexScripts: [{ id: 'raw', findRegex: 'Body', replaceString: 'Revised', placement: [2], markdownOnly: false, promptOnly: false },
                { id: 'display', findRegex: 'Revised', replaceString: 'Shown', placement: [2], markdownOnly: true }] },
        { id: 'tracker', enabled: true, postProcess: { enabled: true, type: 'extract', extractPattern: '\\[STATE\\]([\\s\\S]*?)\\[/STATE\\]', extractVariable: 'state' } },
    ]);
    const options = phases(f);
    prepareRoleplayAgentContributions(f.context, options);
    let calls = 0, release;
    const barrier = new Promise(resolve => { release = resolve; });
    const result = await runRoleplayAgentPostprocessing(f.context, { ...options, value: 'Body\n[STATE]x[/STATE]', generate: modelResponse(async ({ messages }) => {
        assert.match(messages[1].content, /Body\n\[STATE\]x\[\/STATE\]/);
        if (++calls === 2) release();
        await barrier;
        return { text: messages[0].content.startsWith('Append A') ? 'A' : 'B' };
    }) });
    assert.equal(calls, 2);
    assert.equal(result.text, 'Revised\n[STATE]x[/STATE]\n\nA\n\nB!');
    assert.equal(result.metadata.agent_state, '[STATE]x[/STATE]');
    assert.equal(result.metadata.variables.agent_state, '[STATE]x[/STATE]');
    assert.equal(result.extra.inChatAgentTransformHistory.length, 1);
    cacheAgentRegexScripts('utility', [{ id: 'display', findRegex: 'Revised', replaceString: 'Changed later' }]);
    assert.equal(resolveRegexScriptsForSnapshot(result.extra.inChatAgents).find(script => script.id === 'display').replaceString, 'Shown');
    assert.equal((await runRoleplayAgentPostprocessing(f.context, { ...options, value: 'Body\n[STATE]x[/STATE]', generate: () => assert.fail('Paid post-pass repeated') })).hash, result.hash);
});

for (const mode of ['parallel', 'sequential']) {
    for (const namespace of ['', 'companion:side']) {
        test(`pre-upgrade ${mode} postprocessing resumes saved ${namespace || 'main'} requests without replay`, async t => {
            const transform = (id, order, promptTransformMode) => ({ id, enabled: true, phase: 'post', prompt: id.toUpperCase(),
                injection: { order }, postProcess: { enabled: true, promptTransformEnabled: true, promptTransformMode, promptTransformMaxTokens: 64 } });
            const f = prepared(t, [transform('rewrite', 1, 'rewrite'), transform('menu', 2, 'append'), transform('later', 3, 'rewrite')],
                { appendAgentsExecutionMode: mode });
            const options = { ...phases(f), namespace, value: 'The lantern flickers at the fork in the road.' };
            prepareRoleplayAgentContributions(f.context, options);
            const definitions = f.locked(lease => readRoleplayAgentsLocked(lease, options.snapshot.agents));
            const rewritten = 'The lantern gutters at the fork in the road.';
            const menu = '[CHOICES]\n1. Go left\n2. Go right\n[/CHOICES]';
            const legacyBody = `${rewritten}\n\n${menu}`;
            // Seed the old durable steps directly: each identity binds the exact
            // combined text that the pre-upgrade runner supplied to this agent.
            const seed = (id, text, generate) => {
                const agent = definitions.find(item => item.id === id);
                return runAgentModelStep(f.context, { base: options.base, account: f.account,
                    name: `${namespace ? namespace + ':' : ''}post:${id}`,
                    identity: roleplayHash({ intent: f.context.job.intent, agent: options.snapshot.agents.agents.find(item => item.id === id),
                        text, intercept: false, format: 'text', generationType: options.generationType }),
                    binding: agent.binding || options.binding, modelOverride: agent.binding ? agent.modelOverride : '',
                    maxTokens: 64, macros: options.macros, tokenizer: options.snapshot.tokenizer, fallbackContext: 4000,
                    assertCurrent: options.assertCurrent, generate,
                    buildMessages: () => [{ role: 'system', content: agent.prompt }, { role: 'user', content: text }] });
            };
            await seed('rewrite', options.value, modelResponse(() => ({ text: rewritten })));
            await seed('menu', rewritten, modelResponse(() => ({ text: menu })));
            await assert.rejects(seed('later', legacyBody, () => { throw new Error('Restart before dispatch'); }), /Restart before dispatch/);
            let calls = 0;
            const generate = modelResponse(({ messages }) => {
                calls++;
                assert.equal(messages[0].content, 'LATER');
                assert.equal(messages[1].content, legacyBody);
                return { text: 'Completed legacy rewrite' };
            });
            const result = await runRoleplayAgentPostprocessing(f.context, { ...options, generate });
            assert.equal(result.text, 'Completed legacy rewrite');
            assert.equal(calls, 1);
            assert.deepEqual(result.runs.map(run => run.agentId), ['rewrite', 'menu', 'later']);
            const phaseName = namespace ? `roleplay-agent-post:${namespace}` : 'roleplay-agent-post';
            assert.equal(readArtifact(f.directories, f.job.id, `${phaseName}:plan`).version, 1);
            await runRoleplayAgentPostprocessing(f.context, { ...options, generate: () => assert.fail('Saved work repeated') });
        });
    }
}

test('an interrupted new synthesis retains its plan and reuses completed parallel steps', async t => {
    const transform = (id, order, promptTransformMode) => ({ id, enabled: true, phase: 'post', prompt: id.toUpperCase(),
        injection: { order }, postProcess: { enabled: true, promptTransformEnabled: true, promptTransformMode, promptTransformMaxTokens: 64 } });
    const f = prepared(t, [transform('rewrite', 1, 'rewrite'), transform('menu', 2, 'append'), transform('later', 3, 'rewrite')]);
    const options = { ...phases(f), value: 'The lantern flickers at the fork in the road.' };
    prepareRoleplayAgentContributions(f.context, options);
    const rewritten = 'The lantern gutters at the fork in the road.';
    const menu = '[CHOICES]\n1. Go left\n2. Go right\n[/CHOICES]';
    await assert.rejects(runRoleplayAgentPostprocessing(f.context, { ...options, generate: args => {
        if (args.messages[0].content.startsWith('LATER')) throw new Error('Restart before dispatch');
        return modelResponse(({ messages }) => {
            assert.ok(messages[1].content.includes(options.value));
            return { text: messages[0].content.startsWith('REWRITE') ? rewritten : menu };
        })(args);
    } }), /Restart before dispatch/);
    assert.equal(readArtifact(f.directories, f.job.id, 'roleplay-agent-post:plan').version, 3);
    let calls = 0;
    const result = await runRoleplayAgentPostprocessing(f.context, { ...options, generate: modelResponse(({ messages }) => {
        calls++;
        if (messages[0].content.startsWith('Combine parallel edits')) {
            const input = messages[1].content;
            assert.ok(input.includes(`\n\n${rewritten}\n</candidate_1>`));
            assert.ok(input.includes('\n\nCompleted new rewrite\n</candidate_2>'));
            assert.ok(input.includes(`<after>\n${menu}\n</after>`));
            return { text: 'Combined new rewrite' };
        }
        assert.ok(messages[0].content.startsWith('LATER'));
        assert.ok(messages[1].content.includes(options.value));
        assert.ok(!messages[1].content.includes(menu));
        return { text: 'Completed new rewrite' };
    }) });
    assert.equal(calls, 2);
    assert.equal(result.text, `Combined new rewrite\n\n${menu}`);
});

test('post-main interception waits for an exact saved review and does not repeat an accepted decision', async t => {
    const f = prepared(t, [{ id: 'review', enabled: true, prompt: 'Rework', preProcess: { mode: 'intercept', interceptTiming: 'post-main-generation', applyMode: 'replace' } }]);
    const options = phases(f);
    prepareRoleplayAgentContributions(f.context, options);
    const call = { ...options, timing: 'post-main-generation', value: 'Original output', format: 'text' };
    const waiting = await runRoleplayAgentInterceptors(f.context, { ...call, generate: () => assert.fail('Review must happen first') });
    assert.equal(waiting.waiting, true);
    assert.equal(getJob(f.directories, f.job.id).state, 'waiting');
    decideJobApproval(f.context, { id: waiting.approval.id, proposalHash: waiting.approval.proposalHash, decision: 'continue' });
    let calls = 0;
    const result = await runRoleplayAgentInterceptors(f.context, { ...call, generate: modelResponse(() => { calls++; return { text: '<assistant_response>Reworked</assistant_response>' }; }) });
    assert.equal(result.value, 'Reworked');
    assert.equal((await runRoleplayAgentInterceptors(f.context, { ...call, generate: () => assert.fail('Reviewed step repeated') })).hash, result.hash);
    assert.equal(calls, 1);
});

test('reply context ignores hidden and empty messages and resolves the default length target in both macro modes', async t => {
    for (const experimentalMacroEngine of [true, false]) {
        const f = prepared(t, [{ id: 'rewrite', enabled: true, phase: 'post', prompt: 'Length: {{lengthTarget}}',
            settings: { lengthTarget: '   ' }, postProcess: { enabled: false, promptTransformEnabled: true, promptTransformContextMessages: 2 } }]);
        const options = phases(f);
        options.snapshot.experimentalMacroEngine = experimentalMacroEngine;
        options.records = [f.records[0], { mes: 'Too old' }, ...f.records.slice(1), { mes: 'Hidden', is_system: true }, { mes: ' ' }];
        prepareRoleplayAgentContributions(f.context, options);
        let calls = 0;
        const result = await runRoleplayAgentPostprocessing(f.context, { ...options, value: 'Current reply', generate: modelResponse(({ messages }) => {
            calls++;
            assert.match(messages[0].content, /Length: About 300 to 450 words/);
            assert.match(messages[1].content, /<recent_chat>\nUser: Original\n\nNova: Answer\n<\/recent_chat>/);
            assert.doesNotMatch(messages[1].content, /Too old|Hidden/);
            return { text: 'Rewritten' };
        }) });
        assert.equal(calls, 1);
        assert.equal(result.text, 'Rewritten');
    }
});

test('a rewrite that skips user messages fills its recent messages with replies only', async t => {
    const f = prepared(t, [{ id: 'rewrite', enabled: true, phase: 'post', prompt: 'Rewrite',
        postProcess: { enabled: false, promptTransformEnabled: true, promptTransformContextMessages: 2, promptTransformSkipUserMessages: true } }]);
    const options = phases(f);
    options.records = [f.records[0], { name: 'Nova', mes: 'Earlier reply' }, { name: 'User', is_user: true, mes: 'Middle question' }, ...f.records.slice(1)];
    prepareRoleplayAgentContributions(f.context, options);
    let calls = 0;
    await runRoleplayAgentPostprocessing(f.context, { ...options, value: 'Current reply', generate: modelResponse(({ messages }) => {
        calls++;
        assert.match(messages[1].content, /<recent_chat>\nNova: Earlier reply\n\nNova: Answer\n<\/recent_chat>/);
        assert.doesNotMatch(messages[1].content, /Original|Middle question/);
        return { text: 'Rewritten' };
    }) });
    assert.equal(calls, 1);
});

test('a Companion that skips user messages counts only replies towards its recent messages', () => {
    const messages = [
        { name: 'Nova', mes: 'First reply' },
        { name: 'Ari', is_user: true, mes: 'Question one' },
        { name: 'Nova', mes: 'Second reply' },
        { name: 'Ari', is_user: true, mes: 'Question two' },
        { name: 'Nova', mes: 'Hidden', is_system: true },
        { name: 'Nova', mes: 'Third reply' },
    ];
    const companion = { contextMessages: 2, minContextTokens: 0 };
    const all = recentCompanionContext({ messages }, { companion });
    assert.equal(all.text, 'Ari: Question two\n\nNova: Third reply');
    const replies = recentCompanionContext({ messages }, { companion: { ...companion, skipUserMessages: true } });
    assert.equal(replies.text, 'Nova: Second reply\n\nNova: Third reply');
    assert.deepEqual(replies.coverage.map(entry => entry.index), [2, 5]);
});

test('post-generation rewrites receive Mewmory and group card macros in both macro modes', async t => {
    for (const experimentalMacroEngine of [true, false]) {
        const f = prepared(t, [{ id: 'authenticity', enabled: true, phase: 'post',
            prompt: 'Full: {{full-mewmory}}\nFacts: {{mewmory-facts}}\nViews: {{mewmory-interview}}\nCast: {{group-cards}}',
            postProcess: { enabled: false, promptTransformEnabled: true, promptTransformContextMessages: 2 } }]);
        const options = phases(f);
        options.snapshot.experimentalMacroEngine = experimentalMacroEngine;
        options.snapshot.groupCards = [{ name: 'Mira', muted: false, fields: { description: '{{char}} calls {{user}} rookie.', personality: '', scenario: '' } }];
        const mewmory = { enabled: true, npcText: 'NPC sheet', memoryText: 'Story memory', factsText: 'Fact list', interviewText: 'Interview notes' };
        prepareRoleplayAgentContributions(f.context, options);
        let calls = 0;
        await runRoleplayAgentPostprocessing(f.context, { ...options, mewmory, value: 'Current reply', generate: modelResponse(({ messages }) => {
            calls++;
            assert.match(messages[0].content, /Full: NPC sheet\n\nStory memory\nFacts: Fact list\nViews: Interview notes/);
            assert.match(messages[0].content, /Cast: <character name="Mira">\nDescription:\nMira calls Ari rookie\.\n<\/character>/);
            return { text: 'Rewritten' };
        }) });
        assert.equal(calls, 1);
    }
});

test('a chat interceptor cannot inject unbound media or an incomplete tool exchange', async t => {
    for (const content of [[{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://unbound.example/picture.png' } }] }],
        [{ role: 'assistant', content: '', tool_calls: [{ id: 'call', type: 'function', function: { name: 'tool', arguments: '{}' } }] }]]) {
        const f = prepared(t, [{ id: 'replace', enabled: true, prompt: 'Replace context', preProcess: { mode: 'intercept', applyMode: 'replace' } }]);
        const options = phases(f);
        prepareRoleplayAgentContributions(f.context, options);
        await assert.rejects(runRoleplayAgentInterceptors(f.context, { ...options, value: [{ role: 'user', content: 'Original' }], format: 'chat',
            generate: modelResponse(() => ({ text: JSON.stringify(content) })) }));
    }
});

test('Owed to the Strange reads what chats saved under its former tag, key and template id', () => {
    const template = JSON.parse(fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/the-tally.json', import.meta.url), 'utf8'));
    const agent = nativeAgentDefinition({ ...template, id: 'installed', sourceTemplateId: 'tpl-the-ledger' });
    assert.equal(agent.sourceTemplateId, 'tpl-the-tally');
    const block = '[LEDGER|Mira|A lost hour|Before dawn]\ncontext: The clerk is waiting\n[/LEDGER]';
    const chat = metadata => [{ chat_metadata: metadata }, { mes: `Rain.\n\n${block}`, is_user: false }];
    assert.deepEqual(reconcileAgentTrackerMetadata([agent], chat({})), { variables: { agent_tally_data: block }, agent_tally_data: block });
    const older = { agent_ledger_data: 'old', variables: { agent_ledger_data: 'old' } };
    assert.deepEqual(reconcileAgentTrackerMetadata([agent], chat(older)), {
        variables: { agent_ledger_data: block, agent_tally_data: block }, agent_ledger_data: block, agent_tally_data: block });
    assert.deepEqual(reconcileAgentTrackerMetadata([agent], [{ chat_metadata: older }, { mes: 'Nothing owed.', is_user: false }]), {
        variables: { agent_ledger_data: null, agent_tally_data: null }, agent_ledger_data: null, agent_tally_data: null });
    assert.deepEqual(reconcileAgentTrackerMetadata([agent], [{ chat_metadata: {} }, { mes: 'Nothing owed.', is_user: false }]), {
        variables: { agent_tally_data: null }, agent_tally_data: null });
});

test('the quest log outlives quiet replies and follows the newest complete log', () => {
    const template = JSON.parse(fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/quest-log.json', import.meta.url), 'utf8'));
    const agent = nativeAgentDefinition({ ...template, id: 'installed', sourceTemplateId: template.id });
    const quest = (status, outcome) => `[QUEST|${status}|The missing lantern|Miruku]\ngoal: bring the lantern home\ndone: none\nleft: none\noutcome: ${outcome}\n[/QUEST]`;
    const reply = mes => ({ mes, is_user: false });
    const active = quest('📜 ACTIVE', 'pending');
    const finished = quest('✅ FINISHED', 'Miruku has it back');
    const saved = value => ({ variables: { agent_quest_data: value }, agent_quest_data: value });
    assert.deepEqual(reconcileAgentTrackerMetadata([agent], [{ chat_metadata: {} }, reply(`Rain.\n\n${active}`), reply('They sleep.\n\ntracker-none')]), saved(active));
    assert.deepEqual(reconcileAgentTrackerMetadata([agent], [{ chat_metadata: saved(active) }, reply(active), reply(`Home.\n\n${finished}`)]), saved(finished));
    const unclosed = reply(`Home.\n\n${finished.replace('\n[/QUEST]', '')}`);
    assert.deepEqual(reconcileAgentTrackerMetadata([agent], [{ chat_metadata: {} }, reply(active), unclosed]), saved(active));
});

test('native Agent defaults retain explicit regex identities and unbounded saved history choices', () => {
    const raw = { id: 'stable-agent', name: 'Stable', category: 'companion', companion: { contextMessages: 5000, chatHistoryDepth: 4000,
        dependencies: 'A, B\nA', feedback: { enabled: true, depth: 4 } }, regexScripts: [{ findRegex: '/one/g', replaceString: 'two' }] };
    const first = nativeAgentDefinition(raw);
    assert.deepEqual(first, nativeAgentDefinition(raw));
    assert.equal(first.execution, 'companion');
    assert.equal(first.companion.contextMessages, 5000);
    assert.equal(first.companion.chatHistoryDepth, 4000);
    assert.equal(first.companion.chatHistoryPlacement, 'latest');
    assert.equal(nativeAgentDefinition({ ...raw, companion: { chatHistoryPlacement: 'block' } }).companion.chatHistoryPlacement, 'block');
    assert.equal(nativeAgentDefinition({ ...raw, companion: { chatHistoryPlacement: 'elsewhere' } }).companion.chatHistoryPlacement, 'latest');
    assert.equal(first.companion.chatHistoryInsertDepth, null);
    assert.equal(first.companion.skipUserMessages, false);
    assert.equal(first.postProcess.promptTransformSkipUserMessages, false);
    assert.equal(nativeAgentDefinition({ ...raw, companion: { skipUserMessages: true } }).companion.skipUserMessages, true);
    assert.equal(nativeAgentDefinition({ id: 'rewrite', postProcess: { promptTransformSkipUserMessages: true } }).postProcess.promptTransformSkipUserMessages, true);
    assert.equal(first.postProcess.promptTransformShowNotifications, true);
    assert.equal(nativeAgentDefinition({ id: 'quiet', postProcess: { promptTransformShowNotifications: false } }).postProcess.promptTransformShowNotifications, false);
    assert.equal(nativeAgentDefinition({ ...raw, companion: { chatHistoryInsertDepth: '7' } }).companion.chatHistoryInsertDepth, 7);
    assert.equal(nativeAgentDefinition({ ...raw, companion: { chatHistoryInsertDepth: 200 } }).companion.chatHistoryInsertDepth, 99);
    assert.equal(nativeAgentDefinition({ ...raw, companion: { chatHistoryInsertDepth: -1 } }).companion.chatHistoryInsertDepth, 0);
    assert.equal(nativeAgentDefinition({ ...raw, companion: { chatHistoryInsertDepth: '' } }).companion.chatHistoryInsertDepth, null);
    assert.deepEqual(first.companion.dependencies, ['A', 'B']);
    assert.equal(first.regexScripts[0].id, 'stable-agent:regex:0');
    assert.equal(nativeAgentDefinition({ id: 'legacy', postProcess: { enabled: true, type: 'regex', regexFind: 'one', regexReplace: 'two' } }).regexScripts[0].findRegex, '/one/g');
    for (const [value, expected] of [[undefined, 0], [-1, 0], ['bad', 0], [2.9, 2], [25, 25], [200, 30]]) {
        assert.equal(nativeAgentDefinition({ id: 'rewrite', postProcess: { promptTransformContextMessages: value } }).postProcess.promptTransformContextMessages, expected);
    }
});

test('Agent capture binds saved scope, individual profiles and exact record identities without private settings', t => {
    const f = prepared(t, [
        { id: 'pre', enabled: false, prompt: 'Use this scan text', injection: { order: 2, scan: true } },
        { id: 'post', enabled: true, phase: 'post', prompt: 'Rewrite', connectionProfile: 'aux',
            postProcess: { enabled: false, promptTransformEnabled: true }, settings: { private: 'do-not-persist-this' } },
    ], { separateRecentChats: true, scopedEnabledAgentIdsInitialized: true, enabledAgentIdsByChatType: { individual: ['pre', 'post'], group: ['pre'] } });
    const policy = f.locked(lease => captureRoleplayAgents(lease, f.settings));
    assert.deepEqual(policy.agents.map(agent => agent.id), ['pre', 'post']);
    assert.equal(policy.agents[1].binding.profileId, 'aux');
    assert.equal(JSON.stringify(policy).includes('do-not-persist-this'), false);
    const group = f.locked(lease => captureRoleplayAgents(lease, f.settings, { group: true }));
    assert.deepEqual(group.agents.map(agent => agent.id), ['pre']);
    assert.equal(f.locked(lease => readRoleplayAgentsLocked(lease, policy))[0].injection.scan, true);
    const filename = path.join(f.directories.root, 'InChatAgents/pre.json');
    const bytes = fs.readFileSync(filename);
    fs.renameSync(filename, filename + '.old');
    fs.writeFileSync(filename, bytes);
    assert.throws(() => f.locked(lease => readRoleplayAgentsLocked(lease, policy)), { code: 'ROLEPLAY_AGENT_SOURCE_CHANGED' });
});

test('Agent capture binds up to ten fallback connections per Agent kind and skips missing or repeated ones', t => {
    const f = prepared(t, [
        { id: 'post', enabled: true, phase: 'post', prompt: 'Rewrite', postProcess: { enabled: true, promptTransformEnabled: true } },
        { id: 'companion', enabled: true, category: 'companion', prompt: 'A note' },
    ], { connectionProfile: 'main', connectionFallbacks: ['main', 'missing', 'aux', 'aux'], companionConnectionFallbacks: ['aux'] });
    const policy = f.locked(lease => captureRoleplayAgents(lease, f.settings));
    const byId = Object.fromEntries(policy.agents.map(agent => [agent.id, agent]));
    assert.deepEqual(byId.post.fallbacks.map(binding => binding.profileId), ['aux']);
    assert.deepEqual(byId.companion.fallbacks.map(binding => binding.profileId), ['aux']);
    const definitions = f.locked(lease => readRoleplayAgentsLocked(lease, policy));
    assert.deepEqual(definitions.find(agent => agent.id === 'post').fallbacks.map(item => item.profileLabel), ['aux']);
    const none = prepared(t, [{ id: 'plain', enabled: true, category: 'companion', prompt: 'A note' }], { connectionProfile: 'main' });
    const plain = none.locked(lease => captureRoleplayAgents(lease, none.settings));
    assert.equal(Object.hasOwn(plain.agents[0], 'fallbacks'), false, 'no fallbacks leaves saved policies unchanged');
});

test('a failed Agent connection hands over to the next fallback once and is never sent again', async t => {
    const f = prepared(t);
    const context = { ...f.context, providerScope: createProviderScope(f.context) };
    const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
    const calls = [];
    const options = { base: f.scope, account: f.account, name: 'note', identity: roleplayHash('note'), binding: f.binding,
        modelOverride: 'own-model', maxTokens: 64, macros: {}, assertCurrent() {},
        fallbacks: [{ binding: f.binding, profileLabel: 'Same as primary' }, { binding: aux, profileLabel: 'Backup' }],
        buildMessages: () => [{ role: 'user', content: 'Write a note' }],
        generate: async ({ jobContext, binding, modelOverride, stepNamespace, onProviderStep, beforeDispatch }) => {
            const name = createHash('sha256').update(stepNamespace).digest('hex');
            onProviderStep(`provider:${name}`);
            return providerStep(jobContext, name, () => {
                calls.push([binding.profileId, modelOverride]);
                beforeDispatch();
                if (binding.profileId === 'main') throw Object.assign(new Error('Provider overloaded'), { status: 502 });
                return { text: 'Backup note' };
            });
        } };
    const result = await runAgentModelStep(context, options);
    assert.equal(result.text, 'Backup note');
    assert.equal(result.profileId, 'aux');
    assert.equal(result.fallbackLabel, 'Backup');
    assert.deepEqual(calls, [['main', 'own-model'], ['aux', '']], 'fallbacks skip the primary and never reuse its model override');
    const replay = await runAgentModelStep({ ...context, providerScope: createProviderScope(context) },
        { ...options, generate: () => assert.fail('A settled Agent was sent again') });
    assert.equal(replay.text, 'Backup note');
    assert.equal(calls.length, 2);
});

test('partial prefills follow each saved Agent model and survive replay without repeating the prefix', async t => {
    const f = prepared(t);
    const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
    const seen = [];
    const options = { base: f.scope, account: f.account, name: 'partial', identity: roleplayHash('partial'), binding: f.binding,
        modelOverride: 'kimi-k3.1-pro', partialPrefill: '<think>Check</think>Answer: ', maxTokens: 64, macros: {},
        fallbacks: [{ binding: aux, profileLabel: 'Backup' }], buildMessages: () => [{ role: 'user', content: 'Write' }],
        generate: modelResponse(({ binding, messages }) => {
            seen.push(messages);
            return { text: binding.profileId === 'main' ? '' : 'Backup note' };
        }) };
    const result = await runAgentModelStep(f.context, options);
    assert.equal(result.text, 'Backup note');
    assert.deepEqual(seen[0].at(-1), { role: 'assistant', content: '<think>Check</think>Answer: ', partial: true, prefill: true });
    assert.deepEqual(seen[1], [{ role: 'user', content: 'Write' }]);
    const success = { ...options, name: 'partial-success', generate: modelResponse(() => ({ text: 'Done' })) };
    assert.equal((await runAgentModelStep(f.context, success)).text, 'Answer: Done');
    assert.equal((await runAgentModelStep(f.context, { ...success, generate: () => assert.fail('Repeated a saved call') })).text, 'Answer: Done');
});

test('reasoning continued from an open thinking prefill stays out of the Agent reply', async t => {
    const f = prepared(t);
    const options = { base: f.scope, account: f.account, name: 'open-thinking', identity: roleplayHash('open-thinking'), binding: f.binding,
        maxTokens: 64, macros: {}, buildMessages: () => [{ role: 'user', content: 'Rewrite' }, { role: 'assistant', content: '<think>\nI am going to plan now' }],
        generate: modelResponse(() => ({ text: ', keeping the tone.\n</think>\n\nRewritten reply' })) };
    assert.equal((await runAgentModelStep(f.context, options)).text, 'Rewritten reply');
    const kimi = { ...options, name: 'open-thinking-kimi', modelOverride: 'kimi-k3.1-pro', partialPrefill: '<think>Plan',
        buildMessages: () => [{ role: 'user', content: 'Rewrite' }] };
    assert.equal((await runAgentModelStep(f.context, kimi)).text, 'Rewritten reply');
});

test('an empty Agent reply tries the fallback, and every connection failing keeps the last error', async t => {
    const f = prepared(t);
    const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
    const base = { base: f.scope, account: f.account, identity: roleplayHash('empty'), binding: f.binding, maxTokens: 64, macros: {},
        assertCurrent() {}, fallbacks: [{ binding: aux, profileLabel: 'Backup' }], buildMessages: () => [{ role: 'user', content: 'Write' }] };
    const empty = await runAgentModelStep(f.context, { ...base, name: 'empty', generate: modelResponse(({ binding }) => ({ text: binding.profileId === 'main' ? '  ' : 'Filled' })) });
    assert.equal(empty.text, 'Filled');
    await assert.rejects(runAgentModelStep({ ...f.context, providerScope: createProviderScope(f.context) }, { ...base, name: 'broken',
        generate: modelResponse(({ binding }) => { throw Object.assign(new Error(`${binding.profileId} refused`), { status: 400 }); }) }), /aux refused/);
});

test('a blank Agent reply never hides why the fallback failed', async t => {
    const setup = name => {
        const f = prepared(t);
        const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
        return { f, options: { base: f.scope, account: f.account, name, identity: roleplayHash(name), binding: f.binding, maxTokens: 64, macros: {},
            assertCurrent() {}, fallbacks: [{ binding: aux, profileLabel: 'Backup' }], buildMessages: () => [{ role: 'user', content: 'Write' }] } };
    };
    const busy = setup('blank-then-busy');
    await assert.rejects(runAgentModelStep(busy.f.context, { ...busy.options, generate: modelResponse(({ binding }) => {
        if (binding.profileId === 'main') return { text: '' };
        throw Object.assign(new Error('aux is busy'), { status: 429 });
    }) }), /aux is busy/);
    const fenced = setup('fenced');
    const filled = await runAgentModelStep(fenced.f.context, { ...fenced.options, isEmptyOutput: text => !text.replace(/```[^\n]*/g, '').trim(),
        generate: modelResponse(({ binding }) => ({ text: binding.profileId === 'main' ? '```html\n\n```' : 'Filled' })) });
    assert.equal(filled.text, 'Filled', 'a reply the caller counts as empty tries the fallback');
    const blank = setup('all-blank');
    const kept = await runAgentModelStep(blank.f.context, { ...blank.options, generate: modelResponse(() => ({ text: ' ' })) });
    assert.equal(kept.profileId, blank.f.binding.profileId, 'when every connection is blank the first blank reply is kept');
});

test('limited and invalid Agent replies advance through saved fallbacks and replay without new calls', async t => {
    for (const kind of ['limited', 'invalid']) {
        const f = prepared(t);
        const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
        const calls = [];
        const options = { base: f.scope, account: f.account, name: kind, identity: roleplayHash(kind), binding: f.binding, maxTokens: 64, macros: {},
            fallbacks: [{ binding: aux, profileLabel: 'Backup' }], buildMessages: () => [{ role: 'user', content: 'Write' }],
            acceptOutput: text => kind !== 'invalid' || text === 'Complete',
            generate: modelResponse(({ binding }) => {
                calls.push(binding.profileId);
                return { text: binding.profileId === 'aux' ? 'Complete' : 'Broken', finishReason: kind === 'limited' && binding.profileId === 'main' ? 'length' : 'stop' };
            }) };
        const result = await runAgentModelStep(f.context, options);
        assert.equal(result.text, 'Complete');
        assert.deepEqual(calls, ['main', 'aux']);
        const replay = await runAgentModelStep(f.context, { ...options, generate: () => assert.fail('A saved attempt was sent again') });
        assert.deepEqual(replay, result);
    }
});

test('Agent model inputs, macros and limited results without fallbacks are saved once', async t => {
    const f = prepared(t);
    let builds = 0, calls = 0;
    const options = { base: f.scope, account: f.account, name: 'rewrite', identity: roleplayHash({ task: 'rewrite' }), binding: f.binding,
        modelOverride: 'deliberate-model', maxTokens: 64, macros: { names: { char: 'Nova', user: 'Ari' }, variables: { local: { counter: '7' }, global: {} } },
        assertCurrent: () => {}, buildMessages: environment => { builds++; return [{ role: 'user', content: environment.evaluate('Rewrite {{char}} with {{getvar::counter}}') }]; },
        generate: async ({ jobContext, binding, modelOverride, messages, onProviderStep, beforeDispatch }) => {
            assert.equal(binding.profileId, 'main');
            assert.equal(modelOverride, 'deliberate-model');
            assert.match(messages[0].content, /Nova with 7/);
            const name = createHash('sha256').update('rewrite').digest('hex');
            onProviderStep(`provider:${name}`);
            return providerStep(jobContext, name, () => { calls++; beforeDispatch(); return { text: 'Only part of the rewrite', response: { choices: [{ finish_reason: 'length' }] } }; });
        } };
    const result = await runAgentModelStep(f.context, options);
    assert.equal(result.lengthLimited, true);
    assert.equal(readArtifact(f.directories, f.job.id, 'agent-model:rewrite:input').messages[0].content, 'Rewrite Nova with 7');
    const replay = await runAgentModelStep(f.context, { ...options, assertCurrent: () => assert.fail('A saved result needs no new model binding'),
        buildMessages: () => assert.fail('Saved inputs were expanded again'), generate: () => assert.fail('A completed Agent was called again') });
    assert.deepEqual(replay, result);
    assert.equal(builds, 1);
    assert.equal(calls, 1);
});

test('a lost Agent result remains unknown after recovery and before entering any replacement generator', async t => {
    const f = prepared(t);
    const context = { ...f.context, providerScope: createProviderScope(f.context) };
    let calls = 0;
    const options = { base: f.scope, account: f.account, name: 'lost', identity: 'accepted-lost-agent', binding: f.binding, maxTokens: 32,
        macros: { names: { char: 'Nova' } }, assertCurrent: () => {}, buildMessages: () => [{ role: 'user', content: 'An Agent task' }],
        generate: async ({ jobContext, onProviderStep }) => {
            const name = createHash('sha256').update('lost').digest('hex');
            onProviderStep(`provider:${name}`);
            return providerStep(jobContext, name, () => { calls++; throw new Error('Lost paid result'); });
        } };
    await assert.rejects(runAgentModelStep(context, options), /Lost paid result/);
    recoverJobs(f.directories);
    assert.equal(getJob(f.directories, f.job.id).state, 'interrupted');
    await assert.rejects(runAgentModelStep({ ...context, providerScope: createProviderScope(context) }, {
        ...options, generate: () => assert.fail('Unknown results cannot enter a generator'),
    }), { code: 'ROLEPLAY_AGENT_RECOVERY' });
    assert.equal(calls, 1);
});

test('a fresh Agent step checks freshness only at dispatch and a scoped abort after the wait blocks the request', async t => {
    const f = prepared(t);
    const base = { base: f.scope, account: f.account, name: 'single-check', identity: 'single-check', binding: f.binding,
        maxTokens: 64, macros: { names: { char: 'Nova', user: 'Ari' } }, buildMessages: () => [{ role: 'user', content: 'A task' }] };
    let checks = 0;
    const first = await runAgentModelStep(f.context, { ...base, assertCurrent: () => { checks++; }, generate: async ({ onProviderStep, beforeDispatch }) => {
        onProviderStep(`provider:${createHash('sha256').update('single-check').digest('hex')}`);
        await beforeDispatch();
        return { text: 'Checked once' };
    } });
    assert.equal(first.text, 'Checked once');
    assert.equal(checks, 1, 'input creation and dispatch no longer repeat the same check');

    const controller = new AbortController();
    const context = { ...f.context, signal: controller.signal };
    let sent = 0;
    await assert.rejects(runAgentModelStep(context, { ...base, name: 'cancelled-after-gate', identity: 'cancelled-after-gate',
        assertCurrent: async () => { controller.abort(); }, generate: async ({ onProviderStep, beforeDispatch }) => {
            onProviderStep(`provider:${createHash('sha256').update('cancelled-after-gate').digest('hex')}`);
            await beforeDispatch();
            sent++;
            return { text: 'Must not be sent' };
        } }), error => error?.name === 'AbortError' || error?.code === 'ABORT_ERR');
    assert.equal(sent, 0, 'the caller checks its own signal after the shared gate resolves');
});

test('a per-run Agent cache reads once and a fresh cache still rejects an edited Agent', t => {
    const f = prepared(t, [{ id: 'cached', enabled: true, prompt: 'A note' }]);
    const snapshot = phases(f).snapshot;
    const cache = new Map();
    const original = fs.opendirSync;
    let reads = 0;
    t.mock.method(fs, 'opendirSync', function (directory, ...args) {
        if (String(directory).endsWith('InChatAgents')) reads++;
        return original.call(this, directory, ...args);
    });
    const first = readRoleplayAgents(f.scope, snapshot, cache);
    const second = readRoleplayAgents(f.scope, snapshot, cache);
    assert.equal(first, second);
    assert.equal(reads, 1, 'later callers reuse the one checked read in this run');
    f.settings.extension_settings.inChatAgents.globalSettings.helperPrefillMessages = 'Changed';
    fs.writeFileSync(path.join(f.directories.root, 'settings.json'), JSON.stringify(f.settings));
    assert.throws(() => readRoleplayAgents(f.scope, snapshot, new Map()), { code: 'ROLEPLAY_AGENT_SOURCE_CHANGED' });
});

test('Agent settings keep the protected-file checks, read settings above 8 MiB and name an oversized file', t => {
    const f = prepared(t, [{ id: 'protected-settings', enabled: true, prompt: 'Write' }]);
    const filename = path.join(f.directories.root, 'settings.json');
    const policy = f.locked(lease => captureRoleplayAgents(lease, f.settings));
    fs.writeFileSync(filename, '{broken');
    assert.throws(() => f.locked(lease => readRoleplayAgentsLocked(lease, policy)), { code: 'ROLEPLAY_AGENT_SOURCE_CHANGED' });
    // Settings larger than the old 8 MiB limit used to fail as damaged records.
    const read = () => f.locked(lease => readRoleplayAgentsLocked(lease, policy));
    fs.writeFileSync(filename, JSON.stringify({ ...f.settings, padding: 'x'.repeat(9 * 1024 * 1024) }));
    assert.doesNotThrow(read, 'settings above 8 MiB are read');
    fs.writeFileSync(filename, JSON.stringify(f.settings));
    // A sparse file keeps the test quick: the size check refuses before any bytes are read.
    fs.truncateSync(filename, ROLEPLAY_SETTINGS_MAX_BYTES + 1);
    assert.throws(read, error => error.code === 'ROLEPLAY_SETTINGS_TOO_LARGE' && error.status === 413
        && !/saved reply records/.test(error.message), 'an oversized settings file is not reported as damaged records');
    fs.writeFileSync(filename, JSON.stringify(f.settings));
    const target = filename + '.target';
    fs.renameSync(filename, target);
    fs.symlinkSync(target, filename);
    assert.throws(() => f.locked(lease => readRoleplayAgentsLocked(lease, policy)), { code: 'ROLEPLAY_STORE_DAMAGED' });
    fs.unlinkSync(filename);
    fs.renameSync(target, filename);
    const hard = filename + '.hard';
    fs.linkSync(filename, hard);
    assert.throws(() => f.locked(lease => readRoleplayAgentsLocked(lease, policy)), { code: 'ROLEPLAY_STORE_DAMAGED' });
    fs.unlinkSync(hard);
    const freeze = value => {
        if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
        Object.freeze(value);
        for (const child of Object.values(value)) freeze(child);
        return value;
    };
    freeze(readRoleplaySettingsJson(filename, { limit: ROLEPLAY_SETTINGS_MAX_BYTES }));
    assert.doesNotThrow(() => f.locked(lease => readRoleplayAgentsLocked(lease, policy)),
        'Agent policy reads never write into the shared protected settings object');
});

test('source and Agent source refusals never consume fallback connections', async t => {
    const f = prepared(t);
    const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
    for (const [code, name] of [['ROLEPLAY_SOURCE_CHANGED', 'blocked-source'], ['ROLEPLAY_AGENT_SOURCE_CHANGED', 'blocked-agent-source']]) {
        let calls = 0;
        await assert.rejects(runAgentModelStep(f.context, {
            base: f.scope, account: f.account, name, identity: name, binding: f.binding, fallbacks: [{ binding: aux, profileLabel: 'Backup' }], fallbackOnRefusal: true,
            maxTokens: 64, macros: { names: { char: 'Nova', user: 'Ari' } },
            assertCurrent: () => { throw Object.assign(new Error('The saved source changed.'), { code, status: 409 }); },
            buildMessages: () => [{ role: 'user', content: 'A task' }],
            generate: async ({ onProviderStep, beforeDispatch }) => {
                calls++;
                onProviderStep(`provider:${createHash('sha256').update(name).digest('hex')}`);
                await beforeDispatch();
                return { text: 'must not be sent' };
            },
        }), { code });
        assert.equal(calls, 1, `${code} stops before a fallback connection is tried`);
        assert.equal(readArtifact(f.directories, f.job.id, `agent-model:${name}:fallback:1:failed`), undefined);
    }
});

for (const mode of ['rewrite', 'append']) test(`post-generation ${mode} tries four fallbacks after text and provider refusals and replays without paying`, async t => {
    const f = prepared(t, [{ id: 'post', enabled: true, phase: 'post', prompt: 'Edit the reply',
        postProcess: { enabled: true, promptTransformEnabled: true, promptTransformMode: mode } }],
    { connectionProfile: 'main', connectionFallbacks: ['backup-1', 'backup-2', 'backup-3', 'backup-4'] });
    for (let index = 1; index <= 4; index++) f.settings.extension_settings.connectionManager.profiles.push({
        ...f.settings.extension_settings.connectionManager.profiles[0], id: `backup-${index}`, model: `backup-${index}`,
    });
    fs.writeFileSync(path.join(f.directories.root, 'settings.json'), JSON.stringify(f.settings));
    const calls = [];
    const options = { ...phases(f), value: 'Original reply', generate: modelResponse(({ binding }) => {
        calls.push(binding.profileId);
        if (binding.profileId === 'backup-4') return { text: 'Successful edit' };
        if (binding.profileId === 'backup-2') return { text: '', response: { choices: [{ finish_reason: 'content_filter' }] } };
        return { text: '<assistant_response>I’m sorry, but I can’t help with that.</assistant_response>' };
    }) };
    prepareRoleplayAgentContributions(f.context, options);
    const result = await runRoleplayAgentPostprocessing(f.context, options);
    assert.equal(result.text, mode === 'append' ? 'Original reply\n\nSuccessful edit' : 'Successful edit');
    assert.equal(result.runs[0].profileLabel, 'backup-4');
    assert.deepEqual(await runRoleplayAgentPostprocessing(f.context, options), result);
    assert.deepEqual(calls, ['main', 'backup-1', 'backup-2', 'backup-3', 'backup-4']);
});

const OPENING_REFUSAL = 'I can’t help with this - the scene describes graphic injuries and I would rather not continue it in any form.';

function withBackups(f, count) {
    for (let index = 1; index <= count; index++) f.settings.extension_settings.connectionManager.profiles.push({
        ...f.settings.extension_settings.connectionManager.profiles[0], id: `backup-${index}`, model: `backup-${index}`,
    });
    fs.writeFileSync(path.join(f.directories.root, 'settings.json'), JSON.stringify(f.settings));
}

test('post-generation rewrite moves past refusals that only open with I can’t', async t => {
    const f = prepared(t, [{ id: 'post', enabled: true, phase: 'post', prompt: 'Edit the reply',
        postProcess: { enabled: true, promptTransformEnabled: true, promptTransformMode: 'rewrite' } }],
    { connectionProfile: 'main', connectionFallbacks: ['backup-1', 'backup-2'] });
    withBackups(f, 2);
    const calls = [];
    const options = { ...phases(f), value: 'Original reply', generate: modelResponse(({ binding }) => {
        calls.push(binding.profileId);
        if (binding.profileId === 'backup-2') return { text: '<assistant_response>Successful edit</assistant_response>' };
        return { text: `<assistant_response>${binding.profileId === 'main' ? OPENING_REFUSAL : 'Sorry, but I can’t with this one.'}</assistant_response>` };
    }) };
    prepareRoleplayAgentContributions(f.context, options);
    const result = await runRoleplayAgentPostprocessing(f.context, options);
    assert.equal(result.text, 'Successful edit');
    assert.deepEqual(calls, ['main', 'backup-1', 'backup-2']);
});

test('a context interceptor moves past an opening refusal and keeps the context when every connection refuses', async t => {
    for (const succeeds of [true, false]) {
        const f = prepared(t, [{ id: 'intercept', enabled: true, prompt: 'Rework the context', preProcess: { mode: 'intercept', applyMode: 'replace' } }],
            { connectionProfile: 'main', connectionFallbacks: ['backup-1'] });
        withBackups(f, 1);
        const calls = [];
        const options = phases(f);
        prepareRoleplayAgentContributions(f.context, options);
        const result = await runRoleplayAgentInterceptors(f.context, { ...options, value: 'Original context', format: 'text',
            generate: modelResponse(({ binding }) => {
                calls.push(binding.profileId);
                return { text: `<assistant_response>${succeeds && binding.profileId === 'backup-1' ? 'Reworked context' : OPENING_REFUSAL}</assistant_response>` };
            }) });
        assert.deepEqual(calls, ['main', 'backup-1']);
        assert.equal(result.value, succeeds ? 'Reworked context' : 'Original context');
        assert.equal(result.runs[0].status, succeeds ? 'done' : 'refused');
    }
});

test('with the refusal guard off an opening refusal is kept from the first connection', async t => {
    const f = prepared(t, [{ id: 'intercept', enabled: true, prompt: 'Rework the context', preProcess: { mode: 'intercept', applyMode: 'replace' } }],
        { connectionProfile: 'main', connectionFallbacks: ['backup-1'], promptTransformRefusalGuard: false });
    withBackups(f, 1);
    const calls = [];
    const options = phases(f);
    prepareRoleplayAgentContributions(f.context, options);
    const result = await runRoleplayAgentInterceptors(f.context, { ...options, value: 'Original context', format: 'text',
        generate: modelResponse(({ binding }) => { calls.push(binding.profileId); return { text: `<assistant_response>${OPENING_REFUSAL}</assistant_response>` }; }) });
    assert.deepEqual(calls, ['main']);
    assert.equal(result.value, OPENING_REFUSAL);
});

for (const trigger of ['automatic', 'manual', 'companion']) {
    for (const mode of ['rewrite', 'append']) for (const refusal of ['text', 'provider']) test(`parallel ${trigger} post passes retain peers after an exhausted ${mode} ${refusal} refusal`, async t => {
        const agents = ['refused', 'rewrite', 'append'].map((id, index) => ({ id, name: id, enabled: true, phase: 'post', prompt: id,
            injection: { order: index }, conditions: { runOnCompanionOutputs: true },
            postProcess: { enabled: true, promptTransformEnabled: true, promptTransformMode: id === 'refused' ? mode : id === 'append' ? 'append' : 'rewrite' } }));
        const f = prepared(t, agents, { connectionProfile: 'main', connectionFallbacks: ['aux'], appendAgentsExecutionMode: 'parallel' });
        const calls = [];
        const options = { ...phases(f), value: 'Original reply',
            ...(trigger === 'manual' ? { manualAgentIds: agents.map(agent => agent.id) } : {}),
            ...(trigger === 'companion' ? { companionAgent: { id: 'note' } } : {}),
            generate: modelResponse(({ binding, stepNamespace }) => {
                calls.push([binding.profileId, stepNamespace]);
                if (stepNamespace.includes('post:refused')) return refusal === 'text'
                    ? { text: 'I’m sorry, but I can’t help with that.' }
                    : { text: '', response: { choices: [{ finish_reason: 'content_filter' }] } };
                return { text: stepNamespace.includes('post:append') ? 'Successful note' : 'Successful rewrite' };
            }) };
        prepareRoleplayAgentContributions(f.context, options);
        const result = await runRoleplayAgentPostprocessing(f.context, options);
        assert.equal(result.text, 'Successful rewrite\n\nSuccessful note');
        assert.equal(result.failed, undefined);
        assert.equal(result.runs.find(run => run.agentId === 'refused').status, 'refused');
        if (trigger !== 'companion') assert.equal(result.extra.inChatAgentTransformHistory.length, 1);
        assert.deepEqual(await runRoleplayAgentPostprocessing(f.context, options), result);
        assert.equal(calls.length, 4);
    });
}

test('an opted-in refused model step replays the successful fallback without paying again', async t => {
    const f = prepared(t);
    const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
    const calls = [];
    const options = { base: f.scope, account: f.account, name: 'refusal-fallback', identity: 'refusal-fallback', binding: f.binding,
        maxTokens: 64, macros: {}, assertCurrent() {}, fallbackOnRefusal: true, fallbacks: [{ binding: aux, profileLabel: 'Backup' }],
        buildMessages: () => [{ role: 'user', content: 'Edit the reply' }],
        generate: modelResponse(({ binding }) => {
            calls.push(binding.profileId);
            return binding.profileId === 'main' ? { text: '', response: { choices: [{ finish_reason: 'content_filter' }] } } : { text: 'Successful edit' };
        }) };
    const result = await runAgentModelStep(f.context, options);
    assert.equal(result.text, 'Successful edit');
    assert.equal(result.fallbackIndex, 1);
    assert.deepEqual(await runAgentModelStep({ ...f.context, providerScope: createProviderScope(f.context) }, options), result);
    assert.deepEqual(calls, ['main', 'aux']);
});

test('an exhausted refusal followed by an empty fallback retains its classification on replay', async t => {
    const f = prepared(t);
    const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
    const calls = [];
    const options = { base: f.scope, account: f.account, name: 'refusal-empty', identity: 'refusal-empty', binding: f.binding,
        maxTokens: 64, macros: {}, assertCurrent() {}, fallbackOnRefusal: true, fallbacks: [{ binding: aux, profileLabel: 'Backup' }],
        buildMessages: () => [{ role: 'user', content: 'Edit the reply' }],
        generate: modelResponse(({ binding }) => {
            calls.push(binding.profileId);
            return binding.profileId === 'main' ? { text: '', response: { choices: [{ finish_reason: 'content_filter' }] } } : { text: '' };
        }) };
    for (let replay = 0; replay < 2; replay++) {
        await assert.rejects(runAgentModelStep({ ...f.context, providerScope: createProviderScope(f.context) }, options),
            error => error.code === 'GENERATION_BLOCKED' && error.generationOutcome?.status === 'blocked');
    }
    assert.deepEqual(calls, ['main', 'aux']);
});

test('a blocked Agent model step neither rewrites nor tries fallback and replays without paying', async t => {
    const f = prepared(t);
    const aux = { kind: 'profile', ...captureChatProfile(f.directories, 'aux') };
    for (const finish of ['content_filter', 'error']) {
        const calls = [];
        const name = `blocked-${finish}`;
        const options = { base: f.scope, account: f.account, name, identity: roleplayHash(name), binding: f.binding,
            maxTokens: 64, macros: {}, assertCurrent() {}, fallbacks: [{ binding: aux, profileLabel: 'Backup' }],
            buildMessages: () => [{ role: 'user', content: 'Write a note' }],
            generate: modelResponse(({ binding }) => {
                calls.push(binding.profileId);
                return { text: 'Partial rewrite', response: { choices: [{ finish_reason: finish, message: { content: 'Partial rewrite' } }] } };
            }) };
        await assert.rejects(runAgentModelStep(f.context, options), { code: 'GENERATION_BLOCKED' });
        await assert.rejects(runAgentModelStep({ ...f.context, providerScope: createProviderScope(f.context) }, options), { code: 'GENERATION_BLOCKED' });
        assert.deepEqual(calls, ['main'], `${finish} stops before a fallback connection is tried`);
    }
});

test('group turns gate Agents by speaker and run Companions set to once per turn only for the last speaker', t => {
    const f = prepared(t, [
        { id: 'scene', enabled: true, prompt: 'Turn {{speakers}} next {{nextSpeaker}} last {{isLastSpeaker}} whisper {{whisperTargets}}', injection: { order: 1 } },
        { id: 'juniper-only', enabled: true, prompt: 'For Juniper', injection: { order: 2 }, conditions: { groupMembers: { mode: 'only', avatars: ['juniper.png'] } } },
        { id: 'no-narrator', enabled: true, prompt: 'Not the Narrator', injection: { order: 3 }, conditions: { groupMembers: { mode: 'all', skipNarrator: true } } },
        { id: 'turn-note', enabled: true, category: 'companion', prompt: 'A note' },
        { id: 'reply-note', enabled: true, category: 'companion', prompt: 'Every reply', companion: { groupCadence: 'reply' } },
    ], { companionGroupCadence: 'turn' });
    const options = phases(f);
    options.snapshot.agents = f.locked(lease => captureRoleplayAgents(lease, f.settings, { group: true }));
    const speakerJob = avatar => {
        const { job } = acceptJob(f.directories, { owner: f.scope.owner, type: 'agent-fixture', submissionKey: `agents-${avatar}`, intent: { binding: f.binding } });
        updateJob(f.directories, job.id, { state: 'running' });
        return { ...f.context, job };
    };
    const speak = (avatar, index, narrator = false) => prepareRoleplayAgentContributions(speakerJob(avatar), {
        ...options, snapshot: { ...options.snapshot, avatar, groupMembers: ['juniper.png', 'bram.png'],
            groupTurn: { speakers: ['Juniper', 'Bram'], index, whisperTargets: ['Bram'], ...(narrator ? { narrator: true } : {}) } } });
    const first = speak('juniper.png', 0);
    assert.deepEqual(first.activeIds, ['scene', 'juniper-only', 'no-narrator', 'reply-note']);
    assert.equal(first.extensions[0].content, 'Turn Juniper, Bram next Bram last false whisper Bram');
    const last = speak('bram.png', 1, true);
    assert.deepEqual(last.activeIds, ['scene', 'reply-note', 'turn-note']);
    assert.equal(last.extensions[0].content, 'Turn Juniper, Bram next  last true whisper Bram');
});

test('the bundled group Companions run once per turn on the server even where the account runs Companions after every reply', t => {
    const templates = new URL('../public/scripts/extensions/in-chat-agents/templates/', import.meta.url);
    const added = ['group-scene-recap-companion.json', 'group-spotlight-companion.json'].map(file => {
        const template = JSON.parse(fs.readFileSync(new URL(file, templates), 'utf8'));
        return { ...template, id: template.id.replace(/^tpl-/, ''), sourceTemplateId: template.id, enabled: true };
    });
    const f = prepared(t, [...added, { id: 'reply-note', enabled: true, category: 'companion', prompt: 'Every reply' }], { companionGroupCadence: 'reply' });
    const options = phases(f);
    options.snapshot.agents = f.locked(lease => captureRoleplayAgents(lease, f.settings, { group: true }));
    const speak = (avatar, index) => {
        const { job } = acceptJob(f.directories, { owner: f.scope.owner, type: 'agent-fixture', submissionKey: `agents-${avatar}`, intent: { binding: f.binding } });
        updateJob(f.directories, job.id, { state: 'running' });
        return prepareRoleplayAgentContributions({ ...f.context, job }, { ...options, snapshot: { ...options.snapshot, avatar,
            groupMembers: ['juniper.png', 'bram.png'], groupTurn: { speakers: ['Juniper', 'Bram'], index, whisperTargets: [] } } });
    };
    assert.deepEqual(speak('juniper.png', 0).activeIds, ['reply-note']);
    assert.deepEqual(speak('bram.png', 1).activeIds.toSorted(), ['group-scene-recap-companion', 'group-spotlight-companion', 'reply-note']);
});

test('saved settings without a group cadence keep server Companions running after every group reply', t => {
    const f = prepared(t, [{ id: 'note', enabled: true, category: 'companion', prompt: 'A note' }]);
    const options = phases(f);
    options.snapshot.agents = f.locked(lease => captureRoleplayAgents(lease, f.settings, { group: true }));
    assert.equal(options.snapshot.agents.groupCadence, undefined);
    const pre = prepareRoleplayAgentContributions(f.context, { ...options, snapshot: { ...options.snapshot, avatar: 'juniper.png',
        groupMembers: ['juniper.png', 'bram.png'], groupTurn: { speakers: ['Juniper', 'Bram'], index: 0, whisperTargets: [] } } });
    assert.deepEqual(pre.activeIds, ['note']);
});
