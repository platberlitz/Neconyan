import '../../fetch-patch.js';
import crypto from 'node:crypto';
import { readBoundedJimp } from '../../jimp-safe.js';

import {
    cleanSpriteBitmap,
    removeSpriteBackground,
} from '../../../public/scripts/extensions/expressions/sprite-pixels.js';
import { StoreError } from '../store/paths.js';
import { cutMeasuredKey, keyBorderShare, keyPixelCount, measureBorderKey } from './key-cutout.js';

export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGE_PIXELS = 16_777_216;
export const DEFAULT_BG_MAX_WIDTH = 1600;
export const DEFAULT_BG_MAX_HEIGHT = 1080;
export const DEFAULT_BG_QUALITY = 90;
// Sprites fit a 1024 x 1536 box turned to match the picture, so a native
// 2:3 sprite (1024x1536) keeps every pixel and larger uploads stay bounded.
export const DEFAULT_SPRITE_MAX_DIM = 1024;
export const DEFAULT_SPRITE_MAX_LONG = 1536;

export const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * Inspects file magic bytes to verify PNG, JPEG or WebP without trusting
 * client-supplied Content-Type headers or extensions.
 * @param {Buffer|Uint8Array} input
 * @returns {'image/png'|'image/jpeg'|'image/webp'|null}
 */
export function sniffImageMime(input) {
    if (!input || input.length < 12) return null;
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
        && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
    ) {
        return 'image/png';
    }
    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return 'image/jpeg';
    }
    // WebP: RIFF .... WEBP
    if (
        buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
        && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    ) {
        return 'image/webp';
    }
    return null;
}

export function validateImageBuffer(input, { maxBytes = MAX_IMAGE_BYTES, declaredMime = null } = {}) {
    if (!Buffer.isBuffer(input) && !(input instanceof Uint8Array)) {
        throw new StoreError(400, 'bad_image', 'Upload a PNG, JPEG or WebP picture.');
    }
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
    if (buf.length === 0) {
        throw new StoreError(400, 'bad_image', 'That image file is empty.');
    }
    if (buf.length > maxBytes) {
        throw new StoreError(413, 'image_too_large', `Pictures must be ${Math.round(maxBytes / (1024 * 1024))} MiB or smaller.`);
    }
    const detected = sniffImageMime(buf);
    if (!detected || !ALLOWED_IMAGE_MIMES.has(detected)) {
        throw new StoreError(415, 'unsupported_media_type', 'Only PNG, JPEG and WebP pictures are accepted.');
    }
    if (declaredMime) {
        const clean = String(declaredMime).trim().toLowerCase().replace('image/jpg', 'image/jpeg');
        if (!ALLOWED_IMAGE_MIMES.has(clean)) {
            throw new StoreError(415, 'unsupported_media_type', 'Only PNG, JPEG and WebP pictures are accepted.');
        }
    }
    return { buffer: buf, mime: detected };
}

function sha256(bytes) {
    return crypto.createHash('sha256').update(bytes).digest('hex');
}

function chromaStrength(r, g, b, kind) {
    if (kind === 'green') return g - Math.max(r, b);
    if (kind === 'magenta') return Math.min(r, b) - g;
    return 0;
}

/**
 * Checks whether the bitmap already carries meaningful native alpha
 * (for instance an uploaded transparent PNG or WebP cut-out).
 */
export function hasMeaningfulAlpha(bitmap) {
    const { data, width, height } = bitmap;
    const total = width * height;
    if (!total) return false;
    let transparent = 0;
    let borderTotal = 0;
    let borderTransparent = 0;
    for (let y = 0; y < height; y++) {
        const onEdgeY = y === 0 || y === height - 1;
        for (let x = 0; x < width; x++) {
            const a = data[(y * width + x) * 4 + 3];
            if (a < 24) transparent += 1;
            if (onEdgeY || x === 0 || x === width - 1) {
                borderTotal += 1;
                if (a < 24) borderTransparent += 1;
            }
        }
    }
    return (borderTotal > 0 && borderTransparent / borderTotal >= 0.08)
        || (transparent / total >= 0.03);
}

/**
 * Detects a flat green or magenta chroma-key backdrop from the outer border.
 * @returns {'green'|'magenta'|null}
 */
export function detectBorderChromaKey(bitmap) {
    const { data, width, height } = bitmap;
    if (!width || !height) return null;
    let total = 0;
    let green = 0;
    let magenta = 0;
    const sample = (x, y) => {
        const i = (y * width + x) * 4;
        if (data[i + 3] < 200) return;
        total += 1;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (g - Math.max(r, b) >= 88) green += 1;
        if (Math.min(r, b) - g >= 88) magenta += 1;
    };
    const topBand = Math.min(height, 4);
    const sideBand = Math.min(width, 4);
    for (let y = 0; y < topBand; y++) {
        for (let x = 0; x < width; x++) {
            sample(x, y);
            if (height - 1 - y >= topBand) sample(x, height - 1 - y);
        }
    }
    for (let y = topBand; y < height - topBand; y++) {
        for (let x = 0; x < sideBand; x++) {
            sample(x, y);
            if (width - 1 - x >= sideBand) sample(width - 1 - x, y);
        }
    }
    if (!total) return null;
    if (green / total >= 0.35 && green >= magenta) return 'green';
    if (magenta / total >= 0.35 && magenta > green) return 'magenta';
    return null;
}

/**
 * Builds an interior-pocket backdrop mask for opaque chroma-key regions trapped
 * inside closed foreground contours (such as between arm and torso), then runs
 * `removeSpriteBackground` with that combined mask so interior rims also get
 * edge-softening and key-spill cleanup.
 */
function stripInteriorChromaPockets(bitmap, keyKind) {
    if (!keyKind) return false;
    const { data, width, height } = bitmap;
    const total = width * height;
    const removed = new Uint8Array(total);
    const seedQueue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    let pocketSeeds = 0;

    for (let p = 0; p < total; p++) {
        const i = p * 4;
        const a = data[i + 3];
        if (a === 0) {
            removed[p] = 1;
            continue;
        }
        if (chromaStrength(data[i], data[i + 1], data[i + 2], keyKind) >= 104) {
            removed[p] = 1;
            seedQueue[tail++] = p;
            pocketSeeds += 1;
        }
    }

    if (pocketSeeds === 0) return false;

    // Grow seeds slightly into anti-aliased chroma pixels right beside the pocket.
    while (head < tail) {
        const p = seedQueue[head++];
        const x = p % width;
        const y = (p - x) / width;
        const neighbours = [
            x > 0 ? p - 1 : -1,
            x + 1 < width ? p + 1 : -1,
            y > 0 ? p - width : -1,
            y + 1 < height ? p + width : -1,
        ];
        for (const n of neighbours) {
            if (n < 0 || removed[n]) continue;
            const i = n * 4;
            if (data[i + 3] === 0) {
                removed[n] = 1;
                continue;
            }
            if (chromaStrength(data[i], data[i + 1], data[i + 2], keyKind) >= 68) {
                removed[n] = 1;
                seedQueue[tail++] = n;
            }
        }
    }

    // removeSpriteBackground expects a 0..255 foreground alpha mask (0 = background, 255 = keep).
    const foregroundMask = new Uint8Array(total);
    for (let p = 0; p < total; p++) {
        foregroundMask[p] = removed[p] ? 0 : 255;
    }

    removeSpriteBackground(bitmap, () => {}, { mask: foregroundMask });
    return true;
}

export function transparentPixelRatio(bitmap) {
    const { data, width, height } = bitmap;
    const total = width * height;
    if (!total) return 0;
    let transparent = 0;
    for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 24) transparent += 1;
    }
    return transparent / total;
}

async function decodeJimp(buffer) {
    let image;
    try {
        image = await readBoundedJimp(buffer, { maxDimension: MAX_IMAGE_DIMENSION, maxPixels: MAX_IMAGE_PIXELS });
    } catch {
        throw new StoreError(400, 'bad_image', 'Could not read that picture. Use a valid PNG, JPEG or WebP file.');
    }
    const { width, height } = image.bitmap;
    if (!width || !height) {
        throw new StoreError(400, 'bad_image', 'That picture has empty dimensions.');
    }
    if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
        throw new StoreError(400, 'image_too_large', `Pictures must be at most ${MAX_IMAGE_DIMENSION}px on each side.`);
    }
    return image;
}

function fitDimensions(image, maxWidth, maxHeight, { orientationAware = false } = {}) {
    const { width, height } = image.bitmap;
    let boxW = maxWidth;
    let boxH = maxHeight;
    if (orientationAware) {
        const longMax = Math.max(maxWidth, maxHeight);
        const shortMax = Math.min(maxWidth, maxHeight);
        if (height > width) {
            boxW = shortMax;
            boxH = longMax;
        } else {
            boxW = longMax;
            boxH = shortMax;
        }
    }
    if (width <= boxW && height <= boxH) return image;
    const scale = Math.min(boxW / width, boxH / height);
    const nextW = Math.max(1, Math.round(width * scale));
    const nextH = Math.max(1, Math.round(height * scale));
    image.resize({ w: nextW, h: nextH });
    return image;
}

/**
 * Decodes, validates, scales and encodes a scene background as crisp WebP.
 * Fits orientation-aware by default so portrait phone uploads keep portrait
 * resolution instead of being shrunk inside a landscape box.
 */
export async function encodeBackgroundWebp(inputBuffer, {
    maxWidth = DEFAULT_BG_MAX_WIDTH,
    maxHeight = DEFAULT_BG_MAX_HEIGHT,
    quality = DEFAULT_BG_QUALITY,
    orientationAware = true,
    declaredMime = null,
} = {}) {
    const { buffer } = validateImageBuffer(inputBuffer, { declaredMime });
    const image = await decodeJimp(buffer);
    fitDimensions(image, maxWidth, maxHeight, { orientationAware });
    const bytes = Buffer.from(await image.getBuffer('image/webp', { quality }));
    return {
        bytes,
        mime: 'image/webp',
        width: image.bitmap.width,
        height: image.bitmap.height,
        sha256: sha256(bytes),
        cutoutApplied: false,
        hasAlpha: hasMeaningfulAlpha(image.bitmap),
        transparentRatio: transparentPixelRatio(image.bitmap),
    };
}

/**
 * Trims excess transparent vertical/horizontal padding around a sprite
 * silhouette so generated/uploaded Persona sprites match the tight visual
 * framing of built-in GM sprites (~2.5% headroom, flush bottom edge).
 *
 * In 'excess' mode (default), leaves already-well-framed sprites untouched
 * (preserving exact coordinates on modest margins) and only packs canvases
 * where empty vertical padding would visibly shrink the character on stage.
 *
 * @param {{ data: Buffer|Uint8Array, width: number, height: number }} bitmap
 * @param {{ mode?: 'excess'|'always'|false, alphaThreshold?: number }} [opts]
 * @returns {{ data: Buffer, width: number, height: number, trimmed: boolean }}
 */
export function trimExcessSpritePadding(bitmap, { mode = 'excess', alphaThreshold = 16 } = {}) {
    const { data, width, height } = bitmap || {};
    if (!mode || !data || width < 16 || height < 16) {
        return { data, width, height, trimmed: false };
    }
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let transparentCount = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const a = data[(y * width + x) * 4 + 3];
            if (a > alphaThreshold) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            } else {
                transparentCount++;
            }
        }
    }
    if (transparentCount === 0 || maxX < minX || maxY < minY) {
        return { data, width, height, trimmed: false };
    }
    const fgW = maxX - minX + 1;
    const fgH = maxY - minY + 1;
    if (fgW < 16 || fgH < 16 || (fgW * fgH) / (width * height) < 0.02) {
        return { data, width, height, trimmed: false };
    }
    const topPadRatio = minY / height;
    const botPadRatio = (height - 1 - maxY) / height;
    const shouldTrim = mode === 'always'
        ? (topPadRatio > 0.04 || botPadRatio > 0.02)
        : (topPadRatio > 0.24 || botPadRatio > 0.20 || (topPadRatio + botPadRatio) > 0.38);
    if (!shouldTrim) {
        return { data, width, height, trimmed: false };
    }
    const padTop = Math.max(2, Math.round(fgH * 0.025));
    const padBottom = 0;
    const outH = fgH + padTop + padBottom;
    const minSide = Math.max(4, Math.round(fgW * 0.06), Math.round(outH * 0.04));
    // Match the 2:3 framing of built-in GM sprites (512x768) so narrow silhouettes
    // do not scale disproportionately taller than Beau/Bella under object-fit: contain.
    const outW = Math.max(fgW + minSide * 2, Math.round(outH * (2 / 3)));
    const padLeft = Math.floor((outW - fgW) / 2);
    const out = Buffer.alloc(outW * outH * 4);
    for (let y = 0; y < fgH; y++) {
        const srcRowStart = ((minY + y) * width + minX) * 4;
        const dstRowStart = ((padTop + y) * outW + padLeft) * 4;
        Buffer.from(data.buffer, data.byteOffset + srcRowStart, fgW * 4).copy(out, dstRowStart);
    }
    return { data: out, width: outW, height: outH, trimmed: true };
}

/**
 * Decodes a character/GM/NPC sprite, optionally strips flat chroma-key or plain
 * backdrops (including enclosed interior chroma-key pockets when the source has
 * no native alpha) and trims excess empty alpha padding so stage framing matches
 * built-in sprites. `centre: false` leaves a leaning figure where it was drawn.
 */
export async function cleanSpriteImage(inputBuffer, {
    removeBackground = true,
    forceCutout = false,
    trimPadding = 'excess',
    maxWidth = DEFAULT_SPRITE_MAX_DIM,
    maxHeight = DEFAULT_SPRITE_MAX_LONG,
    centre = true,
    declaredMime = null,
} = {}) {
    const { buffer } = validateImageBuffer(inputBuffer, { declaredMime });
    const image = await decodeJimp(buffer);
    fitDimensions(image, maxWidth, maxHeight, { orientationAware: true });

    let cutoutApplied = false;
    let interiorPocketsCleaned = false;
    let keyLeft = false;
    if (removeBackground && (forceCutout || !hasMeaningfulAlpha(image.bitmap))) {
        // Jimp stores pixels in a Node Buffer whose .slice() aliases memory;
        // sprite-pixels.js expects a browser-style Uint8ClampedArray whose .slice() copies.
        const rgba = new Uint8ClampedArray(
            image.bitmap.data.buffer,
            image.bitmap.data.byteOffset,
            image.bitmap.data.byteLength,
        );
        const spriteBitmap = { data: rgba, width: image.bitmap.width, height: image.bitmap.height };
        const keyKind = detectBorderChromaKey(spriteBitmap);
        // A backdrop measured from the border catches keys painted off-colour or lit.
        const measured = measureBorderKey(spriteBitmap);
        const source = measured ? new Uint8ClampedArray(rgba) : null;
        const cutMeasured = () => {
            const cut = cutMeasuredKey(spriteBitmap, measured);
            if (!cut.applied) return false;
            cleanSpriteBitmap(spriteBitmap, { centre });
            interiorPocketsCleaned = cut.pockets > 0;
            return true;
        };
        if (!measured || keyKind || !cutMeasured()) {
            cleanSpriteBitmap(spriteBitmap, { removeBackground: true, centre });
            if (keyKind) {
                interiorPocketsCleaned = stripInteriorChromaPockets(spriteBitmap, keyKind);
            }
            // Backdrop left behind (a lit corner, a gap between arms): try the measured cut, keeping whichever leaves less.
            const left = measured && keyKind ? keyPixelCount(spriteBitmap, measured) : 0;
            if (left > rgba.length / 4 * 0.0005) {
                const kept = new Uint8ClampedArray(rgba);
                const pockets = interiorPocketsCleaned;
                rgba.set(source);
                if (!cutMeasured() || keyPixelCount(spriteBitmap, measured) >= left) {
                    rgba.set(kept);
                    interiorPocketsCleaned = pockets;
                }
            }
        }
        cutoutApplied = hasMeaningfulAlpha(image.bitmap);
        keyLeft = Boolean(measured) && keyBorderShare(spriteBitmap, measured) > 0.05;
    }

    let trimmedPadding = false;
    if (trimPadding && hasMeaningfulAlpha(image.bitmap)) {
        const packed = trimExcessSpritePadding(image.bitmap, { mode: trimPadding });
        if (packed.trimmed) {
            image.bitmap.data = packed.data;
            image.bitmap.width = packed.width;
            image.bitmap.height = packed.height;
            trimmedPadding = true;
        }
    }

    return { image, cutoutApplied, keyLeft, interiorPocketsCleaned, trimmedPadding };
}

/** Cleans a sprite with cleanSpriteImage and encodes it as crisp WebP with alpha preserved. */
export async function cleanAndEncodeSpriteWebp(inputBuffer, { quality = 90, ...options } = {}) {
    const { image, cutoutApplied, keyLeft, interiorPocketsCleaned, trimmedPadding } = await cleanSpriteImage(inputBuffer, options);
    const bytes = Buffer.from(await image.getBuffer('image/webp', { quality }));
    return {
        bytes,
        mime: 'image/webp',
        width: image.bitmap.width,
        height: image.bitmap.height,
        sha256: sha256(bytes),
        cutoutApplied,
        keyLeft,
        interiorPocketsCleaned,
        interiorPocketsCleared: interiorPocketsCleaned ? 1 : 0,
        trimmedPadding,
        hasAlpha: hasMeaningfulAlpha(image.bitmap),
        transparentRatio: transparentPixelRatio(image.bitmap),
    };
}
