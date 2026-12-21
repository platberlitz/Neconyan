import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
import { after, describe, it } from 'node:test';

import {
    BK_PROMPT_PROCESSING,
    promptProcessingOf,
    promptProcessingOverride,
    withRoleConnection,
} from '../src/boxes-and-kitties/model-routing.js';
import { modelRequestOptions } from '../src/boxes-and-kitties/run-step.js';
import { surpriseOptions } from '../src/boxes-and-kitties/surprise.js';
import {
    createDraft,
    getDraft,
    getSettings,
    putSettings,
    rememberDirectories,
    rerollSurprise,
    testing,
} from '../src/boxes-and-kitties/service.js';

const tempDirs = [];
function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

after(() => {
    for (const dir of tempDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

const PROFILES = ['main', 'prep', 'alt', 'flat'];
const stepOf = request => String(request.stepNamespace).replace(/:(?:repair|fb\d+)$/, '').replace(/:fb\d+:repair$/, '').split(':').at(-1);
const prepSteps = call => call.step === 'surprise' || call.step.startsWith('worldgen-');

function recorder() {
    const calls = [];
    const modules = {
        profiles: {
            captureGenerationBinding(_directories, selection) {
                const id = selection.kind === 'profile' ? selection.profileId : 'current';
                return { kind: selection.kind, profileId: selection.kind === 'profile' ? id : null, backend: 'chat', fingerprint: `fp-${id}` };
            },
            resolveGenerationProfile: () => ({ backend: 'chat', preset: {}, active: { openai_max_tokens: 300 } }),
            getChatProfileContextLimit: () => 200000,
        },
        service: {
            runChatProfile: async request => {
                const profile = request.binding?.profileId ?? 'current';
                const messages = request.messages ?? [];
                calls.push({
                    profile,
                    step: stepOf(request),
                    maxTokens: request.maxTokens,
                    overridePayload: request.overridePayload ?? null,
                    rawOptions: request.rawOptions ?? null,
                    tools: request.tools ?? request.functionTools ?? null,
                    lastRole: messages.at(-1)?.role ?? null,
                });
                return { text: ' The lantern swings and the quay waits for your move.', model: profile };
            },
        },
        version: { getSettingsRevision: () => 7 },
    };
    return { calls, modules };
}

async function routed(t, generation, { patch = {}, extra = {} } = {}) {
    const base = makeTempDir('neconyan-bk-surprise-profile-');
    const accountRoot = path.join(base, 'default-user');
    const avatars = path.join(accountRoot, 'User Avatars');
    fs.mkdirSync(avatars, { recursive: true });
    fs.writeFileSync(path.join(avatars, 'wren.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({
        main_api: 'openai',
        active_generation: { api: 'openai', source: 'openai', model: 'mock-active' },
        extension_settings: {
            connectionManager: {
                selectedProfile: 'main',
                profiles: PROFILES.map(id => (id === 'flat'
                    ? { id, name: 'Flat profile', 'prompt-post-processing': 'single' }
                    : { id, name: id, 'prompt-post-processing': 'strict' })),
            },
        },
        power_user: { personas: { 'wren.png': 'Wren Hollow' }, persona_descriptions: { 'wren.png': { description: 'Wren reads old maps by candlelight.' } } },
        ...extra,
    }));
    const directories = { root: accountRoot, avatars };
    rememberDirectories(accountRoot, directories);
    testing.setGenerationModules(generation.modules);
    t.after(async () => {
        await testing.idle();
        testing.setGenerationModules(null);
        testing.restart();
    });
    const settings = await getSettings(accountRoot);
    await putSettings(accountRoot, { revision: settings.revision, patch });
    return { accountRoot, directories };
}

// Each step asks the chosen profile first; the usual Preparation chain only
// answers when that profile's reply cannot be used.
function assertFirstTry(calls, profile, { storyteller = false } = {}) {
    const steps = new Set(calls.map(call => call.step));
    for (const step of steps) {
        assert.equal(calls.find(call => call.step === step).profile, profile, `${step} tried ${profile} first: ${JSON.stringify(calls)}`);
    }
    if (!storyteller) assert.ok(calls.every(call => call.profile !== 'main'), 'the Storyteller never prepared');
}

const savedProfile = (accountRoot, id) => JSON.parse(fs.readFileSync(path.join(accountRoot, 'settings.json'), 'utf8'))
    .extension_settings.connectionManager.profiles.find(profile => profile.id === id);

describe('Boxes & Kitties: Surprise Me connection profile', () => {
    it('keeps a valid profile id in the Surprise options and drops a bad one', () => {
        assert.equal(surpriseOptions({ genres: [], profileId: 'alt' }).profileId, 'alt');
        assert.equal(surpriseOptions({ genres: [], profileId: 'alt', instructions: 'A lighthouse heist.' }).profileId, 'alt');
        assert.equal('profileId' in surpriseOptions({ genres: [], profileId: '../etc' }), false);
        assert.equal('profileId' in surpriseOptions({ genres: [], profileId: null }), false);
    });

    it('puts the chosen profile first and keeps the usual Preparation chain behind it', () => {
        const values = {
            narrator: { kind: 'profile', profileId: 'main' },
            preparation: { primary: { kind: 'profile', profileId: 'prep' }, fallbacks: [{ kind: 'profile', profileId: 'alt' }] },
        };
        const next = withRoleConnection('preparation', values, { kind: 'profile', profileId: 'alt' });
        assert.deepEqual(next.preparation.primary, { kind: 'profile', profileId: 'alt' });
        assert.deepEqual(next.preparation.fallbacks, [{ kind: 'profile', profileId: 'prep' }]);
        assert.deepEqual(values.preparation.primary, { kind: 'profile', profileId: 'prep' }, 'the saved routing is untouched');
        assert.equal(withRoleConnection('preparation', values, { kind: 'profile', profileId: 'bad id!' }), values);
        assert.equal(withRoleConnection('preparation', { narrator: { kind: 'none' } }, { kind: 'profile', profileId: 'alt' }).preparation, undefined);
    });

    it('Surprise Me and Surprise me again run on the chosen profile, not the Storyteller or Preparation', async t => {
        const generation = recorder();
        const { accountRoot } = await routed(t, generation, {
            patch: {
                narrator: { kind: 'profile', profileId: 'main' },
                preparation: { primary: { kind: 'profile', profileId: 'prep' }, fallbacks: [] },
            },
        });
        const made = await createDraft(accountRoot, { surprise: { genres: [], gm: false, tier: false, ironcat: false, profileId: 'alt' } });
        assert.equal(made.status, 201, JSON.stringify(made.body));
        await testing.idle();
        const first = generation.calls.filter(prepSteps);
        assert.ok(first.some(call => call.step === 'surprise'), JSON.stringify(generation.calls));
        assertFirstTry(first, 'alt');
        assert.ok(first.every(call => call.maxTokens >= 16384), 'the output floor holds');
        assert.ok(first.every(call => call.lastRole === 'user'), 'no call ends on an assistant turn');
        assert.ok(first.every(call => call.tools === null), 'Boxes & Kitties sends no tools');

        const { draft } = await getDraft(accountRoot, made.body.draft.id);
        assert.equal(draft.surprise.options.profileId, 'alt');
        generation.calls.length = 0;
        const again = await rerollSurprise(accountRoot, made.body.draft.id, { revision: draft.revision });
        assert.equal(again.status, 202, JSON.stringify(again.body));
        await testing.idle();
        const second = generation.calls.filter(prepSteps);
        assert.ok(second.some(call => call.step === 'surprise'));
        assertFirstTry(second, 'alt');

        const { draft: kept } = await getDraft(accountRoot, made.body.draft.id);
        generation.calls.length = 0;
        const cleared = await rerollSurprise(accountRoot, made.body.draft.id, { revision: kept.revision, profileId: null });
        assert.equal(cleared.status, 202);
        await testing.idle();
        const third = generation.calls.filter(prepSteps);
        assert.ok(third.length > 0, 'the cleared reroll still asked a model');
        assertFirstTry(third, 'prep');
        assert.ok(third.every(call => call.profile !== 'alt'), JSON.stringify(third));
        assert.equal((await getDraft(accountRoot, made.body.draft.id)).draft.surprise.options.profileId, undefined);

        const saved = JSON.parse(fs.readFileSync(path.join(accountRoot, 'settings.json'), 'utf8'));
        assert.equal(saved.extension_settings.connectionManager.selectedProfile, 'main', 'the chat connection is left alone');
    });
});

const bkSettingsFile = accountRoot => path.join(accountRoot, 'boxes-and-kitties', 'settings.json');

async function saveSurprise(accountRoot, value) {
    const settings = await getSettings(accountRoot);
    return putSettings(accountRoot, { revision: settings.revision, patch: { surpriseProfile: value } });
}

async function surpriseRun(accountRoot, generation, profileId = null) {
    generation.calls.length = 0;
    const made = await createDraft(accountRoot, { surprise: { genres: [], gm: false, tier: false, ironcat: false, profileId } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    await testing.idle();
    const calls = generation.calls.filter(prepSteps);
    assert.ok(calls.some(call => call.step === 'surprise'), JSON.stringify(generation.calls));
    return { calls, draft: (await getDraft(accountRoot, made.body.draft.id)).draft };
}

describe('Boxes & Kitties: Surprise Me connection on the account', () => {
    const chain = {
        narrator: { kind: 'profile', profileId: 'main' },
        preparation: { primary: { kind: 'profile', profileId: 'flat' }, fallbacks: [] },
    };

    it('saves all three states and refuses anything else', async t => {
        const { accountRoot } = await routed(t, recorder());
        assert.equal((await getSettings(accountRoot)).values.surpriseProfile, null, 'never chosen to start with');
        for (const value of [{ kind: 'prep' }, { kind: 'profile', profileId: 'alt' }, null]) {
            const saved = await saveSurprise(accountRoot, value);
            assert.deepEqual(saved.values.surpriseProfile, value);
            assert.deepEqual((await getSettings(accountRoot)).values.surpriseProfile, value);
        }
        for (const bad of ['alt', { kind: 'profile' }, { kind: 'profile', profileId: '../etc' }, { kind: 'chat' }, { kind: 'prep', profileId: 'alt' }]) {
            await assert.rejects(saveSurprise(accountRoot, bad), error => error.status === 400 && error.code === 'bad_surprise_profile', JSON.stringify(bad));
        }
    });

    it('reads an older settings file without the key as never chosen', async t => {
        const { accountRoot } = await routed(t, recorder());
        await saveSurprise(accountRoot, { kind: 'profile', profileId: 'alt' });
        const file = JSON.parse(fs.readFileSync(bkSettingsFile(accountRoot), 'utf8'));
        delete file.values.surpriseProfile;
        fs.writeFileSync(bkSettingsFile(accountRoot), JSON.stringify(file));
        assert.equal((await getSettings(accountRoot)).values.surpriseProfile, null);
    });

    it('runs on the account choice when the request names none, and still honours a request id', async t => {
        const generation = recorder();
        const { accountRoot } = await routed(t, generation, { patch: chain });

        await saveSurprise(accountRoot, { kind: 'profile', profileId: 'alt' });
        const before = fs.readFileSync(bkSettingsFile(accountRoot));
        const fromAccount = await surpriseRun(accountRoot, generation);
        assertFirstTry(fromAccount.calls, 'alt');
        assert.equal(fromAccount.draft.surprise.connection, undefined);
        assert.ok(fs.readFileSync(bkSettingsFile(accountRoot)).equals(before), 'the job never writes settings');

        const fromTab = await surpriseRun(accountRoot, generation, 'prep');
        assertFirstTry(fromTab.calls, 'prep');
        assert.deepEqual((await getSettings(accountRoot)).values.surpriseProfile, { kind: 'profile', profileId: 'alt' }, 'an older tab does not change the account');

        await saveSurprise(accountRoot, { kind: 'prep' });
        const prep = await surpriseRun(accountRoot, generation);
        assertFirstTry(prep.calls, 'flat');
    });

    it('falls back to the scenario prep chain and says so when the saved profile is gone', async t => {
        const generation = recorder();
        const { accountRoot } = await routed(t, generation, { patch: chain });
        await saveSurprise(accountRoot, { kind: 'profile', profileId: 'gone' });
        const before = fs.readFileSync(bkSettingsFile(accountRoot));
        const run = await surpriseRun(accountRoot, generation);
        assertFirstTry(run.calls, 'flat');
        assert.equal(run.draft.surprise.connection, 'missing');
        assert.ok(fs.readFileSync(bkSettingsFile(accountRoot)).equals(before), 'the saved choice is kept as it was');
    });

    it('travels with the account folder on export and import', async t => {
        const { accountRoot } = await routed(t, recorder());
        await saveSurprise(accountRoot, { kind: 'profile', profileId: 'alt' });
        const target = path.join(makeTempDir('neconyan-bk-surprise-import-'), 'default-user');
        fs.mkdirSync(target, { recursive: true });
        const { captureFolderImport } = await import('../src/operations/account-import-sources.js');
        const captured = captureFolderImport({ owner: 'default-user', directories: { root: target } }, accountRoot);
        const file = captured.files.find(entry => entry.relative === 'boxes-and-kitties/settings.json');
        assert.ok(file, JSON.stringify(captured.files.map(entry => entry.relative)));
        for (const entry of captured.files) {
            fs.mkdirSync(path.dirname(path.join(target, entry.relative)), { recursive: true });
            fs.copyFileSync(entry.filename, path.join(target, entry.relative));
        }
        assert.deepEqual((await getSettings(target)).values.surpriseProfile, { kind: 'profile', profileId: 'alt' });
    });
});

describe('Boxes & Kitties: Single user message runs with Merge', () => {
    it('reads the post-processing mode from the bound profile or the active connection', () => {
        const settings = {
            extension_settings: { connectionManager: { profiles: [{ id: 'flat', 'prompt-post-processing': 'single' }, { id: 'main', 'prompt-post-processing': 'strict' }] } },
            oai_settings: { custom_prompt_post_processing: 'single' },
        };
        assert.equal(promptProcessingOf(settings, { kind: 'profile', profileId: 'flat', backend: 'chat' }), 'single');
        assert.equal(promptProcessingOf(settings, { kind: 'profile', profileId: 'main', backend: 'chat' }), 'strict');
        assert.equal(promptProcessingOf(settings, { kind: 'active', backend: 'chat' }), 'single');
        assert.equal(promptProcessingOf(settings, { kind: 'profile', profileId: 'flat', backend: 'text' }), '');
        assert.deepEqual(promptProcessingOverride('single'), { custom_prompt_post_processing: BK_PROMPT_PROCESSING });
        assert.deepEqual(promptProcessingOverride('strict'), {});
    });

    it('swaps single for merge in the request options and keeps reasoning off', () => {
        assert.deepEqual(modelRequestOptions({ kind: 'profile', backend: 'chat' }, 'single'), {
            overridePayload: { reasoning_effort: 'none', custom_prompt_post_processing: 'merge' },
        });
        assert.deepEqual(modelRequestOptions({ kind: 'active', backend: 'chat' }, 'single'), {
            rawOptions: { reasoningEffort: 'none' },
            overridePayload: { custom_prompt_post_processing: 'merge' },
        });
        assert.deepEqual(modelRequestOptions({ kind: 'profile', backend: 'chat' }, 'strict'), { overridePayload: { reasoning_effort: 'none' } });
        assert.deepEqual(modelRequestOptions({ kind: 'profile', backend: 'text' }, 'single'), {});
    });

    it('every Boxes & Kitties call on a Single user message profile asks for Merge without changing the saved profile', async t => {
        const generation = recorder();
        const { accountRoot } = await routed(t, generation, {
            patch: { narrator: { kind: 'profile', profileId: 'main' } },
        });
        const before = fs.readFileSync(path.join(accountRoot, 'settings.json'), 'utf8');
        const made = await createDraft(accountRoot, { surprise: { genres: [], gm: false, tier: false, ironcat: false, profileId: 'flat' } });
        assert.equal(made.status, 201, JSON.stringify(made.body));
        await testing.idle();
        const flat = generation.calls.filter(call => call.profile === 'flat');
        assert.ok(flat.length > 0, JSON.stringify(generation.calls));
        for (const call of flat) {
            assert.equal(call.overridePayload?.custom_prompt_post_processing, 'merge', `${call.step} asked for Merge`);
            assert.equal(call.overridePayload?.reasoning_effort, 'none');
            assert.equal(call.lastRole, 'user');
            assert.ok(call.maxTokens >= 16384);
        }
        assert.equal(savedProfile(accountRoot, 'flat')['prompt-post-processing'], 'single', 'the saved profile still says Single user message');
        assert.equal(fs.readFileSync(path.join(accountRoot, 'settings.json'), 'utf8').includes('"merge"'), false);
        assert.ok(before.includes('"single"'));

        generation.calls.length = 0;
        const { draft } = await getDraft(accountRoot, made.body.draft.id);
        await rerollSurprise(accountRoot, made.body.draft.id, { revision: draft.revision, profileId: 'prep' });
        await testing.idle();
        const strict = generation.calls.filter(prepSteps);
        assert.ok(strict.length > 0);
        assertFirstTry(strict, 'prep', { storyteller: true });
        assert.ok(strict.every(call => call.overridePayload?.custom_prompt_post_processing === undefined), 'other profiles keep their own mode');
    });

    it('flags Single user message profiles for the Surprise Me and Storyteller notes', async t => {
        const generation = recorder();
        const { accountRoot } = await routed(t, generation, { extra: { oai_settings: { custom_prompt_post_processing: 'single' } } });
        const options = (await getSettings(accountRoot)).storyteller;
        const flat = options.profiles.find(profile => profile.id === 'flat');
        const main = options.profiles.find(profile => profile.id === 'main');
        assert.equal(flat.single, true);
        assert.equal(main.single, undefined);
        assert.equal(options.active?.single, true);
    });
});
