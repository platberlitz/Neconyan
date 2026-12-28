// 'Let the model think while planning' (plan 3.9, decision 9; milestone M5):
// a validated account setting, off by default, that lifts the reasoning
// override for build-questions, build-core and build-review only. Every other
// builder step and every Boxes & Kitties call outside the builder keeps
// reasoning switched off. The plan's figures are pinned in
// boxes-and-kitties-build-compile.node.js; the M6a section below pins what a
// running build job does with them: attempt and step deadlines, the job
// deadline, the stall timer and replies that held only reasoning.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const bk = await import('../src/boxes-and-kitties/service.js');
const { validateBuilderSettings } = await import('../src/boxes-and-kitties/model-routing.js');
const { PART_MODULES, THINKING_MODULES, stepRouting } = await import('../src/boxes-and-kitties/builder/plan.js');
const { createStepContext, modelRequestOptions, reasoningOptions, runBkModelStep } = await import('../src/boxes-and-kitties/run-step.js');

const tempDirs = [];
after(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const BUILD_MODULE_IDS = [...Object.values(PART_MODULES), 'build-questions', 'build-ask', 'build-revise', 'build-review'];
const OFF_PROFILE = { reasoning_effort: 'none' };
const BINDINGS = {
    profile: { kind: 'profile', profileId: 'kimi', backend: 'chat', fingerprint: 'fp-kimi' },
    active: { kind: 'active', profileId: null, backend: 'chat', fingerprint: 'fp-current' },
};

function fakeModule(id) {
    return {
        id,
        maxTokens: 1200,
        buildMessages: () => ({ messages: [{ role: 'system', content: 'Plan the chapters as JSON.' }, { role: 'user', content: 'A lighthouse heist.' }] }),
        parse: text => JSON.parse(text),
        validate: value => ({ ok: true, value }),
        fallback: () => null,
        repairHint: () => 'Reply with JSON only.',
    };
}

/** One request as a builder step sends it, with the step's thinking decided from the snapshot. */
async function requestFor(values, moduleId, binding = BINDINGS.profile) {
    const { think } = stepRouting(values, moduleId, moduleId === 'build-revise' ? 'core' : null);
    const calls = [];
    const job = createStepContext({ directories: { root: '/tmp/bk-build-thinking' } });
    await runBkModelStep(job, {
        module: fakeModule(moduleId),
        ctx: {},
        binding,
        namespace: 'bk:build:thinking',
        generate: async request => {
            calls.push(request);
            return { text: '{"ok":true}', model: 'mock' };
        },
        think,
    });
    assert.equal(calls.length, 1, moduleId);
    return { think, request: calls[0] };
}

const sendsReasoningOff = (request, binding) => (binding.kind === 'active'
    ? request.rawOptions?.reasoningEffort === 'none'
    : request.overridePayload?.reasoning_effort === 'none');
const sendsNoOverride = request => request.rawOptions?.reasoningEffort === undefined && request.overridePayload?.reasoning_effort === undefined;

describe('Campaign Builder thinking: the request', () => {
    it('lists exactly the four planning steps', () => {
        assert.deepEqual([...THINKING_MODULES], ['build-questions', 'build-core', 'build-scenes', 'build-review']);
    });

    it('reasoningOptions keeps reasoning off unless the step may think', () => {
        assert.deepEqual(reasoningOptions(BINDINGS.profile), { overridePayload: OFF_PROFILE });
        assert.deepEqual(reasoningOptions(BINDINGS.active), { rawOptions: { reasoningEffort: 'none' } });
        assert.deepEqual(reasoningOptions(BINDINGS.profile, { think: false }), { overridePayload: OFF_PROFILE });
        assert.deepEqual(reasoningOptions(BINDINGS.profile, { think: true }), {});
        assert.deepEqual(reasoningOptions(BINDINGS.active, { think: true }), {});
        assert.deepEqual(reasoningOptions(BINDINGS.profile, { think: 'yes' }), { overridePayload: OFF_PROFILE }, 'only true lifts it');
        assert.deepEqual(modelRequestOptions(BINDINGS.profile, 'single', { think: true }), { overridePayload: { custom_prompt_post_processing: 'merge' } }, 'Merge still applies while thinking');
        assert.deepEqual(modelRequestOptions(BINDINGS.profile, 'single'), { overridePayload: { reasoning_effort: 'none', custom_prompt_post_processing: 'merge' } });
    });

    for (const [kind, binding] of Object.entries(BINDINGS)) {
        it(`with the switch off every builder step sends reasoning off (${kind} connection)`, async () => {
            for (const thinking of [undefined, false]) {
                const values = { builder: thinking === undefined ? undefined : { thinking } };
                for (const moduleId of BUILD_MODULE_IDS) {
                    const { think, request } = await requestFor(values, moduleId, binding);
                    assert.equal(think, false, moduleId);
                    assert.ok(sendsReasoningOff(request, binding), `${moduleId}: ${JSON.stringify(request.overridePayload ?? request.rawOptions)}`);
                }
            }
        });

        it(`with the switch on only the four planning steps go without the override (${kind} connection)`, async () => {
            const values = { builder: { thinking: true } };
            for (const moduleId of BUILD_MODULE_IDS) {
                const { think, request } = await requestFor(values, moduleId, binding);
                const listed = THINKING_MODULES.includes(moduleId);
                assert.equal(think, listed, moduleId);
                if (listed) assert.ok(sendsNoOverride(request), `${moduleId} follows the connection's own thinking level`);
                else assert.ok(sendsReasoningOff(request, binding), `${moduleId} keeps reasoning off`);
                assert.ok(request.maxTokens >= 16384, `${moduleId} keeps the output floor`);
            }
        });
    }

    it('the Game Master\'s wording of the questions never thinks', async () => {
        const { think, request } = await requestFor({ builder: { mode: 'several', thinking: true } }, 'build-ask');
        assert.equal(think, false);
        assert.ok(sendsReasoningOff(request, BINDINGS.profile));
    });

    it('calls outside the builder keep reasoning off with the switch on', async () => {
        const values = { builder: { thinking: true } };
        for (const moduleId of ['worldgen-core', 'worldgen-cast', 'surprise', 'narration', 'setup-field', 'gm-voice']) {
            const { think, request } = await requestFor(values, moduleId);
            assert.equal(think, false, moduleId);
            assert.ok(sendsReasoningOff(request, BINDINGS.profile), moduleId);
        }
        // A step that is not given `think` (every existing caller) is unchanged.
        const calls = [];
        await runBkModelStep(createStepContext(), {
            module: fakeModule('build-core'),
            ctx: {},
            binding: BINDINGS.profile,
            namespace: 'bk:build:plain',
            generate: async request => {
                calls.push(request);
                return { text: '{"ok":true}' };
            },
        });
        assert.deepEqual(calls[0].overridePayload, OFF_PROFILE);
    });

    it('treats every candidate in the chain the same way', async () => {
        const calls = [];
        const job = createStepContext();
        const route = {
            offline: false,
            candidates: ['kimi', 'prep'].map((id, index) => ({
                role: 'preparation', choice: { kind: 'profile', profileId: id }, profileId: id, label: id,
                binding: { kind: 'profile', profileId: id, backend: 'chat', fingerprint: `fp-${id}` }, limits: null, isFallback: index > 0, unavailableReason: null,
            })),
        };
        await runBkModelStep(job, {
            module: fakeModule('build-core'),
            ctx: {},
            route,
            namespace: 'bk:build:chain',
            generate: async request => {
                calls.push(request);
                if (request.binding.profileId === 'kimi') throw new Error('kimi is down');
                return { text: '{"ok":true}' };
            },
            think: true,
        });
        assert.deepEqual(calls.map(call => call.binding.profileId), ['kimi', 'prep']);
        assert.ok(calls.every(sendsNoOverride), 'the fallback thinks too');
    });

    it('decides thinking from the snapshot the job took, not from later saves', () => {
        const snapshot = { builder: { thinking: true } };
        const decided = stepRouting(snapshot, 'build-core').think;
        snapshot.builder = { thinking: false };
        assert.equal(decided, true);
        assert.equal(stepRouting({ builder: { thinking: 'true' } }, 'build-core').think, false, 'only a real true counts');
    });
});

function makeAccount() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-build-thinking-'));
    tempDirs.push(base);
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), '{}');
    bk.rememberDirectories(accountRoot, { root: accountRoot });
    return accountRoot;
}

describe('Campaign Builder thinking: the setting', () => {
    it('is a validated boolean, off by default', async t => {
        t.after(() => bk.testing.restart());
        assert.equal(validateBuilderSettings({ thinking: true }).ok, true);
        assert.equal(validateBuilderSettings({ thinking: false }).ok, true);
        for (const bad of ['on', 1, null, {}]) assert.equal(validateBuilderSettings({ thinking: bad }).ok, false, JSON.stringify(bad));

        const accountRoot = makeAccount();
        const fresh = await bk.getSettings(accountRoot);
        assert.equal(fresh.values.builder.thinking, false);
        const on = await bk.putSettings(accountRoot, { revision: fresh.revision, patch: { builder: { thinking: true } } });
        assert.equal(on.values.builder.thinking, true);
        assert.equal(on.values.builder.mode, 'one', 'turning thinking on leaves the model choice alone');
        await assert.rejects(
            bk.putSettings(accountRoot, { revision: on.revision, patch: { builder: { thinking: 'off' } } }),
            error => error.status === 400 && error.code === 'bad_builder',
        );
        const off = await bk.putSettings(accountRoot, { revision: on.revision, patch: { builder: { thinking: false } } });
        assert.equal(off.values.builder.thinking, false);
    });

    it('reads an older settings file as off', async t => {
        t.after(() => bk.testing.restart());
        const accountRoot = makeAccount();
        const file = path.join(accountRoot, 'boxes-and-kitties', 'settings.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ schema: 'bk.settings/1', revision: 3, values: { showOdds: false } }));
        const view = await bk.getSettings(accountRoot);
        assert.equal(view.values.builder.thinking, false);
        assert.equal(view.values.showOdds, false);
        assert.equal(stepRouting(view.values, 'build-core').think, false);
    });
});

// ---------------------------------------------------------------- M6a: the job runner

const { createJobRunner, DEFAULT_JOB_STALL_TIMEOUT_MS } = await import('../src/boxes-and-kitties/jobs.js');
const { executeBuildJob, planBuildRun } = await import('../src/boxes-and-kitties/builder/run.js');
const { REASONING_ONLY_THINKING_HINT, THINKING_ATTEMPT_MS, THINKING_STEP_DEADLINE_MS, ORDINARY_ATTEMPT_MS, ORDINARY_STEP_DEADLINE_MS, JOB_DEADLINE_MARGIN_MS } = await import('../src/boxes-and-kitties/builder/plan.js');
const { createBuild } = await import('../src/boxes-and-kitties/store/builds.js');
const { featureRoot } = await import('../src/boxes-and-kitties/store/paths.js');
const { PART_VALUES, SEED } = await import('./boxes-and-kitties-build-run-fixture.js');

async function emptyBuild() {
    const accountRoot = makeAccount();
    const root = featureRoot(accountRoot);
    const build = await createBuild(root, { brief: { text: 'A thorny court intrigue.', genres: ['high-fantasy'], mode: 'auto' } }, { seed: SEED });
    return { root, build };
}

/** Runs a build job with a scripted connection and records what each step was given. */
async function runJob({ root, build }, { parts, thinking, answer = moduleId => JSON.stringify({ value: PART_VALUES[moduleId.slice(6)], coverage: '' }) }) {
    const steps = [];
    const calls = [];
    const job = {
        id: 'bkjob_thinkingtest01',
        root,
        buildId: build.id,
        action: 'write',
        parts,
        snapshot: { builder: { thinking } },
        signal: new AbortController().signal,
        deadlineAt: Date.now() + 3_600_000,
    };
    const report = await executeBuildJob(job, {
        knownGenres: ['high-fantasy', 'open-table'],
        contextFor: async step => {
            steps.push({ ...step, at: Date.now() });
            return {
                jobContext: createStepContext({ signal: step.signal, attemptTimeoutMs: step.attemptTimeoutMs, deadlineAt: step.deadlineAt }),
                binding: BINDINGS.profile,
                generate: async request => {
                    const moduleId = /:(build-[a-z]+)/.exec(request.stepNamespace)[1];
                    calls.push({ moduleId, request });
                    const text = answer(moduleId, request);
                    if (text instanceof Error) throw text;
                    return typeof text === 'string' ? { text, model: 'mock' } : text;
                },
            };
        },
    });
    return { report, steps, calls, job };
}

describe('Campaign Builder thinking: the job', () => {
    it('a thinking step gets 600 s per attempt and 900 s in all; every other step 120 s and 300 s', async t => {
        t.after(() => bk.testing.restart());
        const { steps, report } = await runJob(await emptyBuild(), { parts: ['premise', 'core', 'bible'], thinking: true });
        assert.deepEqual(report.written.sort(), ['bible', 'core', 'premise']);
        const by = Object.fromEntries(steps.map(step => [step.moduleId, step]));
        assert.equal(by['build-core'].think, true);
        assert.equal(by['build-core'].attemptTimeoutMs, THINKING_ATTEMPT_MS);
        assert.ok(Math.abs(by['build-core'].deadlineAt - by['build-core'].at - THINKING_STEP_DEADLINE_MS) < 1000);
        for (const moduleId of ['build-premise', 'build-bible']) {
            assert.equal(by[moduleId].think, false, moduleId);
            assert.equal(by[moduleId].attemptTimeoutMs, ORDINARY_ATTEMPT_MS, moduleId);
            assert.ok(Math.abs(by[moduleId].deadlineAt - by[moduleId].at - ORDINARY_STEP_DEADLINE_MS) < 1000, moduleId);
        }
        const off = await runJob(await emptyBuild(), { parts: ['premise', 'core'], thinking: false });
        assert.ok(off.steps.every(step => step.think === false && step.attemptTimeoutMs === ORDINARY_ATTEMPT_MS));
    });

    it('the job deadline is the sum of its steps, a parallel group counted once by its longest member, plus 60 s', async () => {
        const { build } = await emptyBuild();
        const on = planBuildRun(build, { action: 'write', thinking: true });
        const off = planBuildRun(build, { action: 'write', thinking: false });
        const groups = on.groups.length;
        assert.ok(on.groups.some(group => group.includes('build-core')));
        assert.equal(on.operationDeadlineMs, (groups - 1) * ORDINARY_STEP_DEADLINE_MS + THINKING_STEP_DEADLINE_MS + JOB_DEADLINE_MARGIN_MS);
        assert.equal(off.operationDeadlineMs, groups * ORDINARY_STEP_DEADLINE_MS + JOB_DEADLINE_MARGIN_MS);
        assert.equal(on.thinking, 1);
        assert.equal(off.thinking, 0);
        const questions = planBuildRun(build, { action: 'questions', thinking: true });
        assert.equal(questions.operationDeadlineMs, THINKING_STEP_DEADLINE_MS + JOB_DEADLINE_MARGIN_MS);
        assert.equal(questions.requests, 1);
        assert.equal(questions.thinking, 1);
    });

    it('only a job holding a thinking step passes a 660 s stall timer; every other job keeps 300 s', async t => {
        t.after(() => bk.testing.restart());
        const { build } = await emptyBuild();
        assert.equal(planBuildRun(build, { action: 'write', thinking: true }).stallTimeoutMs, 660_000);
        assert.equal(planBuildRun(build, { action: 'questions', thinking: true }).stallTimeoutMs, 660_000);
        assert.equal(planBuildRun(build, { action: 'write', thinking: false }).stallTimeoutMs, 300_000);
        assert.equal(planBuildRun(build, { action: 'write', parts: ['premise', 'bible'], thinking: true }).stallTimeoutMs, 300_000, 'no thinking step, no longer timer');
        // The runner keeps 300 s for itself and for every job that does not ask.
        assert.equal(DEFAULT_JOB_STALL_TIMEOUT_MS, 300_000);
        assert.equal(bk.testing.getStallTimeoutMs(), 300_000);
        const accountRoot = makeAccount();
        const aux = bk.startAuxGeneration(accountRoot, async () => ({}));
        assert.equal(aux.stallTimeoutMs, undefined);
        await bk.testing.idle();
    });

    it('with fake timers a 400 s silent thinking job survives and the same silence ends an ordinary job', async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'setImmediate', 'Date'] });
        // A silent call: nothing touches the job until it answers or the runner gives up on it.
        const runner = createJobRunner({
            execute: job => new Promise((resolve, reject) => {
                setTimeout(resolve, job.silentMs);
                job.signal.addEventListener('abort', () => reject(job.signal.reason), { once: true });
            }),
        });
        const thinking = runner.accept({ key: 'thinking', kind: 'build', silentMs: 400_000, stallTimeoutMs: 660_000, operationDeadlineMs: 960_000 });
        const ordinary = runner.accept({ key: 'ordinary', kind: 'build', silentMs: 400_000 });
        t.mock.timers.tick(1);
        for (let second = 0; second < 401; second += 1) {
            t.mock.timers.tick(1000);
            await Promise.resolve();
        }
        await thinking._settled;
        await ordinary._settled;
        assert.equal(thinking.status, 'done');
        assert.equal(ordinary.status, 'failed');
        assert.equal(ordinary.timedOut, true);
    });

    it('with fake timers a thinking attempt may stay silent 400 s, and one silent past 600 s fails with timeout', async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        const step = (silentMs, generateCalls) => runBkModelStep(createStepContext({ attemptTimeoutMs: THINKING_ATTEMPT_MS, deadlineAt: Date.now() + THINKING_STEP_DEADLINE_MS }), {
            module: fakeModule('build-core'),
            ctx: {},
            binding: BINDINGS.profile,
            namespace: `bk:build:silent:${silentMs}`,
            allowRetry: false,
            think: true,
            generate: request => {
                generateCalls.push(request);
                return new Promise(resolve => {
                    if (Number.isFinite(silentMs)) setTimeout(() => resolve({ text: '{"ok":true}' }), silentMs);
                });
            },
        });
        const quiet = [];
        const survived = step(400_000, quiet);
        await Promise.resolve();
        t.mock.timers.tick(400_000);
        const kept = await survived;
        assert.equal(kept.source, 'model');
        const stuck = [];
        const failing = step(Infinity, stuck);
        await Promise.resolve();
        t.mock.timers.tick(THINKING_ATTEMPT_MS);
        const failed = await failing;
        assert.equal(failed.source, 'fallback');
        assert.ok(failed.errors.includes('timeout'), JSON.stringify(failed.errors));
    });

    it('a timed-out thinking step leaves finished parts in place, later independent steps run, and it can be tried again', async t => {
        t.after(() => bk.testing.restart());
        const made = await emptyBuild();
        const timeout = Object.assign(new Error('Model attempt timed out.'), { name: 'BkAttemptTimeout', code: 'BK_ATTEMPT_TIMEOUT', limitMs: THINKING_ATTEMPT_MS });
        const { report, job } = await runJob(made, {
            parts: ['premise', 'core', 'bible', 'cast'],
            thinking: true,
            answer: moduleId => (moduleId === 'build-core' ? timeout : JSON.stringify({ value: PART_VALUES[moduleId.slice(6)], coverage: '' })),
        });
        assert.deepEqual(report.failed.map(item => [item.part, item.reason]), [['core', 'timeout']]);
        assert.deepEqual(report.written.sort(), ['bible', 'premise']);
        assert.deepEqual(report.waiting, ['cast']);
        assert.equal(job.generationOutcome.state, 'failed');
        assert.equal(job.generationOutcome.reason, 'timeout');
        assert.equal(job.generationOutcome.retryable, true, 'Try again');
    });

    it('think blocks are stripped, and a reply that held only reasoning says what to try without a silent retry off thinking', async t => {
        t.after(() => bk.testing.restart());
        const stripped = await runJob(await emptyBuild(), {
            parts: ['premise', 'core'],
            thinking: true,
            answer: moduleId => `<think>Plan the chapters first.</think>${JSON.stringify({ value: PART_VALUES[moduleId.slice(6)], coverage: '' })}`,
        });
        assert.deepEqual(stripped.report.written.sort(), ['core', 'premise']);

        const only = await runJob(await emptyBuild(), {
            parts: ['premise', 'core'],
            thinking: true,
            answer: moduleId => (moduleId === 'build-core' ? { text: '', reasoning: 'Thinking about the chapters...' } : JSON.stringify({ value: PART_VALUES.premise, coverage: '' })),
        });
        const failure = only.report.failed.find(item => item.part === 'core');
        assert.equal(failure.reason, 'empty_reply');
        assert.equal(failure.detail, 'the reply held only reasoning and no text');
        assert.equal(failure.hint, REASONING_ONLY_THINKING_HINT);
        const coreCalls = only.calls.filter(call => call.moduleId === 'build-core');
        assert.ok(coreCalls.length >= 1);
        assert.ok(coreCalls.every(call => sendsNoOverride(call.request)), 'every core request keeps the connection\'s own thinking');
        const premiseCall = only.calls.find(call => call.moduleId === 'build-premise');
        assert.ok(sendsReasoningOff(premiseCall.request, BINDINGS.profile));
    });
});
