import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { buildPixaiImageRequestFromSettings, createPixaiTask, PIXAI_CREATE_URL } = await import('../public/scripts/extensions/quick-image-gen/lib/pixai.js');
const { composeDraftPrompt } = await import('../src/boxes-and-kitties/art/prompt-fit.js');
const { cleanDescriptionData, MAX_DRAFT_APPEARANCE_CHARS } = await import('../src/boxes-and-kitties/art/qig.js');
const { beginCampaign, getSettings, putSettings, rememberDirectories, testing, workshopGenerate, workshopJobs, workshopPreview, workshopRoster } = await import('../src/boxes-and-kitties/service.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const STYLE_CUE = 'Anime, flat colouring, Trigger style, adorable, cel-shaded, elaborate lighting, completely sfw';
const LONG_INTERVIEW = [
    'INTERVIEW-Q-SENTINEL: Interviewer: What scares you most? Character: "I fear forgetting the rain."',
    ...Array.from({ length: 42 }, (_, i) => `DIALOGUE-FEAR-SENTINEL-${i}: Interviewer asks question ${i} about childhood memories, politics, debts and quiet rumours at the dockyard.`),
    'LATE-VISUAL-OUTFIT-SENTINEL: emerald pleated cloak, round brass spectacles, high-collared cream blouse, dark wool skirt and leather satchel.',
].join('\n');

const LOOK = 'high-collared cream blouse, emerald pleated cloak fastened at the throat, dark wool skirt, velvet beret, round brass spectacles and leather satchel';
const WRITTEN = Object.freeze({
    prompt: 'Adorable anime rendering in bold Trigger-inspired cel-shaded flat colouring with crisp ink outlines and elaborate rim lighting',
    negative: 'cleavage, bare midriff, nsfw, scenic background, floor shadows, text, watermark',
    expressions: {
        neutral: 'relaxed upright stance, hands resting at the satchel strap, calm friendly gaze',
        pleased: 'warm bright smile, slightly tilted head, one hand lightly raised',
        grim: 'narrowed eyes, set jaw, shoulders squared defensively',
    },
});

const PIXAI_BASE = Object.freeze({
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
        avatars: path.join(root, 'User Avatars'),
        userImages: path.join(root, 'user', 'images'),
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
    return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

async function setupAccount(t, { profiles, qigSettings = PIXAI_BASE, cmEnabled = true, personaDescription = LONG_INTERVIEW } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-ws-no-preset-'));
    const directories = createDirectories(root);
    const images = [];
    const settings = {
        _settingsRevision: 1,
        main_api: 'openai',
        max_context: 64000,
        power_user: {
            custom_stopping_strings: '[]',
            custom_stopping_strings_macro: true,
            persona_selected: 'hero.png',
            personas: { 'hero.png': 'Synth Hero' },
            persona_descriptions: {
                'hero.png': {
                    description: personaDescription,
                    appendices: [
                        { id: 'cloak', name: 'Cloak Note', description: 'CHOSEN-NOTE-SENTINEL: velvet beret and brass clasp.' },
                        { id: 'other', name: 'Other Note', description: 'UNRELATED-NOTE-SENTINEL: iron crown.' },
                    ],
                },
            },
        },
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: 'http://127.0.0.1:1/v1',
            custom_model: 'unused-active-chat',
            openai_max_context: 64000,
        },
        textgenerationwebui_settings: {
            type: 'ooba',
            api_server: 'http://127.0.0.1:1',
            max_context: 64000,
        },
        instruct: { enabled: true, input_sequence: '{{user}}:', output_sequence: '{{char}}:' },
        extension_settings: {
            disabledExtensions: cmEnabled ? [] : ['connection-manager'],
            connectionManager: { profiles },
        },
    };
    fs.mkdirSync(path.join(root, 'User Avatars'), { recursive: true });
    fs.writeFileSync(path.join(root, 'User Avatars', 'hero.png'), PNG);
    const settingsPath = path.join(root, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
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
    return { root, directories, images, settingsPath };
}

async function settle(root, campaignId = '') {
    const deadline = Date.now() + 8000;
    while ((await workshopJobs(root, { campaignId })).pending) {
        if (Date.now() > deadline) throw new Error('Workshop jobs did not finish.');
        await new Promise(resolve => setTimeout(resolve, 20));
    }
}

const chatReply = ({ body }) => ({ json: { choices: [{ message: { content: writtenReply(body ?? { prompt: '' }, WRITTEN) } }] } });
const textReply = ({ body }) => ({ json: { choices: [{ text: writtenReply(body ?? { prompt: '' }, WRITTEN) }] } });
const writersOf = mock => mock.requests.filter(request => request.method === 'POST' && JSON.stringify(request.body).includes('Write the prompt for an image model'));
const SYNTH = Object.freeze({ kind: 'character', owner: 'synth.png', name: 'Synth' });
const chatProfile = (mock, extra = {}) => ({ id: 'image-text-ai', name: 'Image Text AI', mode: 'cc', api: 'custom', 'api-url': `${mock.url}/v1`, model: 'mock-chat-drafter', exclude: [], ...extra });
const textProfile = (mock, extra = {}) => ({ id: 'image-text-ai', name: 'Image Text AI (Text)', mode: 'tc', api: 'ooba', 'api-url': mock.url, model: 'mock-text-drafter', exclude: [], ...extra });

for (const [name, preset] of [['absent preset', {}], ['blank preset', { preset: '' }]]) {
    for (const [kind, profileOf, reply] of [['Chat', chatProfile, chatReply], ['Text', textProfile, textReply]]) {
        test(`${kind} Completion writes a prompt with ${name} and leaves the profile alone`, async t => {
            const mock = await startMockProvider(t, reply);
            const { root, settingsPath } = await setupAccount(t, { profiles: [profileOf(mock, preset)] });
            const before = fs.readFileSync(settingsPath, 'utf8');
            const preview = await workshopPreview(root, { target: SYNTH, expressions: ['neutral', 'pleased'], details: STYLE_CUE, mode: 'draft' });
            assert.equal(writersOf(mock).length, 1);
            assert.equal(preview.draft?.requests, 1, preview.note);
            assert.equal(preview.faces.length, 2);
            assert.equal(fs.readFileSync(settingsPath, 'utf8'), before);
        });
    }
}

test('a profile that cannot be used gives its own reason and the standard prompt', async t => {
    const mock = await startMockProvider(t, chatReply);
    const cases = [
        [{ profiles: [chatProfile(mock, { preset: 'Removed Preset Name' })] }, /preset no longer exists/i],
        [{ profiles: [chatProfile(mock, { model: '' })] }, /model/i],
        [{ profiles: [chatProfile(mock)], cmEnabled: false }, /disabled/i],
    ];
    for (const [setup, reason] of cases) {
        const { root } = await setupAccount(t, setup);
        const preview = await workshopPreview(root, { target: SYNTH, expressions: ['neutral'], details: STYLE_CUE, mode: 'draft' });
        assert.equal(preview.draft, null);
        assert.match(preview.note, reason);
        assert.doesNotMatch(preview.note, /\.\.|\.\)/, 'single punctuation');
        assert.ok(preview.faces[0].prompt.includes(STYLE_CUE));
    }
    const missing = await setupAccount(t, { profiles: [] });
    const none = await workshopPreview(missing.root, { target: SYNTH, expressions: ['neutral'], details: STYLE_CUE, mode: 'draft' });
    assert.match(none.note, /no text model is connected/);
    assert.equal(writersOf(mock).length, 0);
});

const RAW = /INTERVIEW-Q-SENTINEL|DIALOGUE-FEAR-SENTINEL|LATE-VISUAL-OUTFIT-SENTINEL|CHOSEN-NOTE-SENTINEL/;

async function heroTarget(root) {
    const hero = (await workshopRoster(root, {})).groups.flatMap(group => group.people).find(person => person.lib?.kind === 'persona');
    assert.ok(hero, 'the Persona is in the Workshop');
    return { ...hero.lib, name: hero.name, noteId: 'cloak' };
}

test('long appearance notes always reach the writer, whatever an old browser tab says, and never the picture prompt raw', async t => {
    const mock = await startMockProvider(t, chatReply);
    const { root, images } = await setupAccount(t, { profiles: [chatProfile(mock)] });
    const target = await heroTarget(root);
    const expressions = ['neutral', 'pleased', 'grim'];
    const review = await workshopPreview(root, { target, expressions, details: STYLE_CUE, mode: 'draft', context: false });
    const sent = JSON.stringify(writersOf(mock)[0].body.messages);
    assert.match(sent, /LATE-VISUAL-OUTFIT-SENTINEL/, 'a late detail survives');
    assert.match(sent, /CHOSEN-NOTE-SENTINEL/);
    assert.doesNotMatch(sent, /UNRELATED-NOTE-SENTINEL|hero\.png/);
    assert.ok(review.draft.appearanceChars > 4000);
    assert.equal(images.length, 0);
    for (const face of review.faces) {
        assert.match(face.prompt, /emerald pleated cloak/);
        assert.match(face.prompt, /#FF00FF/);
        assert.doesNotMatch(face.prompt, RAW);
        assert.doesNotMatch(face.prompt, /reference sprite/i, 'a text-only service is never told about a reference');
    }

    const approved = Object.fromEntries(review.faces.map(face => [face.expression, { prompt: `${face.prompt} brass compass`, negative: face.negative }]));
    await workshopGenerate(root, { target, expressions, details: STYLE_CUE, prompts: approved, requestId: 'review-edit-1' });
    await settle(root);
    assert.equal(writersOf(mock).length, 1);
    assert.equal(images.length, 3);
    assert.ok(images.every(call => call.prompt.endsWith('brass compass')));

    const begun = await beginCampaign(root, { scenarioId: 'crown-of-thistles', tier: 'alley-cat', length: 'short', persona: { id: 'hero.png', noteIds: ['cloak'] }, character: { name: 'Synth Hero', archetype: 'scout' }, accept: true });
    await testing.idle();
    const campaignId = begun.body.campaign.id;
    const drawn = images.length;
    const asked = writersOf(mock).length;
    await workshopGenerate(root, { campaignId, target: { base: 'pc', name: 'Synth Hero', noteId: 'cloak' }, expressions: ['neutral', 'grim'], details: STYLE_CUE, requestId: 'camp-auto-1' });
    await settle(root, campaignId);
    assert.equal(writersOf(mock).length, asked + 1, 'Automatic asks once for the campaign batch');
    const inCampaign = JSON.stringify(writersOf(mock).at(-1).body.messages);
    assert.match(inCampaign, /LATE-VISUAL-OUTFIT-SENTINEL|look already settled/);
    assert.doesNotMatch(inCampaign, /UNRELATED-NOTE-SENTINEL/);
    const pictures = images.slice(drawn).map(call => call.prompt);
    assert.equal(pictures.length, 2);
    assert.ok(pictures.some(prompt => prompt.includes('relaxed upright stance')) && pictures.some(prompt => prompt.includes('narrowed eyes')));
    assert.ok(pictures.every(prompt => !RAW.test(prompt)));
});

test('notes over 16,000 characters keep the chosen Scenario Note, the start and the end', async t => {
    const edge = cleanDescriptionData(`${'A'.repeat(15970)} EDGE-TAIL-SENTINEL-${'B'.repeat(12)}`, MAX_DRAFT_APPEARANCE_CHARS);
    assert.ok(edge.length > 15900 && edge.length <= MAX_DRAFT_APPEARANCE_CHARS);
    assert.match(edge, /EDGE-TAIL-SENTINEL/);

    const mock = await startMockProvider(t, chatReply);
    const personaDescription = [
        'HEAD-VISUAL-SENTINEL: tall slender traveller.',
        ...Array.from({ length: 240 }, (_, i) => `FILLER-INTERVIEW-${i}: Long conversational background entry number ${i} about guilds, ferries, recipes and politics.`),
        'She is drawn completely naked in old sketches.',
        'TAIL-VISUAL-SENTINEL: cobalt braided scarf and copper lantern clasp.',
    ].join(' ');
    const { root } = await setupAccount(t, { personaDescription, profiles: [chatProfile(mock)] });
    const { draft } = await workshopPreview(root, { target: await heroTarget(root), expressions: ['neutral'], details: STYLE_CUE, mode: 'draft' });
    const sent = JSON.stringify(writersOf(mock)[0].body.messages);
    assert.equal(draft.appearanceTruncated, true);
    assert.equal(draft.appearanceLimit, MAX_DRAFT_APPEARANCE_CHARS);
    assert.ok(draft.appearanceSourceChars > 20000);
    assert.ok(draft.appearanceChars > 15000 && draft.appearanceChars <= MAX_DRAFT_APPEARANCE_CHARS);
    assert.equal(draft.appearanceNoteTruncated, false);
    for (const kept of [/CHOSEN-NOTE-SENTINEL/, /HEAD-VISUAL-SENTINEL/, /TAIL-VISUAL-SENTINEL/]) assert.match(sent, kept);
    assert.doesNotMatch(sent, /naked/i, 'a line that fights the safe cue is not sent');
});

test('composeDraftPrompt always names the asked backdrop colour and keeps the cue and the lettering rule', () => {
    const { prompt } = composeDraftPrompt({
        draft: { positive: 'Anime full-figure sprite against a chroma-key magenta (#FF00FF) backdrop', expressions: { neutral: 'calm upright stance' } },
        expression: 'neutral',
        editMode: false,
        keySpec: 'solid flat pure bright chroma-key green (#00FF00) background',
        safe: true,
        cues: 'red scarf',
        limit: 2000,
    });
    assert.match(prompt, /#00FF00/);
    assert.match(prompt, /safe for work and fully clothed/i);
    assert.match(prompt, /red scarf/);
    assert.match(prompt, /Paint no lettering/);
});

test('PixAI gets written, edited and refused prompts exactly as they should arrive', async t => {
    const mock = await startMockProvider(t, chatReply);
    const { root, images } = await setupAccount(t, { profiles: [chatProfile(mock)] });
    const target = await heroTarget(root);
    await workshopGenerate(root, { target, expressions: ['pleased'], details: STYLE_CUE, requestId: 'pixai-auto-1' });
    await settle(root);
    const review = await workshopPreview(root, { target, expressions: ['grim'], details: STYLE_CUE, mode: 'draft' });
    assert.deepEqual(review.faces.map(face => face.expression), ['grim'], 'only the asked face is reviewed');
    const edited = { grim: { prompt: `${review.faces[0].prompt}, brass compass`, negative: `${review.faces[0].negative}, extra hats` } };
    const body = { target, expressions: ['grim'], details: STYLE_CUE, prompts: edited, requestId: 'pixai-review-1' };
    await workshopGenerate(root, body);
    assert.equal((await workshopGenerate(root, body)).idempotent, true);
    await settle(root);
    assert.equal(images.length, 2, 'a resent approval never draws twice');
    await assert.rejects(workshopGenerate(root, { ...body, requestId: 'too-long', prompts: { grim: { prompt: 'x'.repeat(4097) } } }), { code: 'prompt_too_long' });

    const outbound = [];
    const fakeFetch = async (url, init) => {
        outbound.push({ url, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ id: `task-${outbound.length}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    for (const call of images) {
        const { body: pixai } = buildPixaiImageRequestFromSettings(PIXAI_BASE, call.prompt, call.negative, 0);
        await createPixaiTask({ body: pixai, apiKey: PIXAI_BASE.pixaiKey, fetchImpl: fakeFetch });
    }
    for (const request of outbound) {
        assert.equal(request.url, PIXAI_CREATE_URL);
        assert.equal(request.body.modelVersionId, PIXAI_BASE.pixaiModel);
        assert.match(request.body.prompt, /#FF00FF/);
        assert.match(request.body.prompt, /Paint no lettering/);
        assert.match(request.body.negativePrompt, /QIG-NEGATIVE-SENTINEL/);
        assert.doesNotMatch(request.body.prompt, RAW);
    }
    assert.match(outbound[0].body.prompt, /warm bright smile/);
    assert.equal(outbound[1].body.prompt, edited.grim.prompt);
    assert.equal(outbound[1].body.negativePrompt, edited.grim.negative);
});
