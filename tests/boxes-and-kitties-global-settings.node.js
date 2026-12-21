import '../src/fetch-patch.js';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import express from 'express';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

import { router } from '../src/endpoints/boxes-and-kitties.js';
import * as bk from '../src/boxes-and-kitties/service.js';
import {
    buildSceneBackgroundPrompt,
    buildSpritePrompt,
    prepareCampaignQigRequest,
} from '../src/boxes-and-kitties/art/qig.js';
import { baseContext, customPromptFor, proseFor } from '../src/boxes-and-kitties/prompts/context.js';
import { ART_INSTRUCTIONS_MAX_CHARS } from '../src/boxes-and-kitties/rules/constants.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-global-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((req, _res, next) => {
        req.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot, user: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await bk.testing.idle();
        bk.testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data };
}

test('global artInstructions round-trip via settings API and enforce 240-char cap', async t => {
    const { url } = await startServer(t);

    const rulesRes = await call(url, 'GET', '/rules');
    assert.equal(rulesRes.status, 200);
    assert.equal(rulesRes.data.artInstructionsMaxChars, ART_INSTRUCTIONS_MAX_CHARS);
    assert.equal(rulesRes.data.artInstructionsMaxChars, 240);

    const initial = await call(url, 'GET', '/settings');
    assert.equal(initial.status, 200);
    assert.equal(initial.data.values.artInstructions, '');

    const saved = await call(url, 'PUT', '/settings', {
        revision: initial.data.revision,
        patch: { artInstructions: '  watercolour ink wash, warm candlelight  ' },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.values.artInstructions, 'watercolour ink wash, warm candlelight');

    const tooLong = await call(url, 'PUT', '/settings', {
        revision: saved.data.revision,
        patch: { artInstructions: 'a'.repeat(241) },
    });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.data.error, 'bad_art_instructions');
});

test('QIG prompts inject custom instructions before locked framing and never alter negative', () => {
    const scene = buildSceneBackgroundPrompt({
        world: { public: { title: 'Harbour Mist' } },
        genre: 'noir-mystery',
        locationName: 'Harbour Dock',
        styleNote: 'gouache brushwork, amber foglight',
    });
    const customIdx = scene.prompt.indexOf('gouache brushwork, amber foglight');
    const framingIdx = scene.prompt.indexOf('Balanced central-horizontal composition');
    assert.ok(customIdx >= 0, 'scene prompt must include custom styleNote');
    assert.ok(framingIdx > customIdx, 'custom styleNote must precede locked composition sentence');
    assert.ok(scene.negative.includes('watermark'));

    const sprite = buildSpritePrompt({
        world: { public: { title: 'Harbour Mist' } },
        genre: 'noir-mystery',
        actorName: 'Clara',
        actorRole: 'companion',
        expression: 'neutral',
        styleNote: 'cel-shaded line art, crisp ink',
    });
    const spriteCustomIdx = sprite.prompt.indexOf('cel-shaded line art, crisp ink');
    const chromaIdx = sprite.prompt.indexOf('Isolated on a single');
    assert.ok(spriteCustomIdx >= 0, 'sprite prompt must include custom styleNote');
    assert.ok(chromaIdx > spriteCustomIdx, 'custom styleNote must precede locked chroma-key sentence');
    assert.ok(sprite.negative.includes('detailed background'));
});

test('prepareCampaignQigRequest keeps the explicit styleNote first and the global artInstructions after it', async t => {
    const { accountRoot, url } = await startServer(t);
    const created = await call(url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Mochi', archetype: 'scout' },
        accept: true,
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await bk.testing.idle();
    const campaignId = created.data.campaignId || created.data.campaign?.id || created.data.id;
    const root = featureRoot(accountRoot);

    const qigSettings = {
        enabled: true,
        provider: 'nanobanana',
        nanobananaKey: 'test-key-not-real',
        nanobananaModel: 'gemini-nano-banana-3',
    };

    const fromGlobal = prepareCampaignQigRequest({
        root,
        campaignId,
        kind: 'background',
        slot: 'scene',
        settingsOverride: qigSettings,
        getArtInstructions: () => 'watercolour ink wash, warm candlelight',
    });
    assert.ok(fromGlobal.promptSpec.prompt.includes('watercolour ink wash, warm candlelight'));

    const fromExplicit = prepareCampaignQigRequest({
        root,
        campaignId,
        kind: 'background',
        slot: 'scene',
        styleNote: 'charcoal sketch, storm blue',
        settingsOverride: qigSettings,
        getArtInstructions: () => 'watercolour ink wash, warm candlelight',
    });
    assert.ok(fromExplicit.promptSpec.prompt.includes('charcoal sketch, storm blue'));
    const explicitAt = fromExplicit.promptSpec.prompt.indexOf('charcoal sketch, storm blue');
    const globalAt = fromExplicit.promptSpec.prompt.indexOf('watercolour ink wash, warm candlelight');
    assert.ok(globalAt > explicitAt, 'the global instructions follow the explicit cue instead of being dropped');

    const fromNone = prepareCampaignQigRequest({
        root,
        campaignId,
        kind: 'background',
        slot: 'scene',
        settingsOverride: qigSettings,
        getArtInstructions: () => '',
    });
    assert.ok(!fromNone.promptSpec.prompt.includes('watercolour ink wash'));
    assert.ok(fromNone.promptSpec.prompt.includes('Balanced central-horizontal composition'));
});

test('global prose.polishMode and customPrompt override active campaigns while archived Chronicles stay immutable', async t => {
    const campaign = {
        id: 'cmp-global-prec',
        genre: 'noir-mystery',
        frozen: { initialCustomPrompt: 'Initial campaign tone.' },
    };
    const state = {
        status: 'active',
        turn: 2,
        act: 1,
        scene: { id: 's1', name: 'Dock', summary: 'Fog.' },
        table: {
            customPrompt: 'Per-campaign fallback note.',
            prose: {
                polishMode: 'off',
                directorStyle: 'minimal',
                extraBannedNames: ['Vance'],
                allowNames: ['Milo'],
            },
        },
        party: [],
        npcs: [],
        clocks: [],
        facts: [],
    };

    const withGlobalProse = proseFor(state, { prose: { polishMode: 'both' } });
    assert.equal(withGlobalProse.polishMode, 'both');
    assert.equal(withGlobalProse.directorStyle, 'minimal');
    assert.deepEqual(withGlobalProse.extraBannedNames, ['Vance']);
    assert.deepEqual(withGlobalProse.allowNames, ['Milo']);

    const withGlobalPrompt = customPromptFor(campaign, state, { customPrompt: 'Global gothic tone.' });
    assert.equal(withGlobalPrompt, 'Global gothic tone.');

    const fallbackPrompt = customPromptFor(campaign, state, { customPrompt: '' });
    assert.equal(fallbackPrompt, 'Per-campaign fallback note.');

    const ctx = baseContext({
        campaign,
        state,
        world: { genre: 'noir-mystery', tone: 'dark' },
        accountSettings: { customPrompt: 'Global gothic tone.', prose: { polishMode: 'dialogue' } },
    });
    assert.equal(ctx.style, 'Global gothic tone.');
    assert.equal(ctx.prose.polishMode, 'dialogue');
    assert.deepEqual(ctx.prose.extraBannedNames, ['Vance']);

    // Real end-to-end archived Chronicle immutability check:
    const { url } = await startServer(t);
    const created = await call(url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Mochi', archetype: 'scout' },
        customPrompt: 'Historical frozen campaign note.',
        accept: true,
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await bk.testing.idle();
    const campaignId = created.data.campaignId || created.data.campaign?.id || created.data.id;

    const loaded = await call(url, 'GET', `/campaigns/${campaignId}`);
    assert.equal(loaded.status, 200);
    const seq = loaded.data.state?.seq ?? loaded.data.campaign?.seq ?? loaded.data.seq;
    const forfeited = await call(url, 'POST', `/campaigns/${campaignId}/forfeit`, { seq, confirm: 'forfeit' });
    assert.equal(forfeited.status, 202, JSON.stringify(forfeited.data));
    await bk.testing.idle();

    const settings = await call(url, 'GET', '/settings');
    const changed = await call(url, 'PUT', '/settings', {
        revision: settings.data.revision,
        patch: { customPrompt: 'Brand new global prompt after sealing.' },
    });
    assert.equal(changed.status, 200);

    const archived = await call(url, 'GET', `/archive/${campaignId}`);
    assert.equal(archived.status, 200, JSON.stringify(archived.data));
    assert.equal(archived.data.chronicle?.customPrompt, 'Historical frozen campaign note.');
});

test('mid-campaign PUT /settings updates global polishMode, customPrompt, artInstructions and profile cleanly', async t => {
    const { url } = await startServer(t);
    const created = await call(url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Mochi', archetype: 'scout' },
        accept: true,
    });
    assert.equal(created.status, 201);
    await bk.testing.idle();

    const before = await call(url, 'GET', '/settings');
    assert.equal(before.status, 200);

    const updated = await call(url, 'PUT', '/settings', {
        revision: before.data.revision,
        patch: {
            customPrompt: 'Crisp detective prose, rainy harbour mood.',
            artInstructions: 'ink wash and warm lantern glow',
            prose: { polishMode: 'both' },
        },
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.data));
    assert.equal(updated.data.values.customPrompt, 'Crisp detective prose, rainy harbour mood.');
    assert.equal(updated.data.values.artInstructions, 'ink wash and warm lantern glow');
    assert.equal(updated.data.values.prose.polishMode, 'both');

    const reloaded = await call(url, 'GET', '/settings');
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.data.values.customPrompt, 'Crisp detective prose, rainy harbour mood.');
    assert.equal(reloaded.data.values.artInstructions, 'ink wash and warm lantern glow');
    assert.equal(reloaded.data.values.prose.polishMode, 'both');
});
