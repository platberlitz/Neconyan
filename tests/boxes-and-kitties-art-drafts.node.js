import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { buildPixaiImageRequestFromSettings } from '../public/scripts/extensions/quick-image-gen/lib/pixai.js';
import { DRAFT_MIN_OUTPUT_TOKENS, draftOutputTokens } from '../src/boxes-and-kitties/art/draft.js';
import { beginCampaign, testing, workshopGenerate, workshopJobs, workshopPreview, workshopRoster } from '../src/boxes-and-kitties/service.js';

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

function account(t, { settings = PIXAI, reply = async () => ({ text: DRAFT }) } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-art-drafts-'));
    const images = [];
    const drafts = [];
    testing.setQig({ settings, runner: async call => { images.push(call); return { bytes: PNG }; } });
    testing.setGenerationModules({
        profiles: {
            captureGenerationBinding: (directories, selection) => ({ kind: selection.kind, profileId: selection.profileId, fingerprint: 'fp' }),
            captureProfilePresetBinding: (directories, binding) => binding,
            resolveGenerationProfile: () => ({ profile: { api: 'openrouter', model: 'mock-drafter' } }),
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
        assert.ok(face.prompt.includes(CUE), 'the cue survives the draft word for word');
        assert.ok(face.prompt.includes('Art direction drafted from those cues: a heavy wool travelling coat'));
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
