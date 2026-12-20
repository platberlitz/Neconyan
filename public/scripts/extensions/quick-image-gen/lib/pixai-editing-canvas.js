import {
    composePixaiOutpaint,
    createPixaiImageData,
    measurePixaiMask,
    paintPixaiMaskStroke,
} from "./pixai-editing-pixels.js";
import { PIXAI_INPAINT_CONSTRAINTS, normalizePixaiInpaintSize, planPixaiOutpaintCanvas } from "./pixai-editing.js";

// Browser-only picture helpers for the PixAI editing dialog: decode a picture to pixels,
// scale it inside the preset limits, paint a mask and export the pictures PixAI asks for.
// Everything here works on copies; the original picture is never changed.

function makeCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
}

function canvasContext(canvas) {
    return canvas.getContext("2d", { willReadFrequently: true });
}

/** Canvas putImageData needs a real ImageData; the shared pixel helpers return ImageData-like objects too. */
export function asCanvasImageData(image) {
    if (typeof ImageData !== "undefined" && image && !(image instanceof ImageData)) {
        return new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
    }
    return image;
}

export async function decodePixaiEditImage(source) {
    const image = new Image();
    if (/^https?:/i.test(String(source))) image.crossOrigin = "anonymous";
    image.decoding = "async";
    await new Promise((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("PixAI could not load the picture to edit."));
        image.src = String(source);
    });
    const canvas = makeCanvas(image.naturalWidth || image.width, image.naturalHeight || image.height);
    const context = canvasContext(canvas);
    try {
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, canvas.width, canvas.height);
    } catch {
        throw new Error("PixAI could not read the picture to edit. Save it to this device first, or pick a picture stored on this device.");
    }
}

export function scalePixaiImageData(image, width, height) {
    const target = makeCanvas(width, height);
    const context = canvasContext(target);
    const source = makeCanvas(image.width, image.height);
    canvasContext(source).putImageData(asCanvasImageData(image), 0, 0);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, target.width, target.height);
    return context.getImageData(0, 0, target.width, target.height);
}

// Brings a picture inside the inpaint preset limits (512 to 2048 px a side, 2048 x 2048 at most).
// A picture inside the limits is kept exactly as it is; PixAI accepts sizes that are not multiples of 32.
export function fitPixaiEditImage(image, constraints = PIXAI_INPAINT_CONSTRAINTS) {
    const size = normalizePixaiInpaintSize(image.width, image.height, constraints);
    if (!size.changed) return { image, changed: false, scale: 1 };
    return { image: scalePixaiImageData(image, size.width, size.height), changed: true, scale: size.width / image.width };
}

export function encodePixaiPng(image) {
    const canvas = makeCanvas(image.width, image.height);
    canvasContext(canvas).putImageData(asCanvasImageData(image), 0, 0);
    return canvas.toDataURL("image/png");
}

export async function encodePixaiPngBytes(image) {
    const canvas = makeCanvas(image.width, image.height);
    canvasContext(canvas).putImageData(asCanvasImageData(image), 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PixAI could not pack the picture to upload.");
    return new Uint8Array(await blob.arrayBuffer());
}

// Builds the three pictures an outpaint task needs: the original on a larger white canvas,
// a mask that is white over the new area and black over the original, and the canvas with the new area grey.
export function buildPixaiOutpaintImages(base, pad, constraints = PIXAI_INPAINT_CONSTRAINTS) {
    const plan = planPixaiOutpaintCanvas(base.width, base.height, pad, constraints);
    const scaled = plan.scale === 1 ? base : scalePixaiImageData(base, plan.baseWidth, plan.baseHeight);
    const composed = composePixaiOutpaint(scaled, {
        left: plan.left,
        top: plan.top,
        right: plan.width - plan.left - plan.baseWidth,
        bottom: plan.height - plan.top - plan.baseHeight,
    });
    return { plan, base: composed.canvas, mask: composed.mask, masked: composed.masked };
}

// Paints a mask on a visible canvas over a working copy of the picture.
// Pointer positions are mapped from the displayed size to the picture's own pixels.
export function createPixaiMaskPainter(canvas, base, { onPaint = null } = {}) {
    const width = base.width;
    const height = base.height;
    const coverage = new Uint8Array(width * height);
    const context = canvasContext(canvas);
    canvas.width = width;
    canvas.height = height;
    const overlay = createPixaiImageData(width, height);
    let radius = Math.max(4, Math.round(Math.min(width, height) / 40));
    let erase = false;
    let active = false;
    let last = null;
    let frame = 0;

    function draw() {
        frame = 0;
        const data = overlay.data;
        const source = base.data;
        for (let index = 0; index < coverage.length; index += 1) {
            const offset = index * 4;
            if (coverage[index] > 127) {
                // Painted areas show as a warm translucent veil in the accent colour.
                data[offset] = Math.round(source[offset] * 0.45 + 255 * 0.55);
                data[offset + 1] = Math.round(source[offset + 1] * 0.45 + 200 * 0.55);
                data[offset + 2] = Math.round(source[offset + 2] * 0.45 + 120 * 0.55);
            } else {
                data[offset] = source[offset];
                data[offset + 1] = source[offset + 1];
                data[offset + 2] = source[offset + 2];
            }
            data[offset + 3] = 255;
        }
        context.putImageData(asCanvasImageData(overlay), 0, 0);
    }

    function scheduleDraw() {
        if (!frame) frame = requestAnimationFrame(draw);
    }

    function toImagePoint(event) {
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        return {
            x: ((event.clientX - rect.left) * width) / rect.width,
            y: ((event.clientY - rect.top) * height) / rect.height,
        };
    }

    function onPointerDown(event) {
        if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
        const point = toImagePoint(event);
        if (!point) return;
        event.preventDefault();
        active = true;
        canvas.setPointerCapture?.(event.pointerId);
        paintPixaiMaskStroke(coverage, width, height, { from: point, radius, erase });
        last = point;
        scheduleDraw();
        onPaint?.();
    }

    function onPointerMove(event) {
        if (!active) return;
        const point = toImagePoint(event);
        if (!point) return;
        event.preventDefault();
        paintPixaiMaskStroke(coverage, width, height, { from: last || point, to: point, radius, erase });
        last = point;
        scheduleDraw();
        onPaint?.();
    }

    function onPointerUp(event) {
        if (!active) return;
        active = false;
        last = null;
        canvas.releasePointerCapture?.(event.pointerId);
        scheduleDraw();
    }

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    draw();

    return {
        coverage,
        get radius() { return radius; },
        setRadius(value) {
            const number = Number(value);
            if (Number.isFinite(number)) radius = Math.max(1, Math.min(Math.round(number), Math.round(Math.min(width, height) / 2)));
        },
        setErase(value) { erase = Boolean(value); },
        clear() {
            coverage.fill(0);
            scheduleDraw();
            onPaint?.();
        },
        measure() { return measurePixaiMask(coverage); },
        destroy() {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            canvas.removeEventListener("pointerdown", onPointerDown);
            canvas.removeEventListener("pointermove", onPointerMove);
            canvas.removeEventListener("pointerup", onPointerUp);
            canvas.removeEventListener("pointercancel", onPointerUp);
        },
    };
}
