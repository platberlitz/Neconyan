/**
 * PixAI image editing: reference images, Toolbox edits, and inpaint, outpaint and redraw tasks.
 *
 * First-party contract (PixAI API v2, platform.pixai.art, read December 2026):
 *  - POST /image/create with `contextImages` (up to 3 media IDs) or `toolbox`
 *  - POST /gen-task/inpaint with `fillType` inpaint | outpaint on preset v1
 *  - upload: POST /media/image/upload-url, PUT the bytes to the presigned address, POST /media/image/register
 *
 * Nothing here touches the DOM, so the browser and the queued server job share every rule.
 * Submission is never retried: each task is paid. Uploads and the constraints lookup are free and retry.
 */
import { abortableSleep, getRetryAfterMs, isTransientProviderStatus } from "./hosted-provider.js";
import { readProviderErrorResponse } from "./provider-adapters.js";
import { readResponseText } from "./security.js";
import { formatLocaleSlots } from "../../../localization-format.js";
import { uiText } from "../../../ui-text.js";
import { PIXAI_API_BASE, PIXAI_CREATE_URL, buildPixaiImageRequestFromSettings, isValidPixaiTaskId } from "./pixai.js";
import { decodePixaiDataUrl, parsePixaiImageDimensions } from "./pixai-editing-pixels.js";

export const PIXAI_TSUBAKI_35 = "2084181602237314823";
export const PIXAI_TSUBAKI_35_FLASH = "2088487252071792482";
export const PIXAI_TSUBAKI_3 = "2024383379556065549";
export const PIXAI_TSUBAKI_3_FLASH = "2050048243034896798";

export const PIXAI_INPAINT_PRESET = "v1";
export const PIXAI_INPAINT_URL = `${PIXAI_API_BASE}/gen-task/inpaint`;
export const PIXAI_INPAINT_CONSTRAINTS_URL = `${PIXAI_API_BASE}/gen-task/inpaint/constraints`;
export const PIXAI_UPLOAD_URL_URL = `${PIXAI_API_BASE}/media/image/upload-url`;
export const PIXAI_REGISTER_URL = `${PIXAI_API_BASE}/media/image/register`;

/** Side and pixel limits of inpaint preset v1, as published by GET /gen-task/inpaint/constraints. */
export const PIXAI_INPAINT_CONSTRAINTS = Object.freeze({
    minWidth: 512,
    maxWidth: 2048,
    minHeight: 512,
    maxHeight: 2048,
    maxPixels: 4194304,
    dimensionStep: 32,
});

/** Redraw preset names of preset v1. The live list comes from the constraints endpoint. */
export const PIXAI_SDEDIT_PRESETS = Object.freeze(["original", "following", "moreFollowing", "slightlyCreative", "creative"]);
export const PIXAI_DEFAULT_SDEDIT_PRESET = "original";
export const PIXAI_INPAINT_PROMPT_HELPERS = Object.freeze(["enable", "disable", "low", "medium"]);
export const PIXAI_CONSTRAINTS_CACHE_MS = 60 * 60 * 1000;

/** Reference images: count and size limits, and the models that accept them. */
export const PIXAI_CONTEXT_IMAGE_LIMITS = Object.freeze({ maxCount: 3, maxDimension: 4000 });
export const PIXAI_CONTEXT_IMAGE_MODELS = Object.freeze([
    PIXAI_TSUBAKI_35,
    PIXAI_TSUBAKI_35_FLASH,
    PIXAI_TSUBAKI_3,
    PIXAI_TSUBAKI_3_FLASH,
]);
/** The Toolbox exists on Tsubaki 3.5 and Tsubaki 3.5 Flash only. */
export const PIXAI_TOOLBOX_MODELS = Object.freeze([PIXAI_TSUBAKI_35, PIXAI_TSUBAKI_35_FLASH]);

/** Capability names map to request fields: these must be absent whenever `contextImages` is sent. */
export const PIXAI_CONTEXT_EXCLUSIVE_FIELDS = Object.freeze({
    lora: "loras",
    styleKey: "style",
    audience: "modelFocus",
    modelFocus: "modelFocus",
    colorPalette: "colorPalette",
    negativePrompt: "negativePrompt",
});

/** The kinds of edit a saved Quick Image Gen setting can hold. */
export const PIXAI_EDIT_KINDS = Object.freeze(["redraw", "inpaint", "outpaint", "references", "toolbox"]);
export const PIXAI_INPAINT_KINDS = Object.freeze(["redraw", "inpaint", "outpaint"]);

/** Ratio keys accepted by POST /image/create, in the order PixAI documents them. */
export const PIXAI_ASPECT_RATIOS = Object.freeze(["1:1", "2:3", "3:2", "3:4", "4:3", "3:5", "5:3", "9:16", "16:9", "1:3", "3:1"]);
export const PIXAI_UPLOAD_MIMES = Object.freeze(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** PixAI requires a prompt with a Toolbox edit but ignores it, so an empty prompt box still works. */
export const PIXAI_TOOLBOX_PROMPT = "Apply the requested edit to the subject image.";

const MAX_PIXAI_TEXT_VALUE = 500;
const MAX_PIXAI_INPAINT_PROMPT = 10000;
const PIXAI_FREE_STEP_ATTEMPTS = 3;

/**
 * The Toolbox catalogue as served by GET /generation-model/{id}/capabilities for Tsubaki 3.5 and 3.5 Flash
 * (identical for both). The tools can change on PixAI's side; this is the client-side check that stops a
 * request before a paid 422. PixAI stays the final judge.
 */
export const PIXAI_TOOLBOX_TOOLS = Object.freeze([
    {
        key: "item-swap",
        strength: null,
        modes: [{
            key: "default",
            reference: "none",
            params: [
                { key: "remove", kind: "option", options: ["shoes", "hair-accessory"], custom: "allowed" },
                { key: "add", kind: "option", options: ["shirt", "skirt", "stockings"], custom: "allowed" },
            ],
            sentences: [
                { key: "replace", requires: ["remove", "add"] },
                { key: "remove", requires: [] },
                { key: "add", requires: [] },
            ],
        }],
    },
    {
        key: "outfit-swap",
        strength: { default: 0.7, min: 0, max: 1, step: 0.05 },
        modes: [
            {
                key: "preset",
                reference: "none",
                params: [
                    { key: "outfit", kind: "option", options: ["dress", "shirt", "swimsuit", "uniform", "suit", "kimono", "bunny-suit", "maid-outfit"], custom: "notAllowed" },
                    { key: "color", kind: "color", options: null, custom: null },
                    { key: "length", kind: "option", options: ["shorter-hem", "longer-hem", "short-sleeves", "long-sleeves"], custom: "notAllowed" },
                ],
                sentences: [
                    { key: "outfit", requires: ["outfit"] },
                    { key: "outfit-color", requires: ["outfit", "color"] },
                    { key: "outfit-length", requires: ["outfit", "length"] },
                    { key: "outfit-color-length", requires: ["outfit", "color", "length"] },
                ],
            },
            { key: "reference", reference: "required", params: [], sentences: [{ key: "reference", requires: [] }] },
        ],
    },
    {
        key: "appearance",
        strength: null,
        modes: [
            {
                key: "hairstyle",
                reference: "none",
                params: [
                    { key: "style", kind: "option", options: ["twin-tails", "wavy", "bob", "blunt-bangs"], custom: "notAllowed" },
                    { key: "length", kind: "option", options: ["short", "medium", "long"], custom: "notAllowed" },
                ],
                sentences: [
                    { key: "style", requires: ["style"] },
                    { key: "length", requires: ["length"] },
                    { key: "style-length", requires: ["style", "length"] },
                ],
            },
            { key: "hair-color", reference: "none", params: [{ key: "color", kind: "color", options: null, custom: null }], sentences: [{ key: "hair-color", requires: ["color"] }] },
            { key: "eye-color", reference: "none", params: [{ key: "color", kind: "color", options: null, custom: null }], sentences: [{ key: "eye-color", requires: ["color"] }] },
            { key: "skin-tone", reference: "none", params: [{ key: "tone", kind: "option", options: ["fair", "light", "tan", "brown", "dark-brown"], custom: "notAllowed" }], sentences: [{ key: "skin-tone", requires: ["tone"] }] },
        ],
    },
    {
        key: "body-shape",
        strength: null,
        modes: [{
            key: "default",
            reference: "none",
            params: [{ key: "shape", kind: "option", options: ["fuller", "slimmer"], custom: "notAllowed" }],
            sentences: [{ key: "shape", requires: ["shape"] }],
        }],
    },
    {
        key: "expression",
        strength: null,
        modes: [{
            key: "default",
            reference: "none",
            params: [{ key: "expression", kind: "option", options: ["smile", "shy", "teasing", "crying", "neutral"], custom: "notAllowed" }],
            sentences: [{ key: "expression", requires: ["expression"] }],
        }],
    },
    {
        key: "pose-tweaks",
        strength: null,
        modes: [
            {
                key: "describe",
                reference: "none",
                params: [{ key: "pose", kind: "option", options: ["looking-back"], custom: "allowed" }],
                sentences: [{ key: "pose", requires: ["pose"] }],
            },
            { key: "reference", reference: "required", params: [], sentences: [{ key: "reference", requires: [] }] },
        ],
    },
    {
        key: "restyle",
        strength: null,
        modes: [{
            key: "default",
            reference: "none",
            params: [{ key: "style", kind: "option", options: ["three-view", "anime", "figure", "chibi"], custom: "notAllowed" }],
            sentences: [{ key: "style", requires: ["style"] }],
        }],
    },
]);

function invalidInput(message) {
    return Object.assign(new Error(message), { code: "QIG_INVALID_INPUT" });
}

function defaultCreateError(message) {
    return new Error(message);
}

function truncatePrompt(value, limit) {
    const text = String(value ?? "");
    if (text.length <= limit) return text;
    const head = text.slice(0, limit);
    const last = head.charCodeAt(head.length - 1);
    return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

/** Media IDs and task IDs share one shape and exceed the safe integer range: keep them as strings. */
export function isValidPixaiMediaId(value) {
    return isValidPixaiTaskId(value);
}

export function supportsPixaiContextImages(modelVersionId) {
    return PIXAI_CONTEXT_IMAGE_MODELS.includes(String(modelVersionId ?? ""));
}

export function supportsPixaiToolbox(modelVersionId) {
    return PIXAI_TOOLBOX_MODELS.includes(String(modelVersionId ?? ""));
}

export function findPixaiToolboxTool(key) {
    return PIXAI_TOOLBOX_TOOLS.find(tool => tool.key === key) || null;
}

export function findPixaiToolboxMode(tool, mode) {
    return tool?.modes.find(entry => entry.key === mode) || null;
}

/** The output ratio PixAI should use for an image of this size: the nearest ratio it lists, or '' when unknown. */
export function nearestPixaiAspectRatio(width, height, ratios = PIXAI_ASPECT_RATIOS) {
    const numericWidth = Number(width);
    const numericHeight = Number(height);
    if (!(numericWidth > 0 && numericHeight > 0)) return "";
    const target = numericWidth / numericHeight;
    let best = "";
    let bestDistance = Infinity;
    for (const ratio of ratios) {
        const [ratioWidth, ratioHeight] = String(ratio).split(":").map(Number);
        if (!(ratioWidth > 0 && ratioHeight > 0)) continue;
        const distance = Math.abs(Math.log(target / (ratioWidth / ratioHeight)));
        if (distance < bestDistance) {
            best = String(ratio);
            bestDistance = distance;
        }
    }
    return best;
}

function toolboxNeeds(tool, mode, paramKey) {
    return invalidInput(formatLocaleSlots(uiText("PixAI Toolbox ${0} (${1}) needs a value for ${2}."), tool.key, mode.key, paramKey));
}

/**
 * Check a Toolbox request against the catalogue and return the object to send.
 * Anything PixAI would answer with 422 TOOLBOX_INPUT_INVALID is stopped here, before the paid call.
 */
export function validatePixaiToolbox(toolbox) {
    if (!toolbox || typeof toolbox !== "object" || Array.isArray(toolbox)) {
        throw invalidInput(uiText("Choose a PixAI Toolbox edit first."));
    }
    if (toolbox.values !== undefined && (toolbox.values === null || typeof toolbox.values !== "object" || Array.isArray(toolbox.values))) {
        throw invalidInput(uiText("PixAI Toolbox choices must be a list of settings."));
    }
    const tool = findPixaiToolboxTool(toolbox.key);
    if (!tool) throw invalidInput(formatLocaleSlots(uiText("PixAI Toolbox has no tool named ${0}."), String(toolbox.key ?? "")));
    const mode = findPixaiToolboxMode(tool, toolbox.mode);
    if (!mode) throw invalidInput(formatLocaleSlots(uiText("PixAI Toolbox ${0} has no mode named ${1}."), tool.key, String(toolbox.mode ?? "")));
    if (!isValidPixaiMediaId(toolbox.subject)) throw invalidInput(uiText("Choose the image for PixAI to edit."));
    const hasReference = toolbox.reference !== undefined && toolbox.reference !== null && toolbox.reference !== "";
    if (mode.reference === "required") {
        if (!isValidPixaiMediaId(toolbox.reference)) throw invalidInput(uiText("This PixAI Toolbox edit needs a reference image."));
    } else if (hasReference) {
        throw invalidInput(formatLocaleSlots(uiText("PixAI Toolbox ${0} (${1}) takes no reference image."), tool.key, mode.key));
    }
    const values = {};
    for (const [paramKey, raw] of Object.entries(toolbox.values || {})) {
        const param = mode.params.find(entry => entry.key === paramKey);
        if (!param) throw invalidInput(formatLocaleSlots(uiText("PixAI Toolbox ${0} (${1}) has no setting named ${2}."), tool.key, mode.key, paramKey));
        const entry = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
        if (!entry || Object.keys(entry).length !== 1) throw toolboxNeeds(tool, mode, paramKey);
        const [shape] = Object.keys(entry);
        if (shape === "option" && param.kind === "option") {
            if (typeof entry.option !== "string" || !param.options.includes(entry.option)) {
                throw invalidInput(formatLocaleSlots(uiText("Choose a listed option for PixAI Toolbox ${0}."), paramKey));
            }
            values[paramKey] = { option: entry.option };
        } else if (shape === "text" && param.kind === "option" && param.custom === "allowed") {
            const text = String(entry.text ?? "").trim();
            if (!text || text.length > MAX_PIXAI_TEXT_VALUE) {
                throw invalidInput(formatLocaleSlots(uiText("PixAI Toolbox ${0} needs your own short description, up to ${1} characters."), paramKey, String(MAX_PIXAI_TEXT_VALUE)));
            }
            values[paramKey] = { text };
        } else if (shape === "color" && param.kind === "color") {
            if (typeof entry.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(entry.color)) {
                throw invalidInput(formatLocaleSlots(uiText("PixAI Toolbox ${0} needs a colour like #C0392B."), paramKey));
            }
            values[paramKey] = { color: entry.color.toUpperCase() };
        } else {
            throw invalidInput(param.kind === "color"
                ? formatLocaleSlots(uiText("PixAI Toolbox ${0} needs a colour like #C0392B."), paramKey)
                : formatLocaleSlots(uiText("Choose a listed option for PixAI Toolbox ${0}."), paramKey));
        }
    }
    if (!mode.sentences.some(sentence => sentence.requires.every(key => key in values))) {
        const missing = mode.sentences
            .map(sentence => sentence.requires.filter(key => !(key in values)))
            .reduce((shortest, current) => (current.length < shortest.length ? current : shortest));
        throw invalidInput(formatLocaleSlots(uiText("PixAI Toolbox ${0} (${1}) also needs ${2}."), tool.key, mode.key, missing.join(", ")));
    }
    const result = { key: tool.key, mode: mode.key, values, subject: toolbox.subject };
    if (mode.reference === "required") result.reference = toolbox.reference;
    const hasStrength = toolbox.strength !== undefined && toolbox.strength !== null && toolbox.strength !== "";
    if (hasStrength) {
        if (!tool.strength) throw invalidInput(formatLocaleSlots(uiText("PixAI Toolbox ${0} takes no strength."), tool.key));
        const numeric = Number(toolbox.strength);
        if (!Number.isFinite(numeric)) throw invalidInput(uiText("PixAI Toolbox strength must be a number."));
        const { min, max, step } = tool.strength;
        const snapped = Math.min(max, Math.max(min, Math.round((numeric - min) / step) * step + min));
        result.strength = Math.round(snapped * 100) / 100;
    }
    return result;
}

/** Reference images ride on a normal image request. PixAI refuses several fields alongside them. */
export function withPixaiContextImages(base, contextImages, { aspectRatio } = {}) {
    const list = Array.isArray(contextImages) ? contextImages : [];
    const maxCount = String(PIXAI_CONTEXT_IMAGE_LIMITS.maxCount);
    if (!list.length) throw invalidInput(formatLocaleSlots(uiText("PixAI takes 1 to ${0} reference images."), maxCount));
    if (list.length > PIXAI_CONTEXT_IMAGE_LIMITS.maxCount) {
        throw invalidInput(formatLocaleSlots(uiText("PixAI takes at most ${0} reference images."), maxCount));
    }
    if (list.some(id => !isValidPixaiMediaId(id))) throw invalidInput(uiText("A PixAI reference image is still uploading. Try again in a moment."));
    const body = { ...base.body };
    if (!supportsPixaiContextImages(body.modelVersionId)) {
        throw invalidInput(uiText("PixAI reference images need Tsubaki 3.5, Tsubaki 3.5 Flash, Tsubaki.3 or Tsubaki.3 Flash. Pick one in the PixAI settings or remove the reference images."));
    }
    const dropped = [];
    for (const field of new Set(Object.values(PIXAI_CONTEXT_EXCLUSIVE_FIELDS))) {
        if (Object.prototype.hasOwnProperty.call(body, field)) {
            delete body[field];
            dropped.push(field);
        }
    }
    // With references PixAI picks the size from the images and always rewrites the prompt (its medium help).
    if (Object.prototype.hasOwnProperty.call(body, "size")) {
        delete body.size;
        dropped.push("size");
    }
    if (Object.prototype.hasOwnProperty.call(body, "promptHelper")) {
        delete body.promptHelper;
        dropped.push("promptHelper");
    }
    body.contextImages = [...list];
    if (aspectRatio) body.aspectRatio = aspectRatio;
    return {
        body,
        effectiveParameters: {
            ...base.effectiveParameters,
            contextImages: [...list],
            aspectRatio: aspectRatio || body.aspectRatio || "",
            size: "auto",
            promptHelper: "medium",
            dropped,
        },
    };
}

/** One ready-made edit. `prompt` stays in the request because PixAI requires it, but PixAI ignores it. */
export function withPixaiToolbox(base, toolbox, { aspectRatio } = {}) {
    const body = { ...base.body };
    if (!supportsPixaiToolbox(body.modelVersionId)) {
        throw invalidInput(uiText("The PixAI Toolbox needs Tsubaki 3.5 or Tsubaki 3.5 Flash. Pick one in the PixAI settings."));
    }
    const normalized = validatePixaiToolbox(toolbox);
    const dropped = [];
    for (const field of ["negativePrompt", "loras", "style", "modelFocus", "colorPalette", "promptHelper", "size"]) {
        if (Object.prototype.hasOwnProperty.call(body, field)) {
            delete body[field];
            dropped.push(field);
        }
    }
    if (aspectRatio) {
        body.aspectRatio = aspectRatio;
    } else if (Object.prototype.hasOwnProperty.call(body, "aspectRatio")) {
        delete body.aspectRatio;
        dropped.push("aspectRatio");
    }
    body.toolbox = normalized;
    return {
        body,
        effectiveParameters: {
            ...base.effectiveParameters,
            toolbox: normalized,
            aspectRatio: aspectRatio || "",
            size: "auto",
            promptHelper: "medium",
            dropped,
        },
    };
}

function requireMediaId(value, message) {
    if (!isValidPixaiMediaId(value)) throw invalidInput(message);
    return value;
}

/**
 * Build an inpaint, outpaint or redraw task. It runs on PixAI's inpaint preset, whatever model is selected.
 * A mask and a masked image always travel together; outpaint needs them and redraw takes none.
 */
export function buildPixaiInpaintRequest({
    fillType,
    baseImageMediaId,
    maskMediaId,
    maskedImageMediaId,
    prompt,
    strength,
    seed,
    promptHelper,
    sdeditPreset,
    knownSdeditPresets,
} = {}) {
    if (fillType !== "inpaint" && fillType !== "outpaint") throw invalidInput(uiText("PixAI edits use inpaint or outpaint."));
    const base = requireMediaId(baseImageMediaId, uiText("Choose the image for PixAI to edit."));
    const pairing = uiText("PixAI needs the mask and the masked image together. Paint the area again.");
    const hasMask = maskMediaId !== undefined && maskMediaId !== null && maskMediaId !== "";
    const hasMasked = maskedImageMediaId !== undefined && maskedImageMediaId !== null && maskedImageMediaId !== "";
    if (hasMask !== hasMasked) throw invalidInput(pairing);
    if (fillType === "outpaint" && !hasMask) throw invalidInput(uiText("PixAI outpaint needs a mask over the new area. Extend the canvas again."));
    const body = { modelPreset: PIXAI_INPAINT_PRESET, fillType, baseImageMediaId: base };
    if (hasMask) {
        body.maskMediaId = requireMediaId(maskMediaId, pairing);
        body.maskedImageMediaId = requireMediaId(maskedImageMediaId, pairing);
    }
    const text = truncatePrompt(prompt, MAX_PIXAI_INPAINT_PROMPT);
    if (text) body.prompt = text;
    const hasStrength = strength !== undefined && strength !== null && strength !== "";
    if (hasStrength) {
        const numeric = Number(strength);
        if (!Number.isFinite(numeric) || numeric < 0 || numeric > 1) throw invalidInput(uiText("PixAI strength runs from 0 to 1."));
        body.strength = Math.round(numeric * 100) / 100;
    }
    const numericSeed = Number(seed);
    const hasSeed = seed !== undefined && seed !== null && seed !== "" && Number.isSafeInteger(numericSeed) && numericSeed >= 0;
    if (hasSeed) body.seed = numericSeed;
    const helper = promptHelper === undefined || promptHelper === null || promptHelper === "" ? "disable" : String(promptHelper);
    if (!PIXAI_INPAINT_PROMPT_HELPERS.includes(helper)) throw invalidInput(uiText("PixAI prompt help must be enable, disable, low or medium."));
    body.promptHelper = helper;
    const hasPreset = sdeditPreset !== undefined && sdeditPreset !== null && sdeditPreset !== "";
    if (hasPreset) {
        if (hasMask) throw invalidInput(uiText("PixAI redraw presets apply to a whole-image redraw, not to a painted area."));
        const preset = String(sdeditPreset).trim();
        const known = (Array.isArray(knownSdeditPresets) ? knownSdeditPresets : []).map(name => String(name).trim()).filter(Boolean);
        if (!(known.length ? known : PIXAI_SDEDIT_PRESETS).includes(preset)) throw invalidInput(formatLocaleSlots(uiText("PixAI does not know the redraw preset ${0}."), preset));
        body.sdeditPreset = preset;
    }
    return {
        url: PIXAI_INPAINT_URL,
        body,
        effectiveParameters: {
            kind: hasMask ? fillType : "redraw",
            fillType,
            baseImageMediaId: base,
            maskMediaId: hasMask ? body.maskMediaId : "",
            strength: body.strength ?? null,
            sdeditPreset: body.sdeditPreset ?? "",
            promptHelper: helper,
            seed: hasSeed ? body.seed : null,
            prompt: text,
        },
    };
}

/** An image in an edit: where it came from and, once uploaded, its PixAI media ID and size. */
export function normalizePixaiEditImage(image) {
    if (typeof image === "string") return { source: image, mediaId: "", width: 0, height: 0 };
    if (!image || typeof image !== "object") return null;
    const source = typeof image.source === "string" ? image.source : "";
    const mediaId = isValidPixaiMediaId(image.mediaId) ? image.mediaId : "";
    const width = Number(image.width) > 0 ? Math.round(Number(image.width)) : 0;
    const height = Number(image.height) > 0 ? Math.round(Number(image.height)) : 0;
    if (!source && !mediaId) return null;
    return { source, mediaId, width, height };
}

function optionalStrength(value) {
    // Number(null) is 0, so an absent strength must not turn into "keep the original exactly".
    if (value === undefined || value === null || value === "") return null;
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 1 ? Math.round(numeric * 100) / 100 : null;
}

/** Check a saved edit and fill in defaults. Returns null when there is no usable edit. */
export function normalizePixaiEdit(edit) {
    if (!edit || typeof edit !== "object") return null;
    const kind = String(edit.kind ?? "");
    if (!PIXAI_EDIT_KINDS.includes(kind)) return null;
    if (kind === "references") {
        const images = (Array.isArray(edit.images) ? edit.images : []).map(normalizePixaiEditImage).filter(Boolean);
        if (!images.length) return null;
        return { kind, images: images.slice(0, PIXAI_CONTEXT_IMAGE_LIMITS.maxCount) };
    }
    if (kind === "toolbox") {
        const subject = normalizePixaiEditImage(edit.subject);
        if (!edit.toolbox || typeof edit.toolbox !== "object" || !subject) return null;
        return { kind, toolbox: { ...edit.toolbox }, subject, reference: normalizePixaiEditImage(edit.reference) };
    }
    const base = normalizePixaiEditImage(edit.base);
    if (!base) return null;
    const result = {
        kind,
        base,
        strength: optionalStrength(edit.strength),
        sdeditPreset: kind === "redraw" && typeof edit.sdeditPreset === "string" ? edit.sdeditPreset : "",
    };
    if (kind !== "redraw") {
        result.mask = normalizePixaiEditImage(edit.mask);
        result.masked = normalizePixaiEditImage(edit.masked);
    }
    if (kind === "outpaint") {
        const offset = edit.offset && typeof edit.offset === "object" ? edit.offset : {};
        result.offset = { left: Math.max(0, Math.round(Number(offset.left) || 0)), top: Math.max(0, Math.round(Number(offset.top) || 0)) };
    }
    return result;
}

function imageAspect(image) {
    return image?.width && image?.height ? nearestPixaiAspectRatio(image.width, image.height) : "";
}

/**
 * The single place where the browser and the queued job turn a saved edit into a request.
 * `edit` comes from normalizePixaiEdit, with media IDs filled in by resolvePixaiEditMediaIds.
 */
export function buildPixaiEditRequest({ edit, settings, prompt, negative, seed, base } = {}) {
    const normalized = normalizePixaiEdit(edit);
    if (!normalized) throw invalidInput(uiText("Choose a PixAI edit first."));
    const isToolbox = normalized.kind === "toolbox";
    // PixAI answers 400 INPUT_IMAGE_TOO_LARGE for a reference image with a side of 4000 pixels or more.
    const oversized = pixaiEditImages(normalized).find(image => image.width > PIXAI_CONTEXT_IMAGE_LIMITS.maxDimension
        || image.height > PIXAI_CONTEXT_IMAGE_LIMITS.maxDimension);
    if (oversized) throw invalidInput(uiText("PixAI reference images must be under ${0} pixels on each side.", PIXAI_CONTEXT_IMAGE_LIMITS.maxDimension));
    // A painted edit is its own task on the inpaint preset, so no text-to-image request is built for it.
    const request = PIXAI_INPAINT_KINDS.includes(normalized.kind) ? null : (base || buildPixaiImageRequestFromSettings(
        settings,
        isToolbox ? (prompt || PIXAI_TOOLBOX_PROMPT) : prompt,
        negative,
        seed,
    ));
    if (normalized.kind === "references") {
        const images = normalized.images.map(entry => entry.mediaId);
        return { kind: normalized.kind, url: PIXAI_CREATE_URL, ...withPixaiContextImages(request, images, { aspectRatio: imageAspect(normalized.images[0]) }) };
    }
    if (isToolbox) {
        const toolbox = {
            ...normalized.toolbox,
            subject: normalized.subject.mediaId,
            reference: normalized.reference?.mediaId,
        };
        return { kind: normalized.kind, url: PIXAI_CREATE_URL, ...withPixaiToolbox(request, toolbox, { aspectRatio: imageAspect(normalized.subject) }) };
    }
    const promptHelper = normalized.promptHelper || settings?.pixaiPromptHelper || undefined;
    // Without its mask a painted area would redraw the whole picture, which is not what was asked for.
    if (normalized.kind === "inpaint" && (!normalized.mask || !normalized.masked)) {
        throw invalidInput(uiText("PixAI needs the mask and the masked image together. Paint the area again."));
    }
    const inpaint = buildPixaiInpaintRequest({
        fillType: normalized.kind === "outpaint" ? "outpaint" : "inpaint",
        baseImageMediaId: normalized.base.mediaId,
        maskMediaId: normalized.mask?.mediaId,
        maskedImageMediaId: normalized.masked?.mediaId,
        prompt,
        strength: normalized.strength,
        seed,
        promptHelper,
        sdeditPreset: normalized.kind === "redraw" ? normalized.sdeditPreset || undefined : undefined,
    });
    return { kind: normalized.kind, ...inpaint };
}

/** True when the edit has every media ID it needs, so no upload has to run. */
export function pixaiEditHasMediaIds(edit) {
    const normalized = normalizePixaiEdit(edit);
    if (!normalized) return false;
    const ready = image => Boolean(image?.mediaId);
    if (normalized.kind === "references") return normalized.images.every(ready);
    if (normalized.kind === "toolbox") return ready(normalized.subject) && (!normalized.reference || ready(normalized.reference));
    if (!ready(normalized.base)) return false;
    if (normalized.kind === "redraw") return true;
    return ready(normalized.mask) && ready(normalized.masked);
}

function mapPixaiEditImages(normalized, map) {
    const walk = image => (image ? map(image) : image);
    return {
        ...normalized,
        ...(normalized.images ? { images: normalized.images.map(walk) } : {}),
        base: walk(normalized.base),
        mask: walk(normalized.mask),
        masked: walk(normalized.masked),
        subject: walk(normalized.subject),
        reference: walk(normalized.reference),
    };
}

/** Every image of an edit in a fixed order: references, base, mask, masked image, subject, reference. */
export function pixaiEditImages(edit) {
    const normalized = normalizePixaiEdit(edit);
    if (!normalized) return [];
    return [...(normalized.images || []), normalized.base, normalized.mask, normalized.masked, normalized.subject, normalized.reference].filter(Boolean);
}

/** The files an edit still names, unique and in image order. */
export function pixaiEditSources(edit) {
    return [...new Set(pixaiEditImages(edit).map(image => image.source).filter(Boolean))];
}

/** Fill in the media IDs already known for an edit's sources. `lookup(source)` returns { mediaId, width, height } or nothing. */
export function applyPixaiMediaIds(edit, lookup) {
    const normalized = normalizePixaiEdit(edit);
    if (!normalized) return null;
    return mapPixaiEditImages(normalized, image => {
        const known = image.mediaId || !image.source ? null : lookup(image.source);
        return known?.mediaId ? { ...image, mediaId: known.mediaId, width: image.width || Number(known.width) || 0, height: image.height || Number(known.height) || 0 } : image;
    });
}

/** The media IDs an edit carries, one entry per uploaded source. */
export function collectPixaiMediaIds(edit) {
    return pixaiEditImages(edit).filter(image => image.source && image.mediaId)
        .map(({ source, mediaId, width, height }) => ({ source, mediaId, width, height }));
}

/** Placeholder media IDs, so a request can be checked before the free uploads ran. A body built from these is never sent. */
export function withPlaceholderPixaiMediaIds(edit) {
    let next = 0;
    return mapPixaiEditImages(normalizePixaiEdit(edit), image => (image && !image.mediaId ? { ...image, mediaId: `upload-${next++}` } : image));
}

/** The edit saved in the settings: a painted or Toolbox edit, else the reference images. Null when there is none. */
export function pixaiEditFromSettings(settings) {
    const saved = normalizePixaiEdit(settings?.pixaiEdit);
    if (saved) return saved;
    const sources = Array.isArray(settings?.pixaiRefImages) ? settings.pixaiRefImages : [];
    return normalizePixaiEdit({ kind: "references", images: sources });
}

/**
 * Make sure every image of the edit has a PixAI media ID, uploading the ones that are missing.
 * Uploads are free, so they retry. The API key goes to api.pixai.art only, never to the upload address.
 */
export async function resolvePixaiEditMediaIds(edit, { apiKey, fetchImpl, signal, readSource, createError = defaultCreateError } = {}) {
    const normalized = normalizePixaiEdit(edit);
    const refuse = (message) => createError(uiText(message), "QIG_INVALID_INPUT");
    if (!normalized) throw refuse("Choose a PixAI edit first.");
    const needsMask = normalized.kind === "inpaint" || normalized.kind === "outpaint";
    // Reference pictures have no base image of their own; a painted edit cannot run without one.
    if (normalized.kind !== "toolbox" && normalized.kind !== "references" && !normalized.base) throw refuse("Choose the image for PixAI to edit.");
    if (needsMask && (!normalized.mask || !normalized.masked)) throw refuse("PixAI needs the mask and the masked image together. Paint the area again.");
    const uploaded = new Map();
    const resolve = async (image) => {
        if (!image) return undefined;
        if (image.mediaId) return image;
        if (typeof readSource !== "function") throw refuse("A PixAI edit image has neither an upload nor a file to upload.");
        if (uploaded.has(image.source)) return { ...image, mediaId: uploaded.get(image.source) };
        const { bytes, mime } = await readSource(image.source);
        const media = await uploadPixaiImage({ apiKey, bytes, mime, fetchImpl, signal, createError });
        uploaded.set(image.source, media.id);
        return { ...image, mediaId: media.id, width: image.width || media.width, height: image.height || media.height };
    };
    const images = [];
    for (const entry of normalized.images || []) images.push(await resolve(entry));
    return {
        ...normalized,
        images,
        base: await resolve(normalized.base),
        mask: await resolve(normalized.mask),
        masked: await resolve(normalized.masked),
        subject: await resolve(normalized.subject),
        reference: await resolve(normalized.reference),
    };
}

function toPixaiBytes(bytes) {
    if (bytes instanceof Uint8Array) return bytes;
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (typeof bytes !== "string") return null;
    try {
        return decodePixaiDataUrl(bytes.startsWith("data:") ? bytes : `data:image/png;base64,${bytes}`)?.bytes || null;
    } catch {
        return null;
    }
}

function authHeaders(apiKey) {
    return { Authorization: `Bearer ${String(apiKey || "").trim()}` };
}

async function pixaiFetch(fetchImpl, url, init, signal, { transient = true, createError = defaultCreateError } = {}) {
    try {
        return await fetchImpl(url, init);
    } catch (error) {
        if (signal?.aborted) throw error;
        // The upload address is presigned, so it is a credential of its own: it never reaches an error,
        // not even as the cause of a dropped connection. Only api.pixai.art calls keep their cause.
        const options = String(url).startsWith(PIXAI_API_BASE) ? { cause: error } : undefined;
        const failure = Object.assign(createError(uiText("PixAI could not be reached."), "QIG_PROVIDER_ERROR"), options);
        failure.retryAfterMs = 1500;
        if (transient) failure.pixaiTransient = true;
        throw failure;
    }
}

function transientFailure(response, createError) {
    if (!response || !isTransientProviderStatus(response.status)) return null;
    return Object.assign(createError(`PixAI answered ${response.status}`, "QIG_PROVIDER_ERROR"), { pixaiTransient: true, retryAfterMs: getRetryAfterMs(response, 1500) });
}

/** Runs a free step again on a busy answer or a dropped connection. Never used for task submission. */
async function retryPixaiFreeStep(step, { wait = abortableSleep, signal, attempts = PIXAI_FREE_STEP_ATTEMPTS, createError = defaultCreateError } = {}) {
    for (let attempt = 1; ; attempt++) {
        let failure = null;
        try {
            return await step();
        } catch (error) {
            failure = error;
        }
        if (!failure?.pixaiTransient || attempt >= attempts) throw failure;
        await wait(Math.min(8000, failure.retryAfterMs * attempt), signal);
    }
}

async function describePixaiEditResponse(response, caption) {
    const { data, message } = await readProviderErrorResponse(response);
        // PixAI's own codes mix cases, as in CreationFailed, so any plain identifier is shown.
        const code = typeof data?.code === "string" && /^[A-Za-z0-9_-]{2,64}$/.test(data.code) ? data.code : "";
    const label = code ? `${response.status} ${code}` : String(response.status);
    const detail = message && message !== code ? message : (response.statusText || "no detail");
    return formatLocaleSlots(response.status === 401 ? uiText("PixAI rejected the API key (${0}): ${1}") : caption, label, detail);
}

async function readJson(response, createError) {
    try {
        return JSON.parse(await readResponseText(response, 1024 * 1024));
    } catch {
        throw createError("PixAI returned a response that is not valid JSON", "QIG_PROVIDER_ERROR");
    }
}

function isUploadAddress(value) {
    try {
        return new URL(String(value ?? "")).protocol === "https:";
    } catch {
        return false;
    }
}

async function requestUploadUrl(apiKey, isEphemeral, fetchImpl, signal, createError) {
    // The first-party sample sends an empty object; ephemeral uploads opt in explicitly.
    const response = await pixaiFetch(fetchImpl, PIXAI_UPLOAD_URL_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(apiKey) },
        body: JSON.stringify(isEphemeral ? { isEphemeral: true } : {}),
        redirect: "error",
        signal,
    }, signal, { createError });
    if (!response.ok) {
        throw transientFailure(response, createError)
            || createError(await describePixaiEditResponse(response, uiText("PixAI could not start the upload (${0}): ${1}")), "QIG_PROVIDER_ERROR");
    }
    const ticket = await readJson(response, createError);
    return {
        uploadUrl: typeof ticket?.uploadUrl === "string" ? ticket.uploadUrl.trim() : "",
        externalId: typeof ticket?.externalId === "string" ? ticket.externalId.trim() : "",
    };
}

async function putUploadBytes(uploadUrl, mime, bytes, fetchImpl, signal, createError) {
    // The presigned address carries its own grant in the query string: the API key must never go with it,
    // and the address itself stays out of every error message.
    const response = await pixaiFetch(fetchImpl, uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": mime },
        body: bytes,
        redirect: "error",
        signal,
    }, signal, { createError });
    if (response.ok) return;
    throw transientFailure(response, createError)
        || createError(formatLocaleSlots(uiText("PixAI could not take the upload (${0})."), String(response.status)), "QIG_PROVIDER_ERROR");
}

async function registerUpload(apiKey, externalId, isEphemeral, fetchImpl, signal, createError) {
    const response = await pixaiFetch(fetchImpl, PIXAI_REGISTER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(apiKey) },
        body: JSON.stringify(isEphemeral ? { externalId, isEphemeral: true } : { externalId }),
        redirect: "error",
        signal,
    }, signal, { createError });
    if (!response.ok) {
        throw transientFailure(response, createError)
            || createError(await describePixaiEditResponse(response, uiText("PixAI could not register the upload (${0}): ${1}")), "QIG_PROVIDER_ERROR");
    }
    const media = await readJson(response, createError);
    const id = typeof media?.id === "string" ? media.id.trim() : (Number.isSafeInteger(media?.id) ? String(media.id) : "");
    if (!isValidPixaiMediaId(id)) throw createError(uiText("PixAI did not return a media ID for the upload."), "QIG_PROVIDER_ERROR");
    return { id, width: Number(media.width) || 0, height: Number(media.height) || 0 };
}

/**
 * Upload one image: ask for an upload address, PUT the bytes there with their real Content-Type and no API key,
 * then register it. Each step is free and retries on a busy answer. Returns the media ID.
 */
export async function uploadPixaiImage({
    apiKey,
    bytes,
    mime,
    fetchImpl = globalThis.fetch,
    signal,
    createError = defaultCreateError,
    isEphemeral = false,
    wait = abortableSleep,
} = {}) {
    if (!PIXAI_UPLOAD_MIMES.includes(mime)) throw createError(uiText("PixAI takes PNG, JPEG, WebP or GIF images."), "QIG_INVALID_INPUT");
    const payload = toPixaiBytes(bytes);
    const size = payload ? parsePixaiImageDimensions(payload) : null;
    if (!size) throw createError(uiText("PixAI could not read the image to upload."), "QIG_INVALID_INPUT");
    if (!String(apiKey || "").trim()) throw createError(uiText("PixAI needs an API key to upload images."), "QIG_INVALID_INPUT");
    const ticket = await retryPixaiFreeStep(() => requestUploadUrl(apiKey, isEphemeral, fetchImpl, signal, createError), { wait, signal, createError });
    if (!isUploadAddress(ticket.uploadUrl)) throw createError(uiText("PixAI returned an upload address that is not a secure web address."), "QIG_PROVIDER_ERROR");
    if (!ticket.externalId) throw createError(uiText("PixAI did not return an upload ID."), "QIG_PROVIDER_ERROR");
    await retryPixaiFreeStep(() => putUploadBytes(ticket.uploadUrl, mime, payload, fetchImpl, signal, createError), { wait, signal, createError });
    const media = await retryPixaiFreeStep(() => registerUpload(apiKey, ticket.externalId, isEphemeral, fetchImpl, signal, createError), { wait, signal, createError });
    return { ...media, width: media.width || size.width, height: media.height || size.height, externalId: ticket.externalId };
}

/** One paid submission. Never retried: a second try would be a second charge, so its failure is never marked transient. */
export async function createPixaiEditTask({ url = PIXAI_CREATE_URL, body, apiKey, fetchImpl = globalThis.fetch, signal, createError = defaultCreateError } = {}) {
    const response = await pixaiFetch(fetchImpl, url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(apiKey) },
        body: JSON.stringify(body),
        redirect: "error",
        signal,
    }, signal, { transient: false, createError });
    if (!response.ok) {
        throw createError(await describePixaiEditResponse(response, uiText("PixAI image request failed (${0}): ${1}")), "QIG_PROVIDER_ERROR");
    }
    const task = await readJson(response, createError);
    const id = typeof task?.id === "string" ? task.id.trim() : (Number.isSafeInteger(task?.id) ? String(task.id) : "");
    if (!isValidPixaiTaskId(id)) throw createError("PixAI did not return a task ID", "QIG_PROVIDER_ERROR");
    return id;
}

// ----- constraints -----

function positiveInteger(value, fallback) {
    const numeric = Number(value);
    return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : fallback;
}

function normalizeLimits(constraints) {
    const source = constraints && typeof constraints === "object" ? constraints : {};
    const minWidth = positiveInteger(source.minWidth, PIXAI_INPAINT_CONSTRAINTS.minWidth);
    const minHeight = positiveInteger(source.minHeight, PIXAI_INPAINT_CONSTRAINTS.minHeight);
    return {
        minWidth,
        maxWidth: Math.max(positiveInteger(source.maxWidth, PIXAI_INPAINT_CONSTRAINTS.maxWidth), minWidth),
        minHeight,
        maxHeight: Math.max(positiveInteger(source.maxHeight, PIXAI_INPAINT_CONSTRAINTS.maxHeight), minHeight),
        maxPixels: positiveInteger(source.maxPixels, PIXAI_INPAINT_CONSTRAINTS.maxPixels),
        dimensionStep: positiveInteger(source.dimensionStep, PIXAI_INPAINT_CONSTRAINTS.dimensionStep),
    };
}

/** Normalise the constraints payload; an unknown preset (null fields) falls back to the published limits. */
export function parsePixaiInpaintConstraints(payload) {
    const presets = payload?.sdeditPresets && typeof payload.sdeditPresets === "object" ? Object.keys(payload.sdeditPresets) : [...PIXAI_SDEDIT_PRESETS];
    const defaultPreset = typeof payload?.defaultSdeditPreset === "string" && payload.defaultSdeditPreset ? payload.defaultSdeditPreset : PIXAI_DEFAULT_SDEDIT_PRESET;
    return {
        modelPreset: typeof payload?.modelPreset === "string" ? payload.modelPreset : PIXAI_INPAINT_PRESET,
        constraints: normalizeLimits(payload?.constraints),
        sdeditPresets: presets.length ? presets : [...PIXAI_SDEDIT_PRESETS],
        defaultSdeditPreset: defaultPreset,
    };
}

/** A per-preset cache for the free constraints lookup. Pass the same Map to reuse an answer for an hour. */
export function createPixaiConstraintsCache() {
    return new Map();
}

/**
 * Read the inpaint preset's limits and redraw preset names. No API key, no cost, retried on a busy answer.
 * When PixAI cannot be reached the published limits are used and `source` says so.
 */
export async function fetchPixaiInpaintConstraints({
    fetchImpl = globalThis.fetch,
    signal,
    cache = null,
    preset = PIXAI_INPAINT_PRESET,
    ttlMs = PIXAI_CONSTRAINTS_CACHE_MS,
    now = Date.now,
    wait = abortableSleep,
    createError = defaultCreateError,
} = {}) {
    const cached = cache?.get(preset);
    if (cached && cached.expiresAt > now()) return cached.value;
    let value;
    try {
        const payload = await retryPixaiFreeStep(async () => {
            const response = await pixaiFetch(fetchImpl, `${PIXAI_INPAINT_CONSTRAINTS_URL}?modelPreset=${encodeURIComponent(preset)}`, {
                method: "GET",
                redirect: "error",
                signal,
            }, signal);
            if (!response.ok) throw transientFailure(response, createError) || Object.assign(new Error(`PixAI constraints answered ${response.status}`), { pixaiTransient: false });
            return response.json();
        }, { wait, signal, createError });
        value = { ...parsePixaiInpaintConstraints(payload), source: "pixai" };
    } catch (error) {
        if (signal?.aborted) throw error;
        value = { ...parsePixaiInpaintConstraints(null), source: "fallback" };
    }
    cache?.set(preset, { value, expiresAt: now() + ttlMs });
    return value;
}

// ----- sizes -----

function fitsPixaiLimits(width, height, limits) {
    return width >= limits.minWidth && width <= limits.maxWidth
        && height >= limits.minHeight && height <= limits.maxHeight
        && width * height <= limits.maxPixels;
}

/** The factor that brings a picture inside the limits: below 1 shrinks a large one, above 1 grows a small one. */
function pixaiFitScale(width, height, limits) {
    const shrink = Math.min(limits.maxWidth / width, limits.maxHeight / height, Math.sqrt(limits.maxPixels / (width * height)));
    const grow = Math.max(limits.minWidth / width, limits.minHeight / height);
    return shrink < 1 ? shrink : Math.max(1, grow);
}

function snapPixaiSize(width, height, limits) {
    const snap = (value, min, max) => Math.min(max, Math.max(min, Math.round(value / limits.dimensionStep) * limits.dimensionStep));
    let outWidth = snap(width, limits.minWidth, limits.maxWidth);
    let outHeight = snap(height, limits.minHeight, limits.maxHeight);
    for (let guard = 0; outWidth * outHeight > limits.maxPixels && guard < 64; guard++) {
        const factor = Math.sqrt(limits.maxPixels / (outWidth * outHeight));
        outWidth = snap(outWidth * factor, limits.minWidth, limits.maxWidth);
        outHeight = snap(outHeight * factor, limits.minHeight, limits.maxHeight);
        if (outWidth === limits.minWidth && outHeight === limits.minHeight) break;
    }
    return { width: outWidth, height: outHeight };
}

/**
 * Fit a picture to the preset's limits. A size inside the limits is kept exactly as it is: PixAI's own
 * sample sends an 848 x 1280 picture, which is not a step multiple, so the step only applies once a picture
 * has to be resized. A large picture shrinks, a small one grows, and the result is rounded to the step.
 */
export function normalizePixaiInpaintSize(width, height, constraints = PIXAI_INPAINT_CONSTRAINTS) {
    const limits = normalizeLimits(constraints);
    const wantedWidth = Math.max(1, Math.round(Number(width) || 1));
    const wantedHeight = Math.max(1, Math.round(Number(height) || 1));
    if (fitsPixaiLimits(wantedWidth, wantedHeight, limits)) return { width: wantedWidth, height: wantedHeight, changed: false };
    const scale = pixaiFitScale(wantedWidth, wantedHeight, limits);
    return { ...snapPixaiSize(wantedWidth * scale, wantedHeight * scale, limits), changed: true };
}

/**
 * Plan an outpaint canvas. The original keeps its pixels while the canvas fits the limits; a canvas that
 * would be too large shrinks the picture and its padding together, and one that would be too small grows
 * them. The canvas rounds up to the preset's step, so any extra pixel lands in the new area on the right and
 * bottom. The result says where the original sits on the canvas and at what size.
 */
export function planPixaiOutpaintCanvas(baseWidth, baseHeight, pad, constraints = PIXAI_INPAINT_CONSTRAINTS) {
    const limits = normalizeLimits(constraints);
    const padOf = value => Math.max(0, Math.round(Number(value) || 0));
    const padLeft = padOf(pad?.left);
    const padTop = padOf(pad?.top);
    const padRight = padOf(pad?.right);
    const padBottom = padOf(pad?.bottom);
    const originalWidth = Math.max(1, Math.round(Number(baseWidth) || 1));
    const originalHeight = Math.max(1, Math.round(Number(baseHeight) || 1));
    const scale = pixaiFitScale(originalWidth + padLeft + padRight, originalHeight + padTop + padBottom, limits);
    const scaledBaseWidth = Math.max(1, Math.round(originalWidth * scale));
    const scaledBaseHeight = Math.max(1, Math.round(originalHeight * scale));
    const left = Math.round(padLeft * scale);
    const top = Math.round(padTop * scale);
    const ceil = (value, min, max) => Math.min(max, Math.max(min, Math.ceil(value / limits.dimensionStep) * limits.dimensionStep));
    let width = ceil(left + scaledBaseWidth + Math.round(padRight * scale), limits.minWidth, limits.maxWidth);
    let height = ceil(top + scaledBaseHeight + Math.round(padBottom * scale), limits.minHeight, limits.maxHeight);
    if (width * height > limits.maxPixels) ({ width, height } = snapPixaiSize(width, height, limits));
    return {
        width,
        height,
        left,
        top,
        baseWidth: Math.min(scaledBaseWidth, width - left),
        baseHeight: Math.min(scaledBaseHeight, height - top),
        scale,
        rescaled: scale !== 1,
    };
}
