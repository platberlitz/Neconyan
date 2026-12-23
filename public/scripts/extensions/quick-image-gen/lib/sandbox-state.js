import { uiText } from "../../../ui-text.js";

export const SANDBOX_DRAFT_VERSION = 1;
export const SANDBOX_TABS = Object.freeze(["settings", "images", "variations", "queue", "recent"]);
export const SANDBOX_AXIS_KINDS = Object.freeze(["none", "prompt", "configuration", "steps", "cfgScale", "sampler", "seed", "size"]);

const MAX_PROMPT_LENGTH = 100_000;
const MAX_SHORT_TEXT_LENGTH = 4_000;

const number = (min, max, integer = true) => value => {
    if (value === "" || value === null || typeof value === "boolean") return undefined;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return undefined;
    const clamped = Math.max(min, Math.min(max, parsed));
    return integer ? Math.round(clamped) : clamped;
};
const flag = value => (typeof value === "boolean" ? value : undefined);
const text = maxLength => value => (typeof value === "string" ? value.slice(0, maxLength) : undefined);
const name = value => (typeof value === "string" && value.trim() ? value.trim().slice(0, 512) : undefined);

// The only values a Sandbox draft may change for a run. Keys and addresses are never among them.
// "model", "extraInstructions" and "strength" stand for a different setting in each service.
const OVERRIDE_NORMALIZERS = Object.freeze({
    provider: name,
    model: name,
    style: name,
    width: number(256, 2048),
    height: number(256, 2048),
    steps: number(1, 150),
    cfgScale: number(0, 30, false),
    sampler: name,
    seed: number(-1, 4294967295),
    batchCount: number(1, 10),
    sequentialSeeds: flag,
    appendQuality: flag,
    extraInstructions: text(MAX_SHORT_TEXT_LENGTH),
    strength: number(0, 1, false),
    saveToServer: flag,
});

export const SANDBOX_OVERRIDE_KEYS = Object.freeze(Object.keys(OVERRIDE_NORMALIZERS));

export const SANDBOX_IMAGE_LIST_KEYS = Object.freeze([
    "proxyRefImages", "customApiRefImages", "pixaiRefImages", "nanobananaRefImages", "nanogptRefImages", "kieRefImages",
]);

const FORCED_RUN_SETTINGS = Object.freeze({
    autoInsert: false,
    useLastMessage: false,
    useLLMPrompt: false,
    twoStepPrompt: false,
    reviewBeforeGenerate: false,
    enableParagraphPicker: false,
});

const VIRTUAL_KEYS = Object.freeze(["model", "extraInstructions", "strength"]);
const PROXY_KEYS = Object.freeze({ steps: "proxySteps", cfgScale: "proxyCfg", sampler: "proxySampler", seed: "proxySeed" });
const EXTRA_INSTRUCTION_KEYS = Object.freeze({ nanobanana: "nanobananaExtraInstructions", proxy: "proxyExtraInstructions" });
const STRENGTH_KEYS = Object.freeze({ local: "localDenoise", nanogpt: "nanogptStrength" });

// Maps a Sandbox value to the setting the service reads, or null when it has none.
export function getSandboxSettingKey(key, provider, modelKey = null) {
    if (key === "model") return modelKey;
    if (key === "extraInstructions") return EXTRA_INSTRUCTION_KEYS[provider] || null;
    if (key === "strength") return STRENGTH_KEYS[provider] || null;
    if (provider === "proxy" && Object.hasOwn(PROXY_KEYS, key)) return PROXY_KEYS[key];
    return SANDBOX_OVERRIDE_KEYS.includes(key) ? key : null;
}

export function normalizeSandboxOverrides(value) {
    const result = {};
    if (!value || typeof value !== "object") return result;
    for (const key of SANDBOX_OVERRIDE_KEYS) {
        if (!Object.hasOwn(value, key)) continue;
        const normalized = OVERRIDE_NORMALIZERS[key](value[key]);
        if (normalized !== undefined) result[key] = normalized;
    }
    return result;
}

export function createSandboxDraft() {
    return {
        version: SANDBOX_DRAFT_VERSION,
        prompt: "",
        negative: "",
        configurationId: "",
        overrides: {},
        addToGallery: true,
        tab: "settings",
        open: { negative: false, fine: false, more: false, ai: false, tips: false },
        axes: [{ kind: "none", values: "" }, { kind: "none", values: "" }],
        aiRequest: "",
        aiStyle: "tags",
    };
}

export function normalizeSandboxDraft(value) {
    const draft = createSandboxDraft();
    if (!value || typeof value !== "object" || value.version !== SANDBOX_DRAFT_VERSION) return draft;
    draft.prompt = text(MAX_PROMPT_LENGTH)(value.prompt) ?? "";
    draft.negative = text(MAX_PROMPT_LENGTH)(value.negative) ?? "";
    draft.configurationId = name(value.configurationId) ?? "";
    draft.overrides = normalizeSandboxOverrides(value.overrides);
    draft.addToGallery = value.addToGallery !== false;
    if (SANDBOX_TABS.includes(value.tab)) draft.tab = value.tab;
    for (const key of Object.keys(draft.open)) draft.open[key] = value.open?.[key] === true;
    draft.axes = draft.axes.map((axis, index) => {
        const saved = value.axes?.[index];
        return {
            kind: SANDBOX_AXIS_KINDS.includes(saved?.kind) ? saved.kind : axis.kind,
            values: text(MAX_PROMPT_LENGTH)(saved?.values) ?? "",
        };
    });
    draft.aiRequest = text(MAX_SHORT_TEXT_LENGTH)(value.aiRequest) ?? "";
    draft.aiStyle = value.aiStyle === "natural" ? "natural" : "tags";
    return draft;
}

export function loadSandboxDraft(storage, key) {
    if (!key) return createSandboxDraft();
    try {
        return normalizeSandboxDraft(JSON.parse(storage.getItem(key) || "null"));
    } catch {
        return createSandboxDraft();
    }
}

export function persistSandboxDraft(storage, key, draft) {
    if (!key) return false;
    try {
        storage.setItem(key, JSON.stringify(normalizeSandboxDraft(draft)));
        return true;
    } catch {
        return false;
    }
}

// A run uses only the pictures in the Sandbox's own tray, so saved reference pictures are dropped
// before the settings are copied.
export function withoutReferenceImages(settings) {
    const copy = { ...settings, localRefImage: "" };
    for (const key of SANDBOX_IMAGE_LIST_KEYS) copy[key] = [];
    return copy;
}

// Writes the Sandbox's values into "settings" and returns it.
export function applySandboxOverrides(settings, overrides, getModelKey = () => null) {
    const values = normalizeSandboxOverrides(overrides);
    if (values.provider) settings.provider = values.provider;
    const modelKey = getModelKey(settings.provider, settings);
    for (const [key, value] of Object.entries(values)) {
        const settingKey = getSandboxSettingKey(key, settings.provider, modelKey);
        if (settingKey) settings[settingKey] = value;
    }
    return settings;
}

// Settings for one run. "base" is changed and returned, so callers pass a copy, never the live
// settings.
export function buildSandboxSettings({ base, overrides, getModelKey = () => null, prompt = "", negative = "" }) {
    applySandboxOverrides(base, overrides, getModelKey);
    return Object.assign(base, FORCED_RUN_SETTINGS, { prompt, negativePrompt: negative });
}

// Reads the values the page shows back out of a set of settings.
export function readSandboxValues(settings, getModelKey = () => null) {
    const modelKey = getModelKey(settings.provider, settings);
    const values = {};
    for (const key of SANDBOX_OVERRIDE_KEYS) {
        const settingKey = getSandboxSettingKey(key, settings.provider, modelKey);
        if (!settingKey) continue;
        const fallback = settingKey !== key && !VIRTUAL_KEYS.includes(key) ? settings[key] : undefined;
        values[key] = settings[settingKey] ?? fallback;
    }
    return values;
}

export function listIgnoredControls(capabilities, supportsNegative) {
    return [
        capabilities.steps === false && uiText("Steps"),
        capabilities.cfgScale === false && uiText("CFG"),
        capabilities.sampler === false && uiText("Sampler"),
        capabilities.seed === false && uiText("Seed"),
        !supportsNegative && uiText("Negative prompt"),
    ].filter(Boolean);
}

// A saved picture's prompt already contains its style and quality tags, so both are switched off.
export function draftFromEntry(entry) {
    const metadata = entry?.metadataSettings || {};
    return {
        prompt: String(entry?.prompt || ""),
        negative: String(entry?.negative || ""),
        configurationId: "",
        overrides: normalizeSandboxOverrides({
            provider: metadata.provider || entry?.provider,
            model: metadata.model,
            width: metadata.width,
            height: metadata.height,
            steps: metadata.steps,
            cfgScale: metadata.cfgScale,
            sampler: metadata.sampler,
            seed: metadata.seed,
            style: "none",
            appendQuality: false,
            batchCount: 1,
        }),
    };
}
