// Campaign Builder model choice (plan 1.4, 3.4, 3.8, 3.9; milestone M5): one
// model or one per builder job, pinned in front of the saved scenario prep
// chain, saved once per account, and the 16,384 output floor on every step.

import '../src/fetch-patch.js';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import express from 'express';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { router } = await import('../src/endpoints/boxes-and-kitties.js');
const bk = await import('../src/boxes-and-kitties/service.js');
const {
    BUILDER_JOB_IDS,
    KAMIGE_JOB_IDS,
    DEFAULT_BUILDER,
    builderConnection,
    mergeBuilderSettings,
    normaliseBuilderSettings,
    resolveRoleCandidates,
    roleForModuleId,
    validateBuilderSettings,
} = await import('../src/boxes-and-kitties/model-routing.js');
const { BIBLE_FACTION_JOB, BUILDER_JOBS, KAMIGE_PART_JOBS, PART_JOBS, PART_MODULES, jobForModule, stepRouting } = await import('../src/boxes-and-kitties/builder/plan.js');
const { PART_IDS } = await import('../src/boxes-and-kitties/builder/model.js');
const { BK_OUTPUT_FLOOR, createStepContext, runBkModelStep } = await import('../src/boxes-and-kitties/run-step.js');

const tempDirs = [];
after(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const PROFILE_IDS = ['main', 'prep', 'alt', 'kimi', 'flat'];
const ACCOUNT_SETTINGS = {
    extension_settings: {
        connectionManager: {
            selectedProfile: 'main',
            profiles: PROFILE_IDS.map(id => ({ id, name: id, 'prompt-post-processing': 'strict' })),
        },
    },
};

/** Every module id a builder step can run under. */
const BUILD_MODULE_IDS = [...Object.values(PART_MODULES), 'build-questions', 'build-ask', 'build-revise', 'build-review'];

function fakeModule(id, maxTokens = 1200) {
    return {
        id,
        maxTokens,
        buildMessages: () => ({ messages: [{ role: 'system', content: 'Write one builder part as JSON.' }, { role: 'user', content: 'The brief: a lighthouse heist.' }] }),
        parse: text => JSON.parse(text),
        validate: value => ({ ok: true, value }),
        fallback: () => null,
        repairHint: () => 'Reply with JSON only.',
    };
}

/** The candidates one builder step would try, resolved as the job runner does. */
function routeFor(values, moduleId, part = null, { missing = [], configured = null } = {}) {
    const routing = stepRouting(values, moduleId, part);
    const route = resolveRoleCandidates(roleForModuleId(moduleId), {
        values: routing.values,
        accountSettings: ACCOUNT_SETTINGS,
        isConfigured: choice => choice.kind !== 'profile' || !missing.includes(choice.profileId),
        capture: choice => ({
            kind: choice.kind,
            profileId: choice.kind === 'profile' ? choice.profileId : null,
            backend: 'chat',
            fingerprint: `fp-${choice.kind === 'profile' ? choice.profileId : 'current'}`,
        }),
        limitsOf: () => ({ configured, context: 200000 }),
        labelOf: choice => (choice.kind === 'profile' ? choice.profileId : 'current'),
    });
    return { route, think: routing.think };
}

const order = route => route.candidates.map(candidate => candidate.profileId ?? 'current');

function recorder({ failFor = [] } = {}) {
    const calls = [];
    const generate = async request => {
        const profile = request.binding?.profileId ?? 'current';
        calls.push({
            profile,
            maxTokens: request.maxTokens,
            overridePayload: request.overridePayload ?? null,
            rawOptions: request.rawOptions ?? null,
        });
        if (failFor.includes(profile)) throw new Error(`${profile} is down`);
        return { text: '{"ok":true}', model: profile };
    };
    return { calls, generate };
}

async function runStep(values, moduleId, { part = null, configured = null, maxTokens = 1200, failFor = [], missing = [] } = {}) {
    const { route, think } = routeFor(values, moduleId, part, { configured, missing });
    const job = createStepContext({ directories: { root: '/tmp/bk-build-routing' } });
    const { calls, generate } = recorder({ failFor });
    const artifact = await runBkModelStep(job, { module: fakeModule(moduleId, maxTokens), ctx: {}, route, namespace: 'bk:build:test', generate, think });
    return { artifact, calls, route, think };
}

const CHAIN = Object.freeze({
    narrator: { kind: 'profile', profileId: 'main' },
    preparation: { primary: { kind: 'profile', profileId: 'prep' }, fallbacks: [{ kind: 'profile', profileId: 'alt' }] },
});

describe('Campaign Builder: one model or several', () => {
    it('routes every builder step through the scenario prep role, like worldgen', () => {
        for (const moduleId of BUILD_MODULE_IDS) assert.equal(roleForModuleId(moduleId), 'preparation', moduleId);
        assert.equal(roleForModuleId('worldgen-core'), 'preparation');
        assert.equal(roleForModuleId('narration'), 'story');
        assert.equal(roleForModuleId('proofread'), 'proofreader');
    });

    it('gives each builder job the parts plan 1.4 lists', () => {
        assert.deepEqual([...BUILDER_JOBS], [...BUILDER_JOB_IDS]);
        assert.deepEqual([...BUILDER_JOB_IDS], ['questions', 'world', 'cast', 'plot', 'opening', 'review']);
        const partsOf = job => PART_IDS.filter(part => PART_JOBS[part] === job).sort();
        assert.deepEqual(partsOf('questions'), ['premise']);
        assert.deepEqual(partsOf('world'), ['bible', 'facts', 'places']);
        assert.deepEqual(partsOf('cast'), ['ally', 'cast']);
        assert.equal(BIBLE_FACTION_JOB, 'cast', 'faction entries in the Bible are the cast job\'s');
        assert.deepEqual(partsOf('plot'), ['bestiary', 'calamities', 'core', 'encounters', 'endings', 'finale', 'loot', 'puzzles']);
        assert.deepEqual(partsOf('opening'), ['keepsakes', 'opening']);
        assert.equal(jobForModule('build-questions'), 'questions');
        assert.equal(jobForModule('build-ask'), 'questions');
        assert.equal(jobForModule('build-review'), 'review');
        for (const part of PART_IDS) assert.equal(jobForModule('build-revise', part), PART_JOBS[part], `a revision of ${part}`);
    });

    it('with no choice saved, every step runs on the scenario prep chain exactly as before', () => {
        for (const moduleId of BUILD_MODULE_IDS) {
            const part = moduleId === 'build-revise' ? 'cast' : null;
            assert.deepEqual(order(routeFor(CHAIN, moduleId, part).route), ['prep', 'alt'], moduleId);
        }
        assert.equal(builderConnection(CHAIN, 'cast'), null);
    });

    it('one model: the chosen connection goes first for every job, with the saved prep chain behind it', () => {
        const values = { ...CHAIN, builder: { mode: 'one', primary: { kind: 'profile', profileId: 'kimi' } } };
        for (const moduleId of BUILD_MODULE_IDS) {
            const part = moduleId === 'build-revise' ? 'places' : null;
            assert.deepEqual(order(routeFor(values, moduleId, part).route), ['kimi', 'prep', 'alt'], moduleId);
        }
        const current = { ...CHAIN, builder: { mode: 'one', primary: { kind: 'active' } } };
        assert.deepEqual(order(routeFor(current, 'build-core').route), ['current', 'prep', 'alt']);
        const storyteller = { ...CHAIN, builder: { mode: 'one', primary: { kind: 'story' } } };
        assert.deepEqual(order(routeFor(storyteller, 'build-core').route), ['main', 'prep', 'alt'], 'Same as Storyteller reads the Storyteller model');
    });

    it('several models: each job reaches its own model, and a job left as "Same as above" uses the one model', () => {
        const values = {
            ...CHAIN,
            builder: {
                mode: 'several',
                primary: { kind: 'profile', profileId: 'kimi' },
                steps: { cast: { kind: 'profile', profileId: 'flat' }, review: { kind: 'active' }, world: null },
            },
        };
        for (const part of PART_IDS) {
            const first = order(routeFor(values, PART_MODULES[part]).route)[0];
            assert.equal(first, PART_JOBS[part] === 'cast' ? 'flat' : 'kimi', part);
        }
        assert.equal(order(routeFor(values, 'build-review').route)[0], 'current');
        assert.equal(order(routeFor(values, 'build-revise', 'ally').route)[0], 'flat', 'a revision follows its part\'s job');
        assert.deepEqual(order(routeFor(values, 'build-cast').route), ['flat', 'prep', 'alt']);
        const noPrimary = { ...CHAIN, builder: { mode: 'several', primary: null, steps: { plot: { kind: 'profile', profileId: 'alt' } } } };
        assert.deepEqual(order(routeFor(noPrimary, 'build-core').route), ['alt', 'prep'], 'a chosen fallback is not tried twice');
        assert.deepEqual(order(routeFor(noPrimary, 'build-cast').route), ['prep', 'alt'], 'no job model and no one model: the prep chain');
        const back = { ...values, builder: { ...values.builder, mode: 'one' } };
        assert.equal(order(routeFor(back, 'build-cast').route)[0], 'kimi', 'one model ignores the per-job choices but keeps them');
    });

    it('a kamige adds four jobs, each "Same as above" until it is chosen', () => {
        assert.deepEqual([...KAMIGE_JOB_IDS], ['scenes', 'testimony', 'routes', 'script']);
        const primary = { kind: 'profile', profileId: 'kimi' };
        for (const job of KAMIGE_JOB_IDS) {
            const saved = normaliseBuilderSettings({ mode: 'several', primary, steps: { [job]: { kind: 'profile', profileId: 'flat' } } });
            assert.deepEqual(saved.steps[job], { kind: 'profile', profileId: 'flat' }, 'the choice is kept');
            for (const [part, own] of Object.entries(KAMIGE_PART_JOBS)) {
                const first = own === job ? 'flat' : 'kimi';
                assert.equal(order(routeFor({ ...CHAIN, builder: saved }, `build-${part}`).route)[0], first, `${part} with ${job} chosen`);
                assert.equal(order(routeFor({ ...CHAIN, builder: saved }, 'build-revise', part).route)[0], first, `a revision of ${part}`);
                assert.equal(order(routeFor({ ...CHAIN, builder: { ...saved, mode: 'one' } }, `build-${part}`).route)[0], 'kimi', `${part} with one model`);
            }
        }
        assert.equal(validateBuilderSettings({ steps: { script: { kind: 'active' } } }).ok, true);
    });

    it('steps outside the builder keep their own chain whatever the builder chose', () => {
        const values = { ...CHAIN, builder: { mode: 'one', primary: { kind: 'profile', profileId: 'kimi' }, thinking: true } };
        for (const moduleId of ['worldgen-core', 'surprise', 'setup-field', 'narration']) {
            const routing = stepRouting(values, moduleId);
            assert.equal(routing.values, values, moduleId);
            assert.equal(routing.think, false, moduleId);
        }
    });

    it('a missing saved profile is shown as unavailable and the step falls through to the chain', async () => {
        const values = { ...CHAIN, builder: { mode: 'one', primary: { kind: 'profile', profileId: 'gone' } } };
        const { artifact, calls, route } = await runStep(values, 'build-cast', { missing: ['gone'] });
        assert.equal(route.candidates[0].unavailableReason, 'profile_unavailable');
        assert.equal(artifact.source, 'model');
        assert.deepEqual(calls.map(call => call.profile), ['prep']);
        assert.equal(artifact.route.usedFallback, true);
        assert.equal(artifact.route.attempts[0].reason, 'profile_unavailable');
    });

    it('the pinned model answers first, and the saved chain answers when it fails', async () => {
        const values = { ...CHAIN, builder: { mode: 'one', primary: { kind: 'profile', profileId: 'kimi' } } };
        const first = await runStep(values, 'build-places');
        assert.deepEqual(first.calls.map(call => call.profile), ['kimi']);
        assert.equal(first.artifact.route.label, 'kimi');
        const failed = await runStep(values, 'build-places', { failFor: ['kimi'] });
        assert.deepEqual(failed.calls.map(call => call.profile), ['kimi', 'prep']);
        assert.equal(failed.artifact.route.usedFallback, true);
        assert.equal(failed.artifact.route.label, 'prep');
    });

    it('never changes the routing values it was given', () => {
        const values = structuredClone({ ...CHAIN, builder: { mode: 'several', primary: { kind: 'active' }, steps: { plot: { kind: 'profile', profileId: 'kimi' } }, thinking: true } });
        const before = structuredClone(values);
        for (const moduleId of BUILD_MODULE_IDS) stepRouting(values, moduleId, 'core');
        assert.deepEqual(values, before);
    });
});

describe('Campaign Builder: output budget on every builder step', () => {
    for (const thinking of [false, true]) {
        it(`keeps at least 16,384 output tokens, and a higher configured limit exactly, with thinking ${thinking ? 'on' : 'off'}`, async () => {
            const values = { ...CHAIN, builder: { mode: 'one', primary: { kind: 'profile', profileId: 'kimi' }, thinking } };
            assert.equal(BK_OUTPUT_FLOOR, 16384);
            for (const moduleId of BUILD_MODULE_IDS) {
                const part = moduleId === 'build-revise' ? 'endings' : null;
                const floor = await runStep(values, moduleId, { part, configured: null, maxTokens: 900 });
                assert.equal(floor.calls[0].maxTokens, 16384, `${moduleId} floor`);
                const small = await runStep(values, moduleId, { part, configured: 4096 });
                assert.equal(small.calls[0].maxTokens, 16384, `${moduleId} never clamps below the floor`);
                const large = await runStep(values, moduleId, { part, configured: 64000 });
                assert.equal(large.calls[0].maxTokens, 64000, `${moduleId} uses a higher limit as entered`);
                const huge = await runStep(values, moduleId, { part, configured: 131072 });
                assert.equal(huge.calls[0].maxTokens, 131072, `${moduleId} is not clamped`);
            }
        });
    }
});

describe('Campaign Builder: the setting', () => {
    it('validates whole and partial settings with closed keys', () => {
        assert.deepEqual(validateBuilderSettings({ mode: 'several' }), { ok: true, value: { mode: 'several' } });
        assert.deepEqual(validateBuilderSettings({ thinking: true }), { ok: true, value: { thinking: true } });
        assert.deepEqual(validateBuilderSettings({ primary: null, steps: { cast: { kind: 'profile', profileId: 'alt' }, plot: null } }), {
            ok: true,
            value: { primary: null, steps: { cast: { kind: 'profile', profileId: 'alt' }, plot: null } },
        });
        for (const bad of [
            null, 'one', [], { mode: 'many' }, { thinking: 'yes' }, { thinking: 1 }, { primary: { kind: 'none' } },
            { primary: { kind: 'profile', profileId: '../etc' } }, { primary: { kind: 'profile', profileId: 'alt', extra: 1 } },
            { steps: { chapters: null } }, { steps: [] }, { steps: { cast: 'alt' } }, { model: 'kimi' },
        ]) {
            const check = validateBuilderSettings(bad);
            assert.equal(check.ok, false, JSON.stringify(bad));
            assert.equal(check.code, 'bad_builder');
        }
    });

    it('reads anything saved as the full shape and merges a patch job by job', () => {
        assert.deepEqual(normaliseBuilderSettings(undefined), {
            mode: 'one',
            primary: null,
            steps: { questions: null, world: null, cast: null, plot: null, opening: null, review: null },
            thinking: false,
        });
        assert.deepEqual(normaliseBuilderSettings(undefined), structuredClone(DEFAULT_BUILDER));
        assert.deepEqual(normaliseBuilderSettings({ mode: 'odd', primary: { kind: 'none' }, steps: { cast: { kind: 'oops' } }, thinking: 'yes' }), normaliseBuilderSettings(null));
        const saved = { mode: 'several', primary: { kind: 'active' }, steps: { cast: { kind: 'profile', profileId: 'alt' } }, thinking: true };
        const merged = mergeBuilderSettings(saved, { steps: { plot: { kind: 'profile', profileId: 'kimi' } } });
        assert.deepEqual(merged.steps.cast, { kind: 'profile', profileId: 'alt' });
        assert.deepEqual(merged.steps.plot, { kind: 'profile', profileId: 'kimi' });
        assert.equal(merged.mode, 'several');
        assert.equal(merged.thinking, true);
        assert.equal(mergeBuilderSettings(saved, { steps: { cast: null } }).steps.cast, null);
    });
});

function makeAccount() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-build-routing-'));
    tempDirs.push(base);
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify(ACCOUNT_SETTINGS));
    bk.rememberDirectories(accountRoot, { root: accountRoot });
    return accountRoot;
}

const bkSettingsFile = accountRoot => path.join(accountRoot, 'boxes-and-kitties', 'settings.json');

async function startServer(t, accountRoot) {
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((req, _res, next) => {
        req.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot, user: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await bk.testing.idle();
        bk.testing.restart();
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties/settings`;
    return async (method, body) => {
        const response = await fetch(url, {
            method,
            headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, data: await response.json() };
    };
}

describe('Campaign Builder: saved once for the account', () => {
    it('saves both modes and the thinking switch, and reads them back the same on another screen', async t => {
        const accountRoot = makeAccount();
        t.after(() => bk.testing.restart());
        const fresh = await bk.getSettings(accountRoot);
        assert.deepEqual(fresh.values.builder, normaliseBuilderSettings(null), 'defaults: one model, the prep model, thinking off');

        const one = await bk.putSettings(accountRoot, { revision: fresh.revision, patch: { builder: { mode: 'one', primary: { kind: 'profile', profileId: 'kimi' } } } });
        assert.deepEqual(one.values.builder.primary, { kind: 'profile', profileId: 'kimi' });
        const several = await bk.putSettings(accountRoot, { revision: one.revision, patch: { builder: { mode: 'several', steps: { cast: { kind: 'active' } }, thinking: true } } });
        assert.equal(several.values.builder.mode, 'several');
        assert.deepEqual(several.values.builder.primary, { kind: 'profile', profileId: 'kimi' }, 'a partial patch keeps the one model');
        assert.deepEqual(several.values.builder.steps.cast, { kind: 'active' });
        assert.equal(several.values.builder.thinking, true);

        bk.testing.restart();
        bk.rememberDirectories(accountRoot, { root: accountRoot });
        const again = await bk.getSettings(accountRoot);
        assert.deepEqual(again.values.builder, several.values.builder, 'the same choice after a restart and on any device');
        await assert.rejects(
            bk.putSettings(accountRoot, { revision: again.revision, patch: { builder: { mode: 'all' } } }),
            error => error.status === 400 && error.code === 'bad_builder',
        );
        await assert.rejects(
            bk.putSettings(accountRoot, { revision: several.revision - 1, patch: { builder: { thinking: false } } }),
            error => error.status === 409 && error.code === 'settings_conflict',
        );
    });

    it('the settings route takes the builder patch and refuses a malformed one', async t => {
        const accountRoot = makeAccount();
        const call = await startServer(t, accountRoot);
        const read = await call('GET');
        assert.equal(read.status, 200);
        assert.deepEqual(read.data.values.builder, normaliseBuilderSettings(null));
        const saved = await call('PUT', { revision: read.data.revision, patch: { builder: { mode: 'several', steps: { review: { kind: 'profile', profileId: 'alt' } } } } });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.deepEqual(saved.data.values.builder.steps.review, { kind: 'profile', profileId: 'alt' });
        for (const bad of [{ mode: 'all' }, { thinking: 'on' }, { steps: { chapters: null } }, { primary: { kind: 'profile' } }]) {
            const refused = await call('PUT', { revision: saved.data.revision, patch: { builder: bad } });
            assert.equal(refused.status, 400, JSON.stringify(bad));
            assert.equal(refused.data.error ?? refused.data.code, 'bad_builder', JSON.stringify(refused.data));
        }
    });

    it('reads an older settings file without the builder key unchanged', async t => {
        const accountRoot = makeAccount();
        t.after(() => bk.testing.restart());
        const older = {
            schema: 'bk.settings/1',
            revision: 6,
            values: {
                defaultTier: 'feral',
                defaultLength: 'long',
                showOdds: false,
                narrator: { kind: 'profile', profileId: 'main' },
                narratorFallbacks: [{ kind: 'profile', profileId: 'alt' }],
                preparation: { primary: { kind: 'profile', profileId: 'prep' }, fallbacks: [] },
                customPrompt: 'Keep the jokes dry.',
                storyCalls: 'pieces',
                surpriseProfile: { kind: 'prep' },
            },
        };
        fs.mkdirSync(path.dirname(bkSettingsFile(accountRoot)), { recursive: true });
        fs.writeFileSync(bkSettingsFile(accountRoot), JSON.stringify(older));
        const before = fs.readFileSync(bkSettingsFile(accountRoot));

        const view = await bk.getSettings(accountRoot);
        assert.equal(view.revision, 6);
        for (const [key, value] of Object.entries(older.values)) assert.deepEqual(view.values[key], value, key);
        assert.deepEqual(view.values.builder, normaliseBuilderSettings(null), 'a missing builder key reads as one model, the prep model, thinking off');
        assert.ok(fs.readFileSync(bkSettingsFile(accountRoot)).equals(before), 'reading never rewrites the file');

        // Saving something else keeps every older value as it was.
        const saved = await bk.putSettings(accountRoot, { revision: 6, patch: { showOdds: true } });
        for (const [key, value] of Object.entries(older.values)) {
            if (key !== 'showOdds') assert.deepEqual(saved.values[key], value, key);
        }
        assert.deepEqual(saved.values.builder, normaliseBuilderSettings(null));
    });

    it('a builder step routed from a settings snapshot leaves the saved settings untouched', async t => {
        const accountRoot = makeAccount();
        t.after(() => bk.testing.restart());
        const fresh = await bk.getSettings(accountRoot);
        await bk.putSettings(accountRoot, {
            revision: fresh.revision,
            patch: { ...CHAIN, builder: { mode: 'several', primary: { kind: 'profile', profileId: 'kimi' }, steps: { plot: { kind: 'profile', profileId: 'flat' } }, thinking: true } },
        });
        const snapshot = (await bk.getSettings(accountRoot)).values;
        const before = fs.readFileSync(bkSettingsFile(accountRoot));
        const copy = structuredClone(snapshot);
        for (const moduleId of ['build-questions', 'build-core', 'build-cast', 'build-opening', 'build-review']) {
            const { calls } = await runStep(snapshot, moduleId);
            assert.equal(calls.length, 1, moduleId);
        }
        assert.deepEqual(snapshot, copy, 'the snapshot is not changed');
        assert.ok(fs.readFileSync(bkSettingsFile(accountRoot)).equals(before), 'the job never writes settings');
        assert.deepEqual((await bk.getSettings(accountRoot)).values.preparation, CHAIN.preparation, 'the scenario prep chain is as saved');
    });
});
