import '../../fetch-patch.js';

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { loadCampaign, readCampaignAsset, readPersona, readWorld } from '../store/campaign-store.js';
import { readCampaignCast } from '../store/cast.js';
import { StoreError, newId } from '../store/paths.js';
import { GENRES } from '../content/genres.js';
import { isHouseGmIdentity, wardrobeEntryFor } from '../content/gm-wardrobe.js';
import { gmFilePath } from '../gms.js';
import { cleanAndEncodeSpriteWebp, encodeBackgroundWebp } from './sprite-cleanup.js';
import {
    WORKSHOP_FACES,
    assertAssetId,
    assertWritableCampaign,
    assignCampaignAssetSlot,
    clampFocal,
    readCampaignAssetById,
    saveCampaignAsset,
    validateSlot,
} from './store.js';

export const MAX_PERSONA_EXPRESSION_PACK = 14;

function detectImageMime(bytes) {
    if (!bytes || bytes.length < 12) return 'image/png';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
    return 'image/png';
}

/**
 * Base sprite slot an expression pack hangs from: `pc:neutral`, `gm:neutral`
 * or a character base slot such as `cast:<id>`. Returns null otherwise.
 */
export function expressionPackBase(slot) {
    if (slot === 'pc:neutral' || slot === 'gm:neutral') return slot.slice(0, 2);
    const parts = typeof slot === 'string' ? slot.split(':') : [];
    if (parts.length === 2 && ['party', 'cast', 'enemy'].includes(parts[0]) && /^[a-z0-9_-]{1,48}$/.test(parts[1])) return slot;
    return null;
}

export function validatePersonaExpressionPack({ slot, kind, expressions } = {}) {
    if (expressions === undefined || expressions === null) return null;
    if (!Array.isArray(expressions) || expressions.length < 1 || expressions.length > MAX_PERSONA_EXPRESSION_PACK) {
        throw new StoreError(400, 'invalid_expression_pack', `Choose between 1 and ${MAX_PERSONA_EXPRESSION_PACK} expressions.`);
    }
    if (kind !== 'sprite' || !expressionPackBase(slot)) {
        throw new StoreError(400, 'invalid_expression_pack', 'Expression packs can only be created from a neutral sprite slot.');
    }
    const seen = new Set();
    const out = [];
    for (const raw of expressions) {
        const expr = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
        if (!WORKSHOP_FACES.includes(expr)) {
            throw new StoreError(400, 'invalid_expression_pack', 'Every expression in a pack must be a canonical expression.');
        }
        if (seen.has(expr)) {
            throw new StoreError(400, 'invalid_expression_pack', 'Each expression in a Persona pack must be distinct.');
        }
        seen.add(expr);
        out.push(expr);
    }
    return out;
}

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
    const extraStyle = cleanSnippet(styleNote, 240);

    const parts = [
        `Wide 16:9 landscape storybook tabletop illustration of ${customSubject ? `${customSubject} at ${placeName}` : placeName}.`,
        heading ? `Scene focus: ${heading}.` : '',
        title ? `World: ${title} (${cleanGenre}).` : `Genre: ${cleanGenre}.`,
        extraStyle,
        'Balanced central-horizontal composition safe for wide phone and desktop banners; calm open foreground on the lower third for readable overlays.',
        'Painterly warm lighting, crisp detail, rich atmosphere. No text, no letters, no UI borders, no speech bubbles, no watermarks.',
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
    const extraStyle = cleanSnippet(styleNote, 240);
    const keyName = (chromaKey || backdropColor || 'magenta') === 'green' ? 'green' : 'magenta';
    const keySpec = keyName === 'green'
        ? 'solid flat pure bright chroma-key green (#00FF00) background'
        : 'solid flat pure bright chroma-key magenta (#FF00FF) background';

    if (editMode) {
        const parts = [
            `Keep the exact character identity, outfit, colours and proportions from the reference sprite of ${actor}${roleLabel ? ` (${roleLabel})` : ''}.`,
            `Update the pose and facial expression to look clearly ${mood}.`,
            extraStyle,
            `Place the character cleanly isolated against a ${keySpec} with crisp silhouette edges, no floor, no cast shadows, no gradients, no scenery and no text.`,
        ];
        return {
            prompt: parts.filter(Boolean).join(' '),
            negative: 'scenery, room background, cast shadow, gradient backdrop, text, watermark, frame, border, multiple characters',
        };
    }

    const parts = [
        `Crisp upper-body visual-novel character sprite portrait of ${actor}${roleLabel ? ` (${roleLabel})` : ''}, expression: ${mood}.`,
        title ? `Setting: ${title} (${genre}).` : `Genre: ${genre}.`,
        extraStyle,
        `Isolated on a single ${keySpec}, completely uniform flat backdrop colour with crisp clean silhouette edges, no cast shadows, no floor, no scenery, no glow halo, no text or borders.`,
        'Expressive face, painterly storybook linework and colour.',
    ];
    return {
        prompt: parts.filter(Boolean).join(' '),
        negative: 'scenery, detailed background, floor, drop shadow, glow halo, gradient background, text, watermark, border, multiple characters',
    };
}

/**
 * Builds a genre-specific standing GM outfit sprite prompt, keeping the exact
 * character face, hair, species, and proportions from the reference while
 * replacing their clothing with attire suited to the campaign genre.
 */
export function buildGmGenreOutfitPrompt({
    campaign = null,
    world = null,
    gmName = '',
    genreKey = '',
    genreLabel = '',
    wearing = '',
    expression = 'neutral',
    styleNote = '',
    backdropColor = '',
    chromaKey = '',
    hasReference = false,
} = {}) {
    const genre = cleanSnippet(genreLabel || genreKey || campaign?.frozen?.genre || 'tabletop fantasy', 60);
    const title = cleanSnippet(world?.public?.title || campaign?.title || '', 80);
    const actor = cleanSnippet(gmName || campaign?.frozen?.gm?.displayName || 'the Game Master', 120);
    const mood = cleanSnippet(expression || 'neutral', 40);
    const outfit = cleanSnippet(wearing, 260);
    const extraStyle = cleanSnippet(styleNote, 240);
    const keyName = (chromaKey || backdropColor || 'magenta') === 'green' ? 'green' : 'magenta';
    const keySpec = keyName === 'green'
        ? 'solid flat pure bright chroma-key green (#00FF00) background'
        : 'solid flat pure bright chroma-key magenta (#FF00FF) background';

    const parts = [
        hasReference
            ? `Keep the exact face, hair, species, build, and character identity of ${actor} from the reference image, while replacing their clothing with a full ${genre} outfit.`
            : `Crisp standing visual-novel Game Master character sprite of ${actor} dressed for a ${genre} campaign.`,
        outfit ? `Outfit details: ${outfit}.` : `Dress them in authentic, cohesive ${genre} attire matching the setting.`,
        `Expression: ${mood}. Standing waist-up to three-quarter figure facing slightly towards the viewer.`,
        title ? `Campaign world: ${title} (${genre}).` : '',
        extraStyle,
        `Isolated on a single ${keySpec} with crisp clean silhouette edges, no floor, no cast shadows, no gradients, no scenery, no text, and no borders.`,
    ];
    return {
        prompt: parts.filter(Boolean).join(' '),
        negative: 'scenery, detailed background, floor, drop shadow, glow halo, gradient background, text, watermark, frame, border, multiple characters',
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

export const BK_AUTO_ART_MAX = 4;

export function normaliseAutoArtSettings(input, fallback = null) {
    const base = fallback && typeof fallback === 'object' ? fallback : {};
    const src = input && typeof input === 'object' ? input : {};
    const rawLimit = src.limit !== undefined ? src.limit : base.limit;
    const parsedLimit = Number.isInteger(rawLimit) ? rawLimit : BK_AUTO_ART_MAX;
    const limit = Math.max(1, Math.min(BK_AUTO_ART_MAX, parsedLimit));
    return {
        backgrounds: src.backgrounds !== undefined ? Boolean(src.backgrounds) : Boolean(base.backgrounds),
        sprites: src.sprites !== undefined ? Boolean(src.sprites) : Boolean(base.sprites),
        limit,
    };
}

export function resolveSlotPromptContext(campaign, world, state, slot, overrides = {}) {
    const locations = world?.sealed?.locations ?? [];
    const sceneLocId = state?.scene?.location || '';
    let targetLocId = sceneLocId;
    if (typeof slot === 'string' && slot.startsWith('location:')) {
        targetLocId = slot.slice('location:'.length);
    }
    const locObj = locations.find(entry => entry.id === targetLocId)
        || locations.find(entry => entry.id === sceneLocId)
        || null;
    const locationName = overrides.locationName || locObj?.name || (targetLocId !== sceneLocId ? targetLocId : '') || '';
    const sceneTitle = overrides.sceneTitle || (targetLocId === sceneLocId ? (state?.scene?.title || '') : locationName);

    let actorName = overrides.actorName || '';
    let actorRole = overrides.actorRole || '';
    let actorTraits = overrides.actorTraits || '';
    let expression = overrides.expression || '';
    if (typeof slot === 'string') {
        if (slot.startsWith('pc:')) {
            const persona = overrides.persona || null;
            const sheet = state?.character || null;
            if (!actorName) {
                actorName = cleanSnippet(persona?.name || sheet?.name || '', 80) || 'Player character';
            }
            if (!actorRole) {
                actorRole = cleanSnippet(persona?.title || sheet?.archetype || sheet?.role || '', 60) || 'Protagonist';
            }
            if (!actorTraits) {
                const traitParts = [
                    persona?.description,
                    persona?.appearance,
                    sheet?.appearance,
                    Array.isArray(sheet?.traits) ? sheet.traits.join(', ') : sheet?.traits,
                ].map(part => cleanSnippet(part, 120)).filter(Boolean);
                actorTraits = cleanSnippet(traitParts.join('; '), 200);
            }
            if (!expression) {
                expression = slot.slice(3) || 'neutral';
            }
        } else if (slot.startsWith('gm:')) {
            const gm = campaign?.frozen?.gm;
            if (!actorName) actorName = gm?.displayName || 'Narrator';
            if (!actorRole) actorRole = 'Game Master';
            if (!expression) {
                const expr = slot.slice(3);
                expression = expr === 'default' ? 'neutral' : expr;
            }
        } else if (/^(party|cast|enemy):/.test(slot)) {
            // Character slots carry an optional face: cast:<id>:<face>.
            const [, , face] = slot.split(':');
            if (!expression) expression = face || 'neutral';
        }
        if (slot.startsWith('party:')) {
            const id = slot.split(':')[1];
            const member = state?.party?.members?.[id];
            if (!actorName) actorName = member?.name || id;
            if (!actorRole) actorRole = member?.role || 'party companion';
        } else if (slot.startsWith('cast:')) {
            const id = slot.split(':')[1];
            const npc = (world?.sealed?.cast ?? []).find(entry => entry.id === id);
            if (!actorName) actorName = npc?.name || id;
            if (!actorRole) actorRole = npc?.role || 'story character';
        } else if (slot.startsWith('enemy:')) {
            const id = slot.split(':')[1];
            const actors = state?.battle?.actors && typeof state.battle.actors === 'object'
                ? Object.values(state.battle.actors)
                : [];
            const foe = actors.find(entry => entry?.id === id)
                || (state?.battle?.enemies ?? []).find(entry => entry?.id === id);
            if (!actorName) actorName = foe?.name || id;
            if (!actorRole) actorRole = foe?.role || 'opponent';
        }
    }
    return {
        targetLocationId: targetLocId || null,
        locationName,
        sceneTitle,
        actorName: actorName || overrides.label || campaign?.frozen?.gm?.displayName || 'Companion',
        actorRole,
        actorTraits,
        expression: expression || 'neutral',
    };
}

/**
 * Prepares a Quick Image Gen request under a short campaign lock so the slow
 * image provider call can execute outside the lock without blocking turns.
 */
function readGmReferenceBytes(root, gm) {
    if (!gm || typeof gm !== 'object') return null;
    if (isHouseGmIdentity(gm)) {
        const candidates = gm.id === 'mecha-kris'
            ? [
                path.resolve('public/img/neconyan-assistant/mecha-kris/mecha-kris-home-neutral.webp'),
                path.resolve('public/img/boxes-and-kitties/core/gm-mecha-kris-neutral.webp'),
            ]
            : [path.resolve(`public/img/boxes-and-kitties/core/gm-${gm.id}-neutral.webp`)];
        for (const candidate of candidates) {
            try {
                if (fs.existsSync(candidate)) {
                    const bytes = fs.readFileSync(candidate);
                    if (bytes.length > 0) return bytes;
                }
            } catch { /* try next */ }
        }
        return null;
    }
    const neutralUrl = typeof gm.sprites?.neutral === 'string'
        ? gm.sprites.neutral
        : Object.values(gm.sprites ?? {}).find(v => typeof v === 'string' && v);
    if (!neutralUrl) return null;
    const match = neutralUrl.match(/^\/?api\/boxes-and-kitties\/gms\/([\w-]{1,64})\/([\w.-]{1,80})$/);
    if (match && root) {
        try {
            const filePath = gmFilePath(root, match[1], match[2]);
            if (filePath && fs.existsSync(filePath)) {
                const bytes = fs.readFileSync(filePath);
                if (bytes.length > 0) return bytes;
            }
        } catch { /* ignore */ }
    }
    if (neutralUrl.startsWith('img/')) {
        try {
            const filePath = path.resolve('public', neutralUrl);
            if (fs.existsSync(filePath)) {
                const bytes = fs.readFileSync(filePath);
                if (bytes.length > 0) return bytes;
            }
        } catch { /* ignore */ }
    }
    return null;
}

export function prepareCampaignQigRequest({
    root,
    directories = null,
    campaignId,
    purpose = 'slot',
    kind = 'background',
    slot = null,
    label = '',
    subject = '',
    genre = '',
    outfitGroupId = null,
    locationName = '',
    sceneTitle = '',
    actorName = '',
    actorRole = '',
    expression = '',
    styleNote = '',
    artInstructions = '',
    getArtInstructions = null,
    backdropColor = 'magenta',
    chromaKey = null,
    referenceAssetId = null,
    referenceSource = null,
    useEditMode = false,
    useReference = false,
    cutout = true,
    focal = null,
    focalX = undefined,
    focalY = undefined,
    autoAssign = true,
    auto = false,
    settingsOverride = null,
} = {}) {
    assertWritableCampaign(root, campaignId);
    const isGmOutfit = purpose === 'gm-outfit';
    const cleanKind = (isGmOutfit || kind === 'sprite') ? 'sprite' : 'background';
    const effectiveAutoAssign = isGmOutfit ? false : (autoAssign !== false);
    const targetSlot = slot
        ? validateSlot(slot).slot
        : (effectiveAutoAssign ? (cleanKind === 'sprite' ? 'gm:neutral' : 'scene') : null);
    if (targetSlot) {
        const parsed = validateSlot(targetSlot);
        if (parsed.kind !== cleanKind) {
            throw new StoreError(400, 'slot_kind_mismatch', `Slot '${targetSlot}' expects a ${parsed.kind}, not a ${cleanKind}.`);
        }
    }

    const wantsReference = Boolean(useEditMode || useReference || (isGmOutfit && referenceSource === 'gm'));
    if (referenceSource !== null && referenceSource !== undefined && referenceSource !== '') {
        if (!['persona', 'asset', 'gm', 'cast'].includes(referenceSource)) {
            throw new StoreError(400, 'bad_reference', 'Reference source must be persona, asset, cast, or gm.');
        }
        if (!wantsReference) {
            throw new StoreError(400, 'reference_not_enabled', 'Enable reference mode before choosing a reference source.');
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
    const persona = readPersona(loaded.dir);
    const slotContext = resolveSlotPromptContext(loaded.campaign, world, loaded.state, targetSlot, {
        locationName,
        sceneTitle,
        actorName,
        actorRole,
        expression,
        label,
        persona,
    });

    let editReference = null;
    let resolvedRefSource = null;
    let resolvedRefAssetId = null;
    if (wantsReference) {
        const effectiveSource = referenceSource || (referenceAssetId ? 'asset' : (isGmOutfit ? 'gm' : null));
        if (effectiveSource === 'gm') {
            const gmBytes = readGmReferenceBytes(root, loaded.campaign?.frozen?.gm);
            if (gmBytes && status.supportsEditing) {
                editReference = {
                    base64: gmBytes.toString('base64'),
                    mimeType: detectImageMime(gmBytes),
                    source: 'gm',
                };
                resolvedRefSource = 'gm';
            }
        } else if (effectiveSource === 'cast') {
            const actorId = String(targetSlot || '').split(':')[1] || '';
            const castId = loaded.state?.party?.members?.[actorId]?.castId || actorId;
            const member = readCampaignCast(loaded.dir)?.members?.find(entry => entry.id === castId);
            const castBytes = member?.portraitFile ? readCampaignAsset(loaded.dir, member.portraitFile) : null;
            if (castBytes?.length && status.supportsEditing) {
                editReference = { base64: castBytes.toString('base64'), mimeType: detectImageMime(castBytes), source: 'cast' };
                resolvedRefSource = 'cast';
            }
        } else if (effectiveSource === 'persona') {
            if (referenceAssetId) {
                throw new StoreError(400, 'conflicting_reference', 'Do not pass a saved artwork reference when using your Persona portrait.');
            }
            if (!targetSlot || !targetSlot.startsWith('pc:')) {
                throw new StoreError(400, 'bad_reference', 'Your Persona portrait can only be used as a reference for Persona sprite slots.');
            }
            const portraitBytes = persona?.portrait ? readCampaignAsset(loaded.dir, persona.portrait) : null;
            if (!portraitBytes || portraitBytes.length === 0) {
                throw new StoreError(400, 'persona_portrait_missing', 'This campaign does not have a saved Persona portrait to use as a reference.');
            }
            if (status.supportsEditing) {
                editReference = {
                    base64: portraitBytes.toString('base64'),
                    mimeType: detectImageMime(portraitBytes),
                    source: 'persona',
                };
                resolvedRefSource = 'persona';
            }
        } else if (effectiveSource === 'asset') {
            if (!referenceAssetId) {
                throw new StoreError(400, 'bad_reference', 'Choose a saved campaign artwork asset to use as a reference.');
            }
            const cleanRefId = assertAssetId(referenceAssetId);
            const refPic = readCampaignAssetById(root, campaignId, cleanRefId);
            if (!refPic) {
                throw new StoreError(404, 'asset_not_found', 'That reference artwork does not exist.');
            }
            if (status.supportsEditing) {
                editReference = {
                    base64: refPic.bytes.toString('base64'),
                    mimeType: refPic.mime,
                    source: 'asset',
                };
                resolvedRefSource = 'asset';
                resolvedRefAssetId = cleanRefId;
            }
        } else if (referenceSource) {
            throw new StoreError(400, 'bad_reference', 'Choose either your Persona portrait, GM portrait, or a saved campaign asset as the reference.');
        }
    }

    const keyName = chromaKey || backdropColor || 'magenta';
    const effectiveStyleNote = cleanSnippet(styleNote, 240)
        || cleanSnippet(typeof getArtInstructions === 'function' ? getArtInstructions() : artInstructions, 240);
    const isPersonaSlot = Boolean(targetSlot && targetSlot.startsWith('pc:'));
    const spriteSubject = isPersonaSlot
        ? [slotContext.actorName, cleanSnippet(subject, 160), slotContext.actorTraits].filter(Boolean).join(', ')
        : subject;

    const gmObj = loaded.campaign?.frozen?.gm ?? null;
    const effectiveGenre = cleanSnippet(genre || loaded.campaign?.frozen?.wardrobeGenre || loaded.campaign?.frozen?.genre || '', 60);
    const genreLabel = GENRES[effectiveGenre]?.name || effectiveGenre || 'campaign';
    const wardrobeEntry = gmObj && isHouseGmIdentity(gmObj) ? wardrobeEntryFor(gmObj.id, effectiveGenre) : null;
    const outfitExpression = cleanSnippet(expression || 'neutral', 24).toLowerCase() || 'neutral';
    const outfitWearing = cleanSnippet(subject || wardrobeEntry?.wearing || '', 240);
    const outfitGroup = isGmOutfit
        ? {
            groupId: cleanSnippet(outfitGroupId || `outfit-${newId().slice(0, 10)}`, 64),
            gmId: gmObj?.id || 'gm',
            genre: effectiveGenre || 'custom',
            expression: /^[a-z][a-z-]{0,23}$/.test(outfitExpression) ? outfitExpression : 'neutral',
            wearing: outfitWearing || `Wearing a custom ${genreLabel.toLowerCase()} outfit`,
        }
        : null;

    const promptSpec = isGmOutfit
        ? buildGmGenreOutfitPrompt({
            campaign: loaded.campaign,
            world,
            gmName: gmObj?.displayName || actorName || 'the Game Master',
            genreKey: effectiveGenre,
            genreLabel,
            wearing: outfitWearing,
            expression: outfitGroup.expression,
            styleNote: effectiveStyleNote,
            backdropColor: keyName,
            hasReference: Boolean(editReference),
        })
        : (cleanKind === 'sprite'
            ? buildSpritePrompt({
                campaign: loaded.campaign,
                world,
                subject: spriteSubject,
                actorName: slotContext.actorName,
                actorRole: slotContext.actorRole,
                expression: slotContext.expression,
                styleNote: effectiveStyleNote,
                backdropColor: keyName,
                editMode: Boolean(editReference),
            })
            : buildSceneBackgroundPrompt({
                campaign: loaded.campaign,
                world,
                state: loaded.state,
                genre: genre || loaded.campaign?.frozen?.genre || '',
                locationName: slotContext.locationName,
                sceneTitle: slotContext.sceneTitle,
                subject,
                styleNote: effectiveStyleNote,
            }));

    const fx = normaliseFocalCoord(focalX ?? focal?.x, 50);
    const fy = normaliseFocalCoord(focalY ?? focal?.y, 50);
    const fallbackLabel = isGmOutfit
        ? `${gmObj?.displayName || 'GM'} · ${genreLabel} (${outfitGroup.expression})`
        : (cleanKind === 'sprite'
            ? (slotContext.actorName ? `${slotContext.actorName}${slotContext.expression ? ` (${slotContext.expression})` : ''}` : 'Generated sprite')
            : (slotContext.locationName || 'Generated background'));

    return {
        campaignId,
        purpose: isGmOutfit ? 'gm-outfit' : 'slot',
        kind: cleanKind,
        slot: targetSlot,
        outfitGroup,
        status,
        settings,
        promptSpec,
        editReference,
        referenceAssetId: resolvedRefAssetId,
        referenceSource: resolvedRefSource,
        cutout: cutout !== false,
        focalX: fx,
        focalY: fy,
        autoAssign: effectiveAutoAssign,
        auto: Boolean(auto),
        label: cleanSnippet(label || (isGmOutfit ? fallbackLabel : (isPersonaSlot ? fallbackLabel : subject)) || fallbackLabel, 80) || fallbackLabel,
        expectedLocationId: slotContext.targetLocationId,
        sceneLocationAtStart: loaded.state?.scene?.location || null,
    };
}

/**
 * Prepares a Workshop sprite request that is not tied to a campaign, for the
 * account Library (personas, Game Masters and characters before play).
 */
export function prepareLibraryQigRequest({
    root = null,
    directories = null,
    name = '',
    role = '',
    subject = '',
    face = 'neutral',
    styleNote = '',
    chromaKey = 'magenta',
    referenceBytes = null,
    gm = null,
    cutout = true,
    settingsOverride = null,
} = {}) {
    const status = getQigStatus({ directories, settingsOverride });
    if (!status.available) {
        const code = status.code === 'disabled' ? 'qig_disabled' : 'qig_not_configured';
        throw new StoreError(409, code, status.guidance || DEFAULT_QIG_GUIDANCE);
    }
    const settings = applyAspectSettings(settingsOverride || readQigSettingsDirect(directories) || {}, 'sprite');
    const refBytes = referenceBytes?.length ? referenceBytes : (gm ? readGmReferenceBytes(root, gm) : null);
    const editReference = refBytes && status.supportsEditing
        ? { base64: refBytes.toString('base64'), mimeType: detectImageMime(refBytes), source: 'library' }
        : null;
    const cleanName = cleanSnippet(name, 80) || 'Character';
    const promptSpec = buildSpritePrompt({
        subject: [cleanName, cleanSnippet(subject, 200)].filter(Boolean).join(', '),
        actorName: cleanName,
        actorRole: cleanSnippet(role, 60),
        expression: face,
        styleNote: cleanSnippet(styleNote, 240),
        backdropColor: chromaKey === 'green' ? 'green' : 'magenta',
        editMode: Boolean(editReference),
    });
    return {
        campaignId: '',
        purpose: 'slot',
        kind: 'sprite',
        slot: null,
        status,
        settings,
        promptSpec,
        editReference,
        cutout: cutout !== false,
        label: cleanSnippet(`${cleanName} (${face})`, 80),
    };
}

/**
 * Executes the QIG image provider and WebP / sprite cut-out pipeline outside
 * any campaign lock so turns stay responsive while art generates.
 */
export async function runCampaignQigProvider({
    prepared,
    directories = null,
    qigRunner = null,
    jobContext = null,
    signal = null,
} = {}) {
    if (signal?.aborted) {
        const err = new Error('Artwork generation cancelled.');
        err.code = 'aborted';
        throw err;
    }
    const runner = typeof qigRunner === 'function' ? qigRunner : defaultQigRunner;
    let rawResult;
    try {
        rawResult = await runner({
            directories,
            settings: prepared.settings,
            prompt: prepared.promptSpec.prompt,
            negative: prepared.promptSpec.negative,
            editReference: prepared.editReference,
            campaignId: prepared.campaignId,
            kind: prepared.kind,
            slot: prepared.slot,
            signal,
            jobContext,
        });
    } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'aborted') {
            const abortErr = new Error('Artwork generation cancelled.');
            abortErr.code = 'aborted';
            throw abortErr;
        }
        if (error instanceof StoreError) throw error;
        const statusCode = Number(error?.status);
        const httpStatus = statusCode >= 400 && statusCode < 600 ? statusCode : 502;
        const code = typeof error?.code === 'string' && error.code ? error.code.toLowerCase() : 'qig_provider_error';
        throw new StoreError(httpStatus, code, error?.message || 'Quick Image Gen could not create that picture.');
    }

    if (signal?.aborted) {
        const err = new Error('Artwork generation cancelled.');
        err.code = 'aborted';
        throw err;
    }

    const rawBytes = decodeRunnerOutput(rawResult);
    const encoded = prepared.kind === 'sprite'
        ? await cleanAndEncodeSpriteWebp(rawBytes, { removeBackground: prepared.cutout })
        : await encodeBackgroundWebp(rawBytes);

    if (signal?.aborted) {
        const err = new Error('Artwork generation cancelled.');
        err.code = 'aborted';
        throw err;
    }

    return encoded;
}

/**
 * Saves an encoded QIG image into the campaign's library and optionally assigns
 * it to its target slot under a short campaign lock. When `deferAssignIfPending`
 * is true and a turn is currently pending, skips mutating state.seq and marks
 * `deferredAssignment` so the caller can apply the slot right after the turn commits.
 */
export function commitCampaignQigAsset({
    root,
    campaignId,
    prepared,
    encoded,
    deferAssignIfPending = false,
} = {}) {
    assertWritableCampaign(root, campaignId);
    const loaded = loadCampaign(root, campaignId);
    const saved = saveCampaignAsset(root, campaignId, {
        prefix: 'qig',
        kind: prepared.kind,
        source: 'qig',
        bytes: encoded.bytes,
        width: encoded.width,
        height: encoded.height,
        sha256: encoded.sha256,
        label: prepared.label,
        prompt: prepared.promptSpec.prompt,
        model: prepared.status.model,
        provider: prepared.status.provider,
        editReferenceId: prepared.referenceAssetId,
        cutout: Boolean(encoded.cutoutApplied),
        auto: Boolean(prepared.auto),
        outfitGroup: prepared.outfitGroup ?? null,
        focalX: prepared.focalX,
        focalY: prepared.focalY,
    });

    let assignment = null;
    let deferredAssignment = null;
    const movedScene = prepared.slot === 'scene'
        && prepared.sceneLocationAtStart
        && loaded.state?.scene?.location
        && loaded.state.scene.location !== prepared.sceneLocationAtStart;

    const effectiveSlot = movedScene && prepared.sceneLocationAtStart
        ? `location:${prepared.sceneLocationAtStart}`
        : prepared.slot;

    if (effectiveSlot && prepared.autoAssign !== false) {
        const shouldDefer = Boolean(deferAssignIfPending && loaded.state?.pending);
        if (shouldDefer) {
            deferredAssignment = {
                slot: effectiveSlot,
                assetId: saved.id,
                focalX: prepared.focalX,
                focalY: prepared.focalY,
            };
        } else {
            assignment = assignCampaignAssetSlot(root, campaignId, {
                slot: effectiveSlot,
                assetId: saved.id,
                focalX: prepared.focalX,
                focalY: prepared.focalY,
            });
        }
    }

    return {
        asset: saved,
        slot: effectiveSlot,
        assigned: Boolean(assignment),
        deferredAssignment,
        usedEditMode: Boolean(prepared.editReference),
        cutoutApplied: Boolean(encoded.cutoutApplied),
        hasAlpha: Boolean(encoded.hasAlpha),
        qig: {
            provider: prepared.status.provider,
            model: prepared.status.model,
            supportsEditing: prepared.status.supportsEditing,
        },
        record: assignment?.record ?? null,
    };
}

/**
 * Generates a scene background or character sprite via Quick Image Gen, runs
 * automatic cut-out (including interior chroma-key pockets) for sprites when
 * needed, encodes crisp WebP saved atomically under `campaigns/<id>/assets/`,
 * and optionally assigns it to a campaign slot.
 */
export async function generateCampaignQigAsset(options = {}) {
    const prepared = prepareCampaignQigRequest(options);
    const encoded = await runCampaignQigProvider({
        prepared,
        directories: options.directories ?? null,
        qigRunner: options.qigRunner ?? null,
        jobContext: options.jobContext ?? null,
        signal: options.signal ?? null,
    });
    return commitCampaignQigAsset({
        root: options.root,
        campaignId: options.campaignId,
        prepared,
        encoded,
    });
}
