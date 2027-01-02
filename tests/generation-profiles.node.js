import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';
import { createChatGenerationParameters } from '../public/scripts/chat-provider-parameters.js';
import { resolveChatReasoningEffort } from '../public/scripts/chat-request-controls.js';
import { buildChatCompletionSamplerMetadata } from '../public/scripts/openai-model-capabilities.js';
import { detailedModel, model as samplerModel, nanoControls, samplerEvidence } from './fixtures/nanogpt-sampler.js';
import { textgen_types } from '../public/scripts/text-provider-parameters.js';
import { applyActiveRegex } from '../src/generation/active-regex.js';
import { providerSettings, instructSettings, promptMessages, expectedPrompts } from './fixtures/text-generation-baseline.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { captureChatProfile, captureGenerationBinding, buildChatProfileRequest, resolveGenerationProfile } = await import('../src/generation/profiles.js');
const { fetchChatProfileModels, runChatProfile, runTextGeneration, validateActiveGenerationContext } = await import('../src/generation/service.js');
const { acceptJob, getJob, markProviderUncertain, recoverJobs, setJobState } = await import('../src/jobs/store.js');
const { buildTextProfileRequest, resolveTextTokenizer } = await import('../src/generation/text-request.js');
const { createMacroEnvironment } = await import('../src/macros/index.js');
const { readArtifact, writeArtifact } = await import('../src/jobs/artifacts.js');
const { hash } = await import('../src/mewmory/core.js');
const { clearCustomCapabilityCache } = await import('../src/endpoints/backends/custom-capability-discovery.js');

function catalogueReasoningFixture(t, { source = 'nanogpt', metadata = false, preset = false, tier = 'default', model = 'z-ai/glm-5.2:thinking' } = {}) {
    const fixture = textFixture(t);
    const declaration = { source: 'nanogpt', model, reasoning_efforts: ['high', 'max'] };
    Object.assign(fixture.profile, { id: source === 'nanogpt' ? 'nano' : source, api: source, mode: 'cc', model, 'secret-id': 'nano-fixture-key',
        'reasoning-effort': 'low', 'service-tier': tier });
    Object.assign(fixture.settings, { _settingsRevision: 7, main_api: 'openai',
        active_generation: { api: 'openai', source, model },
        oai_settings: { chat_completion_source: source, [`${source}_model`]: model, reasoning_effort: 'low',
            nanogpt_service_tier: tier, temp_openai: 1, top_p_openai: 1, n: 1,
            ...(metadata ? { model_sampler_metadata: declaration } : {}) } });
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ [`api_key_${source}`]: [
        { id: 'nano-fixture-key', value: 'nano-fixture-not-a-real-key', active: true },
    ] }));
    if (preset) {
        fixture.directories.openAI_Settings = path.join(fixture.root, 'presets');
        fs.mkdirSync(fixture.directories.openAI_Settings);
        fixture.profile.preset = 'reasoning';
        fs.writeFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), JSON.stringify({
            reasoning_effort: 'low', nanogpt_service_tier: tier,
        }));
    }
    fixture.save();
    return { ...fixture, model, declaration,
        options: { context: { owner: 'tester', directories: fixture.directories }, messages: [{ role: 'user', content: 'Owned reasoning probe.' }], maxTokens: 128 } };
}

function catalogueTransport(readCatalogue) {
    const bodies = [];
    let lookups = 0;
    return { bodies, get lookups() { return lookups; }, fetch: async (url, request) => {
        if (request.method === 'GET') {
            lookups++;
            assert.match(String(url), /\/models/);
            return readCatalogue();
        }
        assert.equal(request.method.toUpperCase(), 'POST');
        bodies.push(JSON.parse(request.body));
        return Response.json({ choices: [{ message: { content: 'Scratchpad reply.' } }] });
    } };
}

for (const [route, model] of [
    ['active', 'z-ai/glm-5.3'], ['profile', 'z-ai/glm-5.4'], ['preset', 'fixture/new-reasoner'],
]) test(`Scratchpad omits unsupported saved None from the ${route} on the exact NanoGPT model`, async t => {
    const fixture = catalogueReasoningFixture(t, { model, preset: route === 'preset' });
    const active = fixture.settings.oai_settings;
    const presetPath = route === 'preset' ? path.join(fixture.directories.openAI_Settings, 'reasoning.json') : null;
    if (route === 'active') active.reasoning_effort = 'none';
    if (route === 'profile') fixture.profile['reasoning-effort'] = 'none';
    if (presetPath) {
        delete fixture.profile['reasoning-effort'];
        fs.writeFileSync(presetPath, JSON.stringify({ reasoning_effort: 'none', temperature: 0.45 }));
    }
    fixture.save();
    const wire = catalogueTransport(() => Response.json({ data: [
        { id: model + ':other', reasoning_efforts: ['none', 'low'] },
        { id: model, reasoning_efforts: ['high', 'max'], supported_parameters: [] },
    ] }));
    const send = () => runChatProfile({ ...fixture.options, generationType: 'quiet',
        binding: route === 'active' ? captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 })
            : captureChatProfile(fixture.directories, 'nano'),
        fetchReasoningModels: fetchChatProfileModels, fetch: wire.fetch });
    const settingsPath = path.join(fixture.root, 'settings.json'); // Includes the named connection profile.
    const settingsBytes = fs.readFileSync(settingsPath);
    const presetBytes = presetPath && fs.readFileSync(presetPath);
    const result = await send();
    assert.deepEqual(fs.readFileSync(settingsPath), settingsBytes);
    if (presetPath) assert.deepEqual(fs.readFileSync(presetPath), presetBytes);
    assert.equal(result.text, 'Scratchpad reply.');
    assert.equal(result.generation.model, model);
    assert.ok(!Object.hasOwn(result.generation, 'reasoning_effort'));
    assert.equal(wire.lookups, 1);
    const [body] = wire.bodies;
    assert.equal(body.model, model);
    assert.ok(!Object.hasOwn(body, 'reasoning'));
    assert.ok(!Object.hasOwn(body, 'model_sampler_metadata'));

    delete active.reasoning_effort;
    delete fixture.profile['reasoning-effort'];
    if (presetPath) fs.writeFileSync(presetPath, JSON.stringify({ temperature: 0.45 }));
    fixture.save();
    await send();
    assert.equal(wire.lookups, 1, 'absent effort does not need a catalogue');
    assert.deepEqual(wire.bodies, [body, body], 'every other wire field matches the absent-effort control');
});

test('Scratchpad resolves NanoGPT None from captured declarations before optional exact-model discovery', async t => {
    const model = 'fixture/arbitrary-reasoner';
    const fixture = catalogueReasoningFixture(t, { model });
    fixture.profile['reasoning-effort'] = 'none';
    fixture.save();
    const binding = captureChatProfile(fixture.directories, 'nano');
    const declared = efforts => ({ source: 'nanogpt', model, reasoning_efforts: efforts });
    for (const [name, captured, records, lookups, expected] of [
        ['captured permits', declared(['none']), [{ id: model, reasoning_efforts: ['high'] }], 0, 'none'],
        ['captured forbids', declared(['high']), [{ id: model, reasoning_efforts: ['none'] }], 0, undefined],
        ['wrong source', { ...declared(['none']), source: 'openrouter' }, [{ id: model, reasoning_efforts: ['high'] }], 1, undefined],
        ['wrong model', { ...declared(['none']), model: 'different' }, [{ id: model, reasoning_efforts: ['high'] }], 1, undefined],
        ['incomplete declaration', declared([]), [{ id: model, reasoning_efforts: ['high'] }], 1, undefined],
        ['exact match permits', {}, [{ id: model, reasoning_efforts: ['high', 'none'] }], 1, 'none'],
        ['missing model', undefined, [{ id: model + ':other', reasoning_efforts: ['high'] }], 1, 'none'],
        ['malformed efforts', undefined, [{ id: model, reasoning_efforts: ['high', null] }], 1, 'none'],
        ['future efforts only', undefined, [{ id: model, reasoning_efforts: ['future'] }], 1, 'none'],
        ['unavailable catalogue', undefined, null, 1, 'none'],
    ]) {
        const wire = catalogueTransport(() => records ? Response.json({ data: records }) : new Response('Unavailable', { status: 503 }));
        let reads = 0;
        const fetchReasoningModels = options => {
            reads++;
            return lookups ? fetchChatProfileModels(options) : records;
        };
        const result = await runChatProfile({ ...fixture.options, binding, fetch: wire.fetch,
            fetchReasoningModels, overridePayload: captured ? { model_sampler_metadata: captured } : {} });
        assert.equal(reads, lookups, name);
        assert.equal(wire.lookups, lookups, name);
        assert.equal(wire.bodies.length, 1, name);
        assert.equal(wire.bodies[0].reasoning?.effort, expected, name);
        assert.equal(result.generation.reasoning_effort, expected, name);
    }
});

test('Scratchpad cancellation during NanoGPT model discovery stops before completion even with an empty catalogue', async t => {
    const fixture = catalogueReasoningFixture(t, { model: 'fixture/cancel' });
    fixture.profile['reasoning-effort'] = 'none';
    fixture.save();
    const controller = new AbortController();
    const cancellation = new Error('Scratchpad job cancelled during discovery');
    const wire = catalogueTransport(() => {
        controller.abort(cancellation);
        return Response.json({ data: [] });
    });
    // Model a status handler that completes successfully despite the caller cancelling.
    let discoverySignal, returnedRecords;
    const fetchReasoningModels = async options => {
        discoverySignal = options.signal;
        returnedRecords = await fetchChatProfileModels({ ...options, signal: undefined });
        return returnedRecords;
    };
    await assert.rejects(runChatProfile({ ...fixture.options, binding: captureChatProfile(fixture.directories, 'nano'),
        signal: controller.signal, fetch: wire.fetch, fetchReasoningModels }), error => error === cancellation);
    assert.equal(wire.lookups, 1);
    assert.equal(wire.bodies.length, 0);
    assert.equal(discoverySignal, controller.signal);
    assert.deepEqual(returnedRecords, []);
});

test('Scratchpad checks final NanoGPT High and skips discovery for thinking None and unconfigured quiet profiles', async t => {
    const fixture = catalogueReasoningFixture(t, { model: 'fixture/model:thinking:fast' });
    fixture.profile['reasoning-effort'] = 'none';
    const wire = catalogueTransport(() => Response.json({ data: [] }));
    const send = overridePayload => {
        fixture.save();
        return runChatProfile({ ...fixture.options, binding: captureChatProfile(fixture.directories, 'nano'),
            overridePayload, fetch: wire.fetch, fetchReasoningModels: fetchChatProfileModels });
    };
    assert.equal((await send()).generation.reasoning_effort, undefined);
    assert.equal(wire.lookups, 0);
    fixture.profile.model = 'fixture/model';
    assert.equal((await send({ reasoning_effort: 'high' })).generation.reasoning_effort, 'high');
    assert.equal(wire.lookups, 1);
    delete fixture.profile['reasoning-effort'];
    assert.equal((await send()).generation.reasoning_effort, undefined);
    assert.deepEqual(wire.bodies.map(body => body.reasoning?.effort), [undefined, 'high', undefined]);
    assert.equal(wire.lookups, 1);
});

test('Scratchpad uses the required NanoGPT tier catalogue once for billing and None', async t => {
    const fixture = catalogueReasoningFixture(t, { model: 'fixture/tiered', tier: 'flex' });
    fixture.profile['reasoning-effort'] = 'none';
    fixture.save();
    const record = { id: fixture.model, reasoning_efforts: ['high'], subscription: { included: false }, supported_service_tiers: ['flex'] };
    const wire = catalogueTransport(() => Response.json({ data: [record] }));
    let optionalReads = 0;
    const send = () => runChatProfile({ ...fixture.options, binding: captureChatProfile(fixture.directories, 'nano'), fetch: wire.fetch,
        fetchReasoningModels: async () => { optionalReads++; return []; } });
    assert.equal((await send()).generation.reasoning_effort, undefined);
    assert.equal(wire.lookups, 1);
    assert.equal(wire.bodies[0].service_tier, 'flex');
    assert.ok(!Object.hasOwn(wire.bodies[0], 'reasoning'));
    fixture.profile['service-tier'] = 'priority';
    fixture.save();
    await assert.rejects(send(), /does not support this service tier/);
    assert.equal(wire.lookups, 2);
    assert.equal(optionalReads, 0);
    assert.equal(wire.bodies.length, 1);
});

function scratchpadSend(fixture, wire, { active = false, ...options } = {}) {
    const binding = active ? captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 })
        : captureChatProfile(fixture.directories, fixture.profile.id);
    return runChatProfile({ ...fixture.options, binding, fetch: wire.fetch, fetchReasoningModels: fetchChatProfileModels, ...options });
}

const routerRecords = [
    { id: 'z-ai/glm-5.4', reasoning: { mandatory: true, supported_efforts: ['max', 'high', 'low'] } },
    { id: 'openai/gpt-5.1', reasoning: { mandatory: false, supported_efforts: ['high', 'medium', 'low', 'none'] } },
];
for (const { id: model } of routerRecords) for (const active of [true, false]) {
    test(`Scratchpad OpenRouter saved None on ${model} via ${active ? 'current' : 'named quiet'}`, async t => {
        const fixture = catalogueReasoningFixture(t, { source: 'openrouter', model });
        fixture.settings.oai_settings.reasoning_effort = 'none';
        fixture.settings.oai_settings.show_thoughts = true;
        fixture.profile['reasoning-effort'] = 'none';
        fixture.profile['request-reasoning'] = false;
        fixture.save();
        const settingsPath = path.join(fixture.root, 'settings.json');
        const saved = fs.readFileSync(settingsPath);
        const wire = catalogueTransport(() => Response.json({ data: routerRecords }));
        const result = await scratchpadSend(fixture, wire, { active });
        const expected = model === 'openai/gpt-5.1' ? 'none' : undefined;
        assert.equal(wire.bodies.length, 1);
        const [body] = wire.bodies;
        assert.equal(body.model, model);
        assert.equal(body.reasoning.effort, expected);
        assert.equal(body.reasoning.exclude, !active);
        assert.equal(body.reasoning_effort, undefined);
        assert.equal(body.model_sampler_metadata, undefined);
        assert.equal(result.generation.reasoning_effort, expected);
        assert.equal(wire.lookups, 1);
        assert.deepEqual(fs.readFileSync(settingsPath), saved);
    });
}

test('Scratchpad OpenRouter preserves preset, profile, final effort and exact variant precedence', async t => {
    const model = 'fixture/base';
    const fixture = catalogueReasoningFixture(t, { source: 'openrouter', model, preset: true });
    const presetPath = path.join(fixture.directories.openAI_Settings, 'reasoning.json');
    const preset = JSON.stringify({ reasoning_effort: 'none' });
    fs.writeFileSync(presetPath, preset);
    delete fixture.profile['reasoning-effort'];
    fixture.save();
    const wire = catalogueTransport(() => Response.json({ data: [
        { id: model, reasoning: { supported_efforts: ['none', 'high'] } },
        { id: model + ':free', reasoning: { supported_efforts: ['high'] } },
    ] }));
    await scratchpadSend(fixture, wire);
    fixture.profile['reasoning-effort'] = 'high';
    fixture.save();
    await scratchpadSend(fixture, wire);
    await scratchpadSend(fixture, wire, { overridePayload: { reasoning_effort: 'none' } });
    await scratchpadSend(fixture, wire, { modelOverride: model + ':free', overridePayload: { reasoning_effort: 'none' } });
    assert.deepEqual(wire.bodies.map(body => [body.model, body.reasoning.effort]), [
        [model, 'none'], [model, 'high'], [model, 'none'], [model + ':free', undefined],
    ]);
    assert.equal(wire.lookups, 4);
    assert.equal(fs.readFileSync(presetPath, 'utf8'), preset);
});

for (const source of ['openrouter', 'nanogpt']) test(`Scratchpad validates declared ${source} levels without changing other samplers`, async t => {
    const model = 'fixture/sampler-control';
    const fixture = catalogueReasoningFixture(t, { source, model });
    const declaration = source === 'openrouter' ? { reasoning: { supported_efforts: ['high'] } } : { reasoning_efforts: ['high'] };
    const wire = catalogueTransport(() => Response.json({ data: [{ id: model, ...declaration, supported_parameters: [], open_weights: false }] }));
    fixture.settings.oai_settings.temp_openai = 0.42;
    fixture.save();
    await assert.rejects(scratchpadSend(fixture, wire, { active: true }), error => error.body?.error?.code === 'UNSUPPORTED_REASONING_EFFORT');
    assert.equal(wire.bodies.length, 0);
    assert.equal(wire.lookups, 1);
    const options = { active: true, overridePayload: { reasoning_effort: 'high' } };
    const result = await scratchpadSend(fixture, wire, options);
    assert.equal(result.generation.reasoning_effort, 'high');
    assert.equal(wire.bodies.length, 1);
    assert.equal(wire.bodies[0].reasoning.effort, 'high');
    assert.equal(wire.bodies[0].temperature, 0.42);
    assert.equal(wire.lookups, 2);
    await scratchpadSend(fixture, wire, { ...options, fetchReasoningModels: undefined });
    assert.equal(wire.lookups, 2);
    assert.deepEqual(wire.bodies[0], wire.bodies[1]);
});

test('Scratchpad OpenRouter uses explicit, captured and partial declarations before optional discovery', async t => {
    const model = 'fixture/declared';
    const fixture = catalogueReasoningFixture(t, { source: 'openrouter', model });
    const declared = { source: 'openrouter', model, reasoning: { supported_efforts: ['none', 'high'] } };
    const mandatory = { ...declared, reasoning: { mandatory: true, supported_efforts: 'malformed' } };
    const active = fixture.settings.oai_settings;
    active.reasoning_effort = 'none';
    active.model_sampler_metadata = mandatory;
    fixture.save();
    const wire = catalogueTransport(() => Response.json({ data: [{ id: model, reasoning: declared.reasoning }] }));
    await scratchpadSend(fixture, wire, { active: true, overridePayload: { model_sampler_metadata: declared } });
    await scratchpadSend(fixture, wire, { active: true });
    assert.deepEqual(wire.bodies.map(body => body.reasoning.effort), ['none', undefined]);
    assert.equal(wire.lookups, 0);
    active.model_sampler_metadata = { ...mandatory, model: model + ':other', supported_parameters: [] };
    fixture.save();
    await scratchpadSend(fixture, wire, { active: true });
    assert.equal(wire.bodies[2].reasoning.effort, 'none');
    assert.equal(wire.bodies[2].temperature, 1);
    assert.equal(wire.lookups, 1);
    active.model_sampler_metadata = { source: 'openrouter', model, supported_parameters: 'malformed' };
    fixture.save();
    await scratchpadSend(fixture, wire, { active: true });
    assert.equal(wire.bodies[3].reasoning.effort, 'none');
    assert.equal(wire.bodies[3].temperature, undefined);
    assert.equal(wire.lookups, 2);
});

test('Scratchpad OpenRouter falls back on unavailable data and skips discovery for Auto, unset and website default', async t => {
    const fixture = catalogueReasoningFixture(t, { source: 'openrouter', model: 'fixture/unknown' });
    const wire = catalogueTransport(() => new Response('Unavailable', { status: 503 }));
    const active = fixture.settings.oai_settings;
    active.reasoning_effort = 'none';
    fixture.save();
    await scratchpadSend(fixture, wire, { active: true });
    active.reasoning_effort = 'low';
    fixture.save();
    await scratchpadSend(fixture, wire, { active: true });
    assert.equal(wire.lookups, 2, 'even a failed catalogue is read only once per preparation');
    await scratchpadSend(fixture, wire, { active: true, overridePayload: { reasoning_effort: 'auto' } });
    delete active.reasoning_effort;
    fixture.save();
    await scratchpadSend(fixture, wire, { active: true });
    active.reasoning_effort = 'none';
    active.openrouter_model = 'OR_Website';
    fixture.settings.active_generation.model = null;
    fixture.save();
    await scratchpadSend(fixture, wire, { active: true });
    assert.deepEqual(wire.bodies.map(body => body.reasoning.effort), [undefined, 'low', undefined, undefined, undefined]);
    assert.equal(wire.lookups, 2);
});

test('Scratchpad OpenRouter discovers a no-selector model for saved Low and deliberate High', async t => {
    const fixture = catalogueReasoningFixture(t, { source: 'openrouter', model: 'fixture/no-selector' });
    const wire = catalogueTransport(() => Response.json({ data: [{ id: fixture.model, reasoning: { mandatory: true } }] }));
    const result = await scratchpadSend(fixture, wire);
    assert.equal(wire.lookups, 1);
    assert.equal(wire.bodies.length, 1);
    assert.equal(wire.bodies[0].reasoning.effort, undefined);
    assert.equal(result.generation.reasoning_effort, undefined);
    await assert.rejects(scratchpadSend(fixture, wire, { overridePayload: { reasoning_effort: 'high' } }),
        error => error.body?.error?.code === 'UNSUPPORTED_REASONING_EFFORT');
    assert.equal(wire.lookups, 2);
    assert.equal(wire.bodies.length, 1);
});

test('Scratchpad ElectronHub quiet reasoning follows the exact catalogue and skips None discovery', async t => {
    const source = 'electronhub';
    const fixture = catalogueReasoningFixture(t, { source, model: 'fixture/electron' });
    const records = [
        { id: fixture.model + ':other', metadata: { supported_reasoning_efforts: ['low'] } },
        { id: fixture.model, metadata: { supported_reasoning_efforts: ['none', 'high', 'minimal'] } },
    ];
    for (const [effort, available, expected, lookups] of [
        ['high', true, 'high', 1], ['low', true, undefined, 1], ['min', true, 'minimal', 1],
        ['high', false, undefined, 1], ['none', true, undefined, 0],
    ]) {
        fixture.profile['reasoning-effort'] = effort;
        fixture.save();
        const wire = catalogueTransport(() => available ? Response.json({ data: records }) : new Response('Unavailable', { status: 503 }));
        const result = await scratchpadSend(fixture, wire);
        const shared = resolveChatReasoningEffort({ chat_completion_source: source, reasoning_effort: effort }, fixture.model, available ? records : []);
        assert.equal(shared, expected);
        assert.equal(wire.bodies.length, 1);
        assert.equal(wire.bodies[0].reasoning_effort, shared);
        assert.equal(result.generation.reasoning_effort, shared);
        assert.equal(wire.lookups, lookups);
    }
});

for (const [source, declared, expected] of [
    ['electronhub', true, undefined], ['nanogpt', false, undefined], ['nanogpt', true, 'high'],
    ['openrouter', false, undefined], ['openrouter', true, 'high'],
]) test(`Scratchpad quiet and overridden Claude effort matches the main formatter on ${source}, declared=${declared}`, async t => {
    const model = 'claude-opus-5';
    const fixture = catalogueReasoningFixture(t, { source, model });
    const record = { id: model };
    if (declared && source === 'openrouter') record.reasoning = { supported_efforts: ['high'] };
    if (declared && source === 'nanogpt') record.reasoning_efforts = ['high'];
    if (source === 'electronhub') record.metadata = { supported_reasoning_efforts: ['high'] };
    const metadata = buildChatCompletionSamplerMetadata(source, model, record);
    const settings = { ...fixture.settings.oai_settings, reasoning_effort: 'high' };
    const { generate_data: main } = await createChatGenerationParameters(settings, model, 'normal', fixture.options.messages, {
        appendReasoning: value => value, getGroupNames: () => [], getStoppingStrings: () => [],
        getIncludeReasoning: () => false, getVerbosity: () => undefined, canPerformToolCalls: () => false,
        getSamplerMetadata: () => metadata, getServiceTier: () => undefined,
        getReasoningEffort: supplied => resolveChatReasoningEffort(settings, model, [record], supplied),
    });
    assert.equal(main.reasoning_effort, expected);
    fixture.profile['reasoning-effort'] = 'high';
    fixture.save();
    const wire = catalogueTransport(() => Response.json({ data: [record] }));
    for (const options of [{}, { active: true }, { active: true, overridePayload: { reasoning_effort: 'high' } }]) {
        fixture.settings.oai_settings.reasoning_effort = 'high';
        fixture.save();
        const result = await scratchpadSend(fixture, wire, options);
        const body = wire.bodies.at(-1);
        assert.equal(source === 'electronhub' ? body.reasoning_effort : body.reasoning?.effort, main.reasoning_effort);
        assert.equal(result.generation.reasoning_effort, main.reasoning_effort);
    }
    assert.equal(wire.lookups, 3);
    assert.equal(wire.bodies.length, 3);
});

test('Scratchpad shares a required late NanoGPT tier lookup with reasoning and keeps billing failures strict', async t => {
    const fixture = catalogueReasoningFixture(t, { model: 'fixture/late-tier' });
    fixture.settings.oai_settings.reasoning_effort = 'none';
    fixture.save();
    const wire = catalogueTransport(() => Response.json({ data: [{ id: fixture.model, subscription: { included: false },
        supported_service_tiers: ['flex'], reasoning_efforts: ['high'], supported_parameters: [] }] }));
    let optionalReads = 0;
    const send = tier => scratchpadSend(fixture, wire, { active: true, overridePayload: { service_tier: tier },
        fetchReasoningModels: () => { optionalReads++; return []; } });
    await send('flex');
    assert.equal(wire.lookups, 1);
    assert.equal(wire.bodies[0].service_tier, 'flex');
    assert.equal(wire.bodies[0].reasoning, undefined);
    assert.equal(wire.bodies[0].temperature, 1);
    await assert.rejects(send('priority'), /does not support this service tier/);
    assert.equal(wire.lookups, 2);
    assert.equal(wire.bodies.length, 1);
    assert.equal(optionalReads, 0);
});

test('Scratchpad cannot use a captured OpenRouter catalogue for ElectronHub reasoning or NanoGPT billing', async t => {
    const fixture = catalogueReasoningFixture(t, { source: 'openrouter', model: 'fixture/shared-id', preset: true });
    const secretsPath = path.join(fixture.root, 'secrets.json');
    const secrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
    for (const source of ['electronhub', 'nanogpt']) secrets[`api_key_${source}`] = secrets.api_key_openrouter;
    fs.writeFileSync(secretsPath, JSON.stringify(secrets));
    const wire = catalogueTransport(() => Response.json({ data: [{ id: fixture.model, metadata: { supported_reasoning_efforts: ['high'] },
        subscription: { included: false }, supported_service_tiers: ['priority'] }] }));
    await scratchpadSend(fixture, wire, { overridePayload: { chat_completion_source: 'electronhub', reasoning_effort: 'high' } });
    assert.equal(wire.bodies[0].reasoning_effort, undefined);
    await assert.rejects(scratchpadSend(fixture, wire, { overridePayload: { chat_completion_source: 'nanogpt', service_tier: 'priority' } }),
        /absent from the profile/);
    assert.equal(wire.bodies.length, 1);
    assert.equal(wire.lookups, 0);
});

test('Meower inherits Custom documented levels only when the profile is silent', async () => {
    const { meowerReasoningOverrides } = await import('../public/scripts/extensions/third-party/Neconyan-Hopper/src/core.js');
    const preset = { reasoning_effort: 'high', custom_reasoning_offer_all_levels: 'false', stop: ['ROLEPLAY STOP'] };
    assert.deepEqual(meowerReasoningOverrides({ profile: {}, preset }), {
        reasoning_effort: 'high', custom_reasoning_offer_all_levels: 'false',
    });
    assert.deepEqual(meowerReasoningOverrides({ effort: 'low', profile: { 'custom-reasoning-offer-all-levels': 'true' }, preset }), {
        reasoning_effort: 'low',
    });
});

test('existing Meower inheritance reaches final NanoGPT wire bodies for active, profile, preset and omitted effort', async t => {
    const { reasoningOverridesFrom } = await import('../public/scripts/extensions/third-party/Neconyan-Hopper/src/core.js');
    const fixture = catalogueReasoningFixture(t, { preset: true });
    fixture.settings.oai_settings.reasoning_effort = 'xhigh';
    fs.writeFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), JSON.stringify({ reasoning_effort: 'xhigh', stop: ['ROLEPLAY STOP'] }));
    fixture.save();
    const bodies = [];
    const generate = async kind => {
        const binding = captureGenerationBinding(fixture.directories, kind === 'active' ? { kind } : { kind, profileId: 'nano' }, { settingsRevision: 7 });
        const material = resolveGenerationProfile(fixture.directories, binding);
        await runChatProfile({ ...fixture.options, binding, maxTokens: 32768, rawOptions: kind === 'profile' ? { includePreset: false } : {},
            overridePayload: kind === 'profile' ? reasoningOverridesFrom(material.profile, material.preset) : {}, fetch: async (_url, request) => {
                assert.equal(String(request.method).toUpperCase(), 'POST');
                bodies.push(JSON.parse(request.body));
                return new Response(JSON.stringify({ choices: [{ message: { content: 'Inherited fixture.' } }] }));
            } });
    };
    await generate('active');
    await generate('profile');
    delete fixture.profile['reasoning-effort'];
    fixture.save();
    await generate('profile');
    fs.writeFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), JSON.stringify({ stop: ['ROLEPLAY STOP'] }));
    await generate('profile');
    assert.deepEqual(bodies.map(body => body.reasoning?.effort), ['xhigh', 'low', 'xhigh', undefined]);
    assert.ok(bodies.every(body => body.max_tokens === 32768 && !body.stop?.includes('ROLEPLAY STOP')));
});

test('Meower local effort overrides final NanoGPT wire output without mutating active controls or a saved profile/preset', async t => {
    const { meowerReasoningOverrides } = await import('../public/scripts/extensions/third-party/Neconyan-Hopper/src/core.js');
    const fixture = catalogueReasoningFixture(t, { preset: true });
    fixture.settings.oai_settings.reasoning_effort = 'xhigh';
    fs.writeFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), JSON.stringify({ reasoning_effort: 'xhigh', stop: ['ROLEPLAY STOP'] }));
    fixture.save();
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const presetBefore = fs.readFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), 'utf8');
    const cases = [
        { kind: 'active', effort: '', expected: 'xhigh' },
        { kind: 'profile', effort: '', expected: 'low' },
        { kind: 'profile', effort: 'high', expected: 'high' },
        { kind: 'active', effort: 'min', expected: 'minimal' },
        { kind: 'profile', effort: 'auto', expected: undefined },
    ];
    let calls = 0;
    for (const { kind, effort, expected } of cases) {
        const binding = captureGenerationBinding(fixture.directories, kind === 'active' ? { kind } : { kind, profileId: 'nano' }, { settingsRevision: 7 });
        const material = resolveGenerationProfile(fixture.directories, binding);
        const overridePayload = meowerReasoningOverrides({ effort, backend: binding.backend, ...(kind === 'profile' ? { profile: material.profile, preset: material.preset } : {}) });
        await runChatProfile({ ...fixture.options, binding, overridePayload, maxTokens: 32768, rawOptions: kind === 'profile' ? { includePreset: false } : {}, fetch: async (_url, request) => {
            calls++;
            assert.equal(String(request.method).toUpperCase(), 'POST', 'no catalogue request is added');
            const body = JSON.parse(request.body);
            assert.equal(body.reasoning?.effort, expected);
            assert.equal(body.max_tokens, 32768);
            assert.ok(!body.stop?.includes('ROLEPLAY STOP'));
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Fixture reply.' } }] }));
        } });
    }
    assert.equal(calls, cases.length);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
    assert.equal(fs.readFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), 'utf8'), presetBefore);
    delete fixture.profile['reasoning-effort'];
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'profile', profileId: 'nano' });
    const material = resolveGenerationProfile(fixture.directories, binding);
    await runChatProfile({ ...fixture.options, binding, maxTokens: 32768, rawOptions: { includePreset: false },
        overridePayload: meowerReasoningOverrides({ backend: binding.backend, profile: material.profile, preset: material.preset }), fetch: async (_url, request) => {
            assert.equal(JSON.parse(request.body).reasoning.effort, 'xhigh');
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Preset fallback.' } }] }));
        } });
});

test('captured active NanoGPT declarations reject Low and retain deliberate final overrides without catalogue calls', async t => {
    const fixture = catalogueReasoningFixture(t, { metadata: true });
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 });
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    let calls = 0;
    const options = { ...fixture.options, binding, fetch: async (_url, request) => {
        calls++;
        const payload = JSON.parse(request.body);
        assert.equal(payload.reasoning.effort, 'high');
        assert.equal(payload.model_sampler_metadata, undefined);
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Declared reply.' } }] }));
    } };
    await assert.rejects(runChatProfile(options), /Low is not available.*High or Maximum/);
    assert.equal(calls, 0);
    assert.equal((await runChatProfile({ ...options, overridePayload: { reasoning_effort: 'high' } })).text, 'Declared reply.');
    assert.equal(calls, 1);
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

test('already required NanoGPT tier catalogue transports its declaration through a saved preset', async t => {
    const fixture = catalogueReasoningFixture(t, { preset: true, tier: 'flex' });
    const binding = captureChatProfile(fixture.directories, 'nano');
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    let catalogues = 0;
    let generations = 0;
    const options = { ...fixture.options, binding, fetch: async (url, request) => {
        if (request.method === 'GET') {
            catalogues++;
            assert.match(String(url), /\/models/);
            return new Response(JSON.stringify({ data: [{ id: fixture.model, reasoning_efforts: ['high', 'max'],
                subscription: { included: false }, supported_service_tiers: ['flex'] }] }));
        }
        generations++;
        assert.equal(JSON.parse(request.body).reasoning.effort, 'max');
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Tier reply.' } }] }));
    } };
    await assert.rejects(runChatProfile(options), /Low is not available/);
    assert.equal(catalogues, 1);
    assert.equal(generations, 0);
    assert.equal((await runChatProfile({ ...options, overridePayload: { reasoning_effort: 'max' } })).text, 'Tier reply.');
    assert.equal(catalogues, 2, 'one existing tier catalogue lookup per request, with no extra reasoning lookup');
    assert.equal(generations, 1);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
});

test('prepared quiet NanoGPT requests retain explicit metadata and reject Low after recovery without fetching', async t => {
    const fixture = catalogueReasoningFixture(t);
    const binding = captureChatProfile(fixture.directories, 'nano');
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'test.profile', submissionKey: 'nano-prepared', intent: {} }).job;
    const options = { ...fixture.options, binding, generationType: 'quiet',
        overridePayload: { reasoning_effort: 'low', model_sampler_metadata: fixture.declaration },
        jobContext: { directories: fixture.directories, job, signal: new AbortController().signal },
        fetch: () => assert.fail('A known unsupported prepared request must not contact the provider') };
    await assert.rejects(runChatProfile({ ...options, onProviderStep: () => { throw new Error('Owned stop before dispatch'); } }), /Owned stop/);
    await assert.rejects(runChatProfile(options), /Low is not available/);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
});

test('metadata-free default-tier quiet NanoGPT profiles retain legacy Low without adding catalogue requests', async t => {
    const fixture = catalogueReasoningFixture(t);
    const binding = captureChatProfile(fixture.directories, 'nano');
    let calls = 0;
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const result = await runChatProfile({ ...fixture.options, binding, generationType: 'quiet', fetch: async (_url, request) => {
        calls++;
        assert.equal(String(request.method).toUpperCase(), 'POST');
        const payload = JSON.parse(request.body);
        assert.equal(payload.reasoning.effort, 'low');
        assert.equal(payload.model_sampler_metadata, undefined);
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Legacy reply.' } }] }));
    } });
    assert.equal(result.text, 'Legacy reply.');
    assert.equal(calls, 1);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

for (const route of ['active', 'preset', 'quiet', 'late tier', 'preset tier']) test(`NanoGPT ${route} sampling uses the final pin before filtering and on recovery`, async t => {
    const preset = route.includes('preset');
    const tier = route.includes('tier');
    const fixture = catalogueReasoningFixture(t, { model: samplerModel, preset, tier: route === 'preset tier' ? 'flex' : 'default' });
    Object.assign(fixture.settings.oai_settings, nanoControls(false));
    fixture.save();
    const binding = route === 'active'
        ? captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 })
        : captureChatProfile(fixture.directories, 'nano');
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const wire = catalogueTransport(() => Response.json({ data: [{ ...detailedModel(), supported_service_tiers: ['flex'] }] }));
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'test.profile', submissionKey: 'nano-samplers', intent: {} }).job;
    const options = { ...fixture.options, binding: { ...binding, kind: binding.kind || 'profile', temperature: 1.2 },
        jobContext: { directories: fixture.directories, job, signal: new AbortController().signal },
        overridePayload: { nanogpt_allowed_providers: ['chutes'], reasoning_effort: 'high',
            ...(tier ? { service_tier: 'flex' } : { model_sampler_metadata: samplerEvidence().metadata }),
            ...(!preset && route !== 'active' ? { top_k: 40 } : {}) },
        fetch: wire.fetch };
    await assert.rejects(runChatProfile({ ...options, onProviderStep: () => { throw new Error('Paused before dispatch'); } }), /Paused before dispatch/);
    assert.equal(wire.bodies.length, 0);
    assert.equal(wire.lookups, Number(tier));
    await runChatProfile(options);
    assert.equal(wire.lookups, Number(tier));
    assert.equal(wire.bodies.length, 1);
    const [body] = wire.bodies;
    assert.equal(body.top_k, 17);
    assert.equal(body.temperature, undefined);
    assert.equal(body.model_sampler_metadata, undefined);
    assert.deepEqual(body.provider.only, ['chutes']);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

for (const preset of [false, true]) test(`NanoGPT ${preset ? 'preset' : 'active'} keeps tier samplers with a reasoning-only override`, async t => {
    const fixture = catalogueReasoningFixture(t, { model: samplerModel, preset, tier: 'flex' });
    Object.assign(fixture.settings.oai_settings, nanoControls(false), { nanogpt_service_tier: 'flex' });
    fixture.save();
    const binding = preset
        ? { ...captureChatProfile(fixture.directories, 'nano'), kind: 'profile', temperature: 1.2 }
        : captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 });
    const wire = catalogueTransport(() => Response.json({ data: [{ ...detailedModel(), supported_service_tiers: ['flex'], reasoning_efforts: ['low'] }] }));
    const metadata = { source: 'nanogpt', model: samplerModel, reasoning_efforts: ['high'] };
    await runChatProfile({ ...fixture.options, binding, fetch: wire.fetch,
        overridePayload: { nanogpt_allowed_providers: ['chutes'], reasoning_effort: 'high', model_sampler_metadata: metadata,
            ...(!preset ? { temperature: 1.2 } : {}) } });
    assert.equal(wire.lookups, 1);
    assert.equal(wire.bodies.length, 1);
    const [body] = wire.bodies;
    assert.deepEqual({ top_k: body.top_k, temperature: body.temperature }, { top_k: 17, temperature: undefined });
    assert.equal(body.reasoning.effort, 'high');
    assert.equal(body.service_tier, 'flex');
    assert.deepEqual(body.provider.only, ['chutes']);
    assert.equal(body.model_sampler_metadata, undefined);
    assert.deepEqual(metadata, { source: 'nanogpt', model: samplerModel, reasoning_efforts: ['high'] });
});

test('quiet NanoGPT tier sampling leaves the existing reasoning policy alone', async t => {
    const fixture = catalogueReasoningFixture(t, { model: samplerModel, tier: 'flex' });
    const binding = captureChatProfile(fixture.directories, 'nano');
    const wire = catalogueTransport(() => Response.json({ data: [{ ...detailedModel(), supported_service_tiers: ['flex'] }] }));
    await runChatProfile({ ...fixture.options, binding, overridePayload: { temperature: 1 }, fetch: wire.fetch });
    assert.equal(wire.lookups, 1);
    assert.equal(wire.bodies[0].temperature, undefined);
    assert.equal(wire.bodies[0].reasoning.effort, 'low');
});

test('NanoGPT active capture checks key, route, exact model and source, without changing old or saved bindings', t => {
    const fixture = catalogueReasoningFixture(t, { model: samplerModel });
    Object.assign(fixture.settings.oai_settings, nanoControls());
    fixture.save();
    const capture = samplerEvidence => captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7, samplerEvidence });
    const old = capture();
    const evidence = samplerEvidence();
    for (const mismatch of [{ secret_id: 'stale' }, { model: 'unrelated' }, { source: 'other' }, { allowed: [] }, { ignored: ['other'] }]) {
        assert.deepEqual(capture({ ...evidence, ...mismatch }), old);
    }
    assert.deepEqual(capture({ ...evidence, metadata: { ...evidence.metadata, secret_id: 'private', reasoning_efforts: ['low'], subscription: true } }),
        { ...old, samplerMetadata: evidence.metadata });
    const named = captureGenerationBinding(fixture.directories, { kind: 'profile', profileId: 'nano' }, { settingsRevision: 7, samplerEvidence: evidence });
    assert.equal(named.samplerMetadata, undefined);
});

function nativeGroqFixture(t, { preset = false } = {}) {
    const fixture = catalogueReasoningFixture(t, { preset });
    const model = 'openai/gpt-oss-20b';
    Object.assign(fixture.profile, { id: 'groq', api: 'groq', model, 'secret-id': 'groq-fixture-key', 'reasoning-effort': 'high' });
    Object.assign(fixture.settings, { active_generation: { api: 'openai', source: 'groq', model },
        oai_settings: { chat_completion_source: 'groq', groq_model: model, reasoning_effort: 'high',
            temp_openai: 1, top_p_openai: 1, n: 1 } });
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_groq: [
        { id: 'groq-fixture-key', value: 'groq-fixture-not-a-real-key', active: true },
    ] }));
    if (preset) fs.writeFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), JSON.stringify({ reasoning_effort: 'high' }));
    fixture.save();
    return fixture;
}

for (const preset of [false, true]) test(`metadata-free native Groq ${preset ? 'preset' : 'quiet'} validates the final effort without a catalogue`, async t => {
    const fixture = nativeGroqFixture(t, { preset });
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const binding = captureChatProfile(fixture.directories, 'groq');
    let calls = 0;
    const options = { ...fixture.options, binding, generationType: 'quiet', fetch: async (url, request) => {
        calls++;
        assert.equal(String(url), 'https://api.groq.com/openai/v1/chat/completions');
        assert.equal(JSON.parse(request.body).reasoning_effort, 'high');
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Native reply.' } }] }));
    } };
    const result = await runChatProfile(options);
    assert.equal(result.text, 'Native reply.');
    assert.equal(result.generation.reasoning_effort, 'high');
    await assert.rejects(runChatProfile({ ...options, overridePayload: { reasoning_effort: 'max' } }), /not available/);
    assert.equal(calls, 1);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

test('prepared metadata-free Groq quiet request rejects an unavailable effort after replay', async t => {
    const fixture = nativeGroqFixture(t);
    const binding = captureChatProfile(fixture.directories, 'groq');
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'test.profile', submissionKey: 'groq-prepared', intent: {} }).job;
    const options = { ...fixture.options, binding, generationType: 'quiet', overridePayload: { reasoning_effort: 'max' },
        jobContext: { directories: fixture.directories, job, signal: new AbortController().signal },
        fetch: () => assert.fail('An unavailable prepared request must not reach inference') };
    await assert.rejects(runChatProfile({ ...options, onProviderStep: () => { throw new Error('Owned stop before dispatch'); } }), /Owned stop/);
    await assert.rejects(runChatProfile(options), /not available/);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

test('metadata-free captured active Groq rejects an unavailable effort before dispatch', async t => {
    const fixture = nativeGroqFixture(t);
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 });
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const options = { ...fixture.options, binding, overridePayload: { reasoning_effort: 'max' },
        fetch: () => assert.fail('An unavailable effort must not reach inference') };
    await assert.rejects(runChatProfile(options), /not available/);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

test('Nano thinking omits known-invalid None while an unknown model keeps an explicit override', async t => {
    const fixture = catalogueReasoningFixture(t);
    for (const scenario of [
        { name: 'local None over profile High', kind: 'profile', local: 'none', profile: 'high', active: 'high' },
        { name: 'inherited profile None', kind: 'profile', local: '', profile: 'none', active: 'high' },
        { name: 'inherited active None', kind: 'active', local: '', profile: 'high', active: 'none' },
        { name: 'unknown Nano model local None', kind: 'profile', local: 'none', profile: 'high', active: 'high', unknown: true },
    ]) {
        const model = scenario.unknown ? 'fixture/model:thinkingish' : 'fixture/model:thinking';
        fixture.profile.model = model;
        fixture.profile['reasoning-effort'] = scenario.profile;
        fixture.settings.active_generation.model = model;
        fixture.settings.oai_settings.nanogpt_model = model;
        fixture.settings.oai_settings.reasoning_effort = scenario.active;
        fixture.save();
        const bodies = [];
        const generate = async effort => {
            const binding = captureGenerationBinding(fixture.directories, scenario.kind === 'active'
                ? { kind: 'active' } : { kind: 'profile', profileId: 'nano' }, { settingsRevision: 7 });
            const material = resolveGenerationProfile(fixture.directories, binding);
            assert.equal(material.active.model_sampler_metadata, undefined, 'this interaction has no cached declaration');
            const overridePayload = effort ? { reasoning_effort: effort } : {};
            await runChatProfile({ ...fixture.options, binding, overridePayload, maxTokens: 32768,
                rawOptions: scenario.kind === 'profile' ? { includePreset: false } : {}, fetch: async (_url, request) => {
                    assert.equal(String(request.method).toUpperCase(), 'POST', 'no catalogue request is added');
                    bodies.push(JSON.parse(request.body));
                    return new Response(JSON.stringify({ choices: [{ message: { content: 'Fixture reply.' } }] }));
                } });
        };
        const saved = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
        await generate(scenario.local);
        assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), saved, scenario.name);
        delete fixture.profile['reasoning-effort'];
        delete fixture.settings.oai_settings.reasoning_effort;
        fixture.save();
        await generate('');
        assert.equal(bodies.length, 2, scenario.name);
        assert.equal(bodies[0].max_tokens, 32768, scenario.name);
        if (scenario.unknown) {
            assert.equal(bodies[0].reasoning.effort, 'none', scenario.name);
            assert.equal(bodies[1].reasoning?.effort, undefined, scenario.name);
        } else {
            assert.deepEqual(bodies[0], bodies[1], `${scenario.name} must match the absent-effort provider body`);
            assert.equal(bodies[0].reasoning?.effort, undefined, scenario.name);
            assert.notEqual(bodies[0].reasoning?.enabled, false, scenario.name);
            assert.notEqual(bodies[0].thinking?.type, 'disabled', scenario.name);
        }
    }
});

for (const scenario of [
    { name: 'active None', active: true, activeEffort: 'none' },
    { name: 'profile None over preset High', profileEffort: 'none', presetEffort: 'high' },
    { name: 'preset None fallback', presetEffort: 'none' },
    { name: 'explicit raw None over profile High', profileEffort: 'high', presetEffort: 'high', overrideEffort: 'none' },
    { name: 'profile High over preset None', profileEffort: 'high', presetEffort: 'none', expected: 'high' },
    { name: 'explicit High over profile None', profileEffort: 'none', presetEffort: 'none', overrideEffort: 'high', expected: 'high' },
]) test(`known native None suppression preserves ${scenario.name} precedence and saved bytes`, async t => {
    const fixture = nativeGroqFixture(t, { preset: !scenario.active });
    fixture.settings.oai_settings.reasoning_effort = scenario.activeEffort ?? 'max';
    fixture.profile['request-reasoning'] = false;
    if (scenario.profileEffort === undefined) delete fixture.profile['reasoning-effort'];
    else fixture.profile['reasoning-effort'] = scenario.profileEffort;
    const presetPath = scenario.active ? null : path.join(fixture.directories.openAI_Settings, 'reasoning.json');
    if (presetPath) fs.writeFileSync(presetPath, JSON.stringify({ reasoning_effort: scenario.presetEffort, temperature: 0.35 }));
    fixture.save();
    const settingsPath = path.join(fixture.root, 'settings.json');
    const settingsBytes = fs.readFileSync(settingsPath);
    const presetBytes = presetPath ? fs.readFileSync(presetPath) : null;
    const binding = scenario.active
        ? captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 })
        : captureChatProfile(fixture.directories, 'groq');
    let calls = 0;
    const result = await runChatProfile({ ...fixture.options, binding,
        overridePayload: scenario.overrideEffort === undefined ? {} : { reasoning_effort: scenario.overrideEffort },
        fetch: async (url, request) => {
            calls++;
            assert.equal(String(url), 'https://api.groq.com/openai/v1/chat/completions');
            const body = JSON.parse(request.body);
            if (scenario.expected) assert.equal(body.reasoning_effort, scenario.expected);
            else assert.equal(Object.hasOwn(body, 'reasoning_effort'), false);
            assert.equal(Object.hasOwn(body, 'reasoning'), false);
            assert.equal(body.max_tokens, 128);
            assert.equal(body.stream, false);
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Preserved reply.' } }] }));
        } });
    assert.equal(result.text, 'Preserved reply.');
    assert.equal(calls, 1);
    assert.deepEqual(fs.readFileSync(settingsPath), settingsBytes);
    if (presetPath) assert.deepEqual(fs.readFileSync(presetPath), presetBytes);
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
});

function futureGroqFixture(t, { preset = false } = {}) {
    const fixture = nativeGroqFixture(t, { preset });
    const model = 'future-neutral-model';
    fixture.profile.model = model;
    fixture.profile['reasoning-effort'] = 'none';
    fixture.settings.active_generation.model = model;
    fixture.settings.oai_settings.groq_model = model;
    fixture.settings.oai_settings.reasoning_effort = 'none';
    if (preset) fs.writeFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), JSON.stringify({ reasoning_effort: 'none' }));
    fixture.save();
    return fixture;
}

for (const preset of [false, true]) test(`unlisted native Groq ${preset ? 'preset' : 'quiet'} retains None and explicit Minimum without discovery`, async t => {
    const fixture = futureGroqFixture(t, { preset });
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const binding = captureChatProfile(fixture.directories, 'groq');
    const efforts = [];
    const options = { ...fixture.options, binding, generationType: 'quiet', fetch: async (url, request) => {
        assert.equal(String(url), 'https://api.groq.com/openai/v1/chat/completions');
        efforts.push(JSON.parse(request.body).reasoning_effort);
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Future reply.' } }] }));
    } };
    await runChatProfile(options);
    await runChatProfile({ ...options, overridePayload: { reasoning_effort: 'min' } });
    assert.deepEqual(efforts, ['none', 'low']);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

test('captured active future Groq preserves explicit None without a catalogue', async t => {
    const fixture = futureGroqFixture(t);
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 });
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    let calls = 0;
    await runChatProfile({ ...fixture.options, binding, fetch: async (url, request) => {
        calls++;
        assert.equal(String(url), 'https://api.groq.com/openai/v1/chat/completions');
        assert.equal(JSON.parse(request.body).reasoning_effort, 'none');
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Future reply.' } }] }));
    } });
    assert.equal(calls, 1);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

test('prepared future Groq replay retains a deliberate Minimum', async t => {
    const fixture = futureGroqFixture(t);
    const binding = captureChatProfile(fixture.directories, 'groq');
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'test.profile', submissionKey: 'future-groq-prepared', intent: {} }).job;
    let calls = 0;
    const options = { ...fixture.options, binding, generationType: 'quiet', overridePayload: { reasoning_effort: 'min' },
        jobContext: { directories: fixture.directories, job, signal: new AbortController().signal },
        fetch: async (url, request) => {
            calls++;
            assert.equal(String(url), 'https://api.groq.com/openai/v1/chat/completions');
            assert.equal(JSON.parse(request.body).reasoning_effort, 'low');
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Replay reply.' } }] }));
        } };
    await assert.rejects(runChatProfile({ ...options, onProviderStep: () => { throw new Error('Owned stop before dispatch'); } }), /Owned stop/);
    assert.equal((await runChatProfile(options)).text, 'Replay reply.');
    assert.equal(calls, 1);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

function openRouterReasoningFixture(t, { preset = false, activeMetadata = false } = {}) {
    const fixture = catalogueReasoningFixture(t, { preset });
    const model = 'example/model:free';
    const declaration = { source: 'openrouter', model, reasoning: { mandatory: true } };
    Object.assign(fixture.profile, { id: 'openrouter', api: 'openrouter', model, 'secret-id': 'router-fixture-key', 'reasoning-effort': 'low' });
    Object.assign(fixture.settings, { _settingsRevision: 7, main_api: 'openai',
        active_generation: { api: 'openai', source: 'openrouter', model },
        oai_settings: { chat_completion_source: 'openrouter', openrouter_model: model, reasoning_effort: 'low',
            temp_openai: 1, top_p_openai: 1, n: 1, ...(activeMetadata ? { model_sampler_metadata: declaration } : {}) } });
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_openrouter: [
        { id: 'router-fixture-key', value: 'router-fixture-not-a-real-key', active: true },
    ] }));
    if (preset) fs.writeFileSync(path.join(fixture.directories.openAI_Settings, 'reasoning.json'), JSON.stringify({ reasoning_effort: 'low' }));
    fixture.save();
    return { ...fixture, model, declaration };
}

for (const preset of [false, true]) test(`saved OpenRouter ${preset ? 'preset' : 'quiet no-preset'} keeps stored Low but omits it for a known no-selector model`, async t => {
    const fixture = openRouterReasoningFixture(t, { preset });
    const binding = captureChatProfile(fixture.directories, 'openrouter');
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    let calls = 0;
    const options = { ...fixture.options, binding, generationType: 'quiet', overridePayload: { model_sampler_metadata: fixture.declaration },
        fetch: async (_url, request) => {
            calls++;
            assert.equal(String(request.method).toUpperCase(), 'POST');
            const body = JSON.parse(request.body);
            assert.equal(body.reasoning.effort, undefined);
            assert.equal(body.model_sampler_metadata, undefined);
            assert.equal(body.__connectionProfileRequestFields, undefined);
            return new Response(JSON.stringify({ choices: [{ message: { content: 'No selector reply.' } }] }));
        } };
    const result = await runChatProfile(options);
    assert.equal(result.text, 'No selector reply.');
    assert.equal(Object.hasOwn(result.generation, 'reasoning_effort'), false);
    assert.equal(calls, 1, 'no additional catalogue request');
    await assert.rejects(runChatProfile({ ...options, overridePayload: { ...options.overridePayload, reasoning_effort: 'high' } }), /Remove the effort override/);
    assert.equal(calls, 1, 'explicit override is rejected before dispatch');
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

test('captured active OpenRouter no-selector request omits the saved effort, while metadata-free quiet profiles retain it', async t => {
    const fixture = openRouterReasoningFixture(t, { activeMetadata: true });
    const active = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 7 });
    const saved = captureChatProfile(fixture.directories, 'openrouter');
    const before = fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8');
    const efforts = [];
    const options = { ...fixture.options, fetch: async (_url, request) => {
        assert.equal(String(request.method).toUpperCase(), 'POST');
        efforts.push(JSON.parse(request.body).reasoning.effort);
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Profile reply.' } }] }));
    } };
    await runChatProfile({ ...options, binding: active });
    await runChatProfile({ ...options, binding: saved, generationType: 'quiet' });
    assert.deepEqual(efforts, [undefined, 'low']);
    assert.equal(fs.readFileSync(path.join(fixture.root, 'settings.json'), 'utf8'), before);
});

test('saved OpenRouter preset retains a declared literal None through request construction', async t => {
    const fixture = openRouterReasoningFixture(t, { preset: true });
    fixture.profile['reasoning-effort'] = 'none';
    fixture.save();
    const binding = captureChatProfile(fixture.directories, 'openrouter');
    const declaration = { ...fixture.declaration, reasoning: { supported_efforts: ['none', 'high'] } };
    let calls = 0;
    const result = await runChatProfile({ ...fixture.options, binding, overridePayload: { model_sampler_metadata: declaration }, fetch: async (_url, request) => {
        calls++;
        assert.equal(JSON.parse(request.body).reasoning.effort, 'none');
        return new Response(JSON.stringify({ choices: [{ message: { content: 'None reply.' } }] }));
    } });
    assert.equal(result.text, 'None reply.');
    assert.equal(calls, 1);
});

test('acknowledged Kobold uses the saved endpoint and samplers exactly once', async t => {
    const fixture = textFixture(t);
    const previous = process.env.SILLYTAVERN_REQUESTOVERRIDES;
    process.env.SILLYTAVERN_REQUESTOVERRIDES = JSON.stringify([{ hosts: ['127.0.0.1:6000'], headers: { Authorization: 'Bearer unbound-key' } }]);
    t.after(() => { if (previous === undefined) delete process.env.SILLYTAVERN_REQUESTOVERRIDES; else process.env.SILLYTAVERN_REQUESTOVERRIDES = previous; });
    fixture.settings._settingsRevision = 41;
    fixture.settings.main_api = 'kobold';
    fixture.settings.active_generation = { api: 'kobold' };
    fixture.settings.kai_settings = { api_server: 'http://127.0.0.1:6000/api', preset_settings: 'gui' };
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 41 });
    assert.equal(binding.backend, 'kobold');
    assertActivePreferenceStability(fixture, binding);
    let calls = 0;
    const options = { context: { owner: 'tester', directories: fixture.directories }, binding,
        messages: [{ role: 'user', content: 'Hello' }], maxTokens: 73, userName: 'Sam', characterName: 'Ada',
        fetch: async (url, request) => {
            calls++;
            assert.equal(url, 'http://127.0.0.1:6000/api/v1/generate');
            assert.equal(request.headers.Authorization, undefined);
            const body = JSON.parse(request.body);
            assert.equal(body.max_length, 73);
            assert.equal(body.max_context_length, 8192);
            assert.match(body.prompt, /Sam: Hello/);
            return new Response(JSON.stringify({ results: [{ text: 'Ada: Done' }] }));
        } };
    assert.equal((await runChatProfile(options)).text, 'Done');
    assert.equal(calls, 1);
    fixture.settings.kai_settings.api_server = 'http://127.0.0.1:7000/api'; fixture.save();
    await assert.rejects(runChatProfile(options), /changed/);
    assert.equal(calls, 1);
    fixture.settings.kai_settings.api_server = 'http://127.0.0.1:6000/api'; fixture.save();
    await assert.rejects(runChatProfile({ ...options, stream: true }), /cannot save safely for a Roleplay reply/);
    assert.equal(calls, 1);
});

test('acknowledged NovelAI uses its saved model, server-side token and clean reply', async t => {
    const fixture = textFixture(t);
    fixture.settings._settingsRevision = 42;
    fixture.settings.main_api = 'novel';
    fixture.settings.active_generation = { api: 'novel' };
    fixture.settings.nai_settings = { model_novel: 'fixture-model', preset_settings_novel: 'gui', temperature: 1,
        min_length: 1, tail_free_sampling: 0.975, repetition_penalty: 2.25, repetition_penalty_range: 2048,
        repetition_penalty_slope: 0.09, repetition_penalty_frequency: 0, repetition_penalty_presence: 0.005,
        top_a: 0.08, top_p: 0.75, top_k: 10, min_p: 0, math1_temp: 1, math1_quad: 0,
        math1_quad_entropy_scale: 0, typical_p: 0.975, banned_tokens: '', logit_bias: [], order: [1, 5, 0, 2, 3, 4] };
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_novel: [{ id: 'selected', value: 'private-token', active: true }] }));
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 42 });
    assert.equal(binding.backend, 'novel');
    assertActivePreferenceStability(fixture, binding);
    let calls = 0;
    const options = { context: { owner: 'tester', directories: fixture.directories }, binding,
        messages: [{ role: 'user', content: 'Hello' }], maxTokens: 73, userName: 'Sam', characterName: 'Ada',
        fetch: async (url, request) => {
            calls++;
            assert.equal(url, 'https://api.novelai.net/ai/generate');
            assert.equal(request.headers.Authorization, 'Bearer private-token');
            const body = JSON.parse(request.body);
            assert.equal(body.model, 'fixture-model');
            assert.equal(body.parameters.max_length, 73);
            assert.ok(['temperature', 'top_k', 'repetition_penalty', 'tail_free_sampling']
                .every(name => Number.isFinite(body.parameters[name])));
            assert.match(body.input, /Sam: Hello/);
            return new Response(JSON.stringify({ output: 'Ada: Done' }));
        } };
    assert.equal((await runChatProfile(options)).text, 'Done');
    assert.equal(calls, 1);
    await assert.rejects(runChatProfile({ ...options, fetch: async () => new Response(JSON.stringify({ output: '' })) }), /The model sent an empty reply/);
    fixture.settings.nai_settings.temperature = 2; fixture.save();
    await assert.rejects(runChatProfile(options), /changed/);
    assert.equal(calls, 1);
    fixture.settings.nai_settings.temperature = 1; fixture.save();
    await assert.rejects(runChatProfile({ ...options, stream: true }), /cannot save safely for a Roleplay reply/);
    assert.equal(calls, 1);
    fixture.settings.nai_settings.model_novel = 'kayra'; fixture.save();
    const kayra = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 42 });
    for (const [tier, expected] of [[3, 250], [1, 150]]) {
        let statusCalls = 0;
        let generationCalls = 0;
        const result = await runChatProfile({ ...options, binding: kayra, maxTokens: 300, fetch: async (url, request) => {
            assert.equal(request.headers.Authorization, 'Bearer private-token');
            if (url.endsWith('/user/subscription')) {
                statusCalls++;
                assert.equal(request.method, 'GET');
                return new Response(JSON.stringify({ tier }));
            }
            generationCalls++;
            assert.equal(url, 'https://text.novelai.net/ai/generate');
            assert.equal(JSON.parse(request.body).parameters.max_length, expected);
            return new Response(JSON.stringify({ output: 'Ada: Done' }));
        } });
        assert.equal(result.text, 'Done');
        assert.equal(statusCalls, 1);
        assert.equal(generationCalls, 1);
    }
    let generationCalls = 0;
    await assert.rejects(runChatProfile({ ...options, binding: kayra, maxTokens: 300, fetch: async url => {
        if (url.endsWith('/user/subscription')) return new Response(JSON.stringify({ tier: null }));
        generationCalls++;
        return new Response(JSON.stringify({ output: 'unexpected' }));
    } }), /account tier/);
    assert.equal(generationCalls, 0);
    delete fixture.settings.nai_settings.top_k; fixture.save();
    assert.throws(() => captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 42 }), /complete NovelAI/);
});

test('acknowledged Horde saves its task ID before polling and never submits it twice', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 43, main_api: 'koboldhorde',
        active_generation: { api: 'koboldhorde' },
        kai_settings: { preset_settings: 'gui', rep_pen: 1, rep_pen_range: 0, rep_pen_slope: 0.9, temp: 1,
            tfs: 1, top_a: 1, top_k: 0, top_p: 1, min_p: 0, typical: 1, sampler_order: [0, 1, 2] },
        horde_settings: { models: ['test-worker'], trusted_workers_only: true } });
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_horde: [{ id: 'selected', value: 'horde-private', active: true }] }));
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 43 });
    assertActivePreferenceStability(fixture, binding);
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'roleplay.reply', submissionKey: 'horde-bound', intent: {} }).job;
    setJobState(fixture.directories, job.id, 'running');
    let submits = 0;
    let polls = 0;
    const options = { context: { owner: 'tester', directories: fixture.directories }, binding, jobContext: {
        job, directories: fixture.directories, signal: new AbortController().signal },
    messages: [{ role: 'user', content: 'Hello' }], maxTokens: 73, userName: 'Sam', characterName: 'Ada',
    fetch: async (url, request) => {
        if (String(url).endsWith('/async')) {
            submits++;
            assert.equal(request.headers.apikey, 'horde-private');
            const body = JSON.parse(request.body);
            assert.deepEqual(body.models, ['test-worker']);
            assert.equal(body.params.max_length, 73);
            assert.equal(body.params.prompt, undefined);
            return new Response(JSON.stringify({ id: 'known-task' }));
        }
        polls++;
        assert.ok(String(url).endsWith('/known-task'));
        if (polls <= 3) throw new Error('Polling connection dropped');
        return new Response(JSON.stringify({ done: true, generations: [{ text: 'Ada: Done' }] }));
    } };
    await assert.rejects(runChatProfile(options), { message: 'The model provider could not complete the reply (HTTP 500).', status: 502 });
    assert.equal(submits, 1);
    assert.equal(polls, 3);
    assert.equal(getJob(fixture.directories, job.id).recoverability, 'resumable');
    markProviderUncertain(fixture.directories, job.id, { step: getJob(fixture.directories, job.id).resume });
    assert.equal(getJob(fixture.directories, job.id).recoverability, 'unknown-outcome');
    assert.ok(recoverJobs(fixture.directories).recoverable.some(item => item.id === job.id));
    fixture.settings.horde_settings.models = ['another-worker']; fixture.save();
    assert.equal((await runChatProfile(options)).text, 'Done');
    assert.equal(submits, 1);
    assert.equal(polls, 4);
    assert.equal((await runChatProfile(options)).text, 'Done');
    assert.equal(submits, 1);
    const artifacts = path.join(fixture.root, 'jobs', 'artifacts');
    for (const entry of fs.readdirSync(artifacts, { recursive: true })) {
        const filename = path.join(artifacts, entry);
        if (fs.statSync(filename).isFile()) assert.doesNotMatch(fs.readFileSync(filename, 'utf8'), /horde-private/);
    }
    fixture.settings.horde_settings.models = ['test-worker']; fixture.save();
    const unknown = acceptJob(fixture.directories, { owner: 'tester', type: 'roleplay.reply', submissionKey: 'horde-unknown', intent: {} }).job;
    setJobState(fixture.directories, unknown.id, 'running');
    await assert.rejects(runChatProfile({ ...options, jobContext: { ...options.jobContext, job: unknown },
        fetch: async () => { submits++; throw new Error('Task acceptance is unknown'); } }), /The model provider could not complete the reply \(HTTP 502\)/);
    assert.equal(getJob(fixture.directories, unknown.id).recoverability, 'unknown-outcome');
    assert.ok(!recoverJobs(fixture.directories).recoverable.some(item => item.id === unknown.id));
    assert.equal(getJob(fixture.directories, unknown.id).state, 'interrupted');
});

test('Horde GUI mode uses worker defaults and malformed Kobold samplers refuse before dispatch', async t => {
    const fixture = textFixture(t);
    fixture.settings._settingsRevision = 44;
    fixture.settings.main_api = 'koboldhorde';
    fixture.settings.active_generation = { api: 'koboldhorde' };
    fixture.settings.kai_settings = { preset_settings: 'gui' };
    fixture.settings.horde_settings = { models: ['test-worker'] };
    fixture.save();
    const horde = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 44 });
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'roleplay.reply', submissionKey: 'horde-gui', intent: {} }).job;
    const base = { context: { owner: 'tester', directories: fixture.directories }, messages: [{ role: 'user', content: 'Hello' }], maxTokens: 73 };
    let calls = 0;
    const result = await runChatProfile({ ...base, binding: horde, jobContext: { job, directories: fixture.directories, signal: new AbortController().signal },
        fetch: async (url, request) => {
            calls++;
            if (String(url).endsWith('/async')) {
                const body = JSON.parse(request.body);
                assert.deepEqual(body.params, { max_length: 73, max_context_length: 8192, n: 1,
                    frmtadsnsp: false, frmtrmblln: false, frmtrmspch: false, frmttriminc: false });
                return new Response(JSON.stringify({ id: 'gui-task' }));
            }
            return new Response(JSON.stringify({ done: true, generations: [{ text: 'Worker reply' }] }));
        } });
    assert.equal(result.text, 'Worker reply');
    assert.equal(calls, 2);

    fixture.settings.main_api = 'kobold';
    fixture.settings.active_generation = { api: 'kobold' };
    fixture.settings.kai_settings = { api_server: 'http://127.0.0.1:6000', preset_settings: '', temp: 'invalid' };
    fixture.save();
    const kobold = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 44 });
    await assert.rejects(runChatProfile({ ...base, binding: kobold, fetch: () => assert.fail('Malformed samplers must not reach a provider') }),
        /complete Kobold sampler controls/);
});

test('saved text Meower requests omit sampler and instruct formatting together', async t => {
    const fixture = textFixture(t);
    fixture.settings.power_user.instruct = { ...instructSettings, enabled: true };
    fixture.settings.power_user.custom_stopping_strings = '["<stop>"]';
    const material = fixture.material();
    const request = await buildTextProfileRequest({ owner: 'tester', directories: fixture.directories }, material,
        [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Write posts' }], 100,
        { rawOptions: { includePreset: false, includeInstruct: false } });
    assert.equal(request.prompt, 'Rules\n\nWrite posts');
    assert.equal(request.temperature, undefined);
    assert.equal(request.stop, undefined);
    assert.equal(request.max_new_tokens, 100);
    assert.equal(request.api_server, 'http://127.0.0.1:5000');
});

/** Legacy active connections bind request formatting, not persona text, appearance or reply routing. */
function assertActivePreferenceStability(fixture, binding) {
    const original = fixture.settings.power_user.reply_generation_location;
    fixture.settings.power_user.reply_generation_location = 'browser';
    fixture.save();
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
    assertPersonaAndAppearanceStability(fixture, binding);
    fixture.settings.power_user.auto_swipe = true;
    fixture.save();
    assert.throws(() => resolveGenerationProfile(fixture.directories, binding), /changed/);
    delete fixture.settings.power_user.auto_swipe;
    fixture.settings.power_user.reply_generation_location = 'server';
    fixture.save();
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
    if (original === undefined) delete fixture.settings.power_user.reply_generation_location;
    else fixture.settings.power_user.reply_generation_location = original;
    fixture.save();
}

/** The browser saves persona edits and appearance while a server reply runs. */
function assertPersonaAndAppearanceStability(fixture, binding) {
    const power = fixture.settings.power_user;
    const saved = structuredClone(power);
    Object.assign(power, { persona_description: 'Edited during the reply', persona_descriptions: { 'user.png': { description: 'Edited' } },
        personas: { 'user.png': 'Me' }, default_persona: 'user.png', neconyan_shell_style: 'windows-98', theme: 'Other', chat_width: 70,
        sb_accent_profiles: [{ id: 'mint' }], movingUIState: { panel: 1 } });
    fixture.save();
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
    for (const key of Object.keys(power)) delete power[key];
    Object.assign(power, saved);
    fixture.save();
}

function textFixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-text-controls-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const profile = { id: 'text', mode: 'tc', api: 'llamacpp', model: 'fixture', 'api-url': 'http://127.0.0.1:5000' };
    const settings = { max_context: 8192, textgenerationwebui_settings: { ...providerSettings, banned_tokens: '', global_banned_tokens: '', logit_bias: [],
        send_banned_tokens: true, dry_sequence_breakers: '[]', negative_prompt: '' },
    power_user: { custom_stopping_strings: '[]' }, extension_settings: { connectionManager: { profiles: [profile] } } };
    const directories = { root };
    const save = () => fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    const capture = () => { save(); return captureChatProfile(directories, profile.id); };
    const material = () => resolveGenerationProfile(directories, capture());
    return { root, profile, settings, directories, save, capture, material };
}

test('a stored Meower chat effort stays inactive after switching to a text connection', async t => {
    const { meowerReasoningOverrides } = await import('../public/scripts/extensions/third-party/Neconyan-Hopper/src/core.js');
    const fixture = textFixture(t);
    const binding = { kind: 'profile', ...fixture.capture() };
    const material = resolveGenerationProfile(fixture.directories, binding);
    const overridePayload = meowerReasoningOverrides({ effort: 'xhigh', backend: binding.backend, profile: material.profile, preset: material.preset });
    assert.deepEqual(overridePayload, {});
    let calls = 0;
    await runChatProfile({ context: { owner: 'tester', directories: fixture.directories }, binding,
        messages: [{ role: 'user', content: 'Hello' }], maxTokens: 73, overridePayload, rawOptions: { includePreset: false, includeInstruct: false }, fetch: async (_url, request) => {
            calls++;
            const body = JSON.parse(request.body);
            assert.equal(body.reasoning_effort, undefined);
            assert.equal(body.reasoning, undefined);
            assert.equal(body.max_tokens, 73);
            assert.equal(body.max_new_tokens, 73);
            return new Response(JSON.stringify({ content: 'Text reply.' }));
        } });
    assert.equal(calls, 1);
});

for (const backend of ['chat', 'text']) test(`explicit saved-active ${backend} capture ignores the selected profile and preset`, async t => {
    const fixture = textFixture(t);
    const settings = fixture.settings;
    settings._settingsRevision = 17;
    settings.main_api = backend === 'text' ? 'textgenerationwebui' : 'openai';
    settings.active_generation = { api: settings.main_api, source: backend === 'text' ? 'llamacpp' : 'custom',
        model: 'active-model', serverUrl: 'http://127.0.0.1:6000' };
    settings.oai_settings = { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'active-model', temp_openai: 0.21, openai_max_tokens: 999,
        reverse_proxy: '', proxy_password: '' };
    settings.textgenerationwebui_settings.type = 'llamacpp';
    settings.textgenerationwebui_settings.temp = 0.21;
    settings.textgenerationwebui_settings.preset = 'missing-and-not-to-be-reloaded';
    settings.textgenerationwebui_settings.openrouter_service_tier = 'priority';
    settings.power_user.instruct = { ...instructSettings, enabled: true };
    settings.extension_settings.connectionManager.selectedProfile = 'wrong';
    settings.proxies = [{ name: 'Unselected', source: 'custom', url: 'https://unused.invalid', password: 'unused' }];
    fixture.profile.preset = 'missing';
    fixture.save();
    assert.throws(() => captureGenerationBinding(fixture.directories, { kind: 'active' }), /not acknowledged/);
    assert.throws(() => captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 16 }), /not acknowledged/);
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 17 });
    assert.equal(binding.kind, 'active');
    assert.equal(binding.profileId, undefined);
    assert.equal(binding.backend, backend);
    const material = resolveGenerationProfile(fixture.directories, binding);
    assert.equal(material.profile.model, 'active-model');
    assert.equal(material.preset, undefined);
    if (backend === 'text') {
        assert.equal(material.active.api_server, 'http://127.0.0.1:6000');
        assert.equal(material.active.temp, 0.21);
        assert.equal(material.instruct.enabled, true);
        assert.equal(material.active.openrouter_service_tier, 'priority');
    } else {
        const payload = await buildChatProfileRequest(fixture.directories, binding, [{ role: 'user', content: 'Hello' }], 73,
            async controls => ({ generate_data: { temperature: controls.temp_openai, max_tokens: controls.openai_max_tokens, custom_url: controls.custom_url } }));
        assert.equal(payload.temperature, 0.21);
        assert.equal(payload.max_tokens, 73);
        assert.equal(payload.custom_url, 'http://127.0.0.1:6000');
        assert.equal(payload.reverse_proxy, '');
        const effortPayload = await buildChatProfileRequest(fixture.directories, binding, [{ role: 'user', content: 'Hello' }], 73,
            async controls => ({ generate_data: { reasoning_effort: controls.reasoning_effort } }), { rawOptions: { reasoningEffort: 'none' } });
        assert.equal(effortPayload.reasoning_effort, 'none');
    }
    settings.extension_settings.connectionManager.selectedProfile = 'another-wrong-profile';
    fixture.save();
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
    // Reply routing is read before admission; changing it during a run must not
    // invalidate the accepted connection or its Agent work.
    settings.power_user.reply_generation_location = 'browser';
    fixture.save();
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
    settings.power_user.reply_generation_location = 'server';
    fixture.save();
    assert.equal(resolveGenerationProfile(fixture.directories, binding).fingerprint, binding.fingerprint);
    assertPersonaAndAppearanceStability(fixture, binding);
    settings.power_user.auto_swipe = true;
    fixture.save();
    assert.throws(() => resolveGenerationProfile(fixture.directories, binding), /changed/);
    delete settings.power_user.auto_swipe;
    settings.power_user.instruct.input_sequence = 'changed';
    fixture.save();
    assert.throws(() => resolveGenerationProfile(fixture.directories, binding), /changed/);
});

for (const backend of ['chat', 'text']) test(`saved-active ${backend} executes raw formatting and retains its cleaned result`, async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: backend === 'text' ? 'textgenerationwebui' : 'openai',
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'active-model', temp_openai: 0.21, openai_max_tokens: 999 } });
    fixture.settings.active_generation = { api: fixture.settings.main_api, source: backend === 'text' ? 'llamacpp' : 'custom', model: 'active-model', serverUrl: 'http://127.0.0.1:6000' };
    fixture.settings.textgenerationwebui_settings.type = 'llamacpp';
    fixture.settings.power_user = { instruct: structuredClone(instructSettings), context: { names_as_stop_strings: true }, custom_stopping_strings: '["<stop>"]', trim_spaces: true, auto_fix_generated_markdown: true };
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'roleplay.reply', submissionKey: 'active', intent: {} }).job;
    clearCustomCapabilityCache();
    let calls = 0;
    let catalogueReads = 0;
    const options = { context: { owner: 'tester', directories: fixture.directories }, binding, messages: promptMessages, maxTokens: 73,
        userName: 'Sam', characterName: 'Ada', macroEnvironment: { evaluate: value => value.replaceAll('{{char}}', 'Ada').replaceAll('{{user}}', 'Sam') },
        rawOptions: { systemPrompt: ' Story {{char}} ', prefill: ' {{user}} ', quietToLoud: true }, jobContext: { job, directories: fixture.directories, signal: new AbortController().signal },
        fetch: async (url, request) => {
            assert.ok(String(url).startsWith('http://127.0.0.1:6000/'));
            // A Custom chat job reads the endpoint's model list once to learn what the model accepts.
            if (!request?.body) {
                if (String(url).endsWith('/models')) catalogueReads++;
                return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'active-model' }] }), json: async () => ({ data: [{ id: 'active-model' }] }) };
            }
            calls++;
            const body = JSON.parse(request.body);
            if (backend === 'text') { assert.equal(body.prompt, expectedPrompts.raw); assert.ok(body.stop.includes('\nSam:')); }
            else assert.deepEqual(body.messages, expectedPrompts.chat);
            return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Ada: * hello *<sto' } }] }) };
        } };
    assert.equal((await runChatProfile(options)).text, '*hello*');
    fixture.settings.main_api = 'unsupported'; fixture.save();
    assert.equal((await runChatProfile(options)).text, '*hello*');
    assert.equal(calls, 1);
    assert.equal(catalogueReads, backend === 'chat' ? 1 : 0);
});

test('stock text destinations do not inherit an unrelated active URL', t => {
    const fixture = textFixture(t);
    const defaults = { mancer: 'https://neuro.mancer.tech', togetherai: 'https://api.together.xyz', infermaticai: 'https://api.totalgpt.ai',
        dreamgen: 'https://dreamgen.com', openrouter: 'https://openrouter.ai/api', featherless: 'https://api.featherless.ai/v1' };
    fixture.settings.textgenerationwebui_settings.api_server = 'https://wrong.invalid';
    for (const [source, url] of Object.entries(defaults)) {
        fixture.profile.api = source;
        fixture.profile['secret-id'] = 'selected';
        fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ [`api_key_${source}`]: [{ id: 'selected', value: 'private', active: true }] }));
        delete fixture.profile['api-url'];
        assert.equal(fixture.material().active.api_server, url);
        fixture.profile['api-url'] = 'https://explicit.invalid';
        assert.equal(fixture.material().active.api_server, 'https://explicit.invalid');
        fixture.profile.exclude = ['api-url'];
        assert.equal(fixture.material().active.api_server, url);
        delete fixture.profile.exclude;
    }
});

test('active Custom keeps saved authentication out of artefacts and enforces final limits', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'fixture-model' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture-model',
            temp_openai: 1, custom_include_headers: 'Authorization: Bearer header-private',
            custom_include_body: 'api_key: body-private\nmax_tokens: 9000' } });
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
    const job = acceptJob(fixture.directories, { owner: 'alice', type: 'roleplay.reply', submissionKey: 'custom-auth', intent: {} }).job;
    const options = { context: { owner: 'alice', directories: fixture.directories }, binding,
        messages: [{ role: 'user', content: 'Hi' }], maxTokens: 73, rawOptions: { temperature: 0 },
        jobContext: { job, directories: fixture.directories, signal: new AbortController().signal },
        fetch: async (_url, request) => {
            const body = JSON.parse(request.body);
            assert.equal(body.max_tokens, 73);
            assert.equal(body.temperature, 0);
            assert.equal(body.api_key, 'body-private');
            assert.equal(request.headers.Authorization, 'Bearer header-private');
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Reply' } }] }));
        } };
    assert.equal((await runChatProfile(options)).text, 'Reply');
    for (const entry of fs.readdirSync(path.join(fixture.root, 'jobs', 'artifacts'), { recursive: true })) {
        const filename = path.join(fixture.root, 'jobs', 'artifacts', entry);
        if (fs.statSync(filename).isFile()) assert.doesNotMatch(fs.readFileSync(filename, 'utf8'), /header-private|body-private/);
    }
    await assert.rejects(runChatProfile({ ...options, overridePayload: { custom_include_headers: 'Authorization: unsafe' } }), /Save authentication overrides/);
    fixture.settings.oai_settings.custom_url = 'http://user:private@localhost:6000'; fixture.save();
    assert.throws(() => captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }), /without embedded credentials/);
});

test('a saved Chat Completion request retains its bound structured-output controls', async t => {
    const fixture = textFixture(t);
    fixture.profile.mode = 'cc';
    fixture.profile.api = 'custom';
    fixture.profile.model = 'fixture';
    fixture.profile['api-url'] = 'http://127.0.0.1:6000';
    fixture.settings.oai_settings = { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000' };
    fixture.save();
    const binding = captureChatProfile(fixture.directories, fixture.profile.id);
    let calls = 0;
    const result = await runChatProfile({ context: { owner: 'alice', directories: fixture.directories }, binding,
        messages: [{ role: 'user', content: 'Reply as JSON' }], maxTokens: 73,
        rawOptions: { jsonSchema: { name: 'Reply', value: { type: 'object', properties: { text: { type: 'string' } } } } },
        fetch: async (_url, request) => {
            calls++;
            const body = JSON.parse(request.body);
            assert.ok(body.json_schema || body.response_format, 'the saved schema must reach the provider');
            return new Response(JSON.stringify({ choices: [{ message: { content: '{"text":"saved"}' } }] }));
        } });
    assert.equal(result.text, '{"text":"saved"}');
    assert.equal(calls, 1);
    await assert.rejects(runChatProfile({ context: { owner: 'alice', directories: fixture.directories }, binding,
        messages: [{ role: 'user', content: 'Hi' }], maxTokens: 73, rawOptions: { prefill: 'ignored' },
        fetch: async () => { calls++; throw new Error('Should not reach the provider.'); } }),
    /requires the acknowledged active connection/);
    assert.equal(calls, 1);
});

test('active provider extraction preserves native text blocks and schema responses', async t => {
    const fixture = textFixture(t);
    const cases = [
        ['cohere', { message: { content: [{ type: 'text', text: 'Cohere reply' }] } }, 'Cohere reply'],
        ['claude', { content: [{ type: 'thinking', thinking: 'Private thought' }, { type: 'text', text: 'First' }, { type: 'text', text: 'Second' }] }, 'First\n\nSecond'],
        ['mistralai', { choices: [{ message: { content: [{ type: 'text', text: 'Structured reply' }] } }] }, 'Structured reply'],
        ['custom', { choices: [], text: 'Fallback text' }, 'Fallback text'],
    ];
    for (const [source, response, expected] of cases) {
        Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
            active_generation: { api: 'openai', source, model: 'fixture-model' },
            oai_settings: { chat_completion_source: source, custom_url: 'http://127.0.0.1:6000', reverse_proxy: 'http://127.0.0.1:6000', proxy_password: 'private', openai_max_tokens: 999 } });
        fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ [`api_key_${source}`]: [{ id: 'selected', value: 'private', active: true }] }));
        fixture.save();
        const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
        const options = { context: { owner: 'alice', directories: fixture.directories }, binding,
            messages: [{ role: 'user', content: 'Hi' }], maxTokens: 73,
            fetch: async () => new Response(JSON.stringify(response)) };
        assert.equal((await runChatProfile(options)).text, expected, source);
        if (source === 'claude') {
            const object = { text: 'Character: * keep spaces *' };
            const result = await runChatProfile({ ...options, rawOptions: { jsonSchema: { name: 'answer', value: { type: 'object' } } },
                fetch: async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'answer', input: object }] })) });
            assert.deepEqual(JSON.parse(result.text), object);
        }
    }
});

test('active output transformations preserve scope, order and refusal before dispatch', async t => {
    const fixture = textFixture(t);
    const script = (findRegex, replaceString, extra = {}) => ({ findRegex, replaceString, placement: [2], ...extra });
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'fixture', regexPreset: { api: 'openai', name: 'Current' } },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture',
            extensions: { regex_scripts: [script('Beta', 'Gamma')] } } });
    Object.assign(fixture.settings.extension_settings, {
        regex: [script('(Alpha)', 'Beta'), script('Beta', 'Wrong', { markdownOnly: true }), script('Beta', 'Wrong', { disabled: true })],
        preset_allowed_regex: { openai: ['Current'] }, character_allowed_regex: ['ada.png'],
    });
    fixture.save();
    let calls = 0;
    const options = { context: { owner: 'alice', directories: fixture.directories },
        binding: captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }),
        messages: [{ role: 'user', content: 'Hi' }], maxTokens: 73,
        macroEnvironment: createMacroEnvironment({ extra: { characterAvatar: 'ada.png',
            character: { extensions: { regex_scripts: [script('Gamma', 'Final')] } } } }),
        // The model list is read without a body; count replies only.
        fetch: async (_url, init) => { if (init?.body) calls++; return new Response(JSON.stringify({ choices: [{ message: { content: 'Alpha' } }] })); },
    };
    assert.equal((await runChatProfile(options)).text, 'Final');
    assert.equal(calls, 1);
    await assert.rejects(runChatProfile({ ...options, fetch: async () => new Response(JSON.stringify({ choices: [{ message: { content: '' } }] })) }), /The model sent an empty reply/);
    await assert.rejects(runChatProfile({ ...options, macroEnvironment: undefined }), /captured character/);
    assert.equal(calls, 1);
    fixture.settings.extension_settings.regex.push(script('Final', '{{setvar::unsafe::1}}'));
    fixture.save();
    options.binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
    await assert.rejects(runChatProfile(options), { status: 409, message: /cannot run some macros/ });
    assert.equal(calls, 1);
    fixture.settings.extension_settings.disabledExtensions = ['regex']; fixture.save();
    assert.throws(() => resolveGenerationProfile(fixture.directories, options.binding), /changed/);
    options.binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
    assert.equal((await runChatProfile(options)).text, 'Alpha');
});

test('active output rules with captures and names run instead of refusing', async t => {
    const fixture = textFixture(t);
    const script = (findRegex, replaceString) => ({ findRegex, replaceString, placement: [2] });
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture' } });
    const capture = (...regex) => {
        fixture.settings.extension_settings.regex = regex;
        fixture.save();
        return captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
    };
    let calls = 0;
    const options = { context: { owner: 'alice', directories: fixture.directories }, binding: capture(script('/(Alpha)/', '[$1]')),
        messages: [{ role: 'user', content: 'Hi' }], maxTokens: 73, userName: 'Sam', macroEnvironment: createMacroEnvironment(),
        // The model list is read without a body; count replies only.
        fetch: async (_url, init) => { if (init?.body) calls++; return new Response(JSON.stringify({ choices: [{ message: { content: 'Alpha Omega' } }] })); },
    };
    assert.equal((await runChatProfile(options)).text, '[Alpha] Omega');
    assert.equal(calls, 1);
    options.binding = capture(script('/(Alpha)/', '$1 {{user}}'), script('/Omega/', '{{setvar::x::1}}'));
    await assert.rejects(runChatProfile(options), { status: 409, message: /cannot run some macros/ });
    assert.equal(calls, 1);
    assert.equal((await runChatProfile({ ...options, macroEnvironment: createMacroEnvironment({}, {}, { asTyped: true }) })).text, 'Alpha Sam Omega');
    assert.equal(calls, 2);
});

test('active Custom binds the selected endpoint key, including an existing keyless ID', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'typed-model' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'typed-model' },
        selected_custom_endpoint_preset: { name: 'Saved endpoint', secretId: 'endpoint-a', url: 'https://unused.invalid', model: 'wrong' } });
    fixture.save();
    for (const value of ['endpoint-key', '']) {
        fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_custom: [
            { id: 'endpoint-a', value, active: false }, { id: 'other-b', value: 'wrong-key', active: true },
        ] }));
        const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
        const payload = await buildChatProfileRequest(fixture.directories, binding, [{ role: 'user', content: 'Hello' }], 73,
            async settings => ({ generate_data: { custom_url: settings.custom_url } }));
        assert.equal(payload.secret_id, 'endpoint-a');
        assert.equal(payload.model, 'typed-model');
        await runTextGeneration({ context: { owner: 'alice', directories: fixture.directories }, backend: 'chat', payload,
            fetch: async (url, request) => {
                assert.equal(url, 'http://127.0.0.1:6000/chat/completions');
                assert.equal(request.headers.Authorization, value ? 'Bearer endpoint-key' : undefined);
                return new Response(JSON.stringify({ choices: [{ message: { content: 'Reply' } }] }));
            } });
    }
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_custom: [{ id: 'other-b', value: 'wrong-key', active: true }] }));
    assert.throws(() => captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }), /key.*unavailable/);
});

test('active OpenRouter preserves website-default model and provider quantisations', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'openrouter', model: null },
        oai_settings: { chat_completion_source: 'openrouter', openrouter_model: 'OR_Website', openrouter_quantizations: ['int4'] } });
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_openrouter: [{ id: 'selected', value: 'private', active: true }] }));
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
    const payload = await buildChatProfileRequest(fixture.directories, binding, [{ role: 'user', content: 'Hello' }], 73,
        async settings => ({ generate_data: { quantizations: settings.openrouter_quantizations } }));
    assert.equal(payload.model, null);
    await runTextGeneration({ context: { owner: 'alice', directories: fixture.directories }, backend: 'chat', payload,
        fetch: async (_url, request) => {
            const body = JSON.parse(request.body);
            assert.equal(body.model, null);
            assert.deepEqual(body.provider.quantizations, ['int4']);
            assert.equal(request.headers.Authorization, 'Bearer private');
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Reply' } }] }));
        } });
    fixture.settings.oai_settings.openrouter_model = 'some-model';
    fixture.save();
    assert.throws(() => captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }), /Save a model/);
});

test('an empty active text destination cannot become a hosted default', t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'textgenerationwebui',
        active_generation: { api: 'textgenerationwebui', source: 'openrouter', model: 'saved', serverUrl: '' } });
    fixture.settings.textgenerationwebui_settings.type = 'openrouter';
    fixture.save();
    assert.throws(() => captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }), /server URL/);
});

test('malformed saved instruct, stop and bias controls fail during capture', t => {
    const fixture = textFixture(t);
    fixture.profile['instruct-state'] = true;
    for (const invalid of [{ instruct: { stop_sequence: 7 } }, { instruct: { input_suffix: 7 } }, { context: { chat_start: 7 } }, { custom_stopping_strings: '[7]' }, { custom_stopping_strings: 'not JSON' }]) {
        fixture.settings.power_user = invalid;
        assert.throws(fixture.capture, error => error.status === 409);
    }
    fixture.settings.power_user = {};
    fixture.settings.textgenerationwebui_settings.logit_bias = [{ text: 'word', value: 'invalid' }];
    assert.throws(fixture.capture, error => error.status === 409);
});

test('active Azure rejects embedded credentials and text capture rejects invalid IDs or an empty Ollama model', t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'azure_openai', model: 'saved' },
        oai_settings: { chat_completion_source: 'azure_openai', azure_base_url: 'https://azure.invalid', azure_deployment_name: 'saved', azure_api_version: '2025-01-01' } });
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_azure_openai: [{ id: 'selected', value: 'private', active: true }] }));
    const capture = () => { fixture.save(); return captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }); };
    assert.equal(capture().kind, 'active');
    for (const field of ['azure_base_url', 'azure_deployment_name', 'azure_api_version']) {
        const saved = fixture.settings.oai_settings[field];
        delete fixture.settings.oai_settings[field];
        assert.throws(capture, /Azure/i);
        fixture.settings.oai_settings[field] = saved;
    }
    fixture.settings.oai_settings.azure_base_url = 'https://user:private@azure.invalid';
    assert.throws(capture, /embedded credentials/);
    fixture.settings.textgenerationwebui_settings.banned_tokens = '[oops]';
    assert.throws(fixture.capture, /token.*invalid/i);
    fixture.settings.textgenerationwebui_settings.banned_tokens = '';
    fixture.settings.textgenerationwebui_settings.logit_bias = [{ text: '[false]', value: 0 }];
    assert.throws(fixture.capture, /token.*invalid/i);
    fixture.settings.textgenerationwebui_settings.logit_bias = [{ text: '[{{user}}]', value: 0 }];
    assert.throws(fixture.capture, /token.*invalid/i);
    fixture.settings.textgenerationwebui_settings.logit_bias = [];
    fixture.profile.api = 'ollama'; fixture.profile.model = '';
    assert.throws(fixture.capture, /model/i);
    fixture.profile.api = 'llamacpp';
    assert.equal(fixture.capture().backend, 'text');
});

test('active capability checks cover indirect macros and refuse dynamic regex only when applicable', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'saved' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000' } });
    fixture.settings.power_user.experimental_macro_engine = true;
    const capture = () => { fixture.save(); return captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }); };
    let calls = 0;
    const options = { context: { owner: 'alice', directories: fixture.directories }, binding: capture(), maxTokens: 73,
        // The model list is read without a body; count replies only.
        macroEnvironment: createMacroEnvironment(), fetch: async (_url, init) => {
            if (init?.body) calls++; return new Response(JSON.stringify({ choices: [{ message: { content: '{"text":"User: * original *"}' } }] }));
        } };
    for (const content of ['{{if isMobile}}phone{{else}}desktop{{/if}}', '{{if::isMobile}}phone{{else}}desktop{{/if}}',
        '{{if {{reverse::eliboMsi}}}}phone{{else}}desktop{{/if}}', '{{if {{hasExtension::regex}}}}yes{{/if}}']) {
        await assert.rejects(runChatProfile({ ...options, messages: [{ role: 'user', content }] }), /not available|cannot.*server|requires.*browser/i);
    }
    assert.equal(calls, 0);
    for (const findRegex of ['<GROUP>', '<CHARIFNOTGROUP>']) {
        fixture.settings.extension_settings.regex = [{ findRegex, replaceString: 'replacement', substituteRegex: 1, placement: [2] }];
        options.binding = capture();
        await assert.rejects(runChatProfile({ ...options, messages: [{ role: 'user', content: 'hello' }] }), { status: 409, message: /cannot run some macros/ });
    }
    for (const replaceString of ['<USER>', '<GROUP>', '<CHARIFNOTGROUP>']) {
        fixture.settings.extension_settings.regex = [{ findRegex: '(hello)', replaceString, placement: [2] }];
        options.binding = capture();
        await assert.rejects(runChatProfile({ ...options, messages: [{ role: 'user', content: 'hello' }] }), { status: 409, message: /cannot run some macros/ });
    }
    assert.equal(calls, 0);
    const result = await runChatProfile({ ...options, messages: [{ role: 'user', content: 'hello' }],
        rawOptions: { jsonSchema: { name: 'Reply', value: { type: 'object', properties: { text: { type: 'string' } } } } } });
    assert.equal(result.text, '{"text":"User: * original *"}');
    assert.equal(calls, 1);
});

test('active preflight resolves token bans in isolated state and ignores unused Chat text controls', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'textgenerationwebui',
        active_generation: { api: 'textgenerationwebui', source: 'llamacpp', model: 'saved', serverUrl: 'http://127.0.0.1:6000' } });
    fixture.settings.power_user.experimental_macro_engine = true;
    fixture.settings.textgenerationwebui_settings.banned_tokens = '{{getvar::ban}}';
    fixture.settings.textgenerationwebui_settings.type = 'llamacpp';
    const material = () => {
        fixture.save();
        return resolveGenerationProfile(fixture.directories, captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }));
    };
    const env = createMacroEnvironment({ variables: { local: { ban: '[oops]', count: '0' } } });
    await assert.rejects(validateActiveGenerationContext(material(), env, [{ role: 'user', content: '{{incvar::count}}Hello' }]), /token.*invalid/i);
    assert.equal(env.evaluate('{{getvar::count}}'), '0');
    env.evaluate('{{setvar::ban::[17]}}');
    await validateActiveGenerationContext(material(), env, [{ role: 'user', content: '{{incvar::count}}Hello' }]);
    assert.equal(env.evaluate('{{getvar::count}}'), '0');
    Object.assign(fixture.settings, { main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'saved' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000' } });
    Object.assign(fixture.settings.power_user, { instruct: { enabled: true, input_sequence: '{{isMobile}}' },
        custom_stopping_strings_macro: false, custom_stopping_strings: '["{{isMobile}}"]' });
    let calls = 0;
    const bindingMaterial = material();
    await validateActiveGenerationContext(bindingMaterial, env, [{ role: 'user', content: 'Hello' }]);
    const result = await runChatProfile({ context: { owner: 'alice', directories: fixture.directories },
        binding: captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }), messages: [{ role: 'user', content: 'Hello' }],
        // The model list is read without a body; count replies only.
        maxTokens: 73, macroEnvironment: env, fetch: async (url, request) => {
            if (!request?.body) {
                assert.match(String(url), /\/models$/);
                return new Response(JSON.stringify({ data: [] }));
            }
            calls++;
            assert.ok(JSON.parse(request.body).stop.includes('{{isMobile}}'));
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Valid reply' } }] }));
        } });
    assert.equal(result.text, 'Valid reply');
    assert.equal(calls, 1);
});

test('active validation includes cleanup stop passes and the actual response limit without changing caller state', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'saved' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000' } });
    Object.assign(fixture.settings.power_user, { experimental_macro_engine: true, custom_stopping_strings_macro: true,
        custom_stopping_strings: JSON.stringify(['{{if .seen}}{{input}}{{else}}{{setvar::seen::true}}END{{/if}}']) });
    const capture = () => { fixture.save(); return captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }); };
    let calls = 0;
    let persisted = 0;
    const env = createMacroEnvironment({}, {}, { onVariableChange: () => persisted++ });
    const options = { context: { owner: 'alice', directories: fixture.directories }, maxTokens: 73,
        messages: [{ role: 'user', content: 'Hello' }], macroEnvironment: env,
        fetch: async (_url, request) => {
            calls++;
            assert.deepEqual(JSON.parse(request.body).logit_bias, [[73, false]]);
            return new Response(JSON.stringify({ choices: [{ text: 'Valid reply.' }] }));
        } };
    await assert.rejects(runChatProfile({ ...options, binding: capture() }), /input.*unavailable/);
    assert.equal(env.evaluate('{{getvar::seen}}'), '');
    assert.equal(persisted, 0);
    Object.assign(fixture.settings, { main_api: 'textgenerationwebui', active_generation: {
        api: 'textgenerationwebui', source: 'llamacpp', model: 'saved', serverUrl: 'http://127.0.0.1:6000' } });
    fixture.settings.textgenerationwebui_settings.type = 'llamacpp';
    fixture.settings.power_user.custom_stopping_strings = JSON.stringify([
        '{{if .third}}{{input}}{{else}}{{if .second}}{{setvar::third::true}}{{else}}{{if .first}}{{setvar::second::true}}{{else}}{{setvar::first::true}}{{/if}}{{/if}}END{{/if}}',
    ]);
    await assert.rejects(runChatProfile({ ...options, binding: capture() }), /input.*unavailable/);
    assert.equal(env.evaluate('{{getvar::first}}'), '');
    assert.equal(persisted, 0);
    assert.equal(calls, 0);
    fixture.settings.power_user.custom_stopping_strings = '[]';
    fixture.settings.textgenerationwebui_settings.banned_tokens = '[{{maxResponseTokens}}]';
    assert.equal((await runChatProfile({ ...options, binding: capture() })).text, 'Valid reply.');
    assert.equal(calls, 1);
    assert.equal(persisted, 0);
});

test('active validation preserves assistant roles, overrides and prefill-before-input ordering', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'textgenerationwebui',
        active_generation: { api: 'textgenerationwebui', source: 'llamacpp', model: 'saved', serverUrl: 'http://127.0.0.1:6000' } });
    fixture.settings.textgenerationwebui_settings.type = 'llamacpp';
    fixture.settings.power_user.experimental_macro_engine = true;
    fixture.settings.power_user.instruct = { ...instructSettings, enabled: true, macro: true, output_suffix: '{{isMobile}}' };
    const capture = () => { fixture.save(); return captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 }); };
    const transcript = [{ role: 'assistant', content: 'An earlier reply.' }, { role: 'user', content: 'Next question.' }];
    let calls = 0;
    const options = { context: { owner: 'alice', directories: fixture.directories }, maxTokens: 73,
        macroEnvironment: createMacroEnvironment(), fetch: async () => {
            calls++; return new Response(JSON.stringify({ choices: [{ text: 'Valid reply.' }] }));
        } };
    await assert.rejects(runChatProfile({ ...options, binding: capture(), messages: transcript }), /isMobile.*unavailable/);
    assert.equal((await runChatProfile({ ...options, binding: capture(), messages: transcript, rawOptions: { instructOverride: true } })).text, 'Valid reply.');
    fixture.settings.power_user.instruct.output_suffix = '{{setvar::ban::[oops]}}';
    fixture.settings.textgenerationwebui_settings.banned_tokens = '{{getvar::ban}}';
    await assert.rejects(runChatProfile({ ...options, binding: capture(), messages: transcript }), /token.*invalid/i);
    Object.assign(fixture.settings, { main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'saved' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000' } });
    await assert.rejects(runChatProfile({ ...options, binding: capture(), messages: '{{if .flag}}{{input}}{{/if}}',
        rawOptions: { prefill: '{{setvar::flag::true}}' } }), /input.*unavailable/);
    fixture.settings.power_user.experimental_macro_engine = false;
    await assert.rejects(runChatProfile({ ...options, binding: capture(), messages: '{{isMobile}}' }), /isMobile.*unavailable/);
    assert.equal(calls, 1);
});

test('prompt macros precede token bans and consume request-local banned words once', async t => {
    const fixture = textFixture(t);
    fixture.profile['instruct-state'] = true;
    fixture.settings.power_user = { tokenizer: 'api_textgenerationwebui', instruct: { macro: true, input_sequence: '{{setvar::ban::after}}{{banned "hidden"}}' } };
    fixture.settings.textgenerationwebui_settings.banned_tokens = '{{getvar::ban}}';
    const material = fixture.material();
    const macroEnvironment = createMacroEnvironment({ names: { user: 'Sam', char: 'Ada' }, extra: { mainApi: 'textgenerationwebui' } });
    const words = [];
    const payload = await buildTextProfileRequest({ owner: 'alice', directories: fixture.directories }, material, [{ role: 'user', content: 'Hello' }], 73, {
        macroEnvironment, fetch: async (_url, request) => {
            words.push(JSON.parse(request.body).content);
            return new Response(JSON.stringify({ tokens: [17] }));
        },
    });
    assert.deepEqual(words, ['after', 'hidden']);
    assert.deepEqual(payload.logit_bias, [[17, false]]);
    assert.deepEqual(macroEnvironment.extra.bannedWords, []);
});

test('prepared text requests preserve random seeds and macros across recovery', async t => {
    const fixture = textFixture(t);
    fixture.profile.api = 'huggingface';
    fixture.profile['api-url'] = 'https://fixture.endpoints.huggingface.cloud';
    fixture.profile['secret-id'] = 'selected';
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_huggingface: [{ id: 'selected', value: 'private', active: true }] }));
    fixture.settings.power_user.custom_stopping_strings = '["{{random::one::two}}"]';
    fixture.settings.power_user.custom_stopping_strings_macro = true;
    const binding = fixture.capture();
    const context = { owner: 'alice', directories: fixture.directories };
    const job = acceptJob(fixture.directories, { owner: 'alice', type: 'test.profile', submissionKey: 'recovery', intent: {} }).job;
    const jobContext = { ...context, job, signal: new AbortController().signal };
    const options = { context, binding, messages: [{ role: 'user', content: 'Hello' }], maxTokens: 73,
        ephemeralStops: [], userName: 'User', characterName: 'Character', groupNames: [], modelOverride: '', overridePayload: {} };
    const key = hash({ binding, messages: options.messages, maxTokens: 73, ephemeralStops: [], userName: 'User', characterName: 'Character', groupNames: [], modelOverride: '', overridePayload: {} });
    const prepared = await buildTextProfileRequest(context, fixture.material(), options.messages, 73, { macroEnvironment: createMacroEnvironment() });
    writeArtifact(fixture.directories, job.id, 'text-request:' + key, prepared);
    let calls = 0;
    const run = () => runChatProfile({ ...options, jobContext, macroEnvironment: { evaluate: () => { throw new Error('Prepared macros must not run twice'); } },
        fetch: async (_url, request) => {
            calls++;
            const body = JSON.parse(request.body);
            assert.equal(body.seed, prepared.seed);
            assert.deepEqual(body.stop, prepared.stop);
            return new Response(JSON.stringify({ choices: [{ text: 'Recovered' }] }));
        } });
    assert.equal((await run()).text, 'Recovered');
    fixture.settings.extension_settings.connectionManager.profiles = [];
    fixture.save();
    assert.equal((await run()).text, 'Recovered');
    assert.equal(calls, 1);
    assert.deepEqual(readArtifact(fixture.directories, job.id, 'text-request:' + key), JSON.parse(JSON.stringify(prepared)));
});

test('named template macros use bound settings and omit only empty resolved stops', async t => {
    const fixture = textFixture(t);
    fixture.profile['instruct-state'] = true;
    fixture.settings.power_user = { instruct: { input_sequence: '<bound-user>', macro: true }, context: { chat_start: '<bound-chat>' },
        custom_stopping_strings: '["{{instructInput}}","{{chatStart}}","{{getvar::optionalStop}}","ordinary"," "]', custom_stopping_strings_macro: true };
    const captured = { instruct: { input_sequence: '<active-user>' }, context: { chat_start: '<active-chat>' } };
    const original = structuredClone(captured);
    const environment = createMacroEnvironment({ extra: { powerUser: captured } });
    const payload = await buildTextProfileRequest({ owner: 'alice', directories: fixture.directories }, fixture.material(), [{ role: 'user', content: 'Hello' }], 73, { macroEnvironment: environment });
    assert.ok(payload.prompt.startsWith('<bound-user>'));
    assert.ok(payload.stop.includes('<bound-user>'));
    assert.ok(payload.stop.includes('<bound-chat>'));
    assert.ok(payload.stop.includes('ordinary'));
    assert.ok(payload.stop.includes(' '));
    assert.ok(!payload.stop.includes(''));
    assert.ok(!payload.stop.includes('<active-user>'));
    assert.deepEqual(captured, original);
});

test('text cancellation stops remote tokenisation and sends Kobold its abort request', async t => {
    const fixture = textFixture(t);
    for (const stage of ['tokenisation', 'generation']) {
        fixture.profile.api = 'koboldcpp';
        fixture.settings.power_user.tokenizer = 'api_textgenerationwebui';
        fixture.settings.textgenerationwebui_settings.banned_tokens = stage === 'tokenisation' ? 'word' : '';
        const binding = fixture.capture();
        const controller = new AbortController();
        let started;
        const ready = new Promise(resolve => { started = resolve; });
        const urls = [];
        const pending = runChatProfile({ context: { owner: 'alice', directories: fixture.directories }, binding,
            messages: [{ role: 'user', content: 'Hello' }], maxTokens: 73, signal: controller.signal,
            fetch: async (url, request) => {
                urls.push(url);
                if (url.endsWith('/abort')) return new Response('{}');
                started();
                return new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true }));
            } });
        await ready;
        controller.abort();
        await assert.rejects(pending, error => error.status === 499 || error.name === 'AbortError');
        if (stage === 'tokenisation') assert.deepEqual(urls, ['http://127.0.0.1:5000/api/extra/tokencount']);
        else assert.deepEqual(urls, ['http://127.0.0.1:5000/v1/completions', 'http://127.0.0.1:5000/api/extra/abort']);
    }
});

test('text response extraction preserves text precedence and omits structured reasoning', async t => {
    const fixture = textFixture(t);
    const binding = fixture.capture();
    for (const [response, expected] of [
        [{ choices: [{ text: 'Text', message: { content: 'Wrong' } }] }, 'Text'],
        [{ choices: [{ message: { content: [{ type: 'reasoning', text: 'Hidden' }, { type: 'text', text: 'Visible' }] } }] }, 'Visible'],
        [[{ content: 'Array reply' }], 'Array reply'],
        [{ response: 'Ollama reply' }, 'Ollama reply'],
        [{ content: 'Llama reply' }, 'Llama reply'],
    ]) {
        const result = await runChatProfile({ context: { owner: 'alice', directories: fixture.directories }, binding,
            messages: [{ role: 'user', content: 'Hi' }], maxTokens: 73, fetch: async () => new Response(JSON.stringify(response)) });
        assert.equal(result.text, expected);
    }
});

test('saved tokenizer keys and hosted model selection never follow the active provider', async t => {
    for (const [key, expected] of [['command_r', 'command-r'], [16, 'command-r'], ['command_a', 'command-a'], ['19', 'command-a'],
        ['nerd', 'nerdstash'], ['nerd2', 'nerdstash_v2'], ['api_textgenerationwebui', 'remote'], [9, 'remote']]) {
        assert.equal(resolveTextTokenizer(key, 'llamacpp', 'unused'), expected);
    }
    assert.equal(resolveTextTokenizer('best_match', 'togetherai', 'meta-llama/Llama-3.1-8B'), 'llama3');
    assert.equal(resolveTextTokenizer(99, 'dreamgen', 'lucid-v1-medium'), 'mistral');
    assert.equal(resolveTextTokenizer(99, 'togetherai', 'mistralai/Mistral-Nemo-Instruct-2407'), 'nemo');
    assert.equal(resolveTextTokenizer(99, 'togetherai', 'mistralai/Pixtral-12B-2409'), 'nemo');
    assert.equal(resolveTextTokenizer(99, 'togetherai', 'mistralai/Mistral-7B-Instruct'), 'mistral');
    assert.throws(() => resolveTextTokenizer('best_match', 'togetherai', 'unknown'), error => error.status === 409);
    const fixture = textFixture(t);
    fixture.settings.power_user.tokenizer = 'gpt2';
    fixture.settings.textgenerationwebui_settings.banned_tokens = 'hello';
    fixture.settings.textgenerationwebui_settings.logit_bias = [{ text: 'world', value: -2 }];
    const payload = await buildTextProfileRequest({ owner: 'alice', directories: fixture.directories }, fixture.material(), [{ role: 'user', content: 'Hi' }], 73);
    assert.deepEqual(payload.logit_bias, [[995, -2], [31373, false]]);
});

test('saved service tiers override presets, honour Default and exclusions, and permit explicit request overrides', async t => {
    const fixture = textFixture(t);
    fixture.profile.api = 'openrouter-text';
    fixture.profile['secret-id'] = 'selected';
    fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify({ api_key_openrouter: [{ id: 'selected', value: 'private', active: true }] }));
    fixture.settings.textgenerationwebui_settings.openrouter_service_tier = 'priority';
    const build = (overridePayload = {}) => buildTextProfileRequest({ owner: 'alice', directories: fixture.directories }, fixture.material(), [{ role: 'user', content: 'Hi' }], 73, { overridePayload });
    fixture.profile['service-tier'] = 'flex';
    assert.equal((await build()).service_tier, 'flex');
    fixture.profile['service-tier'] = 'default';
    assert.ok(!(await build()).service_tier);
    fixture.profile.exclude = ['service-tier'];
    assert.ok(!(await build()).service_tier);
    assert.equal((await build({ service_tier: 'priority' })).service_tier, 'priority');
});

test('named tokenisation and generation reject unbound host credentials and keep selected-key rotation', async t => {
    const fixture = textFixture(t);
    const previous = process.env.SILLYTAVERN_REQUESTOVERRIDES;
    process.env.SILLYTAVERN_REQUESTOVERRIDES = JSON.stringify([{ hosts: ['127.0.0.1:5000'], headers: { Authorization: 'Bearer wrong-host', 'X-Unbound': 'private' } }]);
    t.after(() => { if (previous === undefined) delete process.env.SILLYTAVERN_REQUESTOVERRIDES; else process.env.SILLYTAVERN_REQUESTOVERRIDES = previous; });
    fixture.profile['secret-id'] = 'selected';
    const secrets = { api_key_llamacpp: [{ id: 'selected', value: 'chosen', active: false }, { id: 'active', value: 'wrong-active', active: true }] };
    const saveSecrets = () => fs.writeFileSync(path.join(fixture.root, 'secrets.json'), JSON.stringify(secrets));
    saveSecrets();
    fixture.settings.power_user.tokenizer = 'api_current';
    fixture.settings.textgenerationwebui_settings.banned_tokens = 'word';
    const binding = fixture.capture();
    const calls = [];
    const options = { context: { owner: 'alice', directories: fixture.directories }, binding, messages: [{ role: 'user', content: 'Hi' }], maxTokens: 73,
        fetch: async (url, request) => {
            calls.push(url);
            assert.equal(request.headers.Authorization, `Bearer ${secrets.api_key_llamacpp[0].value}`);
            assert.equal(request.headers['X-Unbound'], undefined);
            return new Response(JSON.stringify(url.endsWith('/tokenize') ? { tokens: [17] } : { content: 'Reply' }));
        } };
    await runChatProfile(options);
    secrets.api_key_llamacpp[0].value = 'rotated';
    saveSecrets();
    await runChatProfile(options);
    assert.equal(calls.length, 4);
    delete fixture.profile['secret-id'];
    await runChatProfile({ ...options, binding: fixture.capture(), fetch: async (url, request) => {
        assert.equal(request.headers.Authorization, undefined);
        assert.equal(request.headers['X-Unbound'], undefined);
        return new Response(JSON.stringify(url.endsWith('/tokenize') ? { tokens: [17] } : { content: 'Anonymous' }));
    } });
});

test('required stop macros fail before dispatch rather than silently disappearing', async t => {
    const fixture = textFixture(t);
    fixture.settings.power_user = { custom_stopping_strings: '["{{getvar::required}}"]', custom_stopping_strings_macro: true };
    await assert.rejects(runChatProfile({ context: { owner: 'alice', directories: fixture.directories }, binding: fixture.capture(),
        messages: [{ role: 'user', content: 'Hi' }], maxTokens: 73, fetch: () => assert.fail('No generation before required macros resolve') }), /captured chat macro context/);
});

test('saved chat profiles bind preset controls without storing credentials or following later settings', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-profile-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directories = { root, openAI_Settings: path.join(root, 'presets') };
    fs.mkdirSync(directories.openAI_Settings);
    const settings = {
        extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'custom', model: 'bound-model', preset: 'chosen', proxy: 'private', 'request-reasoning': false }] } },
        proxies: [{ name: 'private', url: 'https://proxy.invalid', password: 'private-credential' }],
        oai_settings: { chat_completion_source: 'openai', temp_openai: 0.9, freq_pen_openai: 0, pres_pen_openai: 0, top_p_openai: 1, typical_p_openai: 1, show_thoughts: true, n: 1 },
    };
    const save = () => fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    save();
    fs.writeFileSync(path.join(directories.openAI_Settings, 'chosen.json'), JSON.stringify({ temperature: 0.25, openai_max_tokens: 999, reasoning_effort: 'high', reverse_proxy: 'https://preset.invalid', proxy_password: 'preset-secret' }));
    const binding = captureChatProfile(directories, 'saved');
    assert.deepEqual(Object.keys(binding).sort(), ['fingerprint', 'profileId']);
    assert.ok(!JSON.stringify(binding).includes('private-credential'));
    const generate = (controls, model, type, messages) => createChatGenerationParameters(controls, model, type, messages, {
        appendReasoning: value => value, userName: 'User', characterName: 'Character', getGroupNames: () => [],
        getLogitBias: async () => ({}), getStoppingStrings: () => [], getIncludeReasoning: () => Boolean(controls.show_thoughts),
        getReasoningEffort: () => controls.reasoning_effort, getVerbosity: () => undefined,
        canPerformToolCalls: () => false, registerTools: async () => {}, reverseProxySources: ['custom'], validateReverseProxy: async () => {},
        getAssistantPrefill: () => '', getServiceTier: async () => undefined, getSamplerMetadata: () => undefined,
    });
    const build = () => buildChatProfileRequest(directories, binding, [{ role: 'user', content: 'Hello' }], 120, generate);
    const request = await build();
    assert.equal(request.model, 'bound-model');
    assert.equal(request.temperature, 0.25);
    assert.equal(request.max_tokens, 120);
    assert.equal(request.include_reasoning, false);
    assert.equal(request.reasoning_effort, 'high');
    assert.equal(request.proxy_password, 'private-credential');
    settings.extension_settings.connectionManager.profiles.push({ id: 'direct', api: 'custom', model: 'bound-model', preset: 'chosen', proxy: '', 'secret-id': 'fixture-key' });
    settings.proxies.push({ name: 'source', source: 'custom', url: 'https://source.invalid', password: 'source-secret' });
    settings.oai_settings.reverse_proxy = 'https://active.invalid';
    settings.oai_settings.proxy_password = 'active-secret';
    fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify({ api_key_custom: [{ id: 'fixture-key', value: 'fixture-credential', active: true }] }));
    save();
    const direct = await buildChatProfileRequest(directories, captureChatProfile(directories, 'direct'),
        [{ role: 'user', content: 'Direct' }], 120, generate);
    assert.equal(direct.reverse_proxy, '');
    assert.equal(direct.proxy_password, '');
    settings.extension_settings.connectionManager.profiles.pop();
    settings.proxies.pop();
    delete settings.oai_settings.reverse_proxy;
    delete settings.oai_settings.proxy_password;
    save();
    const meower = await buildChatProfileRequest(directories, binding, [{ role: 'user', content: 'Meower' }], 120,
        () => assert.fail('Meower must omit the sampler preset'), { rawOptions: { includePreset: false } });
    assert.equal(meower.temperature, undefined);
    assert.equal(meower.reasoning_effort, 'high');
    assert.equal(meower.include_reasoning, false);
    settings.proxies[0].password = 'rotated-credential';
    settings.unrelatedSetting = true;
    save();
    assert.equal((await build()).proxy_password, 'rotated-credential');
    settings.oai_settings.temp_openai = 0.8;
    save();
    await assert.rejects(build, error => error.status === 409 && /changed/.test(error.message));
    delete settings.extension_settings.connectionManager.profiles[0].preset;
    save();
    const raw = await buildChatProfileRequest(directories, captureChatProfile(directories, 'saved'),
        [{ role: 'user', content: 'No preset' }], 70, () => assert.fail('A profile without a preset must not inherit preset samplers.'));
    assert.equal(raw.max_tokens, 70);
    assert.equal(raw.stream, false);
    assert.equal(raw.temperature, undefined);
    assert.equal(raw.stop, undefined);
    assert.equal(raw.__connectionProfileRequestFields, undefined);
    settings.extension_settings.connectionManager.profiles = [];
    save();
    await assert.rejects(build, error => error.status === 409 && /no longer exists/.test(error.message));
    assert.throws(() => captureChatProfile({ root: path.join(root, 'other-user') }, 'saved'), error => error.status === 409);
});

test('profiles resolve by saved name and carry prompt post-processing like the browser', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-profile-name-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directories = { root, openAI_Settings: path.join(root, 'presets') };
    fs.mkdirSync(directories.openAI_Settings);
    const settings = {
        extension_settings: { connectionManager: { profiles: [
            { id: 'id-one', name: 'Named', api: 'custom', model: 'bound-model', 'prompt-post-processing': 'merge' },
            { id: 'id-two', name: 'Named', api: 'custom', model: 'other-model' },
        ] } },
        oai_settings: { chat_completion_source: 'openai', temp_openai: 1, top_p_openai: 1, n: 1 },
    };
    const save = () => fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    save();

    assert.throws(() => captureChatProfile(directories, 'Named'), error => error.status === 409 && /More than one/.test(error.message));

    settings.extension_settings.connectionManager.profiles.pop();
    save();
    const binding = captureChatProfile(directories, 'Named');
    assert.equal(binding.profileId, 'id-one');
    const request = await buildChatProfileRequest(directories, binding, [{ role: 'user', content: 'Hi' }], 50, () => ({ stream: false, messages: [{ role: 'user', content: 'Hi' }], max_tokens: 50 }));
    assert.equal(request.model, 'bound-model');
    assert.equal(request.custom_prompt_post_processing, 'merge');
});

const canonicalTextProfileUrls = {
    mancer: 'https://neuro.mancer.tech',
    togetherai: 'https://api.together.xyz',
    infermaticai: 'https://api.totalgpt.ai',
    dreamgen: 'https://dreamgen.com',
    openrouter: 'https://openrouter.ai/api',
    featherless: 'https://api.featherless.ai/v1',
    huggingface: 'https://fixture.endpoints.huggingface.cloud',
};

for (const source of Object.values(textgen_types)) {
    test(`saved text profile ${source} uses its instruct preset and provider transport`, async t => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-text-profile-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const directories = { root, textGen_Settings: path.join(root, 'presets'), instruct: path.join(root, 'instruct') };
        fs.mkdirSync(directories.textGen_Settings);
        fs.mkdirSync(directories.instruct);
        const keyed = ['mancer', 'togetherai', 'infermaticai', 'dreamgen', 'openrouter', 'featherless', 'huggingface'].includes(source);
        const apiUrl = canonicalTextProfileUrls[source] ?? 'http://127.0.0.1:5000';
        const expectedUrlPrefix = `${apiUrl.replace(/\/v1$/, '')}/`;
        const profile = { id: 'saved-text', name: 'Saved text', mode: 'tc', api: source === 'openrouter' ? 'openrouter-text' : source,
            model: 'fixture-model', preset: 'chosen', instruct: 'chosen', 'api-url': apiUrl, ...(keyed ? { 'secret-id': 'chosen-key' } : {}) };
        const settings = { max_context: 8192, textgenerationwebui_settings: { ...providerSettings, type: 'wrong-active-provider' },
            power_user: { custom_stopping_strings: '["END"]', tokenizer: 3 },
            extension_settings: { connectionManager: { selectedProfile: 'decoy', profiles: [profile] } } };
        const save = () => fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
        save();
        fs.writeFileSync(path.join(directories.textGen_Settings, 'chosen.json'), JSON.stringify({ temp: 0.25, genamt: 999, max_length: 8192, logit_bias: [{ text: '[9]', value: -2 }], banned_tokens: '[4,5]', global_banned_tokens: '', send_banned_tokens: true }));
        fs.writeFileSync(path.join(directories.instruct, 'chosen.json'), JSON.stringify(instructSettings));
        fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify({ [`api_key_${source}`]: [{ id: 'chosen-key', value: 'private-key', active: true }] }));
        const binding = captureChatProfile(directories, 'Saved text');
        assert.equal(binding.profileId, 'saved-text');
        assert.equal(binding.backend, 'text');
        assert.ok(!JSON.stringify(binding).includes('private-key'));
        const job = acceptJob(directories, { owner: 'alice', type: 'test.text-profile', submissionKey: source, intent: {} }).job;
        const controller = new AbortController();
        let calls = 0;
        const options = { context: { owner: 'alice', directories }, binding, messages: structuredClone(promptMessages), maxTokens: 73,
            userName: 'Sam', characterName: 'Ada', macroEnvironment: { evaluate: value => value.replaceAll('{{char}}', 'Ada').replaceAll('{{user}}', 'Sam') },
            jobContext: { directories, job, signal: controller.signal },
            fetch: async (url, request) => {
                calls++;
                assert.ok(url.startsWith(expectedUrlPrefix));
                const body = JSON.parse(request.body);
                assert.equal(body.prompt, expectedPrompts.scoped);
                const controls = source === 'ollama' ? body.options : body;
                for (const field of ['max_tokens', 'max_new_tokens', 'n_predict', 'num_predict']) {
                    if (controls[field] !== undefined) assert.equal(controls[field], 73);
                }
                assert.equal(request.headers.Authorization, keyed ? 'Bearer private-key' : undefined);
                return new Response(JSON.stringify({ choices: [{ text: 'Bound reply' }] }));
            } };
        assert.equal((await runChatProfile(options)).text, 'Bound reply');
        // Keep the pre-upgrade saved Text Completion fingerprint shape: only the
        // four request controls, never the whole power object.
        const textMaterial = resolveGenerationProfile(directories, binding);
        const expectedFingerprint = hash({ profile: textMaterial.profile, active: textMaterial.active,
            preset: textMaterial.preset, instruct: textMaterial.instruct, context: textMaterial.context,
            contextLimit: textMaterial.contextLimit, secretId: textMaterial.secretId,
            requestControls: {
                custom_stopping_strings: textMaterial.power.custom_stopping_strings,
                custom_stopping_strings_macro: textMaterial.power.custom_stopping_strings_macro,
                tokenizer: textMaterial.power.tokenizer,
                request_token_probabilities: textMaterial.power.request_token_probabilities,
            } });
        assert.equal(binding.fingerprint, expectedFingerprint);
        settings.power_user.auto_swipe = true;
        settings.power_user.reply_generation_location = 'server';
        save();
        assert.equal(resolveGenerationProfile(directories, binding).fingerprint, binding.fingerprint);
        settings.extension_settings.connectionManager.profiles = [];
        save();
        assert.equal((await runChatProfile(options)).text, 'Bound reply');
        assert.equal(calls, 1);
        for (const entry of fs.readdirSync(path.join(root, 'jobs', 'artifacts'), { recursive: true })) {
            const filename = path.join(root, 'jobs', 'artifacts', entry);
            if (fs.statSync(filename).isFile()) assert.ok(!fs.readFileSync(filename, 'utf8').includes('private-key'));
        }
    });
}

test('server profile execution uses saved controls, caches completed calls and propagates job cancellation', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-profile-execution-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directories = { root, openAI_Settings: path.join(root, 'presets') };
    fs.mkdirSync(directories.openAI_Settings);
    fs.writeFileSync(path.join(directories.openAI_Settings, 'saved.json'), JSON.stringify({ temperature: 0.2 }));
    const settings = {
        extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'gpt-4o', preset: 'saved', proxy: 'local' }] } },
        proxies: [{ name: 'local', url: 'https://provider.invalid/v1', password: 'private-token' }],
        oai_settings: { chat_completion_source: 'openai', temp_openai: 1, top_p_openai: 1, n: 1 },
        power_user: { custom_stopping_strings: '["END"]', collapse_newlines: true, trim_spaces: true },
    };
    const save = () => fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    save();
    const binding = captureChatProfile(directories, 'saved');
    const job = acceptJob(directories, { owner: 'alice', type: 'test.profile', submissionKey: 'profile', intent: {} }).job;
    const controller = new AbortController();
    const jobContext = { owner: 'alice', directories, job, signal: controller.signal };
    let calls = 0;
    const options = {
        context: { owner: 'alice', directories }, binding, messages: [{ role: 'user', content: 'Hello' }], maxTokens: 80, jobContext,
        fetch: async (url, request) => {
            calls++;
            assert.equal(url, 'https://provider.invalid/v1/chat/completions');
            const body = JSON.parse(request.body);
            assert.equal(body.temperature, 0.2);
            assert.equal(body.max_tokens, 80);
            assert.deepEqual(body.stop, ['END']);
            assert.equal(getJob(directories, job.id).recoverability, 'unknown-outcome');
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Character: Saved\n\nreplyEN' } }] }));
        },
    };
    assert.equal((await runChatProfile(options)).text, 'Saved\nreply');
    settings.proxies[0].password = 'rotated-token';
    save();
    assert.equal((await runChatProfile(options)).text, 'Saved\nreply');
    assert.equal(calls, 1);
    assert.ok(!fs.readFileSync(path.join(root, 'jobs', 'index.json'), 'utf8').includes('private-token'));
    settings.power_user.collapse_newlines = false;
    save();
    assert.notEqual(captureChatProfile(directories, 'saved').fingerprint, binding.fingerprint);
    settings.power_user.collapse_newlines = true;
    save();
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const pending = runChatProfile({ ...options, messages: [{ role: 'user', content: 'Second call' }], fetch: async (_url, request) => {
        started();
        return new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true }));
    } });
    await ready;
    controller.abort();
    await assert.rejects(pending, error => error.status === 499 || error.name === 'AbortError');
});

test('named chat preparation survives a stop before dispatch without expanding macros again', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-named-prepared-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directories = { root, openAI_Settings: path.join(root, 'presets') };
    fs.mkdirSync(directories.openAI_Settings);
    fs.writeFileSync(path.join(directories.openAI_Settings, 'saved.json'), JSON.stringify({ temperature: 0.2 }));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
        extension_settings: { connectionManager: { profiles: [{ id: 'saved', api: 'openai', model: 'gpt-4o', preset: 'saved', proxy: 'local' }] } },
        proxies: [{ name: 'local', url: 'https://provider.invalid/v1', password: 'private-token' }],
        oai_settings: { chat_completion_source: 'openai', temp_openai: 1, top_p_openai: 1, n: 1 },
        power_user: { custom_stopping_strings: '["{{random::one::two}}"]', custom_stopping_strings_macro: true },
    }));
    const binding = captureChatProfile(directories, 'saved');
    const job = acceptJob(directories, { owner: 'alice', type: 'test.profile', submissionKey: 'prepared', intent: {} }).job;
    const options = { context: { owner: 'alice', directories }, binding, messages: [{ role: 'user', content: 'Hello' }], maxTokens: 80,
        jobContext: { owner: 'alice', directories, job, signal: new AbortController().signal } };
    await assert.rejects(runChatProfile({ ...options, macroEnvironment: createMacroEnvironment(),
        onProviderStep: () => { throw new Error('Simulated exit before dispatch'); }, fetch: () => assert.fail('Not dispatched') }), /Simulated exit/);
    const result = await runChatProfile({ ...options, macroEnvironment: { evaluate: () => assert.fail('Saved stops must not reroll') },
        fetch: async (_url, request) => {
            assert.ok(['one', 'two'].includes(JSON.parse(request.body).stop[0]));
            assert.equal(request.headers.Authorization, 'Bearer private-token');
            return new Response(JSON.stringify({ choices: [{ message: { content: 'Known reply' } }] }));
        } });
    assert.equal(result.text, 'Known reply');
});

test('legacy prompt controls survive a pre-dispatch restart without repeating macros', async t => {
    const fixture = textFixture(t);
    fixture.settings._settingsRevision = 1;
    fixture.settings.main_api = 'kobold';
    fixture.settings.active_generation = { api: 'kobold' };
    fixture.settings.kai_settings = { api_server: 'http://127.0.0.1:6000/api', preset_settings: 'gui' };
    fixture.settings.power_user = { custom_stopping_strings: '["{{random::one::two}}"]', custom_stopping_strings_macro: true };
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 1 });
    const context = { owner: 'alice', directories: fixture.directories };
    const job = acceptJob(fixture.directories, { owner: 'alice', type: 'test.profile', submissionKey: 'legacy-prepared', intent: {} }).job;
    const options = { context, binding, messages: [], preparedText: 'Saved prompt', maxTokens: 30,
        jobContext: { ...context, job, signal: new AbortController().signal } };
    await assert.rejects(runChatProfile({ ...options, macroEnvironment: createMacroEnvironment(),
        onProviderStep: () => { throw Error('Simulated exit'); }, fetch: () => assert.fail('Not dispatched') }), /Simulated exit/);
    assert.equal((await runChatProfile({ ...options, macroEnvironment: { evaluate: () => assert.fail('Must reuse the saved controls') },
        fetch: async (_url, request) => {
            assert.equal(JSON.parse(request.body).prompt, 'Saved prompt');
            return new Response(JSON.stringify({ results: [{ text: 'Recovered' }] }));
        } })).text, 'Recovered');
});

test('quiet requests on a saved profile without a preset still send function tools', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-quiet-tools-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directories = { root };
    const profile = { id: 'tools', api: 'custom', model: 'tool-model', 'api-url': 'http://127.0.0.1:6100/v1' };
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ main_api: 'openai',
        oai_settings: { chat_completion_source: 'custom', assistant_prefill: 'Prefill must stay out of side requests.' },
        power_user: { custom_stopping_strings: '[]' }, extension_settings: { connectionManager: { profiles: [profile] } } }));
    const tool = { type: 'function', function: { name: 'Fixture_Tool', description: 'A fixture tool.', parameters: { type: 'object', properties: {} } } };
    const bodies = [];
    const result = await runChatProfile({ context: { owner: 'tester', directories }, binding: captureChatProfile(directories, 'tools'),
        messages: [{ role: 'user', content: 'Hello' }], maxTokens: 50, functionTools: [tool], generationType: 'quiet',
        fetch: async (_url, request) => {
            bodies.push(JSON.parse(request.body));
            return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Done' } }] }), { headers: { 'Content-Type': 'application/json' } });
        } });
    assert.equal(result.text, 'Done');
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0].tools, [tool]);
    assert.equal(bodies[0].tool_choice, 'auto');
    assert.equal(JSON.stringify(bodies[0]).includes('Prefill must stay out'), false);
});


test('a reply read as data keeps its saved request and skips the output rules saved with it', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture' } });
    fixture.settings.extension_settings.regex = [{ findRegex: '/Alpha/', replaceString: 'Omega', placement: [2] }];
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'test.profile', submissionKey: 'data-reply', intent: {} }).job;
    let calls = 0;
    const options = { context: { owner: 'tester', directories: fixture.directories }, binding, messages: [{ role: 'user', content: 'Hi' }],
        maxTokens: 73, macroEnvironment: createMacroEnvironment(),
        jobContext: { directories: fixture.directories, job, signal: new AbortController().signal },
        // The model list is read without a body; count replies only.
        fetch: async (_url, init) => { if (init?.body) calls++; return new Response(JSON.stringify({ choices: [{ message: { content: 'Alpha' } }] })); } };
    await assert.rejects(runChatProfile({ ...options, onProviderStep: () => { throw new Error('Owned stop before dispatch'); } }), /Owned stop/);
    assert.equal((await runChatProfile({ ...options, replyIsData: true })).text, 'Alpha');
    assert.equal((await runChatProfile(options)).text, 'Alpha');
    assert.equal(calls, 1);
});

test('a reply can keep its text from before the output rules without changing the saved request', async t => {
    const fixture = textFixture(t);
    Object.assign(fixture.settings, { _settingsRevision: 3, main_api: 'openai',
        active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture' } });
    fixture.settings.extension_settings.regex = [{ findRegex: '/Alpha/', replaceString: 'Omega', placement: [2] }];
    fixture.save();
    const binding = captureGenerationBinding(fixture.directories, { kind: 'active' }, { settingsRevision: 3 });
    const job = acceptJob(fixture.directories, { owner: 'tester', type: 'test.profile', submissionKey: 'regex-source', intent: {} }).job;
    let calls = 0;
    const options = { context: { owner: 'tester', directories: fixture.directories }, binding, messages: [{ role: 'user', content: 'Hi' }],
        maxTokens: 73, macroEnvironment: createMacroEnvironment(),
        jobContext: { directories: fixture.directories, job, signal: new AbortController().signal },
        // The model list is read without a body; count replies only.
        fetch: async (_url, init) => { if (init?.body) calls++; return new Response(JSON.stringify({ choices: [{ message: { content: 'Alpha' } }] })); } };
    const kept = await runChatProfile({ ...options, keepRegexSource: true });
    assert.equal(kept.text, 'Omega');
    assert.equal(kept.regexSource.text, 'Alpha');
    assert.equal(applyActiveRegex(kept.regexSource.text, kept.regexSource.scripts, kept.regexSource.names), 'Omega');
    assert.deepEqual((await runChatProfile(options)).regexSource, kept.regexSource);
    assert.equal(calls, 1);

    const plain = await runChatProfile({ ...options, jobContext: undefined });
    assert.equal(plain.text, 'Omega');
    assert.equal('regexSource' in plain, false);
});
