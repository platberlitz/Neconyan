/**
 * Pixel helpers for PixAI edits. They work on ImageData-like objects ({ width, height, data }) and plain
 * bytes, so the browser canvas, Jest and the queued server job all run the same code.
 *
 * PixAI mask rules (first-party docs, Inpainting and Outpainting):
 *  - the mask is the size of the base image, pure white where to redraw and pure black where to keep;
 *  - the masked image is the base with the white area painted gray #808080;
 *  - outpaint places the original on a larger white canvas and masks the new area.
 */

const MASK_THRESHOLD = 127;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A fresh RGBA image filled with one colour: [red, green, blue, alpha]. */
export function createPixaiImageData(width, height, fill = [255, 255, 255, 255]) {
    const safeWidth = Math.max(1, Math.trunc(Number(width) || 1));
    const safeHeight = Math.max(1, Math.trunc(Number(height) || 1));
    const data = new Uint8ClampedArray(safeWidth * safeHeight * 4);
    const red = fill[0] ?? 255;
    const green = fill[1] ?? 255;
    const blue = fill[2] ?? 255;
    const alpha = fill.length > 3 ? fill[3] : 255;
    for (let offset = 0; offset < data.length; offset += 4) {
        data[offset] = red;
        data[offset + 1] = green;
        data[offset + 2] = blue;
        data[offset + 3] = alpha;
    }
    return { width: safeWidth, height: safeHeight, data };
}

/** True where the mask says "redraw this pixel". Coverage is one byte per pixel, 0 (keep) to 255 (redraw). */
export function isPixaiMaskPainted(coverage, index) {
    return coverage[index] > MASK_THRESHOLD;
}

/** The mask image PixAI receives: pure white where painted, pure black everywhere else. */
export function composePixaiMask(coverage, width, height) {
    const image = createPixaiImageData(width, height, [0, 0, 0, 255]);
    for (let index = 0; index < width * height; index++) {
        if (isPixaiMaskPainted(coverage, index)) image.data[index * 4] = image.data[index * 4 + 1] = image.data[index * 4 + 2] = 255;
    }
    return image;
}

/** The masked image PixAI receives: the base with the painted area replaced by gray #808080. */
export function composePixaiMasked(base, coverage) {
    const image = { width: base.width, height: base.height, data: new Uint8ClampedArray(base.data) };
    for (let index = 0; index < base.width * base.height; index++) {
        if (!isPixaiMaskPainted(coverage, index)) continue;
        const offset = index * 4;
        image.data[offset] = 128;
        image.data[offset + 1] = 128;
        image.data[offset + 2] = 128;
        image.data[offset + 3] = 255;
    }
    return image;
}

/**
 * The three images an outpaint task needs: a white canvas with the original at the padding,
 * a mask that is white over the new area and black over the original, and the masked canvas.
 */
export function composePixaiOutpaint(base, pad) {
    const left = Math.max(0, Math.round(Number(pad?.left) || 0));
    const top = Math.max(0, Math.round(Number(pad?.top) || 0));
    const right = Math.max(0, Math.round(Number(pad?.right) || 0));
    const bottom = Math.max(0, Math.round(Number(pad?.bottom) || 0));
    const width = base.width + left + right;
    const height = base.height + top + bottom;
    const coverage = new Uint8Array(width * height).fill(255);
    const canvas = createPixaiImageData(width, height, [255, 255, 255, 255]);
    const rowBytes = base.width * 4;
    for (let y = 0; y < base.height; y++) {
        const from = y * rowBytes;
        const to = ((y + top) * width + left) * 4;
        canvas.data.set(base.data.subarray(from, from + rowBytes), to);
        coverage.fill(0, (y + top) * width + left, (y + top) * width + left + base.width);
    }
    return {
        canvas,
        coverage,
        mask: composePixaiMask(coverage, width, height),
        masked: composePixaiMasked(canvas, coverage),
        width,
        height,
        left,
        top,
    };
}

/**
 * Paint (or erase) one brush stroke onto the coverage. Circles are stamped every half radius along the
 * segment so a fast pointer leaves no gaps. Returns the changed box, or null when the stroke missed.
 */
export function paintPixaiMaskStroke(coverage, width, height, { from, to = from, radius = 24, erase = false } = {}) {
    const value = erase ? 0 : 255;
    const brushRadius = Math.max(1, Math.round(Number(radius) || 1));
    const start = clampPoint(from, width, height);
    const end = clampPoint(to, width, height);
    const squared = (brushRadius + 0.5) ** 2;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let touched = false;
    const stamp = (centreX, centreY) => {
        const x0 = Math.max(0, Math.floor(centreX - brushRadius));
        const x1 = Math.min(width - 1, Math.ceil(centreX + brushRadius));
        const y0 = Math.max(0, Math.floor(centreY - brushRadius));
        const y1 = Math.min(height - 1, Math.ceil(centreY + brushRadius));
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const dx = x - centreX;
                const dy = y - centreY;
                if (dx * dx + dy * dy > squared) continue;
                coverage[y * width + x] = value;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
        touched = true;
    };
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const steps = Math.max(1, Math.ceil(distance / Math.max(1, brushRadius / 2)));
    for (let step = 0; step <= steps; step++) {
        const ratio = step / steps;
        stamp(start.x + (end.x - start.x) * ratio, start.y + (end.y - start.y) * ratio);
    }
    return touched ? { minX, minY, maxX, maxY } : null;
}

function clampPoint(point, width, height) {
    const x = Math.min(width, Math.max(0, Number(point?.x) || 0));
    const y = Math.min(height, Math.max(0, Number(point?.y) || 0));
    return { x, y };
}

/** How much of the image the mask paints, from 0 to 1. */
export function measurePixaiMask(coverage) {
    let painted = 0;
    for (let index = 0; index < coverage.length; index++) {
        if (coverage[index] > MASK_THRESHOLD) painted++;
    }
    return { painted, total: coverage.length, fraction: coverage.length ? painted / coverage.length : 0 };
}

/** Decode a data URL into the bytes and MIME type PixAI accepts. Returns null for anything else. */
export function decodePixaiDataUrl(source) {
    const match = typeof source === "string"
        ? /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/.exec(source.trim())
        : null;
    if (!match) return null;
    const mime = match[1] === "png" ? "image/png" : match[1] === "gif" ? "image/gif" : match[1] === "webp" ? "image/webp" : "image/jpeg";
    try {
        const binary = globalThis.atob(match[2].replace(/\s+/g, ""));
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
        return bytes.length ? { bytes, mime } : null;
    } catch {
        return null;
    }
}

function asBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (typeof value === "string") return decodePixaiDataUrl(value)?.bytes || null;
    return null;
}

function sized(width, height) {
    return width > 0 && height > 0 ? { width, height } : null;
}

/** Read width and height from PNG, GIF, JPEG or WebP bytes without decoding the picture. */
export function parsePixaiImageDimensions(value) {
    const data = asBytes(value);
    if (!data || data.length < 10) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const be16 = offset => view.getUint16(offset);
    const le16 = offset => view.getUint16(offset, true);
    if (PNG_SIGNATURE.every((byte, index) => data[index] === byte)) {
        return data.length >= 24 ? sized(view.getUint32(16), view.getUint32(20)) : null;
    }
    if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) {
        return sized(le16(6), le16(8));
    }
    if (data[0] === 0xff && data[1] === 0xd8) return jpegSize(data, be16);
    if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250 && data.length >= 30) {
        return webpSize(data, view);
    }
    return null;
}

function jpegSize(data, be16) {
    let offset = 2;
    while (offset + 9 < data.length) {
        if (data[offset] !== 0xff) {
            offset++;
            continue;
        }
        const marker = data[offset + 1];
        if (marker === 0xff) {
            offset++;
            continue;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            offset += 2;
            continue;
        }
        const length = be16(offset + 2);
        if (length < 2) return null;
        const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isStartOfFrame) return sized(be16(offset + 7), be16(offset + 5));
        offset += 2 + length;
    }
    return null;
}

function webpSize(data, view) {
    const kind = view.getUint32(12);
    if (kind === 0x56503820) {
        // Lossy VP8: a frame tag, the start code, then 14-bit width and height.
        if (data[23] !== 0x9d || data[24] !== 0x01 || data[25] !== 0x2a) return null;
        return sized((view.getUint16(26, true) & 0x3fff) + 1, (view.getUint16(28, true) & 0x3fff) + 1);
    }
    if (kind === 0x5650384c) {
        // Lossless VP8L: a signature byte, then two 14-bit sizes stored as one little-endian word.
        if (data[20] !== 0x2f) return null;
        const bits = view.getUint32(21, true);
        return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (kind === 0x56503858) {
        // Extended VP8X: four flag bytes, then two 24-bit canvas sizes.
        return sized(1 + (data[24] | (data[25] << 8) | (data[26] << 16)), 1 + (data[27] | (data[28] << 8) | (data[29] << 16)));
    }
    return null;
}
