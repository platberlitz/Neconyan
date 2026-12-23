// Kie.ai (https://docs.kie.ai) request building, task polling and output checks,
// shared by the browser provider and the server job route.
import { abortableSleep, getRetryAfterMs, isTransientProviderStatus, isTrustedProviderOutputUrl } from "./hosted-provider.js";
import { normalizeImageSource, readResponseText } from "./security.js";
import { formatLocaleSlots } from "../../../localization-format.js";
import { uiText } from "../../../ui-text.js";

export const KIE_API_BASE = "https://api.kie.ai/api/v1";
export const KIE_CREATE_URL = `${KIE_API_BASE}/jobs/createTask`;
export const KIE_UPLOAD_URL = "https://kieai.redpandaai.co/api/file-base64-upload";
export const KIE_DEFAULT_MODEL = "google/nano-banana";
export const KIE_RESOLUTIONS = Object.freeze(["1K", "2K", "4K"]);
export const KIE_OUTPUT_FORMATS = Object.freeze(["png", "jpeg"]);
export const KIE_QUALITIES = Object.freeze(["standard", "high"]);

const COMMON_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"];
const GOOGLE_RATIOS = [...COMMON_RATIOS, "5:4", "4:5", "21:9"];
const IMAGEN_RATIOS = ["1:1", "16:9", "9:16", "3:4", "4:3"];
const WAN_RATIOS = ["1:1", "16:9", "4:3", "21:9", "3:4", "9:16", "8:1", "1:8"];
const SIZE_PRESETS = {
    "1:1": "square_hd", "3:4": "portrait_4_3", "9:16": "portrait_16_9", "4:3": "landscape_4_3", "16:9": "landscape_16_9",
};
const PNG_JPEG = { png: "png", jpeg: "jpeg" };
const PNG_JPG = { png: "png", jpeg: "jpg" };

// Every model names its fields differently and lists its own accepted values, so only documented fields are sent.
// `ratioField` holds the shape, `references.field` the input images, `fixed` fields keep each task to one image.
const MODELS = [
    { id: "google/nano-banana", name: "Nano Banana", group: "Google", ratios: GOOGLE_RATIOS, formats: PNG_JPEG },
    { id: "nano-banana-2", name: "Nano Banana 2", group: "Google", ratios: [...GOOGLE_RATIOS, "1:4", "4:1", "1:8", "8:1"],
        resolutions: ["1K", "2K", "4K"], formats: PNG_JPG, references: { field: "image_input", max: 10, sendEmpty: true } },
    { id: "nano-banana-pro", name: "Nano Banana Pro", group: "Google", ratios: GOOGLE_RATIOS,
        resolutions: ["1K", "2K", "4K"], formats: PNG_JPG, references: { field: "image_input", max: 8 } },
    { id: "google/nano-banana-edit", name: "Nano Banana Edit", group: "Google", ratios: GOOGLE_RATIOS, formats: PNG_JPEG,
        references: { field: "image_urls", max: 10, required: true } },
    { id: "google/imagen4-fast", name: "Imagen 4 Fast", group: "Google", ratios: IMAGEN_RATIOS, promptLimit: 5000,
        negativeLimit: 5000, seed: "number" },
    { id: "google/imagen4", name: "Imagen 4", group: "Google", ratios: IMAGEN_RATIOS, promptLimit: 5000,
        negativeLimit: 5000, seed: "string" },
    { id: "google/imagen4-ultra", name: "Imagen 4 Ultra", group: "Google", ratios: IMAGEN_RATIOS, promptLimit: 5000,
        negativeLimit: 5000, seed: "string" },
    { id: "flux-2/pro-text-to-image", name: "FLUX.2 Pro", group: "FLUX", ratios: COMMON_RATIOS, resolutions: ["1K", "2K"], promptLimit: 5000 },
    { id: "flux-2/flex-text-to-image", name: "FLUX.2 Flex", group: "FLUX", ratios: COMMON_RATIOS, resolutions: ["1K", "2K"], promptLimit: 5000 },
    { id: "4o-image-api", name: "GPT-4o Image", group: "OpenAI", ratioField: "size", ratios: ["1:1", "3:2", "2:3"],
        references: { field: "files_url", max: 5 } },
    { id: "gpt-image/1.5-text-to-image", name: "GPT Image 1.5", group: "OpenAI", ratios: ["1:1", "2:3", "3:2"],
        qualities: { standard: "medium", high: "high" } },
    { id: "gpt-image-2-text-to-image", name: "GPT Image 2", group: "OpenAI", ratios: [...COMMON_RATIOS, "21:9"], resolutions: ["1K", "2K", "4K"] },
    { id: "gpt-image-2-image-to-image", name: "GPT Image 2 Edit", group: "OpenAI", ratios: [...COMMON_RATIOS, "21:9"],
        resolutions: ["1K", "2K", "4K"], references: { field: "input_urls", max: 16, required: true } },
    { id: "wan/2-7-image", name: "Wan 2.7", group: "Wan", ratios: WAN_RATIOS, resolutions: ["1K", "2K"], promptLimit: 5000,
        seed: "number", seedMax: 2147483647, references: { field: "input_urls", max: 9, replacesRatio: true }, fixed: { n: 1 } },
    { id: "wan/2-7-image-pro", name: "Wan 2.7 Pro", group: "Wan", ratios: WAN_RATIOS, resolutions: ["1K", "2K", "4K"], promptLimit: 5000,
        seed: "number", seedMax: 2147483647, references: { field: "input_urls", max: 9, replacesRatio: true, resolutions: ["1K", "2K"] }, fixed: { n: 1 } },
    { id: "seedream/4.5-text-to-image", name: "Seedream 4.5", group: "Other", ratios: [...COMMON_RATIOS, "21:9"], promptLimit: 3000,
        qualities: { standard: "basic", high: "high" } },
    { id: "z-image", name: "Z-Image", group: "Other", ratios: ["1:1", "4:3", "3:4", "16:9", "9:16"], promptLimit: 1000 },
    { id: "grok-imagine/text-to-image", name: "Grok Imagine", group: "Other", ratios: ["1:1", "3:2", "2:3", "16:9", "9:16"] },
    { id: "qwen/text-to-image", name: "Qwen Image", group: "Other", ratioField: "image_size", ratios: SIZE_PRESETS, formats: PNG_JPEG,
        promptLimit: 5000, negativeLimit: 500, seed: "number" },
    { id: "qwen2/text-to-image", name: "Qwen Image 2.0", group: "Other", ratioField: "image_size", ratios: ["1:1", "3:4", "4:3", "9:16", "16:9"],
        formats: PNG_JPEG, promptLimit: 5000, seed: "number" },
    { id: "qwen2/image-edit", name: "Qwen Image 2.0 Edit", group: "Other", ratioField: "image_size", ratios: [...COMMON_RATIOS, "21:9"],
        formats: PNG_JPEG, promptLimit: 800, references: { field: "image_url", max: 3, required: true } },
    { id: "ideogram/character", name: "Ideogram Character", group: "Other", ratioField: "image_size", ratios: SIZE_PRESETS, promptLimit: 5000,
        negativeLimit: 5000, seed: "number", references: { field: "reference_image_urls", max: 1, required: true }, fixed: { num_images: "1" } },
    { id: "topaz/image-upscale", name: "Topaz Upscale (2x)", group: "Image tools", tool: true,
        references: { field: "image_url", max: 1, required: true, single: true }, fixed: { upscale_factor: "2" } },
    { id: "recraft/crisp-upscale", name: "Recraft Crisp Upscale", group: "Image tools", tool: true,
        references: { field: "image", max: 1, required: true, single: true } },
    { id: "recraft/remove-background", name: "Recraft Remove Background", group: "Image tools", tool: true,
        references: { field: "image", max: 1, required: true, single: true } },
];

function freeze(value) {
    if (value && typeof value === "object") Object.values(value).forEach(freeze);
    return Object.freeze(value);
}

export const KIE_MODELS = freeze(MODELS);

const MAX_EARLY_NOT_FOUND_POLLS = 10;
const MAX_LOST_POLLS = 5;
const MIN_POLL_DELAY_MS = 2500;
const MAX_POLL_DELAY_MS = 6000;

/** The model's own description, or null for an ID this list does not know. Blank means the default. */
export function getKieModel(value) {
    const id = String(value ?? "").trim() || KIE_DEFAULT_MODEL;
    return KIE_MODELS.find(model => model.id === id) || null;
}

export function getKieModelName(value) {
    return getKieModel(value)?.name || "";
}

/** How many input images the model takes; 0 for text-only models. */
export function getKieReferenceLimit(value) {
    return getKieModel(value)?.references?.max || 0;
}

function pick(list, value, fallback) {
    return list.includes(value) ? value : fallback;
}

/** The accepted aspect ratio nearest to the requested width and height. */
export function getKieAspectRatio(model, width, height) {
    const ratios = Array.isArray(model?.ratios) ? model.ratios : Object.keys(model?.ratios || {});
    const target = Math.log((Number(width) || 1024) / (Number(height) || 1024));
    const distance = ratio => {
        const [w, h] = ratio.split(":").map(Number);
        return Math.abs(target - Math.log(w / h));
    };
    return ratios.reduce((best, ratio) => (best && distance(best) <= distance(ratio) ? best : ratio), "");
}

function limitText(value, limit) {
    const characters = Array.from(String(value ?? ""));
    return limit && characters.length > limit ? characters.slice(0, limit).join("") : characters.join("");
}

/**
 * The createTask body for one image, plus the parameters it is really made with.
 * `referenceUrls` are addresses Kie.ai can read, in order.
 */
export function buildKieImageRequest({
    model: modelId, prompt, negative = "", width, height, resolution, outputFormat, quality, seed, referenceUrls = [],
} = {}) {
    const model = getKieModel(modelId);
    if (!model) throw new Error(uiText("Choose a Kie.ai model from the list in Quick Image Gen settings."));
    const references = model.references;
    if (references?.required && !referenceUrls.length) {
        throw new Error(formatLocaleSlots(uiText("${0} needs an input image. Add a reference image first."), model.name));
    }
    if (referenceUrls.length && !references) {
        throw new Error(formatLocaleSlots(uiText("${0} does not take reference images. Remove them or choose another Kie.ai model."), model.name));
    }
    if (referenceUrls.length > (references?.max || 0)) {
        throw new Error(formatLocaleSlots(uiText("${0} takes at most ${1} reference images."), model.name, references.max));
    }
    const input = { ...model.fixed };
    const effectiveParameters = {
        model: model.id, width: undefined, height: undefined, steps: undefined, cfgScale: undefined, sampler: undefined, seed: undefined,
    };
    if (!model.tool) {
        input.prompt = limitText(prompt, model.promptLimit);
        if (!input.prompt.trim()) throw new Error(uiText("Kie.ai needs a prompt"));
    }
    const finalNegative = model.negativeLimit ? limitText(negative, model.negativeLimit) : "";
    if (finalNegative.trim()) input.negative_prompt = finalNegative;
    if (model.ratios && !(references?.replacesRatio && referenceUrls.length)) {
        const ratio = getKieAspectRatio(model, width, height);
        input[model.ratioField || "aspect_ratio"] = Array.isArray(model.ratios) ? ratio : model.ratios[ratio];
        effectiveParameters.aspectRatio = ratio;
    }
    if (model.resolutions) {
        const accepted = referenceUrls.length && references?.resolutions || model.resolutions;
        input.resolution = pick(accepted, resolution, resolution === "4K" ? accepted.at(-1) : accepted[0]);
        effectiveParameters.imageSize = input.resolution;
    }
    if (model.formats) input.output_format = model.formats[pick(KIE_OUTPUT_FORMATS, outputFormat, "png")];
    if (model.qualities) input.quality = model.qualities[pick(KIE_QUALITIES, quality, "standard")];
    const numericSeed = Number(seed);
    if (model.seed && Number.isSafeInteger(numericSeed) && numericSeed >= 0) {
        const value = model.seedMax ? numericSeed % (model.seedMax + 1) : numericSeed;
        input.seed = model.seed === "string" ? String(value) : value;
        effectiveParameters.seed = value;
    }
    if (referenceUrls.length) input[references.field] = references.single ? referenceUrls[0] : [...referenceUrls];
    else if (references?.sendEmpty) input[references.field] = [];
    return { body: { model: model.id, input }, effectiveParameters };
}

/** Build the request from Quick Image Gen settings. */
export function buildKieImageRequestFromSettings(settings, prompt, negative, seed, referenceUrls = []) {
    return buildKieImageRequest({
        model: settings?.kieModel,
        prompt,
        negative,
        width: settings?.width,
        height: settings?.height,
        resolution: settings?.kieResolution,
        outputFormat: settings?.kieOutputFormat,
        quality: settings?.kieQuality,
        seed,
        referenceUrls,
    });
}

function defaultCreateError(message) {
    return new Error(message);
}

function describeKieError(code, detail) {
    const text = String(detail || "").replace(/\s+/g, " ").trim().slice(0, 500) || "no detail";
    switch (Number(code)) {
        case 401: return formatLocaleSlots(uiText("Kie.ai rejected the API key: ${0}"), text);
        case 402: return uiText("Your Kie.ai account does not have enough credits for this image.");
        case 422: return formatLocaleSlots(uiText("Kie.ai refused these settings: ${0}"), text);
        case 429: return uiText("Kie.ai is receiving too many requests from this key. Wait a moment, then try again.");
        case 455: return uiText("Kie.ai is down for maintenance. Try again later.");
        default: return formatLocaleSlots(uiText("Kie.ai request failed (${0}): ${1}"), String(code), text);
    }
}

// Kie.ai documents errors as HTTP 200 with a `code` in the body, and as HTTP statuses elsewhere. Read both.
async function readKieReply(response) {
    let data = null;
    try {
        data = JSON.parse(await readResponseText(response, 1024 * 1024));
    } catch (error) {
        if (error?.name === "AbortError" || error?.name === "TimeoutError") throw error;
    }
    const code = data && typeof data === "object" && Number.isFinite(Number(data.code)) ? Number(data.code) : null;
    return {
        code: response.ok ? code : (code && code !== 200 ? code : response.status),
        message: typeof data?.msg === "string" ? data.msg : (response.ok ? "" : response.statusText),
        data: data?.data,
    };
}

function headers(apiKey, json = false) {
    return { ...(json ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${String(apiKey || "").trim()}` };
}

export function isValidKieTaskId(id) {
    return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

/** Upload one data URL and return the address Kie.ai's models read it from. Uploads are free and last 24 hours. */
export async function uploadKieReference({ dataUrl, fileName, apiKey, fetchImpl = globalThis.fetch, signal, createError = defaultCreateError } = {}) {
    const response = await fetchImpl(KIE_UPLOAD_URL, {
        method: "POST",
        headers: headers(apiKey, true),
        body: JSON.stringify({ base64Data: dataUrl, uploadPath: "images", fileName }),
        redirect: "error",
        signal,
    });
    const reply = await readKieReply(response);
    if (reply.code !== 200) throw createError(describeKieError(reply.code ?? response.status, reply.message), "QIG_PROVIDER_ERROR");
    const url = normalizeImageSource(reply.data?.downloadUrl, { allowHttp: false, allowRelative: false, blockPrivateHosts: true });
    if (!url || !/^https:/i.test(url)) throw createError(uiText("Kie.ai did not return an address for the reference image"), "QIG_PROVIDER_ERROR");
    return url;
}

/** Submit one image task and return its ID. Never retried: each submission is paid. */
export async function createKieTask({ body, apiKey, fetchImpl = globalThis.fetch, signal, createError = defaultCreateError } = {}) {
    const response = await fetchImpl(KIE_CREATE_URL, {
        method: "POST",
        headers: headers(apiKey, true),
        body: JSON.stringify(body),
        redirect: "error",
        signal,
    });
    const reply = await readKieReply(response);
    if (reply.code !== null && reply.code !== 200) throw createError(describeKieError(reply.code, reply.message), "QIG_PROVIDER_ERROR");
    const id = typeof reply.data?.taskId === "string" ? reply.data.taskId.trim() : "";
    if (!isValidKieTaskId(id)) {
        throw createError(uiText("Kie.ai did not return a task ID. The image may still be made and charged; it was not sent again."), "QIG_PROVIDER_ERROR");
    }
    return id;
}

/** The image addresses of a finished task. */
export function getKieTaskImageUrls(task) {
    let result = task?.resultJson;
    if (typeof result === "string") {
        try { result = JSON.parse(result); } catch { result = null; }
    }
    return (Array.isArray(result?.resultUrls) ? result.resultUrls : [])
        .filter(url => typeof url === "string" && url.trim()).map(url => url.trim());
}

/**
 * Poll a task until it finishes and return the addresses of its images. The API key goes only to
 * api.kie.ai. Polling is free, so a lost reply is asked for again; the task is never submitted again.
 */
export async function pollKieTask({
    taskId, apiKey, fetchImpl = globalThis.fetch, signal, wait = abortableSleep, createError = defaultCreateError,
} = {}) {
    if (!isValidKieTaskId(taskId)) throw createError(uiText("Kie.ai did not return a task ID"), "QIG_PROVIDER_ERROR");
    let attempt = 0;
    let seenTask = false;
    let notFound = 0;
    let lost = 0;
    while (true) {
        await wait(Math.min(MAX_POLL_DELAY_MS, MIN_POLL_DELAY_MS + attempt * 250), signal);
        attempt += 1;
        let response;
        try {
            response = await fetchImpl(`${KIE_API_BASE}/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, {
                method: "GET",
                headers: headers(apiKey),
                redirect: "error",
                signal,
            });
        } catch (error) {
            if (signal?.aborted || error?.name !== "TypeError" || ++lost > MAX_LOST_POLLS) throw error;
            continue;
        }
        lost = 0;
        const reply = await readKieReply(response);
        const state = String(reply.data?.state || "").toLowerCase();
        if (state === "fail") {
            const detail = String(reply.data.failMsg || reply.message || "").replace(/\s+/g, " ").trim().slice(0, 1000);
            throw createError(detail ? formatLocaleSlots(uiText("Kie.ai image failed: ${0}"), detail) : uiText("Kie.ai image failed"), "QIG_PROVIDER_ERROR");
        }
        if (reply.code !== 200) {
            // A new task can be briefly unknown to the read side; the documentation shows 422 for that, and 404.
            if ([404, 422].includes(reply.code) && !seenTask && ++notFound <= MAX_EARLY_NOT_FOUND_POLLS) continue;
            if (reply.code === null || reply.code === 455 || (reply.code !== 505 && reply.code !== 501 && isTransientProviderStatus(reply.code))) {
                await wait(getRetryAfterMs(response), signal);
                continue;
            }
            throw createError(describeKieError(reply.code, reply.message), "QIG_PROVIDER_ERROR");
        }
        seenTask = true;
        if (state === "success") {
            const urls = getKieTaskImageUrls(reply.data);
            if (!urls.length) throw createError(uiText("Kie.ai finished without an image"), "QIG_BAD_IMAGE");
            const trusted = urls.filter(url => isTrustedProviderOutputUrl("kie", url));
            if (!trusted.length) throw createError(uiText("Kie.ai returned an image address outside its own image host"), "QIG_UNSAFE_IMAGE_URL");
            return trusted;
        }
    }
}
