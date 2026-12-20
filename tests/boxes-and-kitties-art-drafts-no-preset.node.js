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
const { buildPixaiImageRequestFromSettings, createPixaiTask, PIXAI_CREATE_URL } = await import('../public/scripts/extensions/quick-image-gen/lib/pixai.js');
const { composeDraftPrompt } = await import('../src/boxes-and-kitties/art/prompt-fit.js');
const { cleanDescriptionData, MAX_DRAFT_APPEARANCE_CHARS } = await import('../src/boxes-and-kitties/art/qig.js');
const { beginCampaign, rememberDirectories, testing, workshopGenerate, workshopJobs, workshopPreview, workshopRoster } = await import('../src/boxes-and-kitties/service.js');
const { captureGenerationBinding } = await import('../src/generation/profiles.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const STYLE_CUE = 'Anime, flat colouring, Trigger style, adorable, cel-shaded, elaborate lighting, completely sfw';
const LONG_INTERVIEW = [
    'INTERVIEW-Q-SENTINEL: Interviewer: What scares you most? Character: "I fear forgetting the rain."',
    ...Array.from({ length: 42 }, (_, i) => `DIALOGUE-FEAR-SENTINEL-${i}: Interviewer asks question ${i} about childhood memories, politics, debts and quiet rumours at the dockyard.`),
    'LATE-VISUAL-OUTFIT-SENTINEL: emerald pleated cloak, round brass spectacles, high-collared cream blouse, dark wool skirt and leather satchel.',
].join('\n');

const SYNTHETIC_DRAFT = JSON.stringify({
    positive: 'Adorable anime character sprite in bold Trigger-inspired cel-shaded flat colouring with crisp ink outlines and elaborate rim lighting, wearing a high-collared cream blouse, emerald pleated cloak fastened at the throat, dark wool skirt, velvet beret, round brass spectacles and leather satchel, standing full figure from head to toe with both feet in frame against a solid flat pure bright chroma-key magenta (#FF00FF) backdrop',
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

function setupAccount(t, { profiles, qigSettings = PIXAI_BASE, cmEnabled = true, personaDescription = LONG_INTERVIEW } = {}) {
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

for (const presetCase of [
    { name: 'absent preset', apply: p => { delete p.preset; } },
    { name: 'blank preset', apply: p => { p.preset = ''; } },
    { name: 'UI <None> sentinel preset', apply: p => { p.preset = '<None>'; } },
    { name: 'deleted preset', apply: p => { p.preset = 'Removed Preset Name'; } },
]) {
    test(`Chat Completion draft succeeds with ${presetCase.name} (and deleted QIG override preset) without mutating profile`, async t => {
        const mock = await startMockProvider(t, () => ({ json: { choices: [{ message: { content: SYNTHETIC_DRAFT } }] } }));
        const profile = {
            id: 'image-text-ai',
            name: 'Image Text AI',
            mode: 'cc',
            api: 'custom',
            'api-url': `${mock.url}/v1`,
            model: 'mock-chat-drafter',
            exclude: [],
        };
        presetCase.apply(profile);
        const { root, settingsPath } = setupAccount(t, {
            profiles: [profile],
            qigSettings: { ...PIXAI_BASE, llmOverridePreset: 'Deleted Override Preset' },
        });
        const beforeSettings = fs.readFileSync(settingsPath, 'utf8');

        const preview = await workshopPreview(root, {
            target: { kind: 'character', owner: 'synth.png', name: 'Synth' },
            expressions: ['neutral', 'pleased'],
            details: STYLE_CUE,
            mode: 'draft',
        });

        assert.equal(mock.requests.length, 1);
        assert.equal(mock.requests[0].body.max_tokens, DRAFT_MIN_OUTPUT_TOKENS);
        assert.equal(preview.draft.requests, 1);
        assert.equal(preview.faces.length, 2);
        assert.equal(fs.readFileSync(settingsPath, 'utf8'), beforeSettings, 'persisted profile is untouched');
    });

    test(`Text Completion draft succeeds with ${presetCase.name} without mutating profile`, async t => {
        const mock = await startMockProvider(t, () => ({ json: { choices: [{ text: SYNTHETIC_DRAFT }] } }));
        const profile = {
            id: 'image-text-ai',
            name: 'Image Text AI (Text)',
            mode: 'tc',
            api: 'ooba',
            'api-url': mock.url,
            model: 'mock-text-drafter',
            exclude: [],
        };
        presetCase.apply(profile);
        const { root, settingsPath } = setupAccount(t, { profiles: [profile] });
        const beforeSettings = fs.readFileSync(settingsPath, 'utf8');

        const preview = await workshopPreview(root, {
            target: { kind: 'character', owner: 'synth.png', name: 'Synth' },
            expressions: ['neutral'],
            details: STYLE_CUE,
            mode: 'draft',
        });

        assert.equal(mock.requests.length, 1);
        assert.equal(mock.requests[0].url, '/v1/completions');
        assert.equal(mock.requests[0].body.max_tokens, DRAFT_MIN_OUTPUT_TOKENS);
        assert.equal(preview.draft.requests, 1);
        assert.equal(fs.readFileSync(settingsPath, 'utf8'), beforeSettings, 'persisted profile is untouched');
    });
}

test('normal profile resolver keeps preset validation while genuine errors stay visible with single punctuation', async t => {
    const mock = await startMockProvider(t, () => ({ json: { choices: [{ message: { content: SYNTHETIC_DRAFT } }] } }));
    const deletedPresetProfile = {
        id: 'image-text-ai',
        name: 'Bad Preset',
        mode: 'cc',
        api: 'custom',
        'api-url': `${mock.url}/v1`,
        model: 'mock-chat-drafter',
        preset: 'Removed Preset Name',
    };
    const { root, directories } = setupAccount(t, { profiles: [deletedPresetProfile] });
    assert.throws(
        () => captureGenerationBinding(directories, { kind: 'profile', profileId: 'image-text-ai' }),
        /completion preset no longer exists/i,
    );

    // Missing model stays visible with single punctuation (no doubled '..').
    const noModel = setupAccount(t, {
        profiles: [{ id: 'image-text-ai', name: 'No Model', mode: 'cc', api: 'custom', 'api-url': `${mock.url}/v1`, model: '' }],
    });
    await assert.rejects(
        () => workshopPreview(noModel.root, { target: { kind: 'character', owner: 'x.png', name: 'X' }, expressions: ['neutral'], details: STYLE_CUE, mode: 'draft' }),
        err => err.status === 409 && err.code === 'draft_unavailable' && !/\.\./.test(err.message) && /model/i.test(err.message),
    );

    // Disabled Connection Manager stays visible with single punctuation.
    const disabled = setupAccount(t, { profiles: [deletedPresetProfile], cmEnabled: false });
    await assert.rejects(
        () => workshopPreview(disabled.root, { target: { kind: 'character', owner: 'x.png', name: 'X' }, expressions: ['neutral'], details: STYLE_CUE, mode: 'draft' }),
        err => err.status === 409 && err.code === 'draft_unavailable' && !/\.\./.test(err.message) && /disabled/i.test(err.message),
    );

    // Missing profile reports null draft label and rejects direct draft preview cleanly.
    const missing = setupAccount(t, { profiles: [] });
    assert.equal((await workshopRoster(missing.root, {})).qig.draft, null);
    await assert.rejects(
        () => workshopPreview(missing.root, { target: { kind: 'character', owner: 'x.png', name: 'X' }, expressions: ['neutral'], details: STYLE_CUE, mode: 'draft' }),
        err => err.status === 409 && err.code === 'draft_unavailable' && !/\.\./.test(err.message),
    );
    assert.equal(mock.requests.length, 0);
    assert.ok(root);
});

test('long synthetic interview: late visual trait & chosen note reach Text AI when shared, never tacked raw onto preview or image payload', async t => {
    const mock = await startMockProvider(t, () => ({ json: { choices: [{ message: { content: SYNTHETIC_DRAFT } }] } }));
    const { root, images } = setupAccount(t, {
        profiles: [{
            id: 'image-text-ai',
            name: 'Image Text AI',
            mode: 'cc',
            api: 'custom',
            'api-url': `${mock.url}/v1`,
            model: 'mock-chat-drafter',
            preset: '<None>',
        }],
    });
    const note = { id: 'cloak', name: 'Cloak Note' };

    const roster = await workshopRoster(root, {});
    const hero = roster.groups.flatMap(g => g.people).find(p => p.lib?.kind === 'persona');
    assert.ok(hero, 'persona appears in Workshop roster');
    const target = { ...hero.lib, name: hero.name, noteId: note.id };

    // 1. Privacy off: interview and notes are NOT sent to Text AI; text-only PixAI gets no reference wording.
    const privOff = await workshopPreview(root, { target, expressions: ['neutral', 'pleased'], details: STYLE_CUE, mode: 'draft', context: false });
    const offInput = JSON.stringify(mock.requests[0].body.messages);
    assert.doesNotMatch(offInput, /INTERVIEW-Q-SENTINEL|DIALOGUE-FEAR-SENTINEL|LATE-VISUAL-OUTFIT-SENTINEL|CHOSEN-NOTE-SENTINEL|UNRELATED-NOTE-SENTINEL/);
    assert.match(offInput, /Reference image: none \(text-only image request\)/i);
    assert.equal(privOff.textOnly, true);
    assert.equal(privOff.draft.appearanceChars, 0);

    // 2. Privacy on (Review cancel): late visual trait (>4000 chars in) and chosen note DO reach Text AI.
    const privOn = await workshopPreview(root, { target, expressions: ['neutral', 'pleased', 'grim'], details: STYLE_CUE, mode: 'draft', context: true });
    const onInput = JSON.stringify(mock.requests[1].body.messages);
    assert.ok(privOn.draft.appearanceChars > 4000, `expected >4000 appearance chars, got ${privOn.draft.appearanceChars}`);
    assert.match(onInput, /LATE-VISUAL-OUTFIT-SENTINEL/, 'late visual detail survives beyond 3600 chars');
    assert.match(onInput, /CHOSEN-NOTE-SENTINEL/, 'chosen Scenario Note reaches Text AI');
    assert.doesNotMatch(onInput, /UNRELATED-NOTE-SENTINEL/, 'unrelated note stays private');
    assert.equal(images.length, 0, 'Review cancel charges zero images');

    for (const face of privOn.faces) {
        assert.match(face.prompt, /emerald pleated cloak/);
        assert.match(face.prompt, /round brass spectacles/);
        assert.match(face.prompt, /velvet beret/);
        assert.match(face.prompt, /#FF00FF/);
        assert.doesNotMatch(face.prompt, /INTERVIEW-Q-SENTINEL|DIALOGUE-FEAR-SENTINEL|LATE-VISUAL-OUTFIT-SENTINEL|CHOSEN-NOTE-SENTINEL/);
        assert.doesNotMatch(face.prompt, /Character appearance data|Art cues from the player|Art direction drafted from those cues/);
        assert.doesNotMatch(face.prompt, /reference sprite/i, 'text-only PixAI never pretends a reference is attached');
    }

    // 3. Review edit + approve in Library: edited prompt goes verbatim with zero raw card behind it.
    const approved = Object.fromEntries(privOn.faces.map(f => [f.expression, { prompt: `${f.prompt} brass compass`, negative: f.negative }]));
    await workshopGenerate(root, { target, expressions: ['neutral', 'pleased', 'grim'], details: STYLE_CUE, prompts: approved, requestId: 'review-edit-1' });
    await settle(root);
    assert.equal(mock.requests.length, 2, 'approve does not draft a second time');
    assert.equal(images.length, 3);
    for (const call of images) {
        assert.ok(call.prompt.endsWith('brass compass'));
        assert.doesNotMatch(call.prompt, /INTERVIEW-Q-SENTINEL|DIALOGUE-FEAR-SENTINEL|Character appearance data|reference sprite/i);
    }

    // 4. Campaign Automatic draft: 1 text call + 2 image calls, complete clean prompt.
    const begun = await beginCampaign(root, { scenarioId: 'crown-of-thistles', tier: 'alley-cat', length: 'short', persona: { id: 'hero.png', noteIds: ['cloak'] }, character: { name: 'Synth Hero', archetype: 'scout' }, accept: true });
    const campaignId = begun.body.campaign.id;
    const campRoster = await workshopRoster(root, { campaignId });
    const pc = campRoster.groups.flatMap(g => g.people).find(p => p.base === 'pc');
    const campPreview = await workshopPreview(root, {
        campaignId,
        target: { base: 'pc', name: pc.name, noteId: note.id },
        expressions: ['neutral', 'grim'],
        details: STYLE_CUE,
        mode: 'draft',
        context: true,
    });
    assert.equal(mock.requests.length, 3, 'one Text AI call for the campaign batch');
    const campOnInput = JSON.stringify(mock.requests[2].body.messages);
    assert.match(campOnInput, /LATE-VISUAL-OUTFIT-SENTINEL/, 'campaign PC receives late visual detail');
    assert.match(campOnInput, /CHOSEN-NOTE-SENTINEL/, 'campaign PC receives chosen Scenario Note');
    assert.doesNotMatch(campOnInput, /UNRELATED-NOTE-SENTINEL/, 'campaign PC excludes unselected note');
    const campPrompts = Object.fromEntries(campPreview.faces.map(f => [f.expression, { prompt: f.prompt, negative: f.negative }]));
    await workshopGenerate(root, {
        campaignId,
        target: { base: 'pc', name: pc.name, noteId: note.id },
        expressions: ['neutral', 'grim'],
        details: STYLE_CUE,
        prompts: campPrompts,
        requestId: 'camp-auto-1',
    });
    await settle(root, campaignId);
    assert.equal(images.length, 5, 'campaign batch adds exactly 2 image requests');
    assert.ok(campPreview.faces[0].prompt.includes('relaxed upright stance'));
    assert.ok(campPreview.faces[1].prompt.includes('narrowed eyes'));
    assert.doesNotMatch(images[3].prompt, /INTERVIEW-Q-SENTINEL|DIALOGUE-FEAR-SENTINEL|Character appearance data/);

    // 5. Direct mode remains untouched (0 Text AI calls).
    const direct = await workshopPreview(root, { target, expressions: ['neutral'], details: STYLE_CUE });
    assert.equal(mock.requests.length, 3, 'Direct never calls Text AI');
    assert.match(direct.faces[0].prompt, /Character appearance data/, 'Direct keeps raw appearance wording');
});

test('16k draft appearance cap scales proportionally and protects selected Scenario Note in Library and Campaign', async t => {
    // 1. 16,001 chars must NOT collapse to the 3,505-char head/tail fallback.
    const edgeInput = `${'A'.repeat(15970)} EDGE-TAIL-SENTINEL-${'B'.repeat(12)}`;
    assert.ok(edgeInput.length > MAX_DRAFT_APPEARANCE_CHARS);
    const edgeCleaned = cleanDescriptionData(edgeInput, MAX_DRAFT_APPEARANCE_CHARS);
    assert.ok(edgeCleaned.length <= MAX_DRAFT_APPEARANCE_CHARS);
    assert.ok(edgeCleaned.length > 15900, `expected near-16k output, got ${edgeCleaned.length}`);
    assert.match(edgeCleaned, /EDGE-TAIL-SENTINEL/);

    // 2. 20k Persona description + selected Scenario Note keeps the note intact and flags truncation explicitly.
    const mock = await startMockProvider(t, () => ({ json: { choices: [{ message: { content: SYNTHETIC_DRAFT } }] } }));
    const hugeDescription = [
        'HEAD-VISUAL-SENTINEL: tall slender traveller.',
        ...Array.from({ length: 240 }, (_, i) => `FILLER-INTERVIEW-${i}: Long conversational background entry number ${i} about guilds, ferries, recipes and politics.`),
        'TAIL-VISUAL-SENTINEL: cobalt braided scarf and copper lantern clasp.',
    ].join(' ');
    assert.ok(hugeDescription.length > 20000);
    const { root } = setupAccount(t, {
        personaDescription: hugeDescription,
        profiles: [{
            id: 'image-text-ai',
            name: 'Image Text AI',
            mode: 'cc',
            api: 'custom',
            'api-url': `${mock.url}/v1`,
            model: 'mock-chat-drafter',
            preset: '<None>',
        }],
    });

    const note = { id: 'cloak', name: 'Cloak Note' };
    const roster = await workshopRoster(root, {});
    const hero = roster.groups.flatMap(g => g.people).find(p => p.lib?.kind === 'persona');
    const target = { ...hero.lib, name: hero.name, noteId: note.id };

    const libPreview = await workshopPreview(root, { target, expressions: ['neutral'], details: STYLE_CUE, mode: 'draft', context: true });
    const libInput = JSON.stringify(mock.requests[0].body.messages);
    assert.equal(libPreview.draft.appearanceTruncated, true);
    assert.equal(libPreview.draft.appearanceLimit, MAX_DRAFT_APPEARANCE_CHARS);
    assert.ok(libPreview.draft.appearanceSourceChars > 20000);
    assert.ok(libPreview.draft.appearanceChars > 15900 && libPreview.draft.appearanceChars <= MAX_DRAFT_APPEARANCE_CHARS);
    assert.equal(libPreview.draft.appearanceNoteTruncated, false);
    assert.ok(libPreview.draft.appearanceNoteChars > 0);
    assert.match(libInput, /CHOSEN-NOTE-SENTINEL/, 'selected note must never be starved by a 20k description');
    assert.match(libInput, /HEAD-VISUAL-SENTINEL/, 'head trait preserved');
    assert.match(libInput, /TAIL-VISUAL-SENTINEL/, 'tail trait preserved');

    const begun = await beginCampaign(root, { scenarioId: 'crown-of-thistles', tier: 'alley-cat', length: 'short', persona: { id: 'hero.png', noteIds: ['cloak'] }, character: { name: 'Synth Hero', archetype: 'scout' }, accept: true });
    const campaignId = begun.body.campaign.id;
    const campPreview = await workshopPreview(root, {
        campaignId,
        target: { base: 'pc', name: 'Synth Hero', noteId: note.id },
        expressions: ['neutral'],
        details: STYLE_CUE,
        mode: 'draft',
        context: true,
    });
    const campInput = JSON.stringify(mock.requests[1].body.messages);
    assert.equal(campPreview.draft.appearanceTruncated, true);
    assert.equal(campPreview.draft.appearanceNoteTruncated, false);
    assert.ok(campPreview.draft.appearanceNoteChars > 0);
    assert.ok(campPreview.draft.appearanceSourceChars > 20000);
    assert.ok(campPreview.draft.appearanceChars > 15900 && campPreview.draft.appearanceChars <= MAX_DRAFT_APPEARANCE_CHARS);
    assert.match(campInput, /CHOSEN-NOTE-SENTINEL/);
    assert.match(campInput, /HEAD-VISUAL-SENTINEL/);
    assert.match(campInput, /TAIL-VISUAL-SENTINEL/);
});

test('composeDraftPrompt enforces the requested chroma-key hex when draft omits or swaps it', () => {
    const { prompt } = composeDraftPrompt({
        draft: {
            positive: 'Anime full-figure sprite standing head to toe against a solid chroma-key magenta (#FF00FF) backdrop',
            expressions: { neutral: 'calm upright stance' },
        },
        expression: 'neutral',
        editMode: false,
        keySpec: 'solid flat pure bright chroma-key green (#00FF00) background',
        safe: true,
        limit: 2000,
    });
    assert.match(prompt, /#00FF00/);
    assert.match(prompt, /safe for work and fully clothed/i);
});

test('BK14 + PixAI adapter: outbound HTTP bodies for Automatic and edited Review keep cues, edits, negatives, and no raw interview', async t => {
    const mock = await startMockProvider(t, () => ({ json: { choices: [{ message: { content: SYNTHETIC_DRAFT } }] } }));
    const { root, images } = setupAccount(t, {
        profiles: [{
            id: 'image-text-ai',
            name: 'Image Text AI',
            mode: 'cc',
            api: 'custom',
            'api-url': `${mock.url}/v1`,
            model: 'mock-chat-drafter',
            preset: '<None>',
        }],
    });
    const roster = await workshopRoster(root, {});
    const hero = roster.groups.flatMap(g => g.people).find(p => p.lib?.kind === 'persona');
    const target = { ...hero.lib, name: hero.name, noteId: 'cloak' };

    // 1. Automatic draft requesting only ['pleased'] (no unrequested neutral per BK14).
    const autoPreview = await workshopPreview(root, { target, expressions: ['pleased'], details: STYLE_CUE, mode: 'draft', context: true });
    assert.deepEqual(autoPreview.faces.map(f => f.expression), ['pleased']);
    await workshopGenerate(root, {
        target,
        expressions: ['pleased'],
        details: STYLE_CUE,
        prompts: { pleased: { prompt: autoPreview.faces[0].prompt, negative: autoPreview.faces[0].negative } },
        requestId: 'pixai-auto-1',
    });
    await settle(root);
    assert.equal(images.length, 1);

    // 2. Edited Review requesting only ['grim'].
    const reviewPreview = await workshopPreview(root, { target, expressions: ['grim'], details: STYLE_CUE, mode: 'draft', context: true });
    assert.deepEqual(reviewPreview.faces.map(f => f.expression), ['grim']);
    await workshopGenerate(root, {
        target,
        expressions: ['grim'],
        details: STYLE_CUE,
        prompts: { grim: { prompt: `${reviewPreview.faces[0].prompt}, brass compass`, negative: `${reviewPreview.faces[0].negative}, extra hats` } },
        requestId: 'pixai-review-1',
    });
    await settle(root);
    assert.equal(images.length, 2);

    // Capture real outbound HTTP bodies built and sent by the PixAI adapter (local stub fetch only, no network).
    const outbound = [];
    const fakeFetch = async (url, init) => {
        outbound.push({ url, method: init.method, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ id: `task-${outbound.length}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    for (const call of images) {
        const { body } = buildPixaiImageRequestFromSettings(PIXAI_BASE, call.prompt, call.negative, 0);
        await createPixaiTask({ body, apiKey: PIXAI_BASE.pixaiKey, fetchImpl: fakeFetch });
    }

    assert.equal(outbound.length, 2);
    for (const req of outbound) {
        assert.equal(req.url, PIXAI_CREATE_URL);
        assert.equal(req.method, 'POST');
        assert.equal(req.body.modelVersionId, PIXAI_BASE.pixaiModel);
        assert.match(req.body.prompt, /#FF00FF/);
        assert.match(req.body.prompt, /safe for work and fully clothed|completely sfw/i);
        assert.match(req.body.negativePrompt, /QIG-NEGATIVE-SENTINEL/);
        assert.doesNotMatch(req.body.prompt, /INTERVIEW-Q-SENTINEL|DIALOGUE-FEAR-SENTINEL|LATE-VISUAL-OUTFIT-SENTINEL|Character appearance data|reference sprite/i);
    }
    assert.match(outbound[0].body.prompt, /warm bright smile/);
    assert.match(outbound[1].body.prompt, /narrowed eyes.*brass compass/);
    assert.match(outbound[1].body.negativePrompt, /extra hats/);
});
