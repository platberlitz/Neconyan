/**
 * Custom sprite and background uploads for Boxes & Kitties campaigns.
 * Every picture is validated by magic bytes, normalised to WebP with Jimp
 * (with fetch-patch loaded first for WASM WebP encoding), optionally cut out
 * with sprite-pixels.js, and kept strictly inside campaigns/<id>/assets/.
 */
import '../../fetch-patch.js';

import { StoreError } from '../store/paths.js';
import { loadCampaign } from '../store/campaign-store.js';
import {
    ALLOWED_IMAGE_MIMES,
    MAX_IMAGE_BYTES,
    cleanAndEncodeSpriteWebp,
    encodeBackgroundWebp,
    validateImageBuffer,
} from './sprite-cleanup.js';
import {
    assertAssetId,
    assertWritableCampaign,
    assignCampaignAssetSlot,
    clampFocal,
    deleteCampaignAsset,
    readAssetManifest,
    readCampaignAssetById,
    saveCampaignAsset,
    updateCampaignAssetBytes,
    validateSlot,
} from './store.js';

const DATA_URL_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([\s\S]+)$/i;
const MAX_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 512;

function normaliseFocalInput(focal, focalX, focalY) {
    const rawX = focal && typeof focal === 'object' ? focal.x : focalX;
    const rawY = focal && typeof focal === 'object' ? focal.y : focalY;
    // Whole percentages, the format every Workshop route sends: 1 means 1%.
    const scale = (value, fallback) => (value === undefined || value === null || value === '' ? fallback : clampFocal(Number(value), fallback));
    // The optional face box ('Frame the face') is a top edge and height, also in whole percentages.
    const box = focal && typeof focal === 'object' ? focal : {};
    return {
        x: scale(rawX, 50),
        y: scale(rawY, 50),
        headTop: scale(box.headTop, null),
        headH: scale(box.headH, null),
    };
}

/**
 * Decodes a base64 or data-URL image upload with strict MIME, length and
 * magic-byte validation.
 */
export function decodeUploadPayload(rawData, declaredMime = null) {
    if (typeof rawData !== 'string' || !rawData.trim()) {
        throw new StoreError(400, 'missing_image', 'Choose a PNG, JPEG or WebP picture to upload.');
    }
    const trimmed = rawData.trim();
    let mime = declaredMime ? String(declaredMime).trim().toLowerCase() : null;
    if (mime === 'image/jpg') mime = 'image/jpeg';
    let b64 = trimmed;

    if (trimmed.startsWith('data:')) {
        const match = DATA_URL_RE.exec(trimmed);
        if (!match) {
            throw new StoreError(400, 'bad_image_type', 'Only base64 PNG, JPEG or WebP uploads are supported.');
        }
        let embeddedMime = match[1].toLowerCase();
        if (embeddedMime === 'image/jpg') embeddedMime = 'image/jpeg';
        if (!ALLOWED_IMAGE_MIMES.has(embeddedMime)) {
            throw new StoreError(400, 'bad_image_type', 'Only PNG, JPEG and WebP pictures are supported.');
        }
        if (mime && mime !== embeddedMime) {
            throw new StoreError(400, 'mime_mismatch', 'The declared image type does not match the uploaded data.');
        }
        mime = embeddedMime;
        b64 = match[2];
    } else if (mime && !ALLOWED_IMAGE_MIMES.has(mime)) {
        throw new StoreError(400, 'bad_image_type', 'Only PNG, JPEG and WebP pictures are supported.');
    }

    const compact = b64.replace(/\s+/g, '');
    if (!compact.length) {
        throw new StoreError(400, 'empty_image', 'That image upload is empty.');
    }
    if (compact.length > MAX_BASE64_CHARS) {
        throw new StoreError(413, 'image_too_large', 'Pictures must be 6 MiB or smaller.');
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) {
        throw new StoreError(400, 'bad_image', 'That uploaded picture could not be decoded.');
    }

    const buffer = Buffer.from(compact, 'base64');
    return validateImageBuffer(buffer, { declaredMime: mime });
}

/**
 * Validates, normalises to WebP, optionally cuts out a sprite background,
 * saves inside campaigns/<id>/assets/, and optionally assigns to a slot.
 */
export async function uploadCampaignAsset(root, campaignId, {
    kind = 'background',
    slot = null,
    data,
    mime = null,
    label = '',
    cutout = false,
    focal = null,
    focalX,
    focalY,
} = {}) {
    assertWritableCampaign(root, campaignId);

    const parsedSlot = slot ? validateSlot(slot) : null;
    const effectiveKind = parsedSlot ? parsedSlot.kind : (kind === 'sprite' ? 'sprite' : (kind === 'background' ? 'background' : null));
    if (!effectiveKind) {
        throw new StoreError(400, 'bad_asset_kind', 'Asset kind must be background or sprite.');
    }
    if (parsedSlot && kind && kind !== parsedSlot.kind) {
        throw new StoreError(400, 'slot_kind_mismatch', `Slot "${parsedSlot.slot}" expects a ${parsedSlot.kind}, not a ${kind}.`);
    }

    const { buffer, mime: detectedMime } = decodeUploadPayload(data, mime);
    const point = normaliseFocalInput(focal, focalX, focalY);

    let encoded;
    if (effectiveKind === 'sprite') {
        encoded = await cleanAndEncodeSpriteWebp(buffer, {
            removeBackground: Boolean(cutout),
            forceCutout: Boolean(cutout),
            declaredMime: detectedMime,
        });
    } else {
        encoded = await encodeBackgroundWebp(buffer, {
            declaredMime: detectedMime,
        });
    }

    const cleanLabel = String(label || (effectiveKind === 'sprite' ? 'Uploaded sprite' : 'Uploaded background')).trim().slice(0, 120);
    const saved = saveCampaignAsset(root, campaignId, {
        kind: effectiveKind,
        source: 'upload',
        bytes: encoded.bytes,
        width: encoded.width,
        height: encoded.height,
        sha256: encoded.sha256,
        label: cleanLabel,
        cutout: Boolean(encoded.cutoutApplied),
        focalX: point.x,
        focalY: point.y,
    });

    let assignment = null;
    if (parsedSlot) {
        assignment = assignCampaignAssetSlot(root, campaignId, {
            slot: parsedSlot.slot,
            assetId: saved.id,
            focalX: point.x,
            focalY: point.y,
        });
    }

    return {
        asset: saved,
        assigned: assignment,
        cutout: {
            applied: Boolean(encoded.cutoutApplied),
            interiorPocketsCleaned: Boolean(encoded.interiorPocketsCleaned),
            hasAlpha: Boolean(encoded.hasAlpha),
            transparentRatio: encoded.transparentRatio,
        },
    };
}

/**
 * Runs one-click sprite background cut-out on an existing campaign sprite asset
 * using sprite-pixels.js (including interior chroma-key pocket cleanup).
 */
export async function cutoutCampaignAsset(root, campaignId, assetId) {
    const dir = assertWritableCampaign(root, campaignId);
    assertAssetId(assetId);

    const manifest = readAssetManifest(dir);
    const entry = manifest.items[assetId];
    if (!entry) {
        throw new StoreError(404, 'asset_not_found', 'That artwork asset does not exist.');
    }
    if (entry.kind !== 'sprite') {
        throw new StoreError(400, 'bad_asset_kind', 'Background cut-out is only available for sprites.');
    }

    const stored = readCampaignAssetById(root, campaignId, assetId);
    if (!stored) {
        throw new StoreError(404, 'asset_not_found', 'That artwork file is missing.');
    }

    const cleaned = await cleanAndEncodeSpriteWebp(stored.bytes, {
        removeBackground: true,
        forceCutout: true,
        declaredMime: 'image/webp',
    });

    const updated = updateCampaignAssetBytes(root, campaignId, assetId, {
        bytes: cleaned.bytes,
        width: cleaned.width,
        height: cleaned.height,
        sha256: cleaned.sha256,
        cutout: true,
    });

    const loaded = loadCampaign(root, campaignId);
    const assignedSlots = Object.entries(loaded.state?.assets ?? {})
        .filter(([, ref]) => ref && ref.assetId === assetId)
        .map(([slot, ref]) => ({ slot, focalX: ref.focalX, focalY: ref.focalY }));
    for (const item of assignedSlots) {
        assignCampaignAssetSlot(root, campaignId, {
            slot: item.slot,
            assetId,
            focalX: item.focalX,
            focalY: item.focalY,
        });
    }

    return {
        asset: updated,
        refreshedSlots: assignedSlots.map(item => item.slot),
        cutout: {
            applied: Boolean(cleaned.cutoutApplied),
            interiorPocketsCleaned: Boolean(cleaned.interiorPocketsCleaned),
            hasAlpha: Boolean(cleaned.hasAlpha),
            transparentRatio: cleaned.transparentRatio,
        },
    };
}

/**
 * Assigns an existing campaign asset to a slot with optional focal point,
 * or reverts the slot back to pack art when assetId is null.
 */
export function assignCampaignSlot(root, campaignId, {
    slot,
    assetId = null,
    focal = null,
    focalX,
    focalY,
} = {}) {
    const parsed = validateSlot(slot);
    if (assetId === null || assetId === '') {
        return assignCampaignAssetSlot(root, campaignId, {
            slot: parsed.slot,
            assetId: null,
        });
    }
    const dir = assertWritableCampaign(root, campaignId);
    assertAssetId(assetId);
    const manifest = readAssetManifest(dir);
    const entry = manifest.items[assetId];
    if (!entry) {
        throw new StoreError(404, 'asset_not_found', 'That artwork asset does not exist.');
    }
    if (entry.kind !== parsed.kind) {
        throw new StoreError(400, 'slot_kind_mismatch', `Slot "${parsed.slot}" expects a ${parsed.kind}, not a ${entry.kind}.`);
    }
    const point = (focal !== null && focal !== undefined) || focalX !== undefined || focalY !== undefined
        ? normaliseFocalInput(focal, focalX, focalY)
        : { x: entry.focalX ?? 50, y: entry.focalY ?? 50 };

    return assignCampaignAssetSlot(root, campaignId, {
        slot: parsed.slot,
        assetId,
        focalX: point.x,
        focalY: point.y,
        headTop: point.headTop,
        headH: point.headH,
    });
}

/**
 * Deletes an uploaded or generated campaign asset and reverts any slots
 * pointing at it back to pack art.
 */
export function removeCampaignAsset(root, campaignId, assetId) {
    return deleteCampaignAsset(root, campaignId, assetId);
}
