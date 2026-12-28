import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { BK_OUTPUT_FLOOR } = await import('../src/boxes-and-kitties/budget.js');
const { LETTERING_LINE } = await import('../src/boxes-and-kitties/art/picture-words.js');
const { beginCampaign, getSettings, putSettings, rememberDirectories, testing, workshopGenerate, workshopJobs, workshopPreview, workshopRoster } = await import('../src/boxes-and-kitties/service.js');
const { captureGenerationBinding } = await import('../src/generation/profiles.js');
const { runChatProfile } = await import('../src/generation/service.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const MINA = Object.freeze({ kind: 'character', owner: 'mina-secret-owner.png', name: 'Mina Secretname' });
const CUE = 'completely sfw, wearing {{user}} scarf, long travelling coat';
const LOOK = 'a tall woman with short black hair in a heavy wool travelling coat';
const WRITTEN = Object.freeze({ prompt: 'soft morning light, muted storybook colours, painterly anime rendering', negative: 'cleavage, bare midriff' });

const BASE_PIXAI = Object.freeze({
    enabled: true,
    provider: 'pixai',
    pixaiKey: 'synthetic-not-a-key',
    pixaiModel: '1861558740588989558',
    pixaiMode: 'standard',
    pixaiPromptHelper: 'disable',
    negativePrompt: 'QIG-NEGATIVE-SENTINEL',
});

/** The Picture prompts model answers with looks for exactly the people it was asked about. */
function writtenReply(body, fields) {
    const asked = body.messages ? body.messages.map(message => message.content).join('\n') : body.prompt;
    const names = [...(/"looks": \{([^}]*)\}/.exec(asked.split('Reply with one JSON object').at(-1))?.[1] ?? '').matchAll(/"([^"]+)": "\.\.\."/g)].map(match => match[1]);
    return JSON.stringify({ ...fields, looks: Object.fromEntries(names.map(name => [name, LOOK])) });
}

async function choosePicturePrompts(root) {
    const { revision } = await getSettings(root);
    await putSettings(root, { revision, patch: { picturePrompts: { primary: { kind: 'profile', profileId: 'image-text-ai' }, fallbacks: [] } } });
}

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

async function setupAccount(t, {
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
    if (profiles.length) await choosePicturePrompts(root);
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

const chatReply = ({ body }) => ({ json: { choices: [{ message: { content: writtenReply(body ?? { prompt: '' }, WRITTEN) } }] } });
const textCalls = mock => mock.requests.filter(request => request.method === 'POST');

test('a real Chat Completion profile writes the prompt once per batch, untouched by the chat\'s own prefill, bias and stops', async t => {
    const mock = await startMockProvider(t, chatReply);
    const { root, images } = await setupAccount(t, {
        powerUser: { custom_stopping_strings: '["{{user}}:", "{{char}}:"]', custom_stopping_strings_macro: true, user_prompt_bias: 'ROLEPLAY-BIAS-SENTINEL' },
        profiles: [chatProfile(mock.url)],
    });
    const preview = await workshopPreview(root, { target: MINA, expressions: ['neutral', 'grim'], details: CUE, mode: 'draft' });
    assert.equal(textCalls(mock).length, 1, 'one request for the whole batch');
    assert.equal(textCalls(mock)[0].url, '/v1/chat/completions');
    assert.equal(images.length, 0, 'a review never asks for a picture');
    const payload = textCalls(mock)[0].body;
    assert.equal(payload.model, 'mock-chat-drafter', 'the chosen profile writes, not the active chat');
    assert.ok(payload.max_tokens >= BK_OUTPUT_FLOOR);
    assert.ok(!payload.stop?.length, 'no chat stopping strings are sent');
    const sent = JSON.stringify(payload.messages);
    assert.ok(sent.includes(CUE), 'the literal {{user}} cue arrives untouched');
    assert.doesNotMatch(sent, /mina-secret-owner|CHAT-PREFILL-SENTINEL|ROLEPLAY-BIAS-SENTINEL/);
    assert.equal(preview.draft.requests, 1);
    assert.equal(preview.draft.label, 'Image Text AI (Chat)');
    for (const face of preview.faces) {
        assert.ok(face.prompt.includes(WRITTEN.prompt) && face.prompt.includes(LOOK) && face.prompt.includes(CUE));
        assert.ok(face.negative.includes('QIG-NEGATIVE-SENTINEL') && face.negative.includes('cleavage'));
    }
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
    assert.equal(saved.power_user.custom_stopping_strings_macro, true, 'the chat\'s own setting is unchanged');
});

test('other callers of the generation service keep their structured prefill and macro checks', async t => {
    const mock = await startMockProvider(t, chatReply);
    const { directories } = await setupAccount(t, {
        powerUser: {
            custom_stopping_strings: '["{{user}}:", "{{char}}:"]',
            custom_stopping_strings_macro: true,
            structured_prefill: { enabled: true, output_method: 'instructions', override_prefill_enabled: true, override_prefill_text: 'ROLEPLAY-STRUCTURED-PREFILL' },
        },
        profiles: [chatProfile(mock.url)],
    });
    const binding = captureGenerationBinding(directories, { kind: 'profile', profileId: 'image-text-ai' });
    const ask = rawOptions => runChatProfile({ context: { directories }, binding, messages: [{ role: 'user', content: 'Unrelated caller.' }], maxTokens: 128, generationType: 'normal', rawOptions });
    await ask({ includePreset: false, resolvedStoppingStrings: [] });
    assert.ok(JSON.stringify(textCalls(mock)[0].body).includes('ROLEPLAY-STRUCTURED-PREFILL'));
    await ask({ includePreset: false, includeStructuredPrefill: false, resolvedStoppingStrings: [] });
    assert.ok(!JSON.stringify(textCalls(mock)[1].body).includes('ROLEPLAY-STRUCTURED-PREFILL'));
    await assert.rejects(
        () => runChatProfile({ context: { directories }, binding, messages: [{ role: 'user', content: 'Ordinary caller.' }], maxTokens: 128, generationType: 'quiet' }),
        /captured chat macro context/i,
    );
});

test('a real Text Completion profile writes the prompt and keeps the literal cue', async t => {
    const mock = await startMockProvider(t, ({ body }) => ({ json: { choices: [{ text: writtenReply(body ?? { prompt: '' }, WRITTEN) }] } }));
    const { root, images } = await setupAccount(t, { profiles: [textProfile(mock.url)] });
    const preview = await workshopPreview(root, { target: MINA, expressions: ['neutral', 'happy'], details: CUE, mode: 'draft' });
    assert.equal(textCalls(mock).length, 1);
    assert.equal(textCalls(mock)[0].url, '/v1/completions');
    assert.equal(images.length, 0);
    assert.ok(textCalls(mock)[0].body.prompt.includes(CUE));
    assert.ok(!textCalls(mock)[0].body.prompt.includes('mina-secret-owner.png'));
    assert.equal(preview.draft.requests, 1);
    assert.ok(preview.faces.every(face => face.prompt.includes(WRITTEN.prompt)));
});

test('a service error and an unreadable answer leave the standard prompts and a clean reason', async t => {
    let broken = 'http500';
    const mock = await startMockProvider(t, () => (broken === 'http500'
        ? { status: 500, json: { error: { message: 'Synthetic\u0000\u001b[31m outage\nretry' } } }
        : { json: { choices: [{ message: { content: 'not json at all' } }] } }));
    const { root, images } = await setupAccount(t, { profiles: [chatProfile(mock.url)] });
    for (const kind of ['http500', 'bad-json']) {
        broken = kind;
        const preview = await workshopPreview(root, { target: MINA, expressions: ['neutral'], details: CUE, mode: 'draft' });
        assert.equal(preview.draft, null);
        assert.match(preview.note, /^Picture prompts could not answer \(.+\), so the standard prompt was used\.$/);
        // eslint-disable-next-line no-control-regex
        assert.doesNotMatch(preview.note, /[\u0000-\u001f\u007f]/);
        assert.ok(preview.faces[0].prompt.includes(CUE) && preview.faces[0].prompt.includes(LETTERING_LINE));
    }
    assert.equal(images.length, 0);
});

test('a campaign review costs one request for three faces, and approved edits are drawn word for word', async t => {
    const mock = await startMockProvider(t, chatReply);
    const { root, images } = await setupAccount(t, { profiles: [chatProfile(mock.url)] });
    const begun = await beginCampaign(root, { scenarioId: 'crown-of-thistles', tier: 'alley-cat', length: 'short', character: { name: 'Mina', archetype: 'scout' }, accept: true });
    await testing.idle();
    const campaignId = begun.body.campaign.id;
    const writers = () => textCalls(mock).filter(request => JSON.stringify(request.body).includes('Write the prompt for an image model'));
    const pc = (await workshopRoster(root, { campaignId })).groups.flatMap(group => group.people).find(person => person.base === 'pc');
    const expressions = ['neutral', 'pleased', 'grim'];
    const preview = await workshopPreview(root, { campaignId, target: pc, expressions, details: CUE, mode: 'draft' });
    assert.equal(writers().length, 1);
    const sent = JSON.stringify(writers()[0].body.messages);
    assert.ok(sent.includes('pixai') && sent.includes('fully clothed') && sent.includes(CUE));
    const approved = Object.fromEntries(preview.faces.map(face => [face.expression, { prompt: `${face.prompt} edited`, negative: face.negative }]));
    await workshopGenerate(root, { campaignId, target: pc, expressions, details: CUE, prompts: approved, requestId: 'real-campaign-approve-1' });
    await settle(root, campaignId);
    assert.equal(images.length, 3);
    assert.deepEqual(images.map(call => call.prompt).sort(), Object.values(approved).map(entry => entry.prompt).sort());
    assert.equal(writers().length, 1, 'approved words ask for nothing more');
});
