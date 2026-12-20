import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { buildPixaiImageRequestFromSettings } from '../public/scripts/extensions/quick-image-gen/lib/pixai.js';
import { DRAFT_MIN_OUTPUT_TOKENS, draftOutputTokens } from '../src/boxes-and-kitties/art/draft.js';
import { beginCampaign, rememberDirectories, testing, workshopGenerate, workshopJobs, workshopPreview, workshopRoster } from '../src/boxes-and-kitties/service.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
// A Haruka v2 (4096 character) PixAI model with Quick Image Gen's separate image Text AI profile switched on.
const PIXAI = Object.freeze({
    enabled: true, provider: 'pixai', pixaiKey: 'synthetic-not-a-key', pixaiModel: '1861558740588989558',
    pixaiMode: 'standard', pixaiPromptHelper: 'disable', negativePrompt: 'QIG-NEGATIVE-SENTINEL',
    llmOverrideEnabled: true, llmOverrideProfileId: 'image-text-ai', llmOverrideMaxTokens: 4000,
});
const MINA = Object.freeze({ kind: 'character', owner: 'mina-secret-owner.png', name: 'Mina Secretname' });
const CUE = 'completely sfw, long travelling coat';
const DRAFT = '{"positive": "a heavy wool travelling coat buttoned to the throat over a high-collared linen shirt and dark trousers", "negative": "cleavage, bare midriff"}';

function account(t, { settings = PIXAI, reply = async () => ({ text: DRAFT }), contextLimit = null } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-art-drafts-'));
    const images = [];
    const drafts = [];
    testing.setQig({ settings, runner: async call => { images.push(call); return { bytes: PNG }; } });
    testing.setGenerationModules({
        profiles: {
            captureGenerationBinding: (directories, selection) => ({ kind: selection.kind, profileId: selection.profileId, fingerprint: 'fp' }),
            captureProfilePresetBinding: (directories, binding) => binding,
            resolveGenerationProfile: () => ({ profile: { api: 'openrouter', model: 'mock-drafter' } }),
            getChatProfileContextLimit: () => contextLimit,
        },
        service: { runChatProfile: async request => { drafts.push(request); return reply(request); } },
    });
    t.after(async () => {
        testing.setQig(null);
        testing.setGenerationModules(null);
        await testing.idle();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return { root: dir, images, drafts };
}

async function settle(root, campaignId = '') {
    const deadline = Date.now() + 8000;
    while ((await workshopJobs(root, { campaignId })).pending) {
        if (Date.now() > deadline) throw new Error('Workshop jobs did not finish.');
        await new Promise(resolve => setTimeout(resolve, 20));
    }
}

test('Direct stays the default: a preview shows the final PixAI text without any Text AI or image call', async t => {
    const { root, images, drafts } = account(t);
    const preview = await workshopPreview(root, { target: MINA, expressions: ['grim', 'neutral'], details: CUE });
    assert.deepEqual(preview.faces.map(face => face.expression), ['neutral', 'grim']);
    for (const face of preview.faces) {
        assert.ok(face.prompt.includes(CUE), 'the exact cue is in the final prompt');
        assert.ok(face.negative.includes('QIG-NEGATIVE-SENTINEL'));
        assert.ok(!face.prompt.includes('Art direction drafted'));
    }
    assert.equal(preview.provider, 'pixai');
    assert.equal(preview.textOnly, true, 'PixAI is text-only in this integration');
    assert.deepEqual(preview.limits, { prompt: 4096, negative: 4096 });
    assert.equal(preview.draft, null);
    assert.equal(drafts.length, 0);
    assert.equal(images.length, 0);
    const roster = await workshopRoster(root, {});
    assert.equal(roster.qig.provider, 'pixai');
    assert.ok(roster.qig.draft, 'the roster names the drafting profile');
});

test('a draft makes one Text AI request per batch, sends no character data and keeps the cue word for word', async t => {
    const { root, images, drafts } = account(t);
    const body = { target: MINA, expressions: ['neutral', 'grim', 'combat-ready'], details: CUE, mode: 'draft', requestId: 'draft-1' };
    const preview = await workshopPreview(root, body);
    assert.equal(drafts.length, 1, 'one Text AI request for three faces');
    assert.equal(drafts[0].maxTokens, DRAFT_MIN_OUTPUT_TOKENS, 'a low saved output limit is raised to the reasoning floor');
    assert.equal(draftOutputTokens({ llmOverrideMaxTokens: 50000 }), 50000, 'a higher saved output limit is kept');
    assert.equal(drafts[0].binding.profileId, 'image-text-ai', 'only the separate image Text AI profile drafts');
    const sent = drafts[0].messages.map(message => message.content).join('\n');
    assert.ok(sent.includes(CUE));
    assert.ok(!/Secretname|secret-owner/.test(sent), 'no name or owner reaches the Text AI');
    assert.equal(preview.draft.label, 'openrouter · mock-drafter');
    assert.equal(preview.draft.requests, 1);
    for (const face of preview.faces) {
        assert.ok(face.prompt.includes('a heavy wool travelling coat'), 'the complete drafted prompt is used');
        assert.doesNotMatch(face.prompt, /Art direction drafted from those cues|Art cues from the player|Character appearance data/, 'no scaffolding or duplicate cue wrapper is tacked onto drafted prompts');
        assert.ok(face.prompt.includes(face.expression), 'each slot carries its expression');
        assert.ok(face.prompt.length <= 4096);
        assert.ok(face.negative.includes('cleavage') && face.negative.includes('QIG-NEGATIVE-SENTINEL') && face.negative.includes('nude'));
    }
    const again = await workshopPreview(root, body);
    assert.equal(again.idempotent, true);
    assert.equal(drafts.length, 1, 'a resent preview never drafts twice');
    assert.equal(images.length, 0, 'drafting and previewing never request a picture');
});

test('a failed, unreadable or unavailable draft stops before any picture is requested', async t => {
    const failing = account(t, { reply: async () => { throw new Error('provider down'); } });
    await assert.rejects(workshopPreview(failing.root, { target: MINA, expressions: ['neutral'], details: CUE, mode: 'draft' }), { code: 'draft_failed', status: 502 });
    testing.setGenerationModules({
        profiles: { captureGenerationBinding: () => ({ kind: 'profile' }), captureProfilePresetBinding: (d, b) => b, resolveGenerationProfile: () => ({}) },
        service: { runChatProfile: async () => ({ text: 'Sure! Here is a coat.' }) },
    });
    await assert.rejects(workshopPreview(failing.root, { target: MINA, expressions: ['neutral'], details: CUE, mode: 'draft' }), { code: 'draft_unreadable' });
    assert.equal(failing.images.length, 0);

    testing.setQig({ settings: { ...PIXAI, llmOverrideEnabled: false }, runner: async () => { throw new Error('no image calls'); } });
    testing.setGenerationModules({ service: { runChatProfile: async () => { throw new Error('the main connection must never be used'); } } });
    await assert.rejects(workshopPreview(failing.root, { target: MINA, expressions: ['neutral'], details: CUE, mode: 'draft' }), { code: 'draft_unavailable', status: 409 });
});

test('approved prompts are drawn word for word, once, in the Library and in a campaign', async t => {
    const { root, images } = account(t);
    const prompts = {
        neutral: { prompt: 'EDITED neutral prompt, completely sfw, wool coat', negative: 'EDITED negative A' },
        grim: { prompt: 'EDITED grim prompt, completely sfw, wool coat', negative: 'EDITED negative B' },
    };
    const body = { target: MINA, expressions: ['neutral', 'grim'], details: CUE, prompts, requestId: 'draw-1' };
    await workshopGenerate(root, body);
    const resent = await workshopGenerate(root, body);
    assert.equal(resent.idempotent, true);
    await settle(root);
    assert.equal(images.length, 2, 'a resent approval never draws twice');
    for (const call of images) {
        const face = call.prompt.includes('grim') ? 'grim' : 'neutral';
        const sent = buildPixaiImageRequestFromSettings(call.settings, call.prompt, call.negative, 7).body;
        assert.equal(sent.prompt, prompts[face].prompt);
        assert.equal(sent.negativePrompt, prompts[face].negative);
    }
    await assert.rejects(workshopGenerate(root, { ...body, requestId: 'draw-2', prompts: { neutral: { prompt: 'x'.repeat(4097) } } }), { code: 'prompt_too_long' });
    assert.equal(images.length, 2, 'an over-long approval is refused, not cut short');

    const begun = await beginCampaign(root, { scenarioId: 'crown-of-thistles', tier: 'alley-cat', length: 'short', character: { name: 'Mina', archetype: 'scout' }, accept: true });
    await testing.idle();
    const campaignId = begun.body.campaign.id;
    const pc = (await workshopRoster(root, { campaignId })).groups.flatMap(group => group.people).find(person => person.base === 'pc');
    const review = await workshopPreview(root, { campaignId, target: pc, expressions: ['laughing'], details: CUE, mode: 'draft' });
    assert.deepEqual(review.faces.map(face => face.expression), ['neutral', 'laughing'], 'a missing base face is shown for review too');
    const approved = Object.fromEntries(review.faces.map(face => [face.expression, { prompt: `${face.prompt} APPROVED`, negative: face.negative }]));
    await workshopGenerate(root, { campaignId, target: pc, expressions: ['laughing'], details: CUE, prompts: approved, requestId: 'draw-3' });
    await settle(root, campaignId);
    assert.equal(images.length, 4);
    assert.deepEqual(images.slice(2).map(call => call.prompt).sort(), Object.values(approved).map(entry => entry.prompt).sort());
});

// A long Persona whose own words fight the player's cue, plus the chosen note and an unrelated one.
function seedPersona(root) {
    const filler = 'Wren keeps tidy notes of every trade she makes along the river roads. '.repeat(50);
    const description = `${filler}She is drawn completely naked in old sketches. PERSONA-LATE-SENTINEL: a copper ring on her left thumb.`;
    fs.mkdirSync(path.join(root, 'User Avatars'), { recursive: true });
    fs.writeFileSync(path.join(root, 'User Avatars', 'wren.png'), PNG);
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
        power_user: {
            personas: { 'wren.png': 'Wren Hollow' },
            persona_descriptions: {
                'wren.png': {
                    title: 'Trader',
                    description,
                    appendices: [
                        { id: 'note-lantern', name: 'Lantern Ward', description: 'NOTE-SENTINEL: a hooded oiled-wool cloak with a brass lantern brooch.' },
                        { id: 'note-harbour', name: 'Harbour', description: 'UNRELATED-NOTE-SENTINEL: a crimson bandana.' },
                    ],
                },
            },
        },
    }));
    rememberDirectories(root, { root, avatars: path.join(root, 'User Avatars'), userImages: path.join(root, 'user', 'images'), characters: path.join(root, 'characters') });
}

const WREN = Object.freeze({ kind: 'persona', owner: 'wren.png', name: 'Wren Hollow', noteId: 'note-lantern', noteName: 'Lantern Ward' });

test('appearance notes reach the drafting model only when ticked, with the chosen note and the cue still in charge', async t => {
    const { root, images, drafts } = account(t);
    seedPersona(root);
    const base = { target: WREN, expressions: ['neutral', 'grim'], details: CUE, mode: 'draft' };

    const off = await workshopPreview(root, { ...base, requestId: 'ctx-off' });
    const offText = drafts[0].messages.map(message => message.content).join('\n');
    assert.doesNotMatch(offText, /NOTE-SENTINEL|PERSONA-LATE-SENTINEL|river roads|Character appearance|Wren/);
    assert.equal(off.draft.appearanceChars, 0);

    const on = await workshopPreview(root, { ...base, context: true, requestId: 'ctx-on' });
    assert.equal(drafts.length, 2, 'one more Text AI request, no hidden extra calls');
    const onText = drafts[1].messages.map(message => message.content).join('\n');
    assert.match(onText, /Shared appearance source \(extract visual appearance, outfit and distinctive traits only/);
    assert.match(onText, /NOTE-SENTINEL: a hooded oiled-wool cloak/, 'the chosen Scenario Note is sent');
    assert.match(onText, /PERSONA-LATE-SENTINEL/, 'a late detail of a long Persona survives');
    assert.match(onText, /river roads/);
    assert.match(onText, /completely sfw, long travelling coat/, 'the cue is sent word for word');
    assert.doesNotMatch(onText, /UNRELATED-NOTE-SENTINEL/, 'other notes stay private');
    assert.doesNotMatch(onText, /naked/i, 'a nudity line that contradicts the safe cue is not sent');
    assert.doesNotMatch(onText, /Wren Hollow|wren\.png/, 'no names or file ids');
    assert.ok(on.draft.appearanceChars > 1000 && on.draft.appearanceChars <= 16000);

    for (const face of on.faces) {
        const sent = buildPixaiImageRequestFromSettings(PIXAI, face.prompt, face.negative, 7).body;
        assert.equal(sent.prompt, face.prompt, 'the reviewed PixAI prompt fits without a cut');
        assert.ok(sent.prompt.includes('heavy wool travelling coat'));
        assert.doesNotMatch(sent.prompt, /Art direction drafted from those cues|Art cues from the player|Character appearance data|NOTE-SENTINEL|PERSONA-LATE-SENTINEL/, 'raw card data and scaffolding are never tacked back onto drafted prompts');
        assert.doesNotMatch(sent.prompt, /UNRELATED-NOTE-SENTINEL|naked/i);
        assert.match(sent.negativePrompt, /nude/);
        assert.match(sent.negativePrompt, /QIG-NEGATIVE-SENTINEL/);
    }
    assert.equal(images.length, 0, 'previewing and cancelling draws nothing');

    const edited = Object.fromEntries(on.faces.map(face => [face.expression, { prompt: `${face.prompt.slice(0, -40)} EDITED-${face.expression}`, negative: `${face.negative}, edited-out` }]));
    await workshopGenerate(root, { ...base, mode: undefined, context: undefined, prompts: edited, requestId: 'ctx-draw' });
    await settle(root);
    assert.equal(images.length, 2);
    assert.equal(drafts.length, 2, 'drawing approved prompts never calls the Text AI again');
    for (const call of images) {
        const face = call.prompt.includes('EDITED-grim') ? 'grim' : 'neutral';
        const sent = buildPixaiImageRequestFromSettings(call.settings, call.prompt, call.negative, 7).body;
        assert.equal(sent.prompt, edited[face].prompt);
        assert.equal(sent.negativePrompt, edited[face].negative);
    }
});

test('appearance notes that do not fit the Text AI stop the draft before anything is sent', async t => {
    const { root, images, drafts } = account(t, { contextLimit: DRAFT_MIN_OUTPUT_TOKENS + 400 });
    seedPersona(root);
    const base = { target: WREN, expressions: ['neutral'], details: CUE, mode: 'draft' };
    await assert.rejects(workshopPreview(root, { ...base, context: true }), { code: 'draft_too_long', status: 413 });
    assert.equal(drafts.length, 0);
    assert.equal(images.length, 0);
    const fits = await workshopPreview(root, base);
    assert.equal(fits.draft.appearanceChars, 0, 'without the appearance notes the same draft fits');
    assert.equal(drafts.length, 1);
});

test('campaign drafts can include the sprite appearance, while Direct and unattended art never call the Text AI', async t => {
    const { root, images, drafts } = account(t);
    seedPersona(root);
    const begun = await beginCampaign(root, { scenarioId: 'crown-of-thistles', tier: 'alley-cat', length: 'short', character: { name: 'Mina', archetype: 'scout' }, persona: { id: 'wren.png', noteIds: ['note-lantern'] }, accept: true });
    await testing.idle();
    const campaignId = begun.body.campaign.id;
    const pc = (await workshopRoster(root, { campaignId })).groups.flatMap(group => group.people).find(person => person.base === 'pc');
    await workshopGenerate(root, { campaignId, target: pc, expressions: ['neutral'], details: CUE });
    await settle(root, campaignId);
    await testing.idle();
    assert.equal(drafts.length, 0, 'Begin, opening art and a Direct sprite never draft');
    assert.ok(images.length >= 1);

    const off = await workshopPreview(root, { campaignId, target: pc, expressions: ['laughing'], details: CUE, mode: 'draft', requestId: 'camp-off' });
    assert.equal(off.draft.appearanceChars, 0);
    assert.doesNotMatch(drafts[0].messages.map(message => message.content).join('\n'), /Shared appearance source/);
    const on = await workshopPreview(root, { campaignId, target: pc, expressions: ['laughing'], details: CUE, mode: 'draft', context: true, requestId: 'camp-on' });
    const sent = drafts[1].messages.map(message => message.content).join('\n');
    assert.ok(on.draft.appearanceChars > 0);
    assert.match(sent, /Shared appearance source/);
    assert.match(sent, /PERSONA-LATE-SENTINEL/, 'the campaign Persona appearance is sent');
    assert.match(sent, /completely sfw, long travelling coat/);
    assert.doesNotMatch(sent, /UNRELATED-NOTE-SENTINEL|naked|Wren Hollow/i);
    assert.equal(drafts.length, 2);
});
