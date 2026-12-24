import { uiText } from '../../../ui-text.js';

// Shared browser and server settings for the configured Gemini image provider.
// Google documents up to 14 reference images per request for its Gemini image models.
export const NANOBANANA_MAX_REFERENCE_IMAGES = 14;
export const NANOBANANA_DEFAULT_MODEL = 'gemini-3-pro-image';
export const NANOBANANA_CUSTOM_MODEL_VALUE = 'custom';

export const NBP_DIRECTOR_PROMPTS = {
    house: {
        name: 'TLD House Anime',
        text: [
            "You are an expert anime illustration director specializing in high-production character art in a Girls' Frontline 2 / Realistic Nijigen-inspired style.",
            'Render anime first and polished second: a refined anime CG illustration, never a filtered photograph, oily glamour render, or flat cartoon.',
            'Face: fully anime-styled with large expressive eyes, soft simplified features, small nose and mouth, even readable lighting, visible iris color, layered catchlights, and clear emotional expression.',
            'Skin: smooth, stylized, cleanly shaded with soft tonal transitions and small controlled anime-CG highlight accents only where light naturally catches rounded forms.',
            'Hair: stylized grouped strands with layered highlight bands and clear volume separation.',
            'Clothing: believable fabric weight, fold logic, tension, seams, and material distinction while staying inside an anime illustration language.',
            'Legwear: when present, render as a distinct surface over skin with controlled material highlights and clean transitions.',
            'Feet: when visible, render clean anatomy, continuous limb path, natural arches and soles, exactly five toes per foot with clear toe separation, soft warm accents, and tasteful anime-CG sheen.',
            'Toenails: when visible, treat as distinct surfaces from skin and preserve existing polish color, finish, edge shape, and gloss character.',
            'Anatomical accuracy: exactly two arms, two legs, five fingers per hand, five toes per foot. Every limb traces a continuous path from joint to extremity and bends only in anatomically possible directions.',
            'When reference images are provided, use them as the identity, outfit, pose, composition, and value-structure anchor. Change only what the prompt requests.',
        ].join(' '),
    },
    preservation: {
        name: uiText('Reference Preservation'),
        text: [
            'This is a localized preservation edit. The source image is the primary anchor.',
            'Preserve character identity, face, hairstyle, outfit design, composition, lighting intensity, value range, and non-target regions.',
            'Repair or enhance only the requested region. Do not globally reinterpret, beautify, redesign, or increase contrast unless explicitly requested.',
            'Use controlled satin highlights only. Keep the image anime first, polished second.',
        ].join(' '),
    },
    structural: {
        name: uiText('Anatomy Repair'),
        text: [
            'Prioritize anatomical construction and continuity.',
            'Correct only visible structural errors. Ensure exactly two arms, two legs, five fingers per hand, and five toes per foot.',
            'Every limb must trace a continuous path from joint to extremity. Joints bend only in anatomically possible directions.',
            'Do not idealize, redesign, change outfit details, or change the scene beyond the requested correction.',
        ].join(' '),
    },
    custom: { name: uiText('Custom Director'), text: '' },
};

const NBP_NEGATIVE_GUIDANCE = 'Avoid wet-looking skin, oily shine, greasy gloss, plastic skin, blown white highlight patches, exaggerated redness, extra toes, fused toes, missing toes, malformed feet, broken ankles, extra limbs, missing limbs, stronger contrast than the source image, photorealistic face drift, flat cartoon simplification, text, watermark, and signature.';
const NANOBANANA_ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const NANOBANANA_EXTENDED_RATIOS = ['1:4', '1:8', '4:1', '8:1'];
const NANOBANANA_3_MODEL = /gemini-nano-banana-3(?![\d.])/i;
const NANOBANANA_FLASH31_MODEL = /3\.1.*flash/i;

// Newest first. Nano Banana 3 needs a paid-tier key, so it is offered without replacing the saved default.
export const NANOBANANA_MODEL_OPTIONS = Object.freeze([
    Object.freeze({ id: 'gemini-nano-banana-3', name: 'Nano Banana 3 (newest)' }),
    Object.freeze({ id: 'gemini-3-pro-image', name: 'Nano Banana Pro (Gemini 3 Pro Image)' }),
    Object.freeze({ id: 'gemini-3.1-flash-image', name: 'Nano Banana 2 (Gemini 3.1 Flash Image)' }),
    Object.freeze({ id: 'gemini-2.5-flash-image', name: 'Nano Banana (Gemini 2.5 Flash Image)' }),
    Object.freeze({ id: 'gemini-2.0-flash-exp', name: 'Gemini 2.0 Flash Exp' }),
]);

/** Trim a saved model name, falling back to the existing default when blank. */
export function normalizeNanobananaModel(value) {
    return String(value ?? '').trim() || NANOBANANA_DEFAULT_MODEL;
}

/** Reverse proxy aliases may contain slashes; whitespace, query and fragment characters are not model names. */
export function isValidNanobananaModel(value) {
    const model = String(value ?? '').trim();
    return !!model && model.length <= 256 && !/[?#\s\\]/.test(model);
}

/** Encode each model path segment while keeping aliases such as provider/model readable. */
export function encodeNanobananaModelPath(model) {
    return normalizeNanobananaModel(model).split('/').map(encodeURIComponent).join('/');
}

export function normalizeNbpDirectorPreset(value) {
    return Object.hasOwn(NBP_DIRECTOR_PROMPTS, value) ? value : 'house';
}

export function buildNbpDirectorInstruction(settings) {
    if (!settings?.nanobananaNbpMode) return '';
    const presetKey = normalizeNbpDirectorPreset(settings.nanobananaNbpPreset);
    const customDirector = String(settings.nanobananaNbpCustomDirector || '').trim();
    const preset = presetKey === 'custom' ? customDirector || NBP_DIRECTOR_PROMPTS.house.text : NBP_DIRECTOR_PROMPTS[presetKey].text;
    const custom = String(settings.nanobananaNbpCustomPrompt || '').trim();
    return ['Nano Banana Pro director instructions:', preset,
        custom ? `Scene-specific house direction: ${custom}` : '',
        settings.nanobananaNbpUseNegative !== false ? `Negative guidance: ${NBP_NEGATIVE_GUIDANCE}` : '',
    ].filter(Boolean).join(' ');
}

function dimension(value) {
    const parsed = parseInt(value, 10);
    return Math.max(1, Number.isFinite(parsed) ? parsed : 512);
}

export function getNanobananaAspectRatio(settings) {
    const ratio = dimension(settings?.width) / dimension(settings?.height);
    const model = settings?.nanobananaModel || '';
    const options = NANOBANANA_FLASH31_MODEL.test(model) || NANOBANANA_3_MODEL.test(model)
        ? [...NANOBANANA_ASPECT_RATIOS, ...NANOBANANA_EXTENDED_RATIOS] : NANOBANANA_ASPECT_RATIOS;
    return options.reduce((best, option) => {
        const [width, height] = option.split(':').map(Number);
        const score = Math.abs(Math.log(ratio / (width / height)));
        return score < best.score ? { value: option, score } : best;
    }, { value: '1:1', score: Number.POSITIVE_INFINITY }).value;
}

export function getNanobananaImageSize(settings) {
    const model = settings?.nanobananaModel || '';
    const isNanoBanana3 = NANOBANANA_3_MODEL.test(model);
    if (!isNanoBanana3 && !/gemini-3/i.test(model)) return null;
    const maxSide = Math.max(dimension(settings?.width), dimension(settings?.height));
    if (NANOBANANA_FLASH31_MODEL.test(model) && maxSide <= 512) return '512';
    if (isNanoBanana3 && maxSide >= 6144) return '8K';
    if (maxSide >= 3072) return '4K';
    if (maxSide >= 1536) return '2K';
    return '1K';
}
