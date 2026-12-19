import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { buildPixaiImageRequestFromSettings } from '../public/scripts/extensions/quick-image-gen/lib/pixai.js';
import { prepareLibraryQigRequest } from '../src/boxes-and-kitties/art/qig.js';
import { SAFE_CLOTHING_LINE } from '../src/boxes-and-kitties/art/prompt-fit.js';
import { beginCampaign, testing, workshopGenerate, workshopJobs, workshopRoster } from '../src/boxes-and-kitties/service.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
// Haruka v2 is not a Tsubaki model, so PixAI keeps only the first 4096 characters of its prompt.
const PIXAI = Object.freeze({
    enabled: true, provider: 'pixai', pixaiKey: 'synthetic-not-a-key', pixaiModel: '1861558740588989558',
    pixaiMode: 'standard', pixaiPromptHelper: 'disable', negativePrompt: 'QIG-NEGATIVE-SENTINEL, lowres',
});
const TSUBAKI = Object.freeze({ ...PIXAI, pixaiModel: '2024383379556065549' });
const LATE_CUE = `${'soft watercolour shading, warm rim light, '.repeat(9)}tidy hair, completely sfw`.slice(-400);
const LONG_PERSONA = Array.from({ length: 60 }, (_, i) => `Detail ${i}: a silver thread embroidered on the left cuff of a long travelling coat.`).join(' ');
const REQUIRED_NEGATIVE = ['multiple characters', 'nsfw', 'nude', 'naked', 'topless', 'QIG-NEGATIVE-SENTINEL', 'lowres'];

/** The exact body the PixAI adapter would post for this prompt. */
function pixaiBody(settings, prompt, negative) {
    return buildPixaiImageRequestFromSettings(settings, prompt, negative, 7).body;
}

const prepared4096Kept = () => prepareLibraryQigRequest({ name: 'Wren Hollow', actorDetails: LONG_PERSONA, face: 'neutral', styleNote: LATE_CUE, settingsOverride: PIXAI }).promptSpec.fit.appearanceKeptChars;

function assertSent(body, prompt, cue, where) {
    assert.equal(body.prompt, prompt, `${where}: PixAI receives the whole prompt, nothing cut off`);
    assert.ok(body.prompt.length <= 4096, `${where}: prompt fits the 4096 limit (${body.prompt.length})`);
    assert.ok(body.prompt.includes(cue), `${where}: the player's exact cue is in the prompt`);
    assert.ok(body.prompt.includes(SAFE_CLOTHING_LINE), `${where}: a safe cue adds concrete clothing coverage`);
    for (const term of REQUIRED_NEGATIVE) assert.ok(body.negativePrompt.split(', ').includes(term), `${where}: negative has '${term}'`);
}

test('a late 400-character cue survives a long Persona on a 4096-character PixAI model, with every negative', () => {
    for (const editMode of [false, true]) {
        const prepared = prepareLibraryQigRequest({
            name: 'Wren Hollow', role: 'Persona', actorDetails: LONG_PERSONA, face: editMode ? 'grim' : 'neutral',
            styleNote: LATE_CUE, settingsOverride: PIXAI, getArtInstructions: () => 'GLOBAL-ART-CUE ink outlines',
            referenceBytes: editMode ? PNG : null,
        });
        const { prompt, negative, fit } = prepared.promptSpec;
        assertSent(pixaiBody(prepared.settings, prompt, negative), prompt, LATE_CUE, `long persona (edit ${editMode})`);
        assert.ok(prompt.includes('GLOBAL-ART-CUE ink outlines'), 'the account-wide art instructions stay beside the local cue');
        assert.equal(fit.trimmed, true, 'only the appearance data is shortened, and that is recorded');
        assert.ok(fit.appearanceKeptChars > 1000 && fit.appearanceKeptChars < LONG_PERSONA.length);
        assert.ok(prompt.includes('Detail 0:') && prompt.includes('Detail 59:'), 'the start and end of the appearance survive');
    }
    const tsubaki = prepareLibraryQigRequest({ name: 'Wren Hollow', actorDetails: LONG_PERSONA, face: 'neutral', styleNote: LATE_CUE, settingsOverride: TSUBAKI });
    assert.equal(tsubaki.promptSpec.fit.trimmed, false, 'a 10,000-character Tsubaki model needs no extra shortening');
    assert.ok(tsubaki.promptSpec.fit.appearanceKeptChars > prepared4096Kept(), 'and keeps more of the Persona than Haruka');
    assert.ok(tsubaki.promptSpec.prompt.includes(LATE_CUE));
});

test('a short Persona keeps a short cue verbatim, and a cue that contradicts the appearance wins', () => {
    const short = prepareLibraryQigRequest({ name: 'Mira', actorDetails: 'A knight in a steel breastplate.', face: 'neutral', styleNote: 'completely sfw', settingsOverride: PIXAI });
    assertSent(pixaiBody(short.settings, short.promptSpec.prompt, short.promptSpec.negative), short.promptSpec.prompt, 'completely sfw', 'short persona');
    assert.equal(short.promptSpec.fit.trimmed, false);

    const clash = prepareLibraryQigRequest({ name: 'Mira', actorDetails: 'Mira is completely naked and nude, with long red hair.', face: 'neutral', styleNote: 'fully clothed', settingsOverride: PIXAI });
    assert.doesNotMatch(clash.promptSpec.prompt, /\b(?:naked|nude)\b/i, 'nudity words in the appearance give way to the safe cue');
    assert.ok(clash.promptSpec.prompt.includes('long red hair'), 'the rest of the appearance stays');

    const untouched = prepareLibraryQigRequest({ name: 'Mira', actorDetails: 'Mira is a nude marble statue.', face: 'neutral', styleNote: 'red scarf', settingsOverride: PIXAI });
    assert.ok(untouched.promptSpec.prompt.includes('nude marble statue'), 'requests without a safe cue are not rewritten');
    assert.ok(!untouched.promptSpec.prompt.includes(SAFE_CLOTHING_LINE));
    assert.ok(untouched.promptSpec.negative.includes('QIG-NEGATIVE-SENTINEL'), 'Quick Image Gen negatives always ride along');
    assert.ok(!/\bnaked\b/.test(untouched.promptSpec.negative), 'no safety negatives are invented without the cue');
});

function account(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-art-cues-'));
    t.after(async () => {
        testing.setQig(null);
        await testing.idle();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

async function settle(root, campaignId = '') {
    const deadline = Date.now() + 8000;
    while ((await workshopJobs(root, { campaignId })).pending) {
        if (Date.now() > deadline) throw new Error('Workshop jobs did not finish.');
        await new Promise(resolve => setTimeout(resolve, 20));
    }
}

test('Workshop bulk drawing sends the cue and negatives with every face, in the Library and in a campaign', async t => {
    const root = account(t);
    const calls = [];
    testing.setQig({ settings: PIXAI, runner: async call => { calls.push(call); return { bytes: PNG }; } });

    await workshopGenerate(root, { target: { kind: 'character', owner: 'mina.png', name: 'Mina' }, expressions: ['neutral', 'grim', 'combat-ready'], details: LATE_CUE });
    await settle(root);
    assert.equal(calls.length, 3, 'one image call per face, no extra calls');

    const begun = await beginCampaign(root, { scenarioId: 'crown-of-thistles', tier: 'alley-cat', length: 'short', character: { name: 'Mina', archetype: 'scout' }, accept: true });
    await testing.idle();
    const campaignId = begun.body.campaign.id;
    const pc = (await workshopRoster(root, { campaignId })).groups.flatMap(group => group.people).find(person => person.base === 'pc');
    await workshopGenerate(root, { campaignId, target: pc, expressions: ['neutral', 'laughing'], details: 'completely sfw' });
    await settle(root, campaignId);
    assert.equal(calls.length, 5);

    calls.forEach((call, index) => {
        const cue = index < 3 ? LATE_CUE : 'completely sfw';
        assertSent(pixaiBody(call.settings, call.prompt, call.negative), call.prompt, cue, `workshop call ${index + 1}`);
    });
});
