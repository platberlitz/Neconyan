import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { DRAFT_MIN_OUTPUT_TOKENS } = await import('../src/boxes-and-kitties/art/draft.js');
const { beginCampaign, rememberDirectories, testing, workshopGenerate, workshopJobs, workshopPreview, workshopRoster } = await import('../src/boxes-and-kitties/service.js');
const { captureGenerationBinding } = await import('../src/generation/profiles.js');
const { runChatProfile } = await import('../src/generation/service.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const MINA = Object.freeze({ kind: 'character', owner: 'mina-secret-owner.png', name: 'Mina Secretname' });
const CUE = 'completely sfw, wearing {{user}} scarf, long travelling coat';
const DRAFT_JSON = '{"positive": "a heavy wool travelling coat buttoned to the throat over a high-collared linen shirt, scarf, and dark trousers", "negative": "cleavage, bare midriff"}';

const BASE_PIXAI = Object.freeze({
    enabled: true,
    provider: 'pixai',
    pixaiKey: 'synthetic-not-a-key',
    pixaiModel: '1861558740588989558',
    pixaiMode: 'standard',
    pixaiPromptHelper: 'disable',
    negativePrompt: 'QIG-NEGATIVE-SENTINEL',
    llmOverrideEnabled: true,
    llmOverrideProfileId: 'image-text-ai',
    llmOverrideMaxTokens: 4000,
});

function createDirectories(root) {
    const dirs = {
        root,
        secrets: root,
        openAI_Settings: path.join(root, 'OpenAI Settings'),
        textGen_Settings: path.join(root, 'TextGen Settings'),
        instruct: path.join(root, 'instruct'),
        context: path.join(root, 'context'),
        characters: path.join(root, 'characters'),
        backups: path.join(root, 'backups'),
    };
    for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
    return dirs;
}

async function startMockProvider(t, handler) {
    const requests = [];
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        requests.push({ method: req.method, url: req.url, body });
        const reply = await handler({ req, body, index: requests.length - 1 });
        res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply.json));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const { port } = server.address();
    return { url: `http://127.0.0.1:${port}`, requests };
}

function setupAccount(t, {
    powerUser = { custom_stopping_strings: '[]', custom_stopping_strings_macro: true },
    profiles = [],
    qigSettings = BASE_PIXAI,
    instruct = { enabled: true, input_sequence: '{{user}}:', output_sequence: '{{char}}:' },
} = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-art-drafts-real-'));
    const directories = createDirectories(root);
    const images = [];
    const settings = {
        _settingsRevision: 1,
        main_api: 'openai',
        max_context: 32768,
        power_user: powerUser,
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: 'http://127.0.0.1:1/v1',
            custom_model: 'active-chat-should-not-be-used',
            temp_openai: 0.7,
            top_p_openai: 1,
            assistant_prefill: 'CHAT-PREFILL-SENTINEL {{user}}',
        },
        textgenerationwebui_settings: {
            type: 'ooba',
            api_server: 'http://127.0.0.1:1',
            preset: 'Default',
        },
        instruct,
        extension_settings: {
            connectionManager: { profiles },
        },
    };
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings, null, 2));
    fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify({ api_key_custom: [] }));

    rememberDirectories(root, directories);
    testing.setGenerationModules(null);
    testing.setQig({
        settings: qigSettings,
        runner: async call => {
            images.push(call);
            return { bytes: PNG };
        },
    });
    t.after(async () => {
        testing.setQig(null);
        testing.setGenerationModules(null);
        await testing.idle();
        fs.rmSync(root, { recursive: true, force: true });
    });
    return { root, directories, images, settings };
}

function chatProfile(baseUrl, extra = {}) {
    return {
        id: 'image-text-ai',
        name: 'Image Text AI (Chat)',
        mode: 'cc',
        api: 'custom',
        'api-url': `${baseUrl}/v1`,
        model: 'mock-chat-drafter',
        ...extra,
    };
}

function textProfile(baseUrl, extra = {}) {
    return {
        id: 'image-text-ai',
        name: 'Image Text AI (Text)',
        mode: 'tc',
        api: 'ooba',
        'api-url': baseUrl,
        model: 'mock-text-drafter',
        'stop-strings': '["{{user}}:"]',
        ...extra,
    };
}

async function settle(root, campaignId = '') {
    const deadline = Date.now() + 8000;
    while ((await workshopJobs(root, { campaignId })).pending) {
        if (Date.now() > deadline) throw new Error('Workshop jobs did not finish.');
        await new Promise(resolve => setTimeout(resolve, 20));
    }
}

test('real Chat Completion draft works with default custom_stopping_strings_macro=true and preserves privacy, cues, SFW and 16384 floor', async t => {
    const mock = await startMockProvider(t, () => ({ json: { choices: [{ message: { content: DRAFT_JSON } }] } }));
    const { root, images } = setupAccount(t, {
        powerUser: { custom_stopping_strings: '[]', custom_stopping_strings_macro: true },
        profiles: [chatProfile(mock.url)],
    });

    const roster = await workshopRoster(root, {});
    assert.ok(roster.qig.draft, 'configured Chat Completion profile enables drafting');

    const preview = await workshopPreview(root, {
        target: MINA,
        expressions: ['neutral', 'grim'],
        details: CUE,
        mode: 'draft',
    });

    assert.equal(mock.requests.length, 1, 'one Text AI call for the whole batch');
    assert.equal(mock.requests[0].url, '/v1/chat/completions');
    assert.equal(images.length, 0, 'preview never charges for images');

    const payload = mock.requests[0].body;
    assert.equal(payload.max_tokens, DRAFT_MIN_OUTPUT_TOKENS, '4000 saved cap is raised to the 16384 floor');
    assert.ok(!payload.stop?.length, 'no chat stopping strings are sent');
    assert.equal(payload.response_format, undefined, 'no rigid json_schema wrapper is sent');
    const serialized = JSON.stringify(payload.messages);
    assert.ok(serialized.includes(CUE), 'literal {{user}} cue reaches the provider untouched');
    assert.ok(!serialized.includes('mina-secret-owner.png') && !serialized.includes('Mina Secretname'), 'character identity stays private by default');
    assert.ok(!serialized.includes('CHAT-PREFILL-SENTINEL'), 'active chat prefill never leaks into drafts');

    assert.equal(preview.draft.requests, 1);
    assert.equal(preview.draft.maxTokens, DRAFT_MIN_OUTPUT_TOKENS);
    for (const face of preview.faces) {
        assert.ok(face.prompt.includes('heavy wool travelling coat'), 'complete drafted visual prompt is used');
        assert.doesNotMatch(face.prompt, /Art direction drafted from those cues|Art cues from the player|Character appearance data/, 'no raw scaffolding or duplicate cue wrapper');
        assert.ok(face.negative.includes('QIG-NEGATIVE-SENTINEL'), 'QIG negative prompt is preserved');
        assert.ok(face.negative.includes('cleavage'), 'draft negative prompt is preserved');
    }

    const savedSettings = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
    assert.equal(savedSettings.power_user.custom_stopping_strings_macro, true, 'ordinary chat macro stop setting is unchanged');
});

test('real Chat Completion draft skips custom macro stopping strings and structured_prefill without weakening the guard', async t => {
    const mock = await startMockProvider(t, () => ({ json: { choices: [{ message: { content: DRAFT_JSON } }] } }));
    const { root, directories } = setupAccount(t, {
        powerUser: {
            custom_stopping_strings: '["{{user}}:", "{{char}}:"]',
            custom_stopping_strings_macro: true,
            user_prompt_bias: 'ROLEPLAY-BIAS-SENTINEL',
            structured_prefill: { enabled: true, output_method: 'instructions', override_prefill_enabled: true, override_prefill_text: 'ROLEPLAY-STRUCTURED-PREFILL' },
        },
        profiles: [chatProfile(mock.url)],
        qigSettings: { ...BASE_PIXAI, llmOverrideMaxTokens: 24000 },
    });

    const preview = await workshopPreview(root, {
        target: MINA,
        expressions: ['neutral'],
        details: CUE,
        mode: 'draft',
    });

    assert.equal(mock.requests.length, 1);
    const payload = mock.requests[0].body;
    assert.equal(payload.max_tokens, 24000, 'saved token limit above 16384 is kept');
    assert.ok(!payload.stop?.length, 'custom macro stopping strings are not sent');
    assert.equal(payload.structured_prefill, undefined, 'roleplay structured_prefill never leaks into preset-free drafts');
    assert.ok(!JSON.stringify(payload).includes('ROLEPLAY-BIAS-SENTINEL'), 'roleplay user_prompt_bias never leaks');
    assert.ok(!JSON.stringify(payload).includes('ROLEPLAY-STRUCTURED-PREFILL'), 'roleplay structured prefill text never leaks');
    assert.equal(preview.draft.maxTokens, 24000);

    // Confirm unrelated callers (including includePreset:false) STILL keep structured_prefill unless they opt out.
    const binding = captureGenerationBinding(directories, { kind: 'profile', profileId: 'image-text-ai' });
    await runChatProfile({
        context: { directories },
        binding,
        messages: [{ role: 'user', content: 'Unrelated preset-free caller.' }],
        maxTokens: 128,
        generationType: 'normal',
        rawOptions: { includePreset: false, resolvedStoppingStrings: [] },
    });
    // A Custom profile job may also read the model list once to learn what the model accepts; count the Text AI calls.
    const textCalls = () => mock.requests.filter(request => request.method === 'POST');
    assert.equal(textCalls().length, 2);
    assert.ok(JSON.stringify(textCalls()[1].body).includes('ROLEPLAY-STRUCTURED-PREFILL'), 'unrelated includePreset:false callers still receive structured_prefill');

    // Confirm explicit opt-in includeStructuredPrefill:false excludes structured_prefill even on normal generation.
    await runChatProfile({
        context: { directories },
        binding,
        messages: [{ role: 'user', content: 'Caller explicitly opting out of structured prefill.' }],
        maxTokens: 128,
        generationType: 'normal',
        rawOptions: { includePreset: false, includeStructuredPrefill: false, resolvedStoppingStrings: [] },
    });
    assert.equal(textCalls().length, 3);
    assert.ok(!JSON.stringify(textCalls()[2].body).includes('ROLEPLAY-STRUCTURED-PREFILL'), 'opt-in includeStructuredPrefill:false excludes structured_prefill');

    // Confirm the generation service guard itself is NOT weakened for ordinary chat callers.
    await assert.rejects(
        () => runChatProfile({
            context: { directories },
            binding,
            messages: [{ role: 'user', content: 'Ordinary caller without macro context.' }],
            maxTokens: 128,
            generationType: 'quiet',
        }),
        /captured chat macro context/i,
    );
});

test('real Text Completion draft bypasses presets, instruct, macro stops and keeps literal cues and 16384 floor', async t => {
    const mock = await startMockProvider(t, () => ({ json: { choices: [{ text: DRAFT_JSON }] } }));
    const { root, images } = setupAccount(t, {
        powerUser: { custom_stopping_strings: '["{{user}}:", "{{char}}:"]', custom_stopping_strings_macro: true },
        profiles: [textProfile(mock.url)],
        qigSettings: { ...BASE_PIXAI, llmOverrideMaxTokens: 4000 },
    });

    const roster = await workshopRoster(root, {});
    assert.ok(roster.qig.draft, 'configured Text Completion profile enables drafting');

    const preview = await workshopPreview(root, {
        target: MINA,
        expressions: ['neutral', 'happy'],
        details: CUE,
        mode: 'draft',
    });

    assert.equal(mock.requests.length, 1, 'one Text AI call for the whole batch');
    assert.equal(mock.requests[0].url, '/v1/completions');
    assert.equal(images.length, 0);

    const payload = mock.requests[0].body;
    assert.equal(payload.max_tokens, DRAFT_MIN_OUTPUT_TOKENS);
    assert.equal(payload.max_new_tokens, DRAFT_MIN_OUTPUT_TOKENS);
    assert.ok(!payload.stop?.length && !payload.stopping_strings?.length, 'no chat or profile stopping strings are sent');
    assert.ok(payload.prompt.includes(CUE), 'literal {{user}} cue reaches Text Completion untouched');
    assert.ok(!payload.prompt.includes('{{user}}:'), 'instruct wrapper is not applied');
    assert.ok(!payload.prompt.includes('mina-secret-owner.png') && !payload.prompt.includes('Mina Secretname'), 'character identity stays private');
    assert.equal(preview.draft.requests, 1);
    assert.equal(preview.draft.maxTokens, DRAFT_MIN_OUTPUT_TOKENS);
});

test('deleted or missing image Text AI profile reports null draft label and rejects direct preview with draft_unavailable', async t => {
    const { root, images } = setupAccount(t, {
        profiles: [],
        qigSettings: { ...BASE_PIXAI, llmOverrideProfileId: 'deleted-profile' },
    });

    const roster = await workshopRoster(root, {});
    assert.equal(roster.qig.draft, null, 'missing profile must not enable Automatic or Review draft in the UI');

    await assert.rejects(
        () => workshopPreview(root, { target: MINA, expressions: ['neutral'], details: CUE, mode: 'draft' }),
        err => err.status === 409 && err.code === 'draft_unavailable',
    );
    assert.equal(images.length, 0);
});

test('forced Text AI failure sanitises control characters and unreadable output returns clear 502 errors with zero image requests', async t => {
    let mode = 'http500';
    const mock = await startMockProvider(t, () => mode === 'http500'
        ? { status: 500, json: { error: { message: 'Synthetic\u0000\u001b[31m outage\nretry' } } }
        : { json: { choices: [{ message: { content: 'not json at all' } }] } });
    const { root, images } = setupAccount(t, {
        profiles: [chatProfile(mock.url)],
    });

    await assert.rejects(
        () => workshopPreview(root, { target: MINA, expressions: ['neutral'], details: CUE, mode: 'draft' }),
        err => err.status === 502
            && err.code === 'draft_failed'
            && /nothing was drawn/i.test(err.message)
            && !/[\u0000-\u001f\u007f]/.test(err.message),
    );
    mode = 'bad-json';
    await assert.rejects(
        () => workshopPreview(root, { target: MINA, expressions: ['neutral'], details: CUE, mode: 'draft' }),
        err => err.status === 502 && err.code === 'draft_unreadable' && /nothing was drawn/i.test(err.message),
    );
    assert.equal(images.length, 0, 'failed or unreadable drafts never charge for images');
});

test('campaign multi-expression draft sends PixAI SFW cues, honours 64000 ceiling, and Direct sends zero Text AI calls', async t => {
    const mock = await startMockProvider(t, () => ({ json: { choices: [{ message: { content: DRAFT_JSON } }] } }));
    const { root, images } = setupAccount(t, {
        powerUser: { custom_stopping_strings: '[]', custom_stopping_strings_macro: true },
        profiles: [chatProfile(mock.url)],
        qigSettings: { ...BASE_PIXAI, llmOverrideMaxTokens: 999999 },
    });

    const begun = await beginCampaign(root, { scenarioId: 'crown-of-thistles', tier: 'alley-cat', length: 'short', character: { name: 'Mina', archetype: 'scout' }, accept: true });
    await testing.idle();
    const campaignId = begun.body.campaign.id;
    const pc = (await workshopRoster(root, { campaignId })).groups.flatMap(group => group.people).find(person => person.base === 'pc');
    const direct = await workshopPreview(root, { campaignId, target: pc, expressions: ['neutral'], details: CUE });
    assert.equal(direct.draft, null);
    assert.equal(mock.requests.length, 0, 'Direct makes zero Text AI requests');

    const preview = await workshopPreview(root, {
        campaignId,
        target: pc,
        expressions: ['neutral', 'pleased', 'grim'],
        details: CUE,
        mode: 'draft',
    });
    assert.equal(mock.requests.length, 1, 'one Text AI request covers all three expressions');
    assert.equal(mock.requests[0].body.max_tokens, 64000, 'maxTokens is capped at 64000');
    const sent = JSON.stringify(mock.requests[0].body.messages);
    assert.ok(sent.includes('pixai'), 'PixAI provider context is sent');
    assert.ok(sent.includes('safe-for-work or fully clothed'), 'SFW garment guidance is included');
    assert.ok(sent.includes(CUE), 'literal SFW cue reaches the provider');
    const approved = Object.fromEntries(preview.faces.map(face => [face.expression, { prompt: `${face.prompt} edited`, negative: face.negative }]));
    await workshopGenerate(root, {
        campaignId,
        target: pc,
        expressions: ['neutral', 'pleased', 'grim'],
        details: CUE,
        prompts: approved,
        requestId: 'real-campaign-approve-1',
    });
    await settle(root, campaignId);
    assert.equal(images.length, 3, 'approved batch draws all three faces');
    assert.ok(images.every(call => call.prompt.endsWith('edited')), 'approved edits reach the image provider verbatim');
});
