import { uiText } from "../../../ui-text.js";

export const IMPORT_PROMPT_LIMIT = 50;

export const NEGATIVE_PRESETS = Object.freeze([
    { id: "quality", label: uiText("Quality"), tags: "worst quality, low quality, normal quality, lowres, blurry" },
    { id: "anatomy", label: uiText("Anatomy"), tags: "bad anatomy, bad hands, extra fingers, missing fingers, extra limbs, deformed" },
    { id: "style", label: uiText("Style"), tags: "3d, cartoon, sketch, painting, monochrome" },
    { id: "artefacts", label: uiText("Artefacts"), tags: "jpeg artifacts, watermark, signature, text, logo, cropped" },
    { id: "nsfw", label: uiText("NSFW filter"), tags: "nsfw, nude, explicit" },
]);

const TAG_LIST = [
    "1girl", "1boy", "2girls", "2boys", "solo", "couple", "group", "portrait", "upper body", "full body", "close-up", "cowboy shot",
    "from above", "from below", "from behind", "from side", "dutch angle", "wide shot", "looking at viewer", "looking away", "looking back",
    "smile", "grin", "open mouth", "closed mouth", "closed eyes", "blush", "serious", "expressionless", "crying", "laughing",
    "standing", "sitting", "lying", "kneeling", "walking", "running", "jumping", "arms crossed", "hand on hip", "holding",
    "long hair", "short hair", "medium hair", "ponytail", "twintails", "braid", "bun", "bob cut", "curly hair", "wavy hair", "straight hair",
    "black hair", "blonde hair", "brown hair", "red hair", "white hair", "silver hair", "blue hair", "pink hair", "purple hair", "green hair",
    "blue eyes", "green eyes", "brown eyes", "red eyes", "yellow eyes", "purple eyes", "heterochromia", "glasses", "freckles", "scar",
    "animal ears", "cat ears", "fox ears", "wolf ears", "tail", "wings", "horns", "halo", "elf", "pointy ears",
    "dress", "shirt", "white shirt", "hoodie", "jacket", "coat", "suit", "uniform", "school uniform", "kimono", "armor", "cloak", "cape",
    "skirt", "jeans", "shorts", "boots", "sneakers", "gloves", "scarf", "hat", "crown", "necklace", "earrings", "ribbon", "bow",
    "cat", "kitten", "dog", "wolf", "fox", "horse", "bird", "dragon", "butterfly", "fish",
    "indoors", "outdoors", "forest", "city", "street", "beach", "ocean", "mountain", "river", "lake", "desert", "field", "garden", "castle",
    "bedroom", "kitchen", "library", "cafe", "classroom", "ruins", "space", "underwater", "rooftop", "bridge", "village",
    "day", "night", "sunset", "sunrise", "dawn", "dusk", "rain", "snow", "fog", "storm", "clouds", "starry sky", "full moon",
    "spring", "summer", "autumn", "winter", "cherry blossoms", "falling leaves", "flowers", "sunflowers", "roses",
    "soft lighting", "dramatic lighting", "cinematic lighting", "natural lighting", "studio lighting", "backlighting", "rim lighting",
    "golden hour", "neon lights", "candlelight", "god rays", "lens flare", "volumetric lighting", "shadows", "silhouette",
    "depth of field", "bokeh", "blurry background", "simple background", "white background", "detailed background", "motion blur",
    "photorealistic", "realistic", "anime", "digital painting", "oil painting", "watercolor", "sketch", "line art", "ink drawing",
    "concept art", "illustration", "pixel art", "3d render", "film grain", "polaroid", "monochrome", "greyscale", "pastel colors",
    "vibrant colors", "muted colors", "high contrast", "minimalist", "surreal", "fantasy", "sci-fi", "cyberpunk", "steampunk", "gothic",
    "art nouveau", "impressionism", "masterpiece", "best quality", "highly detailed", "sharp focus", "intricate details", "absurdres",
];

export const SANDBOX_TAGS = Object.freeze([...new Set(TAG_LIST)]);

export function appendTags(text, tags) {
    const current = String(text ?? "").replace(/[\s,]+$/, "");
    const present = new Set(current.split(",").map(tag => tag.trim().toLowerCase()));
    const added = String(tags ?? "").split(",").map(tag => tag.trim())
        .filter(tag => tag && !present.has(tag.toLowerCase()) && present.add(tag.toLowerCase()));
    return [current, ...added].filter(Boolean).join(", ");
}

// The tag being typed: from the last comma, bar, bracket or line break up to the caret.
function getTypedTag(text, caret) {
    const before = text.slice(0, caret);
    const next = text[caret];
    if (next && !/[\s,|)\]}:]/.test(next)) return null;
    const start = Math.max(...[",", "\n", "|", "(", "[", "{"].map(mark => before.lastIndexOf(mark))) + 1;
    const raw = before.slice(start);
    const query = raw.trimStart();
    return query.length >= 2 && query === query.trimEnd() ? { query: query.toLowerCase(), start: caret - query.length } : null;
}

export function suggestTags(text, caret, limit = 6) {
    const typed = getTypedTag(String(text ?? ""), caret);
    if (!typed) return [];
    const starts = [];
    const contains = [];
    for (const tag of SANDBOX_TAGS) {
        if (tag === typed.query) continue;
        if (tag.startsWith(typed.query)) starts.push(tag);
        else if (tag.includes(` ${typed.query}`)) contains.push(tag);
    }
    return [...starts, ...contains].slice(0, limit);
}

export function applySuggestion(text, caret, tag) {
    const value = String(text ?? "");
    const typed = getTypedTag(value, caret);
    if (!typed) return { text: value, caret };
    const after = value.slice(caret);
    const inserted = after.trim() ? tag : `${tag}, `;
    return { text: value.slice(0, typed.start) + inserted + after, caret: typed.start + inserted.length };
}

export function parsePromptFile(text, limit = IMPORT_PROMPT_LIMIT) {
    const prompts = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/).map(line => line.trim())
        .filter(line => line && !line.startsWith("#"));
    return { prompts: prompts.slice(0, limit), skipped: Math.max(0, prompts.length - limit) };
}

export function buildSandboxPromptInstruction({ request, style = "tags" }) {
    const format = style === "natural"
        ? "Write one paragraph of plain English, 40 to 120 words, describing the subject, setting, composition, lighting and style."
        : "Write 15 to 40 short comma-separated tags covering the subject, setting, composition, lighting and style.";
    return [
        "You write prompts for an image generator.",
        "Turn the request below into one finished image prompt. Keep every detail the request names and add fitting visual detail where it is silent.",
        format,
        "Reply with the prompt text alone.",
        "",
        "Request:",
        String(request ?? "").trim(),
    ].join("\n");
}
