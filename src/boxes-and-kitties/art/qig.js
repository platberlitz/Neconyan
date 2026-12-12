import '../../fetch-patch.js';

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { loadCampaign, readWorld } from '../store/campaign-store.js';
import { StoreError } from '../store/paths.js';
import { cleanAndEncodeSpriteWebp, encodeBackgroundWebp } from './sprite-cleanup.js';
import {
    assertAssetId,
    assertWritableCampaign,
    assignCampaignAssetSlot,
    clampFocal,
    readCampaignAssetById,
    saveCampaignAsset,
    validateSlot,
} from './store.js';

const DEFAULT_QIG_GUIDANCE = 'Quick Image Gen is not configured yet. Set up an image provider in Extensions -> Quick Image Gen, or use Pack Art or Custom Upload here.';
const QIG_EXTENSION_ID = 'quick-image-gen';

let cachedQigModules = null;
async function loadQigModules() {
    if (cachedQigModules) return cachedQigModules;
    const [qig, edit, job, jobStore, roleplayStore] = await Promise.all([
        import('../../generation/quick-image-gen.js'),
        import('../../generation/quick-image-gen-edit.js'),
        import('../../generation/quick-image-gen-job.js'),
        import('../../jobs/store.js'),
        import('../../roleplay-store.js'),
    ]);
    cachedQigModules = { qig, edit, job, jobStore, roleplayStore };
    return cachedQigModules;
}

function readQigSettingsDirect(directories) {
    if (!directories?.root) return null;
    try {
        const settingsPath = path.join(directories.root, 'settings.json');
        if (!fs.existsSync(settingsPath)) return null;
        const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        const ext = parsed?.extension_settings?.[QIG_EXTENSION_ID];
        return ext && typeof ext === 'object' ? ext : null;
    } catch {
        return null;
    }
}

function supportsEditingFallback(settings) {
    const provider = String(settings?.provider || '').trim().toLowerCase();
    if (!provider) return false;
    if (provider === 'gptimage' || provider === 'nanobanana' || provider === 'nanogpt') return true;
    if (provider === 'local') return settings.localType !== 'comfyui';
    if (provider === 'custom') return Boolean(settings.customHasRefImages);
    if (provider === 'proxy') {
        const style = String(settings.proxyStyle || '').trim().toLowerCase();
        return style !== 'comfy' && style !== 'url_only';
    }
    return false;
}

const SERVER_QIG_PROVIDERS = new Set([
    'gptimage', 'routeway', 'navy', 'together', 'zai', 'fal', 'arliai',
    'stability', 'chutes', 'nanogpt', 'nanobanana', 'novelai',
    'local', 'custom', 'proxy', 'replicate', 'civitai', 'pixai',
]);

function checkConfiguredFallback(settings) {
    const provider = String(settings?.provider || '').trim().toLowerCase();
    if (!provider) {
        throw new StoreError(400, 'qig_not_configured', DEFAULT_QIG_GUIDANCE);
    }
    if (!SERVER_QIG_PROVIDERS.has(provider)) {
        throw new StoreError(
            409,
            'qig_provider_unsupported',
            `Quick Image Gen provider '${provider}' is not configured for server-side generation yet. Choose a supported provider in Extensions -> Quick Image Gen, or use Pack Art or Custom Upload.`,
        );
    }
    const keyFields = {
        nanobanana: ['nanobananaProxyKey', 'nanobananaKey', 'nanobananaApiKey'],
        gptimage: ['gptImageProxyKey', 'gptImageKey', 'gptImageApiKey'],
        nanogpt: ['nanogptKey', 'nanogptApiKey'],
        together: ['togetherKey', 'togetherApiKey'],
        fal: ['falKey', 'falApiKey'],
        stability: ['stabilityKey', 'stabilityApiKey'],
        novelai: ['naiProxyKey', 'naiKey', 'naiApiKey'],
        chutes: ['chutesKey', 'chutesApiKey'],
        routeway: ['routewayKey', 'routewayApiKey'],
        navy: ['navyKey', 'navyApiKey'],
        zai: ['zaiKey', 'zaiApiKey'],
        arliai: ['arliKey', 'arliApiKey'],
        replicate: ['replicateKey', 'replicateApiKey'],
        civitai: ['civitaiKey', 'civitaiApiKey'],
        pixai: ['pixaiKey', 'pixaiApiKey'],
    };
    const fields = keyFields[provider];
    if (fields && !fields.some(name => String(settings[name] || '').trim())) {
        throw new StoreError(400, 'qig_missing_key', `Quick Image Gen provider '${provider}' needs an API key before generating artwork.`);
    }
    if (provider === 'proxy' && !String(settings.proxyUrl || '').trim()) {
        throw new StoreError(400, 'qig_missing_url', 'Quick Image Gen proxy provider needs a URL before generating artwork.');
    }
    if (provider === 'custom' && !String(settings.customApiUrl || settings.customUrl || '').trim()) {
        throw new StoreError(400, 'qig_missing_url', 'Quick Image Gen custom provider needs a URL before generating artwork.');
    }
    if (provider === 'local') {
        const localUrl = settings.localType === 'comfyui'
            ? (settings.comfyUrl || settings.localUrl)
            : (settings.a1111Url || settings.sdUrl || settings.localUrl);
        if (!String(localUrl || '').trim()) {
            throw new StoreError(400, 'qig_missing_url', 'Quick Image Gen local provider needs a server URL before generating artwork.');
        }
    }
    return provider;
}

function pickConfiguredModel(settings, provider) {
    if (!settings || typeof settings !== 'object') return null;
    switch (provider) {
        case 'nanobanana': return settings.nanobananaModel || 'gemini-3-pro-image';
        case 'gptimage': return settings.gptImageModel || 'gpt-image-1';
        case 'nanogpt': return settings.nanogptModel || null;
        case 'openai': return settings.openaiModel || 'dall-e-3';
        case 'together': return settings.togetherModel || null;
        case 'fal': return settings.falModel || null;
        case 'stability': return settings.stabilityModel || null;
        case 'novelai': return settings.naiModel || null;
        case 'chutes': return settings.chutesModel || null;
        case 'routeway': return settings.routewayModel || null;
        case 'navy': return settings.navyModel || null;
        case 'zai': return settings.zaiModel || null;
        case 'arliai': return settings.arliModel || null;
        case 'replicate': return settings.replicateModel || null;
        case 'civitai': return settings.civitaiModel || null;
        case 'pixai': return settings.pixaiModel || null;
        case 'local': return settings.localType === 'comfyui' ? 'comfyui' : (settings.a1111Model || 'a1111');
        case 'proxy': return settings.proxyModel || 'proxy';
        case 'custom': return settings.customName || 'custom';
        default: return settings.model || null;
    }
}

function isQuickImageGenDisabled(settings) {
    if (!settings || typeof settings !== 'object') return false;
    return settings.enabled === false;
}

function normaliseFocalCoord(value, fallback = 50) {
    if (value === undefined || value === null || value === '') return fallback;
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    if (num >= 0 && num <= 1) return clampFocal(num * 100, fallback);
    return clampFocal(num, fallback);
}

/**
 * Inspects Quick Image Gen availability and configuration cleanly without
 * throwing, mutating settings, or triggering setup wizards.
 */
export function getQigStatus({ directories = null, settingsOverride = null } = {}) {
    let settings = null;
    if (settingsOverride && typeof settingsOverride === 'object') {
        settings = settingsOverride;
    } else if (cachedQigModules?.qig && directories?.root) {
        try {
            settings = cachedQigModules.qig.readQuickImageGenSettings(directories);
        } catch {
            settings = readQigSettingsDirect(directories);
        }
    } else {
        settings = readQigSettingsDirect(directories);
    }

    if (!settings || typeof settings !== 'object' || Object.keys(settings).length === 0) {
        return {
            available: false,
            configured: false,
            provider: null,
            model: null,
            supportsEditing: false,
            supportsEdit: false,
            code: 'not_configured',
            reason: DEFAULT_QIG_GUIDANCE,
            guidance: DEFAULT_QIG_GUIDANCE,
        };
    }

    if (isQuickImageGenDisabled(settings)) {
        const provider = String(settings.provider || '').trim().toLowerCase() || null;
        const msg = 'Quick Image Gen is currently turned off. Enable it in Extensions -> Quick Image Gen, or use Pack Art or Custom Upload.';
        return {
            available: false,
            configured: false,
            provider,
            model: pickConfiguredModel(settings, provider),
            supportsEditing: false,
            supportsEdit: false,
            code: 'disabled',
            reason: msg,
            guidance: msg,
        };
    }

    try {
        const provider = cachedQigModules?.qig
            ? cachedQigModules.qig.assertQuickImageGenConfigured(settings)
            : checkConfiguredFallback(settings);
        const model = pickConfiguredModel(settings, provider);
        const canEdit = cachedQigModules?.edit
            ? cachedQigModules.edit.supportsQuickImageEditing(settings)
            : supportsEditingFallback(settings);
        return {
            available: true,
            configured: true,
            provider,
            model,
            supportsEditing: canEdit,
            supportsEdit: canEdit,
            code: null,
            reason: null,
            guidance: null,
        };
    } catch (error) {
        const provider = String(settings.provider || '').trim().toLowerCase() || null;
        const msg = error?.message || DEFAULT_QIG_GUIDANCE;
        return {
            available: false,
            configured: false,
            provider,
            model: pickConfiguredModel(settings, provider),
            supportsEditing: false,
            supportsEdit: false,
            code: error?.code || 'not_configured',
            reason: msg,
            guidance: msg,
        };
    }
}

function cleanSnippet(value, maxLen = 220) {
    return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Builds a 16:9 scene background prompt with safe framing for both phone
 * (393x236) and desktop (916x388) viewports.
 */
export function buildSceneBackgroundPrompt({
    campaign = null,
    world = null,
    state = null,
    genre = '',
    locationName = '',
    sceneTitle = '',
    subject = '',
    styleNote = '',
} = {}) {
    const cleanGenre = cleanSnippet(genre || campaign?.frozen?.genre || 'cozy tabletop fantasy', 60);
    const title = cleanSnippet(world?.public?.title || campaign?.title || '', 80);
    const locId = state?.scene?.location || '';
    const loc = (world?.sealed?.locations ?? []).find(entry => entry.id === locId);
    const placeName = cleanSnippet(locationName || loc?.name || locId || 'story scene', 80);
    const heading = cleanSnippet(sceneTitle || state?.scene?.title || '', 80);
    const customSubject = cleanSnippet(subject, 220);
    const extraStyle = cleanSnippet(styleNote, 160);

    const parts = [
        `Wide 16:9 landscape storybook tabletop illustration of ${customSubject ? `${customSubject} at ${placeName}` : placeName}.`,
        heading ? `Scene focus: ${heading}.` : '',
        title ? `World: ${title} (${cleanGenre}).` : `Genre: ${cleanGenre}.`,
        'Balanced central-horizontal composition safe for wide phone and desktop banners; calm open foreground on the lower third for readable overlays.',
        'Painterly warm lighting, crisp detail, rich atmosphere. No text, no letters, no UI borders, no speech bubbles, no watermarks.',
        extraStyle,
    ];
    return {
        prompt: parts.filter(Boolean).join(' '),
        negative: 'text, watermark, signature, logo, frame, border, speech bubble, split panel, collage, blurry',
    };
}

/**
 * Builds a character/GM/party/NPC sprite portrait prompt with a flat solid
 * chroma-key backdrop (magenta by default) so automatic cut-out strips both
 * outer background and enclosed interior pockets cleanly.
 */
export function buildSpritePrompt({
    campaign = null,
    world = null,
    subject = '',
    actorName = '',
    actorRole = '',
    expression = 'neutral',
    styleNote = '',
    backdropColor = '',
    chromaKey = '',
    editMode = false,
} = {}) {
    const genre = cleanSnippet(campaign?.frozen?.genre || 'cozy tabletop fantasy', 60);
    const title = cleanSnippet(world?.public?.title || campaign?.title || '', 80);
    const actor = cleanSnippet(subject || actorName || campaign?.frozen?.gm?.displayName || 'expressive tabletop character', 220);
    const roleLabel = cleanSnippet(actorRole, 60);
    const mood = cleanSnippet(expression || 'neutral', 40);
    const extraStyle = cleanSnippet(styleNote, 160);
    const keyName = (chromaKey || backdropColor || 'magenta') === 'green' ? 'green' : 'magenta';
    const keySpec = keyName === 'green'
        ? 'solid flat pure bright chroma-key green (#00FF00) background'
        : 'solid flat pure bright chroma-key magenta (#FF00FF) background';

    if (editMode) {
        const parts = [
            `Keep the exact character identity, outfit, colours and proportions from the reference sprite of ${actor}${roleLabel ? ` (${roleLabel})` : ''}.`,
            `Update the pose and facial expression to look clearly ${mood}.`,
            `Place the character cleanly isolated against a ${keySpec} with crisp silhouette edges, no floor, no cast shadows, no gradients, no scenery and no text.`,
            extraStyle,
        ];
        return {
            prompt: parts.filter(Boolean).join(' '),
            negative: 'scenery, room background, cast shadow, gradient backdrop, text, watermark, frame, border, multiple characters',
        };
    }

    const parts = [
        `Crisp upper-body visual-novel character sprite portrait of ${actor}${roleLabel ? ` (${roleLabel})` : ''}, expression: ${mood}.`,
        title ? `Setting: ${title} (${genre}).` : `Genre: ${genre}.`,
        `Isolated on a single ${keySpec}, completely uniform flat backdrop colour with crisp clean silhouette edges, no cast shadows, no floor, no scenery, no glow halo, no text or borders.`,
        'Expressive face, painterly storybook linework and colour.',
        extraStyle,
    ];
    return {
        prompt: parts.filter(Boolean).join(' '),
        negative: 'scenery, detailed background, floor, drop shadow, glow halo, gradient background, text, watermark, border, multiple characters',
    };
}

export const BK_QIG_TARGETS = Object.freeze({
    background: Object.freeze({ aspectRatio: '16:9', width: 1344, height: 768 }),
    sprite: Object.freeze({ aspectRatio: '2:3', width: 768, height: 1152 }),
});

export function applyAspectSettings(settings, kind) {
    const target = kind === 'sprite' ? BK_QIG_TARGETS.sprite : BK_QIG_TARGETS.background;
    return {
        ...settings,
        aspectRatio: target.aspectRatio,
        width: target.width,
        height: target.height,
    };
}

async function defaultQigRunner({ directories, settings, prompt, negative, editReference, campaignId = '', slot = '', signal, jobContext }) {
    const { qig, edit, job, jobStore, roleplayStore } = await loadQigModules();
    const effectiveSignal = signal || new AbortController().signal;
    const editDataUrl = editReference?.base64
        ? `data:${editReference.mimeType || 'image/webp'};base64,${editReference.base64}`
        : undefined;
    const sizeOverride = (Number.isSafeInteger(settings?.width) && Number.isSafeInteger(settings?.height))
        ? {
            width: settings.width,
            height: settings.height,
            ...(settings.aspectRatio ? { aspectRatio: settings.aspectRatio } : {}),
        }
        : undefined;

    if (jobContext) {
        return job.generateQuickImageGenJobImage(
            { ...jobContext, signal: jobContext.signal || effectiveSignal },
            {
                effectId: `bk-qig-${Date.now()}`,
                prompt,
                negative,
                ...(sizeOverride ? { sizeOverride } : {}),
                ...(editDataUrl ? { editReference: editDataUrl } : {}),
            },
        );
    }

    if (directories?.root) {
        let base = roleplayStore.roleplayAccountBase(directories);
        const fallbackOwner = base?.owner || path.basename(directories.root) || 'default-user';
        if (!base) {
            try {
                roleplayStore.initialiseRoleplayAccount({ owner: fallbackOwner, directories });
                base = roleplayStore.roleplayAccountBase(directories);
            } catch { /* best-effort bootstrap for fresh accounts */ }
        }
        const owner = base?.owner || fallbackOwner;
        const submissionKey = `bk-art-${campaignId || 'x'}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
        const accepted = jobStore.acceptJob(directories, {
            owner,
            type: 'bk-art-qig',
            submissionKey,
            intent: { campaignId: String(campaignId || ''), slot: String(slot || '') },
            label: 'Boxes & Kitties artwork',
            automatic: true,
            mutating: false,
        });
        const ephemContext = { directories, owner, job: accepted.job, signal: effectiveSignal };
        let ok = false;
        try {
            jobStore.setJobState(directories, accepted.job.id, 'running');
            const out = await job.generateQuickImageGenJobImage(ephemContext, {
                effectId: `bk-qig-${accepted.job.id}`,
                prompt,
                negative,
                ...(sizeOverride ? { sizeOverride } : {}),
                ...(editDataUrl ? { editReference: editDataUrl } : {}),
            });
            ok = true;
            return out;
        } finally {
            try {
                jobStore.setJobState(directories, accepted.job.id, ok ? 'completed' : 'failed');
                jobStore.dismissJob(directories, accepted.job.id);
            } catch { /* best-effort cleanup */ }
        }
    }

    const effectiveSettings = editReference ? edit.withQuickImageEdit(settings, editReference) : settings;
    const result = await qig.generateQuickImageGenImage({
        directories,
        prompt,
        negative,
        signal,
        settings: effectiveSettings,
    });
    if (result?.base64) return result;
    if (result?.url) {
        return qig.downloadQuickImageGenImage({
            directories,
            url: result.url,
            prompt,
            negative,
            signal,
            settings: effectiveSettings,
        });
    }
    throw new StoreError(502, 'qig_empty_output', 'Quick Image Gen did not return an image.');
}

function decodeRunnerOutput(result) {
    if (Buffer.isBuffer(result)) return result;
    if (result instanceof Uint8Array) return Buffer.from(result);
    if (result?.bytes && (Buffer.isBuffer(result.bytes) || result.bytes instanceof Uint8Array)) {
        return Buffer.from(result.bytes);
    }
    if (typeof result?.base64 === 'string' && result.base64.trim()) {
        const raw = result.base64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
        return Buffer.from(raw, 'base64');
    }
    throw new StoreError(502, 'qig_empty_output', 'Quick Image Gen returned an empty image.');
}

/**
 * Generates a scene background or character sprite via Quick Image Gen, runs
 * automatic cut-out (including interior chroma-key pockets) for sprites when
 * needed, encodes crisp WebP saved atomically under `campaigns/<id>/assets/`,
 * and optionally assigns it to a campaign slot.
 */
export async function generateCampaignQigAsset({
    root,
    directories = null,
    campaignId,
    kind = 'background',
    slot = null,
    subject = '',
    expression = 'neutral',
    styleNote = '',
    backdropColor = 'magenta',
    chromaKey = null,
    referenceAssetId = null,
    useEditMode = false,
    useReference = false,
    cutout = true,
    focal = null,
    focalX = undefined,
    focalY = undefined,
    autoAssign = true,
    settingsOverride = null,
    qigRunner = null,
    jobContext = null,
    signal = null,
} = {}) {
    assertWritableCampaign(root, campaignId);
    const cleanKind = kind === 'sprite' ? 'sprite' : 'background';
    const targetSlot = slot ? validateSlot(slot).slot : (autoAssign ? (cleanKind === 'sprite' ? 'gm:neutral' : 'scene') : null);
    if (targetSlot) {
        const parsed = validateSlot(targetSlot);
        if (parsed.kind !== cleanKind) {
            throw new StoreError(400, 'slot_kind_mismatch', `Slot '${targetSlot}' expects a ${parsed.kind}, not a ${cleanKind}.`);
        }
    }

    const status = getQigStatus({ directories, settingsOverride });
    if (!status.available) {
        const code = status.code === 'disabled' ? 'qig_disabled' : 'qig_not_configured';
        throw new StoreError(409, code, status.guidance || DEFAULT_QIG_GUIDANCE);
    }

    const rawSettings = settingsOverride || readQigSettingsDirect(directories) || {};
    const settings = applyAspectSettings(rawSettings, cleanKind);

    const loaded = loadCampaign(root, campaignId);
    const world = readWorld(loaded.dir);

    let editReference = null;
    const wantsEdit = Boolean(useEditMode || useReference) && Boolean(referenceAssetId) && status.supportsEditing;
    if (wantsEdit) {
        const cleanRefId = assertAssetId(referenceAssetId);
        const refPic = readCampaignAssetById(root, campaignId, cleanRefId);
        editReference = {
            base64: refPic.bytes.toString('base64'),
            mimeType: refPic.mime,
        };
    }

    const keyName = chromaKey || backdropColor || 'magenta';
    const promptSpec = cleanKind === 'sprite'
        ? buildSpritePrompt({
            campaign: loaded.campaign,
            world,
            subject,
            expression,
            styleNote,
            backdropColor: keyName,
            editMode: Boolean(editReference),
        })
        : buildSceneBackgroundPrompt({
            campaign: loaded.campaign,
            world,
            state: loaded.state,
            subject,
            styleNote,
        });

    const runner = typeof qigRunner === 'function' ? qigRunner : defaultQigRunner;
    let rawResult;
    try {
        rawResult = await runner({
            directories,
            settings,
            prompt: promptSpec.prompt,
            negative: promptSpec.negative,
            editReference,
            campaignId,
            kind: cleanKind,
            slot: targetSlot,
            signal,
            jobContext,
        });
    } catch (error) {
        if (error instanceof StoreError) throw error;
        const statusCode = Number(error?.status);
        const httpStatus = statusCode >= 400 && statusCode < 600 ? statusCode : 502;
        const code = typeof error?.code === 'string' && error.code ? error.code.toLowerCase() : 'qig_provider_error';
        throw new StoreError(httpStatus, code, error?.message || 'Quick Image Gen could not create that picture.');
    }

    const rawBytes = decodeRunnerOutput(rawResult);
    const encoded = cleanKind === 'sprite'
        ? await cleanAndEncodeSpriteWebp(rawBytes, { removeBackground: cutout !== false })
        : await encodeBackgroundWebp(rawBytes);

    const fx = normaliseFocalCoord(focalX ?? focal?.x, 50);
    const fy = normaliseFocalCoord(focalY ?? focal?.y, 50);

    const saved = saveCampaignAsset(root, campaignId, {
        prefix: 'qig',
        kind: cleanKind,
        source: 'qig',
        bytes: encoded.bytes,
        width: encoded.width,
        height: encoded.height,
        sha256: encoded.sha256,
        label: cleanSnippet(subject || targetSlot || cleanKind, 80) || (cleanKind === 'sprite' ? 'Generated sprite' : 'Generated background'),
        prompt: promptSpec.prompt,
        model: status.model,
        provider: status.provider,
        editReferenceId: editReference ? referenceAssetId : null,
        cutout: Boolean(encoded.cutoutApplied),
        focalX: fx,
        focalY: fy,
    });

    let assignment = null;
    if (targetSlot && autoAssign !== false) {
        assignment = assignCampaignAssetSlot(root, campaignId, {
            slot: targetSlot,
            assetId: saved.id,
            focalX: fx,
            focalY: fy,
        });
    }

    return {
        asset: saved,
        slot: targetSlot,
        assigned: Boolean(assignment),
        usedEditMode: Boolean(editReference),
        cutoutApplied: Boolean(encoded.cutoutApplied),
        hasAlpha: Boolean(encoded.hasAlpha),
        qig: {
            provider: status.provider,
            model: status.model,
            supportsEditing: status.supportsEditing,
        },
        record: assignment?.record ?? null,
    };
}
