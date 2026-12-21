// 'Let the model think while planning' (plan 3.9, decision 9; milestone M5):
// a validated account setting, off by default, that lifts the reasoning
// override for build-questions, build-core and build-review only. Every other
// builder step and every Boxes & Kitties call outside the builder keeps
// reasoning switched off. The figures for timeouts are pinned in
// boxes-and-kitties-build-compile.node.js; the job runner arrives in M6a.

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
    it('lists exactly the three planning steps', () => {
        assert.deepEqual([...THINKING_MODULES], ['build-questions', 'build-core', 'build-review']);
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

        it(`with the switch on only the three planning steps go without the override (${kind} connection)`, async () => {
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
