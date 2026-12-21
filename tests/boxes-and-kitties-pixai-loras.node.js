/* global globalThis */
/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-pixai-loras-'));
globalThis.DATA_ROOT = dataRoot;
process.on('exit', () => fs.rmSync(dataRoot, { recursive: true, force: true }));

const { PIXAI_CREATE_URL, buildPixaiImageRequestFromSettings } = await import('../public/scripts/extensions/quick-image-gen/lib/pixai.js');
const { getQigStatus, prepareCampaignQigRequest, prepareLibraryQigRequest, applyAspectSettings } = await import('../src/boxes-and-kitties/art/qig.js');
const { generateQuickImageGenJobImage } = await import('../src/generation/quick-image-gen-job.js');
const { beginCampaign, testing } = await import('../src/boxes-and-kitties/service.js');
const { featureRoot } = await import('../src/boxes-and-kitties/store/paths.js');
const { acceptJob, setJobState } = await import('../src/jobs/store.js');
const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');

const TSUBAKI_3 = '2024383379556065549';
const TSUBAKI_35_FLASH = '2088487252071792482';
const HARUKA_SDXL = '1861558740588989558';
const LORA_A = '1111111111111111111';
const LORA_B = '2222222222222222222';
const LORA_C = '3333333333333333333';
const LORA_D_URL = 'https://pixai.art/model/4444444444/5555555555555555555';
const LORA_D = '5555555555555555555';
const TASK_ID = '3f1c9a52-6a1e-4d0b-9c0a-2f0d5e7b1c44';
const OUTPUT_URL = 'https://images-ng.pixai.art/images/orig/0f6a0d1c-2a39-4f10-9b9e-4c3f1d2e5a7c';

function pngBytes(width, height, tint = 12) {
    const crc32 = bytes => {
        let crc = 0xffffffff;
        for (const byte of bytes) {
            crc ^= byte;
            for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
        return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc32(body), 8 + data.length);
        return out;
    };
    const size = Buffer.alloc(13);
    size.writeUInt32BE(width, 0);
    size.writeUInt32BE(height, 4);
    size[8] = 8;
    size[9] = 6;
    const pixels = Buffer.alloc((width * 4 + 1) * height);
    pixels.set([tint, tint, tint, 255], 1);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', size),
        chunk('IDAT', deflateSync(pixels)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function makeAccount(name) {
    const root = path.join(dataRoot, name);
    fs.mkdirSync(root, { recursive: true });
    const directories = { root };
    initialiseRoleplayAccount({ owner: name, directories });
    return { root, directories, owner: name };
}

function writeQigSettings(root, qigSettings) {
    const file = path.join(root, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({
        extension_settings: { 'quick-image-gen': qigSettings },
    }, null, 2));
}

function pixaiMockFetch(captured) {
    const imageBytes = pngBytes(8, 8, 40);
    return async (url, init = {}) => {
        const href = String(url);
        if (href === PIXAI_CREATE_URL) {
            captured.push({ url: href, body: JSON.parse(init.body) });
            return new Response(JSON.stringify({ id: TASK_ID }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        if (href.includes('/upload')) {
            return new Response(JSON.stringify({ uploadUrl: 'https://upload.pixai.test/put', mediaId: 'media-1', externalId: TASK_ID }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        if (href === 'https://upload.pixai.test/put') {
            return new Response('', { status: 200 });
        }
        if (href.includes('/media/image/register')) {
            return new Response(JSON.stringify({ id: 'media-1', width: 16, height: 16 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        if (href.includes(`/task/${TASK_ID}`)) {
            return new Response(JSON.stringify({
                id: TASK_ID,
                status: 'completed',
                outputs: { mediaUrls: [OUTPUT_URL] },
            }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        if (href === OUTPUT_URL) {
            return new Response(imageBytes, {
                status: 200,
                headers: { 'content-type': 'image/png' },
            });
        }
        return new Response(JSON.stringify({ error: `unexpected URL ${href}` }), { status: 404 });
    };
}

function runJob(account, { effectId, prompt, negative, sizeOverride, textOnly, editReference, captured }) {
    const accepted = acceptJob(account.directories, {
        owner: account.owner,
        type: 'bk-art-qig',
        submissionKey: `sub-${effectId}-${Date.now()}`,
        intent: { test: true },
        label: 'Test PixAI job',
        automatic: true,
        mutating: false,
    });
    setJobState(account.directories, accepted.job.id, 'running');
    const ctx = { directories: account.directories, owner: account.owner, job: accepted.job, signal: new AbortController().signal };
    return generateQuickImageGenJobImage(ctx, {
        effectId,
        prompt,
        negative,
        sizeOverride,
        textOnly,
        editReference,
        fetch: pixaiMockFetch(captured),
        wait: async () => {},
    });
}

test('PixAI Tsubaki.3 with saved pixaiRefImages & LoRAs keeps every LoRA, weight, negative, promptHelper and mode in B&K', async () => {
    const account = makeAccount('pixai-tsubaki-lora');
    const refDataUrl = `data:image/png;base64,${pngBytes(16, 16, 77).toString('base64')}`;
    const qigSettings = {
        provider: 'pixai',
        pixaiKey: 'synthetic-not-a-key',
        pixaiModel: TSUBAKI_3,
        pixaiMode: 'ultra',
        pixaiPromptHelper: 'enable',
        pixaiLoras: `${LORA_A}:0.65, ${LORA_B}:0.9, ${LORA_C}, ${LORA_D_URL}:0.4`,
        pixaiRefImages: [refDataUrl],
        negativePrompt: 'USER-NEGATIVE-SENTINEL',
        seed: 12345,
        width: 1024,
        height: 1024,
        aspectRatio: '1:1',
    };
    writeQigSettings(account.root, qigSettings);

    // B&K treats PixAI as text-only so LoRAs, negative prompt, size and prompt helper are never stripped.
    const status = getQigStatus({ directories: account.directories });
    assert.equal(status.available, true);
    assert.equal(status.provider, 'pixai');
    assert.equal(status.model, TSUBAKI_3);
    assert.equal(status.supportsEditing, false);
    assert.equal(status.hasSavedPixaiRef, true);

    // Even when neutral reference bytes are supplied, Library preparation keeps editReference null.
    const lib = prepareLibraryQigRequest({
        root: account.root,
        directories: account.directories,
        name: 'Tamsin',
        role: 'courier',
        face: 'pleased',
        styleNote: 'warm lantern glow',
        referenceBytes: pngBytes(16, 16, 99),
    });
    assert.equal(lib.editReference, null);

    // Run through the real server job pipeline with textOnly: true (matching defaultQigRunner for PixAI).
    const captured = [];
    await runJob(account, {
        effectId: 'bk-lib-tsubaki',
        prompt: lib.promptSpec.prompt,
        negative: lib.promptSpec.negative,
        sizeOverride: { width: lib.settings.width, height: lib.settings.height, aspectRatio: lib.settings.aspectRatio },
        textOnly: true,
        captured,
    });
    assert.equal(captured.length, 1);
    const body = captured[0].body;
    assert.equal(body.modelVersionId, TSUBAKI_3);
    assert.equal(body.mode, 'ultra');
    assert.equal(body.promptHelper, 'enable');
    assert.equal(body.seed, 12345);
    assert.equal(body.contextImages, undefined, 'B&K PixAI must not switch into contextImages mode');
    assert.deepEqual(body.loras, [
        { modelId: LORA_A, weight: 0.65 },
        { modelId: LORA_B, weight: 0.9 },
        { modelId: LORA_C, weight: 1 },
        { modelId: LORA_D, weight: 0.4 },
    ]);
    assert.match(body.negativePrompt, /USER-NEGATIVE-SENTINEL/);
    assert.equal(body.aspectRatio, '2:3', 'sprite target shape stays intentional');

    // Ordinary QIG without textOnly is unchanged (saved pixaiRefImages still keeps PixAI contextImages mode).
    const ordinaryCaptured = [];
    await runJob(account, {
        effectId: 'qig-ordinary-ref',
        prompt: 'ordinary qig request',
        textOnly: false,
        captured: ordinaryCaptured,
    });
    assert.equal(ordinaryCaptured.length, 1);
    assert.equal(Array.isArray(ordinaryCaptured[0].body.contextImages), true, 'ordinary QIG keeps contextImages when saved');
    assert.equal(ordinaryCaptured[0].body.loras, undefined, 'ordinary QIG keeps PixAI mutual-exclusivity rule');
    const saved = JSON.parse(fs.readFileSync(path.join(account.root, 'settings.json'), 'utf8')).extension_settings['quick-image-gen'];
    assert.deepEqual(saved.pixaiRefImages, [refDataUrl], 'saved QIG reference settings must remain untouched');
    assert.equal(saved.pixaiLoras, qigSettings.pixaiLoras);

    // Explicit Workshop opt-in (usePixaiRef: true) passes saved contextImages and omits LoRAs/negative/promptHelper per PixAI's API.
    const libRef = prepareLibraryQigRequest({
        root: account.root,
        directories: account.directories,
        name: 'Tamsin',
        role: 'courier',
        face: 'pleased',
        styleNote: 'warm lantern glow',
        usePixaiRef: true,
    });
    assert.equal(libRef.usePixaiRef, true);
    const refCaptured = [];
    await runJob(account, {
        effectId: 'bk-lib-tsubaki-ref',
        prompt: libRef.promptSpec.prompt,
        negative: libRef.promptSpec.negative,
        sizeOverride: { width: libRef.settings.width, height: libRef.settings.height, aspectRatio: libRef.settings.aspectRatio },
        textOnly: false,
        captured: refCaptured,
    });
    assert.equal(refCaptured.length, 1);
    assert.equal(Array.isArray(refCaptured[0].body.contextImages), true);
    assert.equal(refCaptured[0].body.loras, undefined);
    assert.equal(refCaptured[0].body.negativePrompt, undefined);
    assert.equal(refCaptured[0].body.promptHelper, undefined);
    assert.equal(refCaptured[0].body.size, undefined);
    assert.equal(refCaptured[0].body.width, undefined);
    assert.equal(refCaptured[0].body.height, undefined);
    assert.equal(refCaptured[0].body.aspectRatio, '1:1');

    await assert.rejects(
        () => runJob(account, {
            effectId: 'bk-bad-combo',
            prompt: 'test',
            textOnly: true,
            editReference: refDataUrl,
            captured: ordinaryCaptured,
        }),
        /Text-only image generation cannot include an editing source/,
    );
});

test('PixAI changed/removed LoRAs, SDXL sampling fields, Flash model rules, and campaign background target match QIG builder', async () => {
    const account = makeAccount('pixai-variants');
    const created = await beginCampaign(account.root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const campaign = created.body.campaign;
    const bkRoot = featureRoot(account.root);

    // 1. SDXL Haruka v2: forwards sampling (steps, cfgScale, sampler), changed LoRA weights, negativePrompt.
    writeQigSettings(account.root, {
        provider: 'pixai',
        pixaiKey: 'synthetic-not-a-key',
        pixaiModel: HARUKA_SDXL,
        pixaiLoras: `${LORA_A}:0.35`,
        negativePrompt: 'SDXL-NEG',
        steps: 28,
        cfgScale: 6.5,
        sampler: 'dpmpp_2m_sde_karras',
        seed: 77,
    });
    const bgPrepared = prepareCampaignQigRequest({
        root: bkRoot,
        campaignId: campaign.id,
        directories: account.directories,
        kind: 'background',
        slot: 'scene',
        subject: 'rainy night market',
    });
    assert.equal(bgPrepared.editReference, null);
    const bgCaptured = [];
    await runJob(account, {
        effectId: 'bk-bg-sdxl',
        prompt: bgPrepared.promptSpec.prompt,
        negative: bgPrepared.promptSpec.negative,
        sizeOverride: { width: bgPrepared.settings.width, height: bgPrepared.settings.height, aspectRatio: bgPrepared.settings.aspectRatio },
        textOnly: true,
        captured: bgCaptured,
    });
    assert.equal(bgCaptured[0].body.modelVersionId, HARUKA_SDXL);
    assert.deepEqual(bgCaptured[0].body.loras, [{ modelId: LORA_A, weight: 0.35 }]);
    assert.equal(bgCaptured[0].body.sampling?.steps, 28);
    assert.equal(bgCaptured[0].body.sampling?.cfgScale, 6.5);
    assert.equal(bgCaptured[0].body.seed, 77);
    assert.match(bgCaptured[0].body.negativePrompt, /SDXL-NEG/);
    assert.equal(bgCaptured[0].body.mode, undefined, 'SDXL models do not send Tsubaki mode');

    // 2. Removing LoRAs sends no loras field; Tsubaki 3.5 Flash omits mode and negativePrompt (unsupported).
    writeQigSettings(account.root, {
        provider: 'pixai',
        pixaiKey: 'synthetic-not-a-key',
        pixaiModel: TSUBAKI_35_FLASH,
        pixaiMode: 'ultra',
        pixaiPromptHelper: 'disable',
        pixaiLoras: '',
        negativePrompt: 'SHOULD-BE-OMITTED-ON-FLASH',
    });
    const flashSettings = applyAspectSettings(
        JSON.parse(fs.readFileSync(path.join(account.root, 'settings.json'), 'utf8')).extension_settings['quick-image-gen'],
        'sprite',
    );
    const directBuilt = buildPixaiImageRequestFromSettings(flashSettings, 'full body sprite', 'SHOULD-BE-OMITTED-ON-FLASH', 9);
    const flashCaptured = [];
    await runJob(account, {
        effectId: 'bk-sprite-flash',
        prompt: 'full body sprite',
        negative: 'SHOULD-BE-OMITTED-ON-FLASH',
        sizeOverride: { width: flashSettings.width, height: flashSettings.height, aspectRatio: flashSettings.aspectRatio },
        textOnly: true,
        captured: flashCaptured,
    });
    assert.equal(flashCaptured[0].body.modelVersionId, TSUBAKI_35_FLASH);
    assert.equal(flashCaptured[0].body.loras, undefined, 'removed LoRAs must not stay in outbound request');
    assert.equal(flashCaptured[0].body.mode, directBuilt.body.mode);
    assert.equal(flashCaptured[0].body.negativePrompt, directBuilt.body.negativePrompt);
});
