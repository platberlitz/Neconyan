import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
    CANONICAL_PERSONA_EXPRESSIONS,
    WORKSHOP_FACES,
    listCampaignAssets,
    validateSlot,
} from '../src/boxes-and-kitties/art/store.js';
import {
    MAX_PERSONA_EXPRESSION_PACK,
    prepareCampaignQigRequest,
    validatePersonaExpressionPack,
} from '../src/boxes-and-kitties/art/qig.js';
import { createCampaignArtQueue } from '../src/boxes-and-kitties/art/queue.js';
import {
    beginCampaign,
    cancelCampaignArtJob,
    generateCampaignArtAsset,
    getCampaign,
    listCampaignArtAssets,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { router } from '../src/endpoints/boxes-and-kitties.js';
import {
    hasPersonaSpriteArt,
    personaSpriteOf,
    stageActorsForBeat,
} from '../public/scripts/boxes-and-kitties/shared/beats.js';
import {
    checkUi,
    presetValues,
} from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';

function makeAccount(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-persona-art-'));
    t.after(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

function tinyPngBuffer() {
    return Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
        'base64',
    );
}

const QIG_READY_SETTINGS = Object.freeze({
    enabled: true,
    provider: 'gptimage',
    gptImageKey: 'test-key',
    gptImageModel: 'gpt-image-1',
    size: '1024x1024',
});

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function routeHarness(accountRoot) {
    return async function call(method, url, body = null) {
        let status = 200;
        let payload = null;
        const req = {
            method,
            url,
            path: url.split('?')[0],
            query: {},
            headers: {},
            body: body ?? {},
            user: {
                directories: { root: accountRoot },
                profile: { handle: 'tester' },
            },
            on() {},
        };
        const res = {
            status(code) { status = code; return res; },
            setHeader() { return res; },
            getHeader() { return undefined; },
            json(data) { payload = data; return res; },
            send(data) { payload = data; return res; },
            end() { return res; },
        };
        await new Promise((resolve, reject) => {
            router.handle(req, res, err => (err ? reject(err) : resolve()));
            setImmediate(resolve);
        });
        return { status, body: payload };
    };
}

async function seedCampaignWithPersona(root) {
    const created = await beginCampaign(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Kestrel Vale', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const campaign = created.body.campaign;
    const bkRoot = featureRoot(root);
    const dir = campaignDir(bkRoot, campaign.id);
    const portraitBytes = tinyPngBuffer();
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'assets', 'persona-portrait.png'), portraitBytes);
    fs.writeFileSync(path.join(dir, 'persona.json'), JSON.stringify({
        schema: 'bk.persona/1',
        source: 'user',
        name: 'Kestrel Vale',
        title: 'Lantern Runner',
        description: 'Wears a stitched olive storm coat and carries a brass pocket compass.',
        portrait: 'persona-portrait.png',
        portraitHash: sha256(portraitBytes),
    }, null, 2), 'utf8');
    return { campaign, bkRoot, dir, portraitBytes };
}

test('validateSlot accepts all 12 canonical pc:<expression> slots and rejects invalid ones', () => {
    assert.equal(CANONICAL_PERSONA_EXPRESSIONS.length, 12);
    for (const expr of CANONICAL_PERSONA_EXPRESSIONS) {
        assert.deepEqual(validateSlot(`pc:${expr}`), { slot: `pc:${expr}`, group: 'pc', key: expr, kind: 'sprite' });
    }
    for (const bad of ['pc:', 'pc:evil', 'pc:../etc', 'pc:neutral:extra', 'pc:NEUTRAL']) {
        assert.throws(() => validateSlot(bad), { code: 'bad_slot' });
    }
});

test('validatePersonaExpressionPack allows all 14 distinct Workshop faces on a neutral sprite base only', () => {
    assert.equal(MAX_PERSONA_EXPRESSION_PACK, 14);
    assert.deepEqual(
        validatePersonaExpressionPack({ slot: 'pc:neutral', kind: 'sprite', expressions: ['pleased', 'worried', 'shocked', 'smug'] }),
        ['pleased', 'worried', 'shocked', 'smug'],
    );
    assert.equal(validatePersonaExpressionPack({ slot: 'gm:neutral', kind: 'sprite', expressions: [...WORKSHOP_FACES] }).length, 14);
    assert.deepEqual(validatePersonaExpressionPack({ slot: 'cast:c-1', kind: 'sprite', expressions: ['neutral', 'combat-ready'] }), ['neutral', 'combat-ready']);
    assert.throws(
        () => validatePersonaExpressionPack({ slot: 'pc:pleased', kind: 'sprite', expressions: ['worried'] }),
        { code: 'invalid_expression_pack' },
    );
    assert.throws(
        () => validatePersonaExpressionPack({ slot: 'cast:c-1:pleased', kind: 'sprite', expressions: ['worried'] }),
        { code: 'invalid_expression_pack' },
    );
    assert.throws(
        () => validatePersonaExpressionPack({ slot: 'pc:neutral', kind: 'sprite', expressions: [...WORKSHOP_FACES, 'neutral'] }),
        { code: 'invalid_expression_pack' },
    );
    assert.throws(
        () => validatePersonaExpressionPack({ slot: 'pc:neutral', kind: 'sprite', expressions: ['pleased', 'pleased'] }),
        { code: 'invalid_expression_pack' },
    );
    assert.throws(
        () => validatePersonaExpressionPack({ slot: 'pc:neutral', kind: 'sprite', expressions: ['furious'] }),
        { code: 'invalid_expression_pack' },
    );
});

test('prepareCampaignQigRequest resolves real Persona traits without sending portrait unless opted in, and keeps persona.json immutable', async t => {
    const root = makeAccount(t);
    const { campaign, bkRoot, dir, portraitBytes } = await seedCampaignWithPersona(root);
    const personaJsonBefore = fs.readFileSync(path.join(dir, 'persona.json'), 'utf8');
    const portraitHashBefore = sha256(fs.readFileSync(path.join(dir, 'assets', 'persona-portrait.png')));

    // Default text-only: never sends portrait, never falls back to 'Companion'.
    const textOnly = prepareCampaignQigRequest({
        root: bkRoot,
        campaignId: campaign.id,
        kind: 'sprite',
        slot: 'pc:neutral',
        settingsOverride: QIG_READY_SETTINGS,
    });
    assert.equal(textOnly.editReference, null);
    assert.equal(textOnly.settings.width, 768);
    assert.equal(textOnly.settings.height, 1152);
    assert.match(textOnly.promptSpec.prompt, /Kestrel Vale/);
    assert.doesNotMatch(textOnly.promptSpec.prompt, /\bCompanion\b/);

    // Explicit opt-in with referenceSource: 'persona' reads frozen portrait bytes.
    const withPersonaRef = prepareCampaignQigRequest({
        root: bkRoot,
        campaignId: campaign.id,
        kind: 'sprite',
        slot: 'pc:pleased',
        useReference: true,
        referenceSource: 'persona',
        settingsOverride: QIG_READY_SETTINGS,
    });
    assert.ok(withPersonaRef.editReference);
    assert.equal(withPersonaRef.editReference.source, 'persona');
    assert.equal(withPersonaRef.editReference.mimeType, 'image/png');
    assert.equal(withPersonaRef.editReference.base64, portraitBytes.toString('base64'));

    // Invalid referenceSource combinations fail closed.
    assert.throws(() => prepareCampaignQigRequest({
        root: bkRoot,
        campaignId: campaign.id,
        kind: 'sprite',
        slot: 'pc:neutral',
        useReference: false,
        referenceSource: 'persona',
        settingsOverride: QIG_READY_SETTINGS,
    }), { code: 'reference_not_enabled' });

    assert.throws(() => prepareCampaignQigRequest({
        root: bkRoot,
        campaignId: campaign.id,
        kind: 'sprite',
        slot: 'pc:neutral',
        useReference: true,
        referenceSource: 'persona',
        referenceAssetId: 'bkast_dummy',
        settingsOverride: QIG_READY_SETTINGS,
    }), { code: 'conflicting_reference' });

    assert.throws(() => prepareCampaignQigRequest({
        root: bkRoot,
        campaignId: campaign.id,
        kind: 'sprite',
        slot: 'pc:neutral',
        useReference: true,
        referenceSource: 'asset',
        settingsOverride: QIG_READY_SETTINGS,
    }), { code: 'bad_reference' });

    // Frozen persona.json and original portrait stay strictly untouched.
    assert.equal(fs.readFileSync(path.join(dir, 'persona.json'), 'utf8'), personaJsonBefore);
    assert.equal(sha256(fs.readFileSync(path.join(dir, 'assets', 'persona-portrait.png'))), portraitHashBefore);
});

test('Persona expression pack queues serial child jobs, cancels remaining while keeping completed faces, and projects to art.actorSprites.pc only', async t => {
    const root = makeAccount(t);
    const { campaign, bkRoot } = await seedCampaignWithPersona(root);

    let callCount = 0;
    let markSecondStarted = null;
    const secondStarted = new Promise(resolve => { markSecondStarted = resolve; });

    const queued = await generateCampaignArtAsset(root, campaign.id, {
        kind: 'sprite',
        slot: 'pc:neutral',
        expressions: ['pleased', 'worried', 'shocked'],
        cutout: true,
        chromaKey: 'magenta',
        useReference: false,
        backgroundJob: true,
    }, {
        settingsOverride: QIG_READY_SETTINGS,
        qigRunner: async ({ signal }) => {
            callCount += 1;
            if (callCount === 1) {
                return { bytes: tinyPngBuffer(), mimeType: 'image/png', model: 'mock-qig', provider: 'mock' };
            }
            markSecondStarted();
            await new Promise((resolve, reject) => {
                const timer = setTimeout(resolve, 150);
                signal?.addEventListener('abort', () => {
                    clearTimeout(timer);
                    const err = new Error('aborted');
                    err.name = 'AbortError';
                    reject(err);
                }, { once: true });
            });
            return { bytes: tinyPngBuffer(), mimeType: 'image/png', model: 'mock-qig', provider: 'mock' };
        },
    });
    assert.match(queued.groupId, /^bkgrp_/);
    assert.equal(queued.jobs.length, 3);
    assert.equal(queued.total, 3);

    // Wait until the 1st face finishes and the 2nd face starts, then cancel the remaining faces.
    await secondStarted;
    const cancelled = await cancelCampaignArtJob(root, campaign.id, queued.groupId);
    assert.equal(cancelled.cancelled, true);
    await testing.idle();

    const listed = listCampaignAssets(bkRoot, campaign.id);
    const campView = await getCampaign(root, campaign.id);
    assert.ok(campView.art?.actorSprites?.pc?.pleased, 'completed face stays saved after cancelling rest');
    assert.equal(campView.art?.actorSprites?.pc?.shocked, undefined, 'queued face after cancel was not committed');
    assert.ok(listed.persona?.hasPortrait);
    assert.ok(
        listed.persona.portraitUrl.startsWith(`/api/boxes-and-kitties/campaigns/${campaign.id}/portrait`),
        'portraitUrl points to safe campaign portrait route',
    );
    // Never leak absolute disk paths in public asset response.
    const serialised = JSON.stringify(listed);
    assert.ok(!serialised.includes(root));

    // Projection puts Persona sprites under art.actorSprites.pc and never inside party.
    assert.equal(campView.art.actorSprites['pc:pleased'], campView.art.actorSprites.pc.pleased);
    assert.equal(campView.art.actorSprites.party, undefined);
});

test('auto-QIG queues at most 1 missing pc:neutral with text cues only inside the 4-per-campaign cap', async t => {
    const root = makeAccount(t);
    const { campaign, bkRoot } = await seedCampaignWithPersona(root);
    const seen = [];
    const queue = createCampaignArtQueue({
        root: bkRoot,
        runner: async ({ editReference, prompt }) => {
            seen.push({ hasEditRef: Boolean(editReference), prompt });
            return { buffer: tinyPngBuffer(), mime: 'image/png', model: 'mock-qig', provider: 'mock' };
        },
    });

    // Mark other sprites as satisfied by running up to 4 auto-art slots.
    for (let i = 0; i < 4; i += 1) {
        queue.maybeQueueMissingAutoArt({
            campaignId: campaign.id,
            autoArt: { backgrounds: false, sprites: true, limit: 4 },
            settingsOverride: QIG_READY_SETTINGS,
        });
        await queue.idle();
    }
    const pcJobs = queue.listJobs(campaign.id).jobs.filter(job => job.slot === 'pc:neutral');
    assert.ok(pcJobs.length <= 1, 'at most 1 auto-QIG pc:neutral job is queued');
    assert.ok(seen.length <= 4, 'never exceeds the 4-per-campaign auto-art cap');
    for (const call of seen) {
        assert.equal(call.hasEditRef, false, 'auto-QIG never sends Persona portrait reference');
    }
});

test('HTTP route validates closed schema for referenceSource and expressions', async t => {
    const root = makeAccount(t);
    const { campaign } = await seedCampaignWithPersona(root);
    const call = routeHarness(root);

    const badExtra = await call('POST', `/campaigns/${campaign.id}/assets/generate`, {
        kind: 'sprite',
        slot: 'pc:neutral',
        bogusKey: true,
    });
    assert.equal(badExtra.status, 400);

    const badRef = await call('POST', `/campaigns/${campaign.id}/assets/generate`, {
        kind: 'sprite',
        slot: 'pc:neutral',
        referenceSource: 'disk',
    });
    assert.equal(badRef.status, 400);

    const listRes = await call('GET', `/campaigns/${campaign.id}/assets`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.persona?.name, 'Kestrel Vale');
    assert.equal(listRes.body.persona?.hasPortrait, true);
    assert.ok(listRes.body.availableSlots.sprites.some(s => s.slot === 'pc:neutral'));
    assert.ok(!JSON.stringify(listRes.body).includes(root));

    // Verify service-level cancel helper stays wired cleanly.
    const cancelMiss = await cancelCampaignArtJob(root, campaign.id, 'bkgrp_missing');
    assert.equal(cancelMiss.cancelled, false);
    const assetsCheck = await listCampaignArtAssets(root, campaign.id);
    assert.equal(assetsCheck.persona?.name, 'Kestrel Vale');
    const view = await getCampaign(root, campaign.id);
    assert.equal(view.id, campaign.id);
    assert.equal(typeof generateCampaignArtAsset, 'function');
});

test('look schema validates stage.persona and beats.js resolves Persona fallback chain and placement rules', () => {
    assert.equal(presetValues('storybook-folio').stage.persona, 'auto');
    assert.equal(checkUi({ overrides: { stage: { persona: 'always' } } }).overrides.stage.persona, 'always');
    assert.equal(checkUi({ overrides: { stage: { persona: 'off' } } }).overrides.stage.persona, 'off');
    assert.throws(() => checkUi({ overrides: { stage: { persona: 'giant' } } }));

    const cid = 'aaaaaaaaaaaaaaaaaaaa';
    const view = {
        persona: { name: 'Kestrel Vale', portraitUrl: `/api/boxes-and-kitties/campaigns/${cid}/portrait` },
        art: {
            actorSprites: {
                pc: {
                    neutral: `/api/boxes-and-kitties/campaigns/${cid}/assets/bka-pcneutral1`,
                    pleased: `/api/boxes-and-kitties/campaigns/${cid}/assets/bka-pcpleased1`,
                },
            },
        },
    };
    assert.equal(hasPersonaSpriteArt(view), true);
    assert.equal(personaSpriteOf(view, 'pleased'), `/api/boxes-and-kitties/campaigns/${cid}/assets/bka-pcpleased1`);
    assert.equal(personaSpriteOf(view, 'shocked'), `/api/boxes-and-kitties/campaigns/${cid}/assets/bka-pcneutral1`);

    const portraitOnlyView = {
        persona: { name: 'Kestrel Vale', portraitUrl: `/api/boxes-and-kitties/campaigns/${cid}/portrait` },
        art: { actorSprites: {} },
    };
    assert.equal(hasPersonaSpriteArt(portraitOnlyView), false);
    assert.equal(personaSpriteOf(portraitOnlyView, 'neutral'), `/api/boxes-and-kitties/campaigns/${cid}/portrait`);

    const gmActor = {
        id: 'gm',
        name: 'Beau',
        role: 'gm',
        portraitUrl: 'img/boxes-and-kitties/gms/beau/neutral.webp',
        isCatArt: true,
        isSpriteArt: false,
    };
    const pcActor = {
        id: 'pc',
        name: 'Kestrel Vale',
        role: 'player',
        portraitUrl: view.art.actorSprites.pc.neutral,
        isSpriteArt: true,
    };
    const beatByGm = { role: 'gm', tag: 'narrate', name: 'Beau', portraitUrl: gmActor.portraitUrl, isCatArt: true };
    const beatByPc = { role: 'player', tag: 'player', name: 'Kestrel Vale', portraitUrl: pcActor.portraitUrl, isSpriteArt: true };

    // Auto shows PC as dimmed secondary when PC has custom sprite art.
    const autoGm = stageActorsForBeat(beatByGm, { gm: gmActor, persona: pcActor, personaMode: 'auto' });
    assert.equal(autoGm.primary?.role, 'gm');
    assert.equal(autoGm.secondary?.role, 'player');
    assert.equal(autoGm.secondary?.state, 'dimmed');

    // Auto lights the PC on PC spoken / GM-written PC beat; the GM listens in the other slot.
    const autoPc = stageActorsForBeat(beatByPc, { gm: gmActor, persona: pcActor, personaMode: 'auto' });
    assert.equal(autoPc.speakerId, 'pc');
    assert.equal(autoPc.secondary?.role, 'player');
    assert.equal(autoPc.secondary?.state, 'active');
    assert.equal(autoPc.primary?.role, 'gm');

    // Off hides PC figure even when PC speaks (nameplate/authorship badge stays in dialogue box).
    const offPc = stageActorsForBeat(beatByPc, { gm: gmActor, persona: pcActor, personaMode: 'off' });
    assert.notEqual(offPc.primary?.role, 'player');
    assert.notEqual(offPc.secondary?.role, 'player');

    // Always requests PC figure even when only frozen portrait exists.
    const pcPortraitActor = {
        id: 'pc',
        name: 'Kestrel Vale',
        role: 'player',
        portraitUrl: portraitOnlyView.persona.portraitUrl,
        isSpriteArt: false,
    };
    const alwaysGm = stageActorsForBeat(beatByGm, { gm: gmActor, persona: pcPortraitActor, personaMode: 'always' });
    assert.equal(alwaysGm.secondary?.role, 'player');

    // Across all 9 UI layouts, a Persona sprite stays staged in auto mode unless explicitly off.
    const allNineLayouts = [
        'phantom-stage',
        'standing-stage',
        'pantheon-plaque',
        'classic-adv',
        'nvl-overlay',
        'cinema-dock',
        'storybook-folio',
        'casebook-column',
        'tactical-minimal',
    ];
    for (const layout of allNineLayouts) {
        const gmSprite = stageActorsForBeat(beatByGm, { gm: gmActor, persona: pcActor, personaMode: 'auto', layout });
        assert.equal(gmSprite.primary?.role, 'gm', `${layout}: GM leads on GM beat`);
        assert.equal(gmSprite.secondary?.role, 'player', `${layout}: Persona sprite stays staged on GM beat`);
        assert.equal(gmSprite.secondary?.state, 'dimmed', `${layout}: Persona sprite dims subtly when listening`);

        const npcBeat = { id: 'b-npc', role: 'npc', speakerId: 'npc-1', speakerName: 'Scout', portraitUrl: '/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/assets/npc1', text: 'Over here.' };
        const npcSprite = stageActorsForBeat(npcBeat, { gm: gmActor, persona: pcActor, personaMode: 'auto', layout });
        assert.equal(npcSprite.primary?.role, 'npc', `${layout}: NPC leads on NPC beat`);
        assert.equal(npcSprite.secondary?.role, 'player', `${layout}: Persona sprite stays staged on NPC beat`);

        const kittylessAuto = stageActorsForBeat(beatByGm, { gm: gmActor, persona: pcActor, personaMode: 'auto', kittyless: true, layout });
        assert.equal(kittylessAuto.primary?.role, 'player', `${layout}: Persona leads in kittyless fallback`);
    }

    // Stage-plus-dock / portrait layouts also keep a portrait-only Persona visible under auto mode.
    for (const layout of ['cinema-dock', 'casebook-column', 'tactical-minimal']) {
        const dockPortrait = stageActorsForBeat(beatByGm, { gm: gmActor, persona: pcPortraitActor, personaMode: 'auto', layout });
        assert.equal(dockPortrait.secondary?.role, 'player', `${layout}: portrait Persona stays visible in auto`);
        const dockOff = stageActorsForBeat(beatByGm, { gm: gmActor, persona: pcPortraitActor, personaMode: 'off', layout });
        assert.equal(dockOff.secondary, null, `${layout}: off hides portrait Persona`);
    }

    // Pictureless takes precedence over Always.
    const picturelessAlways = stageActorsForBeat(beatByGm, { gm: gmActor, persona: pcActor, personaMode: 'always', pictureless: true });
    assert.equal(picturelessAlways.primary, null);
    assert.equal(picturelessAlways.secondary, null);
});
