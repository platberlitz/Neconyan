import '../src/fetch-patch.js';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import express from 'express';
import { setConfigFilePath } from '../src/util.js';
import { Jimp, JimpMime } from '../src/jimp.js';
import { DecisionCache } from '../src/decision-cache.js';
import { createDecision } from '../src/boxes-and-kitties/decision.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

import { router } from '../src/endpoints/boxes-and-kitties.js';
import * as bk from '../src/boxes-and-kitties/service.js';
import {
    applyAspectSettings,
    buildGmGenreOutfitPrompt,
    buildSceneBackgroundPrompt,
    buildSpritePrompt,
    getQigStatus,
    prepareLibraryQigRequest,
    resolveLibrarySpriteDetails,
    resolveSlotPromptContext,
} from '../src/boxes-and-kitties/art/qig.js';
import { HOUSE_GMS, wardrobeEntryFor } from '../src/boxes-and-kitties/content/gm-packs.js';
import { supportsQuickImageEditing } from '../src/generation/quick-image-gen-edit.js';
import { DIRECT_IMAGE_PROVIDERS, QUEUED_IMAGE_PROVIDERS } from '../src/generation/quick-image-gen-config.js';
import {
    cleanAndEncodeSpriteWebp,
    encodeBackgroundWebp,
    transparentPixelRatio,
} from '../src/boxes-and-kitties/art/sprite-cleanup.js';
import {
    selectSceneBackground,
    selectSpriteVisual,
} from '../src/boxes-and-kitties/decision-sites.js';

const tempDirs = [];
function makeAccount() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-qig-'));
    tempDirs.push(dir);
    return dir;
}

after(() => {
    bk.testing.setQig(null);
    bk.testing.setDecision(undefined);
    for (const dir of tempDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

async function startServer(root) {
    const app = express();
    app.use((req, _res, next) => {
        req.user = { handle: 'test', directories: { root, user: root } };
        next();
    });
    app.use(express.json({ limit: '1mb' }));
    app.use('/', router);
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();
    return {
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise(resolve => server.close(() => resolve())),
    };
}

async function call(baseUrl, method, route, body) {
    const response = await fetch(`${baseUrl}${route}`, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
        ? await response.json()
        : Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, data };
}

async function makeLandscapePng() {
    const img = new Jimp({ width: 320, height: 180, color: 0x2b3e50ff });
    for (let y = 100; y < 180; y++) {
        for (let x = 0; x < 320; x++) {
            img.setPixelColor(0x5a4638ff, x, y);
        }
    }
    return img.getBuffer(JimpMime.png);
}

/**
 * Draws a synthetic opaque character ring on a flat magenta (#ff00ff) backdrop
 * WITH an enclosed magenta interior pocket (e.g. gap between arm and torso) so
 * tests prove both edge flood-fill AND interior-pocket mask cleanup work.
 */
async function makeMagentaSpriteWithInteriorPocketPng() {
    const width = 120;
    const height = 140;
    const img = new Jimp({ width, height, color: 0xff00ffff });
    // Solid dark-blue torso/head/arm ring enclosing an interior magenta pocket
    for (let y = 20; y < 120; y++) {
        for (let x = 24; x < 96; x++) {
            const inPocket = x >= 44 && x < 76 && y >= 55 && y < 85;
            if (!inPocket) {
                img.setPixelColor(0x2e3b55ff, x, y);
            }
        }
    }
    return img.getBuffer(JimpMime.png);
}

async function beginCampaign(baseUrl, extra = {}) {
    const res = await call(baseUrl, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Mochi', archetype: 'scout' },
        accept: true,
        ...extra,
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    await bk.testing.idle();
    return res.data.campaignId || res.data.campaign?.id || res.data.id;
}

describe('Boxes & Kitties M4.4 Quick Image Gen integration', () => {
    test('reports clean disabled/unconfigured QIG status and refuses generation gracefully', async () => {
        const root = makeAccount();
        bk.testing.setQig(null);
        const server = await startServer(root);
        try {
            const status = await call(server.url, 'GET', '/art/qig/status');
            assert.equal(status.status, 200);
            assert.equal(status.data.available, false);
            assert.equal(status.data.configured, false);
            assert.match(status.data.reason, /Quick Image Gen/i);

            const id = await beginCampaign(server.url);
            const gen = await call(server.url, 'POST', `/campaigns/${id}/assets/generate`, {
                kind: 'background',
                slot: 'scene',
                subject: 'Moonlit clocktower rooftop',
            });
            assert.equal(gen.status, 409);
            assert.equal(gen.data.error, 'qig_not_configured');
            assert.match(gen.data.message, /Quick Image Gen/i);
        } finally {
            await server.close();
        }
    });

    test('prompt builders craft 16:9 safe scene prompts and flat chroma-key sprite prompts', () => {
        const bg = buildSceneBackgroundPrompt({
            genre: 'fantasy',
            locationName: 'Lantern Alley',
            sceneTitle: 'Rain at Dusk',
            subject: 'Cobblestone alleyway with glowing amber lanterns',
        });
        assert.match(bg.prompt, /16:9/i);
        assert.match(bg.prompt, /Cobblestone alleyway with glowing amber lanterns, set in an alley/);
        assert.doesNotMatch(bg.prompt, /Lantern Alley|Rain at Dusk/);
        assert.match(bg.prompt, /Paint no lettering/);
        assert.match(bg.negative, /watermark/i);

        const sp = buildSpritePrompt({
            actorName: 'Pip',
            actorRole: 'street detective',
            expression: 'mischievous',
            chromaKey: 'magenta',
        });
        assert.match(sp.prompt, /#FF00FF/);
        assert.match(sp.prompt, /mischievous/);

        const editSp = buildSpritePrompt({
            actorName: 'Pip',
            expression: 'dramatic',
            editMode: true,
        });
        assert.match(editSp.prompt, /reference/i);
        assert.match(editSp.prompt, /dramatic/);
    });

    test('new stage sprites ask for the whole standing figure, and expressions keep the reference framing', () => {
        const sp = buildSpritePrompt({ actorName: 'Keeper', expression: 'neutral' });
        assert.match(sp.prompt, /full-figure/);
        assert.match(sp.prompt, /head to toe with both feet in frame/);
        assert.doesNotMatch(sp.prompt, /upper-body|waist-up/i);
        assert.match(sp.negative, /bust portrait/);
        assert.match(sp.negative, /cut-off feet/);

        const expression = buildSpritePrompt({ actorName: 'Keeper', expression: 'worried', editMode: true });
        assert.match(expression.prompt, /same framing, figure size and crop as the reference/);
        assert.match(expression.prompt, /head to toe/);

        for (const hasReference of [false, true]) {
            const outfit = buildGmGenreOutfitPrompt({ gmName: 'Beau', genreKey: 'cyberpunk', genreLabel: 'Cyberpunk', expression: 'neutral', hasReference });
            assert.match(outfit.prompt, /Whole standing figure from head to toe/);
            assert.doesNotMatch(outfit.prompt, /waist-up|three-quarter figure/i);
            assert.match(outfit.negative, /cropped legs/);
        }
    });

    test('sprite cleanup keeps native 1024x1536 detail and bounds larger art', async () => {
        const encode = async (width, height) => cleanAndEncodeSpriteWebp(
            await new Jimp({ width, height, color: 0x8a5a3cff }).getBuffer(JimpMime.png),
            { removeBackground: false },
        );
        const native = await encode(1024, 1536);
        assert.deepEqual([native.width, native.height], [1024, 1536], 'a 1024x1536 sprite keeps every pixel');
        const pilot = await encode(832, 1248);
        assert.deepEqual([pilot.width, pilot.height], [832, 1248], 'smaller art is never enlarged');
        const huge = await encode(2048, 3072);
        assert.deepEqual([huge.width, huge.height], [1024, 1536], 'oversized art is bounded to 1024x1536');
        const wide = await encode(1536, 1024);
        assert.deepEqual([wide.width, wide.height], [1536, 1024], 'a landscape creature keeps 1536x1024');
    });

    test('generates scene background and chroma-key sprite with interior-pocket cut-out, provenance, and safe asset serving', async () => {
        const root = makeAccount();
        const server = await startServer(root);
        const bgPng = await makeLandscapePng();
        const spritePng = await makeMagentaSpriteWithInteriorPocketPng();
        const calls = [];

        bk.testing.setQig({
            settings: {
                enabled: true,
                provider: 'nanobanana',
                nanobananaKey: 'test-key-not-real',
                nanobananaModel: 'gemini-nano-banana-3',
            },
            runner: async ({ prompt, negative, editReference, settings }) => {
                calls.push({ prompt, negative, editReference, provider: settings.provider });
                if (prompt.includes('16:9')) {
                    return { base64: bgPng.toString('base64'), format: 'png' };
                }
                return { base64: spritePng.toString('base64'), format: 'png' };
            },
        });

        try {
            const qig = await call(server.url, 'GET', '/art/qig/status');
            assert.equal(qig.status, 200);
            assert.equal(qig.data.available, true);
            assert.equal(qig.data.supportsEdit, true);
            assert.equal(qig.data.model, 'gemini-nano-banana-3');

            const id = await beginCampaign(server.url);

            // 1. Generate scene background
            const bgRes = await call(server.url, 'POST', `/campaigns/${id}/assets/generate`, {
                kind: 'background',
                slot: 'scene',
                label: 'Moonlit Market',
                subject: 'Lantern-lit night market square',
                focal: { x: 45, y: 35 },
            });
            assert.equal(bgRes.status, 201, JSON.stringify(bgRes.data));
            assert.equal(bgRes.data.asset.kind, 'background');
            assert.equal(bgRes.data.asset.source, 'qig');
            assert.equal(bgRes.data.asset.provenance.model, 'gemini-nano-banana-3');
            assert.match(bgRes.data.asset.sha256, /^[a-f0-9]{64}$/);
            assert.equal(bgRes.data.view.art.sceneBg, bgRes.data.asset.url);
            assert.deepEqual(bgRes.data.view.art.sceneBgFocal, { x: 45, y: 35 });

            // Stored strictly inside campaign's own assets/ directory (never user/images/)
            const storedFile = path.join(root, 'boxes-and-kitties', 'campaigns', id, 'assets', `${bgRes.data.asset.id}.webp`);
            assert.equal(fs.existsSync(storedFile), true);
            assert.equal(fs.existsSync(path.join(root, 'images')), false);

            // Serve generated background
            const servedBg = await call(server.url, 'GET', `/campaigns/${id}/assets/${bgRes.data.asset.id}`);
            assert.equal(servedBg.status, 200);
            assert.equal(servedBg.headers.get('content-type'), 'image/webp');
            assert.equal(servedBg.headers.get('x-content-type-options'), 'nosniff');

            // 2. Generate GM expression sprite with flat magenta backdrop + enclosed interior pocket
            const spRes = await call(server.url, 'POST', `/campaigns/${id}/assets/generate`, {
                kind: 'sprite',
                slot: 'gm:pleased',
                actorName: 'Pip',
                expression: 'pleased',
                chromaKey: 'magenta',
            });
            assert.equal(spRes.status, 201, JSON.stringify(spRes.data));
            assert.equal(spRes.data.cutoutApplied, true);
            assert.equal(spRes.data.usedEditMode, false);
            assert.equal(spRes.data.view.frozen.gm.sprites.pleased, spRes.data.asset.url);

            // Decode WebP and verify both outer border AND enclosed interior pocket are transparent!
            const servedSp = await call(server.url, 'GET', `/campaigns/${id}/assets/${spRes.data.asset.id}`);
            assert.equal(servedSp.status, 200);
            const decoded = await Jimp.fromBuffer(servedSp.data);
            const alphaAt = (x, y) => decoded.bitmap.data[(y * decoded.bitmap.width + x) * 4 + 3];
            assert.equal(alphaAt(2, 2), 0, 'outer border pixel should be transparent');
            assert.equal(alphaAt(60, 70), 0, 'enclosed interior magenta pocket pixel should be transparent');
            assert.ok(alphaAt(30, 30) > 200, 'foreground character pixel should stay opaque');
            assert.ok(transparentPixelRatio(decoded.bitmap) > 0.3, 'sprite should have meaningful transparency');

            // 3. Edit mode using existing sprite as reference
            const editRes = await call(server.url, 'POST', `/campaigns/${id}/assets/generate`, {
                kind: 'sprite',
                slot: 'gm:dramatic',
                actorName: 'Pip',
                expression: 'dramatic',
                useReference: true,
                referenceAssetId: spRes.data.asset.id,
            });
            assert.equal(editRes.status, 201, JSON.stringify(editRes.data));
            assert.equal(editRes.data.usedEditMode, true);
            assert.equal(editRes.data.asset.provenance.referenceAssetId, spRes.data.asset.id);
            const editCall = calls.at(-1);
            assert.ok(editCall.editReference?.base64, 'edit mode must pass reference base64 to QIG');
            assert.equal(editCall.editReference.mimeType, 'image/webp');

            // 4. Asset listing includes all generated assets + slots
            const listed = await call(server.url, 'GET', `/campaigns/${id}/assets`);
            assert.equal(listed.status, 200);
            assert.equal(listed.data.assets.length, 3);
            assert.equal(listed.data.slots.scene.assetId, bgRes.data.asset.id);
            assert.equal(listed.data.slots['gm:dramatic'].assetId, editRes.data.asset.id);

            // 5. Path traversal and invalid assetId rejection
            for (const bad of ['..%2f..%2fcampaign.json', 'BAD_CAPS', 'a..b', 'nonexistent-asset']) {
                const res = await call(server.url, 'GET', `/campaigns/${id}/assets/${bad}`);
                assert.ok(res.status === 400 || res.status === 404, `expected 400/404 for ${bad}, got ${res.status}`);
            }
        } finally {
            bk.testing.setQig(null);
            await server.close();
        }
    });

    test('J10 and J11 decision sites gate sprite & background selection with deterministic fallback', async () => {
        const spriteCandidates = [
            { id: 'gm:neutral', actorId: 'gm', slot: 'gm:neutral', label: 'Pip (neutral)', expression: 'neutral' },
            { id: 'gm:worried', actorId: 'gm', slot: 'gm:worried', label: 'Pip (worried)', expression: 'worried' },
            { id: 'gm:dramatic', actorId: 'gm', slot: 'gm:dramatic', label: 'Pip (dramatic)', expression: 'dramatic' },
        ];
        const bgCandidates = [
            { id: 'bg-pack', slot: 'pack', label: 'Tavern Pack', url: '/pack.webp', source: 'pack', priority: 10 },
            { id: 'bg-qig', slot: 'scene', label: 'Stormy Pier', url: '/pier.webp', source: 'qig', priority: 20 },
        ];

        // Off -> deterministic fallback
        const offSprite = await selectSpriteVisual(null, {
            sceneText: 'A sudden ambush rattles the pier.',
            candidates: spriteCandidates,
            tone: 'danger',
        });
        assert.equal(offSprite.ok, false);
        assert.equal(offSprite.reason, 'off');
        assert.equal(offSprite.selected.expression, 'worried');

        const offBg = await selectSceneBackground(null, {
            sceneText: 'Waves crash over the pier.',
            locationName: 'Pier',
            candidates: bgCandidates,
        });
        assert.equal(offBg.ok, false);
        assert.equal(offBg.selected.id, 'bg-qig');

        // Jev enabled -> selects highest-score yes candidate
        const fakeDecision = createDecision({
            url: 'https://decision.test/v1/systemone',
            model: 'typesafe/jev-1.14',
            key: '',
            threshold: 0.5,
            cache: new DecisionCache({ ttlMs: 60_000, maxEntries: 50, maxBytes: 1 << 20 }),
            fetch: (_url, options) => {
                const body = JSON.parse(options.body);
                const answers = Object.fromEntries(Object.entries(body.questions).map(([id, question]) => {
                    const hit = /dramatic|Tavern Pack/i.test(JSON.stringify(question));
                    return [id, { noul: hit ? 0.91 : 0.12 }];
                }));
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: async () => ({ answers, usage: { input_tokens: 10, output_tokens: 1 } }),
                });
            },
        });

        const jevSprite = await selectSpriteVisual(fakeDecision, {
            sceneText: 'The clock strikes midnight as the culprit unmasks!',
            candidates: spriteCandidates,
        });
        assert.equal(jevSprite.ok, true);
        assert.equal(jevSprite.selected.id, 'gm:dramatic');

        const jevBg = await selectSceneBackground(fakeDecision, {
            sceneText: 'Warm hearth smoke curls above the oak tables.',
            locationName: 'The Red Kettle Tavern',
            candidates: bgCandidates,
        });
        assert.equal(jevBg.ok, true);
        assert.equal(jevBg.selected.id, 'bg-pack');
    });

    test('direct encodeBackgroundWebp and cleanAndEncodeSpriteWebp helpers produce valid WebP', async () => {
        const bg = await encodeBackgroundWebp(await makeLandscapePng());
        assert.equal(bg.mime, 'image/webp');
        assert.equal(bg.bytes.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(bg.bytes.subarray(8, 12).toString('ascii'), 'WEBP');

        const sp = await cleanAndEncodeSpriteWebp(await makeMagentaSpriteWithInteriorPocketPng(), { removeBackground: true });
        assert.equal(sp.mime, 'image/webp');
        assert.equal(sp.cutoutApplied, true);

        // Status helper gracefully handles missing settings object
        const st = getQigStatus({ settingsOverride: {} });
        assert.equal(st.available, false);
    });

    test('orientation-aware encodeBackgroundWebp preserves portrait phone backgrounds and never enlarges small uploads', async () => {
        // Portrait 1080x1920 phone upload must stay portrait (>= 900x1600), never squashed into 1600x900 landscape.
        const portraitImg = new Jimp({ width: 1080, height: 1920, color: 0x334466ff });
        const portraitPng = await portraitImg.getBuffer(JimpMime.png);
        const portraitEncoded = await encodeBackgroundWebp(portraitPng);
        assert.equal(portraitEncoded.mime, 'image/webp');
        assert.ok(portraitEncoded.height > portraitEncoded.width, `expected portrait output, got ${portraitEncoded.width}x${portraitEncoded.height}`);
        assert.ok(portraitEncoded.width >= 900 && portraitEncoded.height >= 1600, `expected >= 900x1600, got ${portraitEncoded.width}x${portraitEncoded.height}`);
        assert.equal(portraitEncoded.width, 900);
        assert.equal(portraitEncoded.height, 1600);

        // Landscape 1920x1080 upload scales cleanly to 1600x900.
        const landscapeImg = new Jimp({ width: 1920, height: 1080, color: 0x446633ff });
        const landscapePng = await landscapeImg.getBuffer(JimpMime.png);
        const landscapeEncoded = await encodeBackgroundWebp(landscapePng);
        assert.equal(landscapeEncoded.width, 1600);
        assert.equal(landscapeEncoded.height, 900);

        // Downscale-only: a small portrait 600x900 upload is never enlarged.
        const smallPortrait = new Jimp({ width: 600, height: 900, color: 0x663344ff });
        const smallEncoded = await encodeBackgroundWebp(await smallPortrait.getBuffer(JimpMime.png));
        assert.equal(smallEncoded.width, 600);
        assert.equal(smallEncoded.height, 900);
    });

    test('applyAspectSettings overrides square 512x512 account QIG defaults for B&K backgrounds and sprites', () => {
        const base = { provider: 'together', width: 512, height: 512, aspectRatio: '1:1' };
        const bg = applyAspectSettings(base, 'background');
        assert.equal(bg.width, 1344);
        assert.equal(bg.height, 768);
        assert.equal(bg.aspectRatio, '16:9');

        const sprite = applyAspectSettings(base, 'sprite');
        assert.equal(sprite.width, 768);
        assert.equal(sprite.height, 1152);
        assert.equal(sprite.aspectRatio, '2:3');
    });
});

describe('Workshop image capability and framing (Wave 3)', () => {
    test('P1-60: reference support uses the real editing rules from the first request on', async () => {
        const cases = [
            [{ provider: 'nanogpt', nanogptKey: 'k', nanogptModel: 'flux-schnell' }, false],
            [{ provider: 'nanogpt', nanogptKey: 'k', nanogptModel: 'nano-banana' }, true],
            [{ provider: 'custom', customApiUrl: 'https://img.example/api', customApiRequestTemplate: '{"prompt":"{{prompt}}","images":"{{referenceImages}}"}' }, true],
            [{ provider: 'custom', customApiUrl: 'https://img.example/api', customApiRequestTemplate: '{"prompt":"{{prompt}}"}' }, false],
            [{ provider: 'proxy', proxyUrl: 'https://img.example/v1', proxyRefImageMode: 'url_only' }, false],
        ];
        for (const [settings, expected] of cases) {
            const status = getQigStatus({ settingsOverride: { enabled: true, ...settings } });
            assert.equal(status.available, true, JSON.stringify(settings));
            assert.equal(status.supportsEditing, expected, JSON.stringify(settings));
            assert.equal(status.supportsEditing, supportsQuickImageEditing(settings));
        }

        const root = makeAccount();
        const server = await startServer(root);
        try {
            const id = await beginCampaign(server.url);
            const seen = [];
            const draw = settings => bk.generateCampaignArtAsset(root, id, { kind: 'sprite', slot: 'gm:neutral', useReference: true, referenceSource: 'gm' }, {
                settingsOverride: { enabled: true, ...settings },
                qigRunner: async ({ editReference }) => {
                    seen.push(Boolean(editReference));
                    return { base64: (await makeMagentaSpriteWithInteriorPocketPng()).toString('base64'), format: 'png' };
                },
            });
            // The same settings send the same reference on the first and the second request.
            await draw(cases[0][0]);
            await draw(cases[0][0]);
            await draw(cases[1][0]);
            assert.deepEqual(seen, [false, false, true]);
        } finally {
            await server.close();
        }
    });

    test('P1-60: configuration answers come from the real executor, cold and warm alike', async () => {
        // Each of these was judged differently by the old Boxes & Kitties rules.
        const disputed = [
            { provider: 'pollinations' },
            { provider: 'gptimage', gptImageApiKey: 'legacy-field-only' },
            { provider: 'local', localType: 'a1111', localUrl: 'ftp://painter.local' },
            { provider: 'local', localType: 'comfyui', localUrl: 'http://user:pass@painter.local:8188' },
            { provider: 'GPTImage', gptImageKey: 'k' },
            { provider: 'custom', customApiUrl: 'https://img.example/api' },
        ];
        const agreed = [
            { provider: 'gptimage', gptImageKey: 'k' },
            { provider: 'nanogpt', nanogptKey: 'k', nanogptModel: 'flux-schnell' },
            { provider: 'replicate', replicateKey: 'k' },
            { provider: 'openai', openaiKey: 'k' },
        ];
        const all = [...disputed, ...agreed].map(settings => ({ enabled: true, ...settings }));
        const cold = all.map(settings => getQigStatus({ settingsOverride: settings }));

        // Warm: the full executor is loaded, and it is the authority on what can be sent.
        const executor = await import('../src/generation/quick-image-gen.js');
        assert.deepEqual([...DIRECT_IMAGE_PROVIDERS].sort(), Object.keys(executor.testExports.PROVIDER_GENERATORS).sort(), 'one generator per listed provider');
        assert.deepEqual([...QUEUED_IMAGE_PROVIDERS], [...(await import('../src/generation/quick-image-gen-queued.js')).QUEUED_IMAGE_PROVIDERS]);
        const warm = all.map(settings => getQigStatus({ settingsOverride: settings }));
        assert.deepEqual(warm, cold, 'the same settings get the same answer before and after the executor loads');

        all.forEach((settings, index) => {
            let real = null;
            try {
                executor.assertQuickImageGenConfigured(settings);
            } catch (error) {
                real = error;
            }
            const label = JSON.stringify(settings);
            assert.equal(cold[index].available, !real, label);
            if (real) {
                assert.equal(cold[index].reason, real.message, label);
                assert.equal(cold[index].code, String(real.code || 'not_configured').toLowerCase(), label);
            }
        });
        assert.deepEqual(cold.map(status => status.available), [true, false, false, false, false, false, true, true, true, false]);
    });

    test('P1-63: framing is a whole percentage on every route, so 1% never jumps to the far edge', async () => {
        const root = makeAccount();
        const server = await startServer(root);
        bk.testing.setQig({
            settings: { enabled: true, provider: 'nanobanana', nanobananaKey: 'k', nanobananaModel: 'gemini-nano-banana-3' },
            runner: async () => ({ base64: (await makeLandscapePng()).toString('base64'), format: 'png' }),
        });
        try {
            const id = await beginCampaign(server.url);
            for (const [x, y] of [[1, 50], [0, 100], [2, 1], [100, 1]]) {
                const made = await call(server.url, 'POST', `/campaigns/${id}/assets/generate`, { kind: 'background', slot: 'scene', focal: { x, y } });
                assert.equal(made.status, 201, JSON.stringify(made.data));
                assert.deepEqual(made.data.view.art.sceneBgFocal, { x, y });
            }
            const upload = await call(server.url, 'POST', `/campaigns/${id}/assets/upload`, {
                kind: 'background', slot: 'scene', data: (await makeLandscapePng()).toString('base64'), mime: 'image/png', focal: { x: 1, y: 1 },
            });
            assert.equal(upload.status, 201, JSON.stringify(upload.data));
            assert.deepEqual(upload.data.asset.focal, { x: 1, y: 1 });
        } finally {
            bk.testing.setQig(null);
            await server.close();
        }
    });

    test('a text-only provider still hears that Mecha-Kris is a man and how he looks, in every outfit', async () => {
        const identity = /Mecha-Kris is a man \(he\/him\)/;
        const looks = [/flat male chest/, /heart-shaped birthmark on his forehead/, /dark-green rounded rectangular glasses/,
            /four glowing cyan light bars/, /bronze mechanical hands/, /cooling fans in vents along his ribs/, /mechanical ankles/];
        const expectLook = (prompt, label) => {
            assert.match(prompt, identity, label);
            for (const pattern of looks) assert.match(prompt, pattern, label);
            assert.doesNotMatch(prompt, /android chassis|\bher\b|\bshe\b|woman|female/i, label);
        };
        const voiceBefore = JSON.stringify(HOUSE_GMS['mecha-kris']);
        // A Nano-GPT Flux model cannot take a reference picture, so words are all it gets.
        const textOnly = { enabled: true, provider: 'nanogpt', nanogptKey: 'k', nanogptModel: 'flux-schnell' };
        assert.equal(getQigStatus({ settingsOverride: textOnly }).supportsEditing, false);

        const root = makeAccount();
        const server = await startServer(root);
        try {
            const sent = [];
            const qigRunner = async ({ prompt, editReference }) => {
                sent.push({ prompt, editReference });
                return { base64: (await makeMagentaSpriteWithInteriorPocketPng()).toString('base64'), format: 'png' };
            };
            const kris = await beginCampaign(server.url, { gm: 'mecha-kris' });
            const beau = await beginCampaign(server.url);
            const draw = (id, body) => bk.generateCampaignArtAsset(root, id, body, { settingsOverride: textOnly, qigRunner });

            await draw(kris, { kind: 'sprite', slot: 'gm:neutral' });
            // The Lantern Below is a Cosmic Horror scenario, so he wears that outfit.
            const genre = 'cosmic-horror';
            const wearing = wardrobeEntryFor('mecha-kris', genre).wearing;
            for (const genreKey of ['cyberpunk', 'cosy-mystery', 'wuxia']) {
                await draw(kris, { purpose: 'gm-outfit', genre: genreKey });
            }
            await draw(beau, { kind: 'sprite', slot: 'gm:neutral' });
            await draw(beau, { purpose: 'gm-outfit', genre: 'cyberpunk' });

            assert.equal(sent.length, 6);
            assert.ok(sent.every(call => !call.editReference), 'no reference picture goes to a text-only provider');
            expectLook(sent[0].prompt, 'Asset Studio sprite');
            assert.ok(sent[0].prompt.includes(wearing.slice(0, 40)), sent[0].prompt);
            ['cyberpunk', 'cosy-mystery', 'wuxia'].forEach((genreKey, index) => {
                const prompt = sent[index + 1].prompt;
                expectLook(prompt, `outfit ${genreKey}`);
                assert.ok(prompt.includes(wardrobeEntryFor('mecha-kris', genreKey).wearing.slice(0, 40)), prompt);
            });
            // Beau keeps exactly the words he had before.
            for (const { prompt } of sent.slice(4)) {
                assert.doesNotMatch(prompt, /Mecha-Kris|he\/him|heart-shaped/);
            }
            assert.match(sent[4].prompt, new RegExp(wardrobeEntryFor('beau', genre)?.wearing?.slice(0, 30) || 'Beau'));

            // A Workshop library sprite of the house GM.
            const details = await resolveLibrarySpriteDetails({ root, directories: null, kind: 'gm', owner: 'mecha-kris' });
            const library = prepareLibraryQigRequest({ root, name: details.name, role: details.role, actorDetails: details.actorDetails, settingsOverride: textOnly });
            assert.equal(library.editReference, null);
            expectLook(library.promptSpec.prompt, 'Workshop library');
            assert.match(library.promptSpec.prompt, /forest-green pullover hoodie/);

            // Mecha-Kris travelling as a companion in someone else's game.
            const party = resolveSlotPromptContext(
                { frozen: { genre: 'steampunk', gm: { id: 'beau', kind: 'bundled' } } },
                {},
                { party: { members: { 'mecha-kris': { id: 'mecha-kris', name: 'Mecha-Kris', gm: 'mecha-kris' } } } },
                'party:mecha-kris',
            );
            expectLook(party.actorTraits, 'companion');
            assert.ok(party.actorTraits.includes(wardrobeEntryFor('mecha-kris', 'steampunk').wearing.slice(0, 40)), party.actorTraits);
        } finally {
            await server.close();
        }
        assert.equal(JSON.stringify(HOUSE_GMS['mecha-kris']), voiceBefore, 'his storytelling voice is untouched');
    });
});
