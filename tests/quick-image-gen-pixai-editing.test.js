import { describe, expect, test } from '@jest/globals';
import { PIXAI_API_BASE, PIXAI_CREATE_URL } from '../public/scripts/extensions/quick-image-gen/lib/pixai.js';
import {
    PIXAI_CONSTRAINTS_CACHE_MS,
    PIXAI_INPAINT_CONSTRAINTS,
    PIXAI_INPAINT_CONSTRAINTS_URL,
    PIXAI_INPAINT_URL,
    PIXAI_REGISTER_URL,
    PIXAI_SDEDIT_PRESETS,
    PIXAI_TOOLBOX_PROMPT,
    PIXAI_TOOLBOX_TOOLS,
    PIXAI_UPLOAD_URL_URL,
    buildPixaiEditRequest,
    buildPixaiInpaintRequest,
    createPixaiConstraintsCache,
    createPixaiEditTask,
    fetchPixaiInpaintConstraints,
    findPixaiToolboxMode,
    findPixaiToolboxTool,
    nearestPixaiAspectRatio,
    normalizePixaiEdit,
    normalizePixaiInpaintSize,
    parsePixaiInpaintConstraints,
    pixaiEditHasMediaIds,
    planPixaiOutpaintCanvas,
    resolvePixaiEditMediaIds,
    supportsPixaiContextImages,
    supportsPixaiToolbox,
    uploadPixaiImage,
    validatePixaiToolbox,
    withPixaiContextImages,
    withPixaiToolbox,
} from '../public/scripts/extensions/quick-image-gen/lib/pixai-editing.js';
import {
    composePixaiMask,
    composePixaiMasked,
    composePixaiOutpaint,
    createPixaiImageData,
    decodePixaiDataUrl,
    measurePixaiMask,
    paintPixaiMaskStroke,
    parsePixaiImageDimensions,
} from '../public/scripts/extensions/quick-image-gen/lib/pixai-editing-pixels.js';

const TSUBAKI_35 = '2084181602237314823';
const TSUBAKI_35_FLASH = '2088487252071792482';
const TSUBAKI_3 = '2024383379556065549';
const TSUBAKI_3_FLASH = '2050048243034896798';
const TSUBAKI_2 = '1983308862240288769';
const LORA = '1234567890123456789';
const SUBJECT = '1943547603237249965';
const UPLOAD_URL = 'https://pixai-uploads.example.com/v1/objects/abc?X-Amz-Signature=SECRET&X-Amz-Credential=KEY';
const EXTERNAL_ID = '3f1c9a52-6a1e-4d0b-9c0a-2f0d5e7b1c33';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function scriptedFetch(responses) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        calls.push({ url, init });
        const next = responses.shift();
        if (!next) throw new Error(`Unexpected request to ${url}`);
        return typeof next === 'function' ? next(url, init) : next;
    };
    return { calls, fetchImpl };
}

const ticket = () => json({ uploadUrl: UPLOAD_URL, externalId: EXTERNAL_ID });
const media = (width = 848, height = 1280, id = SUBJECT) => json({ id, type: 'IMAGE', width, height, urls: [{ variant: 'PUBLIC', url: 'https://images-ng.pixai.art/images/orig/abc' }] });
const recordingWait = () => {
    const waits = [];
    return { waits, wait: async ms => waits.push(ms) };
};

const createError = (message, code) => Object.assign(new Error(message), { code });

function catchFailure(run) {
    try {
        run();
        return null;
    } catch (error) {
        return error;
    }
}

async function catchRejection(promise) {
    try {
        await promise;
        return null;
    } catch (error) {
        return error;
    }
}

// ----- picture headers in the real byte layout, enough to read the size without decoding -----

const bytes = (...values) => Uint8Array.from(values);
const text = value => [...value].map(char => char.charCodeAt(0));
const u32be = value => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const u16be = value => [(value >>> 8) & 255, value & 255];
const u16le = value => [value & 255, (value >>> 8) & 255];
const u32le = value => [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255];

const pngHeader = (width, height) => bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...text('IHDR'), ...u32be(width), ...u32be(height), 8, 6, 0, 0, 0, 0, 0, 0, 0);
const gifHeader = (width, height) => bytes(...text('GIF89a'), ...u16le(width), ...u16le(height), 0xf0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
const jpegHeader = (width, height) => bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, ...text('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 17, 8, ...u16be(height), ...u16be(width), 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9);
const webpLossyHeader = (width, height) => {
    const w = width - 1;
    const h = height - 1;
    return bytes(...text('RIFF'), ...u32le(30), ...text('WEBPVP8 '), ...u32le(10), 0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, w & 255, (w & 0x3f00) >> 8, h & 255, (h & 0x3f00) >> 8, 0, 0, 0, 0, 0, 0);
};
const webpExtendedHeader = (width, height) => {
    const w = width - 1;
    const h = height - 1;
    return bytes(...text('RIFF'), ...u32le(30), ...text('WEBPVP8X'), ...u32le(10), 0, 0, 0, 0, w & 255, (w >> 8) & 255, (w >> 16) & 255, h & 255, (h >> 8) & 255, (h >> 16) & 255, 0, 0, 0, 0, 0);
};
// The extra bytes make two pictures of the same size different, as real files always are.
const pngDataUrl = (width = 848, height = 1280, extra = 0) => `data:image/png;base64,${Buffer.from(bytes(...pngHeader(width, height), ...Array(extra).fill(0))).toString('base64')}`;

const outfit = {
    key: 'outfit-swap',
    mode: 'preset',
    values: { outfit: { option: 'kimono' }, color: { color: '#C0392B' } },
    subject: SUBJECT,
};

describe('PixAI editing: model support', () => {
    test('reference images run on the four documented models only', () => {
        for (const model of [TSUBAKI_35, TSUBAKI_35_FLASH, TSUBAKI_3, TSUBAKI_3_FLASH]) expect(supportsPixaiContextImages(model)).toBe(true);
        for (const model of [TSUBAKI_2, '', undefined, 'custom']) expect(supportsPixaiContextImages(model)).toBe(false);
    });

    test('the Toolbox runs on Tsubaki 3.5 and Tsubaki 3.5 Flash only', () => {
        expect(supportsPixaiToolbox(TSUBAKI_35)).toBe(true);
        expect(supportsPixaiToolbox(TSUBAKI_35_FLASH)).toBe(true);
        expect(supportsPixaiToolbox(TSUBAKI_3)).toBe(false);
        expect(supportsPixaiToolbox(TSUBAKI_2)).toBe(false);
    });

    test('the Toolbox catalogue holds the seven documented tools, one of which takes a strength', () => {
        expect(PIXAI_TOOLBOX_TOOLS.map(tool => tool.key)).toEqual(['item-swap', 'outfit-swap', 'appearance', 'body-shape', 'expression', 'pose-tweaks', 'restyle']);
        expect(PIXAI_TOOLBOX_TOOLS.filter(tool => tool.strength)).toEqual([expect.objectContaining({ key: 'outfit-swap', strength: { default: 0.7, min: 0, max: 1, step: 0.05 } })]);
        expect(findPixaiToolboxTool('hat-swap')).toBeNull();
        expect(findPixaiToolboxMode(findPixaiToolboxTool('appearance'), 'smile')).toBeNull();
        expect(findPixaiToolboxMode(null, 'smile')).toBeNull();
        expect(findPixaiToolboxMode(findPixaiToolboxTool('appearance'), 'eye-color')).toEqual(expect.objectContaining({ reference: 'none' }));
    });

    test.each([
        [848, 1280, '2:3'],
        [1920, 1080, '16:9'],
        [1000, 1000, '1:1'],
        [512, 1536, '1:3'],
        [768, 1280, '3:5'],
        [0, 10, ''],
        ['a', 'b', ''],
    ])('the nearest listed ratio for %s x %s is %s', (width, height, ratio) => {
        expect(nearestPixaiAspectRatio(width, height)).toBe(ratio);
    });
});

describe('PixAI editing: Toolbox validation', () => {
    test('accepts the documented request and returns exactly the object to send', () => {
        expect(validatePixaiToolbox(outfit)).toEqual({
            key: 'outfit-swap',
            mode: 'preset',
            values: { outfit: { option: 'kimono' }, color: { color: '#C0392B' } },
            subject: SUBJECT,
        });
        expect(validatePixaiToolbox(outfit)).not.toHaveProperty('strength');
        expect(validatePixaiToolbox(outfit)).not.toHaveProperty('reference');
        expect(outfit.values.color.color).toBe('#C0392B');
    });

    test('snaps the outfit-swap strength to its 0.05 steps inside 0 to 1', () => {
        const withStrength = strength => validatePixaiToolbox({ key: 'outfit-swap', mode: 'preset', values: { outfit: { option: 'suit' } }, subject: SUBJECT, strength });
        expect(withStrength(0.73)).toHaveProperty('strength', 0.75);
        expect(withStrength('0.3')).toHaveProperty('strength', 0.3);
        expect(withStrength(5)).toHaveProperty('strength', 1);
        expect(withStrength(-1)).toHaveProperty('strength', 0);
        expect(withStrength(null)).not.toHaveProperty('strength');
        expect(catchFailure(() => withStrength('strong'))).toMatchObject({ message: 'PixAI Toolbox strength must be a number.', code: 'QIG_INVALID_INPUT' });
    });

    test('a reference mode needs a reference image and a plain mode refuses one', () => {
        expect(validatePixaiToolbox({ key: 'pose-tweaks', mode: 'reference', values: {}, subject: SUBJECT, reference: '777' }))
            .toEqual({ key: 'pose-tweaks', mode: 'reference', values: {}, subject: SUBJECT, reference: '777' });
        expect(catchFailure(() => validatePixaiToolbox({ key: 'pose-tweaks', mode: 'reference', values: {}, subject: SUBJECT })))
            .toMatchObject({ message: 'This PixAI Toolbox edit needs a reference image.', code: 'QIG_INVALID_INPUT' });
        expect(catchFailure(() => validatePixaiToolbox({ ...outfit, reference: '777' })))
            .toMatchObject({ message: 'PixAI Toolbox outfit-swap (preset) takes no reference image.' });
    });

    test.each([
        [{ ...outfit, key: 'hat-swap' }, 'PixAI Toolbox has no tool named hat-swap.'],
        [{ ...outfit, mode: 'swap' }, 'PixAI Toolbox outfit-swap has no mode named swap.'],
        [{ key: 'appearance', mode: 'hairstyle', values: { color: { color: '#112233' } }, subject: SUBJECT }, 'PixAI Toolbox appearance (hairstyle) has no setting named color.'],
        [{ key: 'outfit-swap', mode: 'reference', values: { outfit: { option: 'kimono' } }, subject: SUBJECT, reference: '777' }, 'PixAI Toolbox outfit-swap (reference) has no setting named outfit.'],
        [{ key: 'outfit-swap', mode: 'preset', values: { outfit: { text: 'kimono' } }, subject: SUBJECT }, 'Choose a listed option for PixAI Toolbox outfit.'],
        [{ key: 'outfit-swap', mode: 'preset', values: { outfit: { option: 'spacesuit' } }, subject: SUBJECT }, 'Choose a listed option for PixAI Toolbox outfit.'],
        [{ key: 'outfit-swap', mode: 'preset', values: { outfit: { option: 'dress', color: '#112233' } }, subject: SUBJECT }, 'PixAI Toolbox outfit-swap (preset) needs a value for outfit.'],
        [{ key: 'outfit-swap', mode: 'preset', values: { outfit: { option: 'dress' }, color: { option: 'red' } }, subject: SUBJECT }, 'PixAI Toolbox color needs a colour like #C0392B.'],
        [{ key: 'outfit-swap', mode: 'preset', values: { length: { option: 'longer-hem' } }, subject: SUBJECT }, 'PixAI Toolbox outfit-swap (preset) also needs outfit.'],
        [{ key: 'appearance', mode: 'hairstyle', values: {}, subject: SUBJECT }, 'PixAI Toolbox appearance (hairstyle) also needs style.'],
        [{ key: 'pose-tweaks', mode: 'describe', values: { pose: { text: '   ' } }, subject: SUBJECT }, 'PixAI Toolbox pose needs your own short description, up to 500 characters.'],
        [{ key: 'pose-tweaks', mode: 'describe', values: { pose: { text: 'x'.repeat(501) } }, subject: SUBJECT }, 'PixAI Toolbox pose needs your own short description, up to 500 characters.'],
        [{ key: 'expression', mode: 'default', values: { expression: { option: 'smile' } }, subject: SUBJECT, strength: 0.5 }, 'PixAI Toolbox expression takes no strength.'],
        [{ ...outfit, subject: 'not a media id!' }, 'Choose the image for PixAI to edit.'],
        [{ ...outfit, subject: undefined }, 'Choose the image for PixAI to edit.'],
        [null, 'Choose a PixAI Toolbox edit first.'],
        [[], 'Choose a PixAI Toolbox edit first.'],
        [{ ...outfit, values: ['kimono'] }, 'PixAI Toolbox choices must be a list of settings.'],
        [{ ...outfit, values: null }, 'PixAI Toolbox choices must be a list of settings.'],
        [{ key: 'item-swap', mode: 'default', values: { remove: {} }, subject: SUBJECT }, 'PixAI Toolbox item-swap (default) needs a value for remove.'],
    ])('stops a request PixAI would refuse with 422 (%#)', (toolbox, message) => {
        expect(catchFailure(() => validatePixaiToolbox(toolbox))).toMatchObject({ message, code: 'QIG_INVALID_INPUT' });
    });

    test('custom text goes where the catalogue allows it and a lone remove or add is a whole sentence', () => {
        expect(validatePixaiToolbox({ key: 'item-swap', mode: 'default', values: { remove: { text: ' sun hat ' }, add: { text: 'beret' } }, subject: SUBJECT }).values)
            .toEqual({ remove: { text: 'sun hat' }, add: { text: 'beret' } });
        expect(validatePixaiToolbox({ key: 'item-swap', mode: 'default', values: { remove: { option: 'shoes' } }, subject: SUBJECT }).values).toEqual({ remove: { option: 'shoes' } });
        expect(validatePixaiToolbox({ key: 'pose-tweaks', mode: 'describe', values: { pose: { option: 'looking-back' } }, subject: SUBJECT }).values).toEqual({ pose: { option: 'looking-back' } });
    });
});

describe('PixAI editing: reference images on an image request', () => {
    const base = () => ({
        body: {
            modelVersionId: TSUBAKI_35,
            prompt: 'cat',
            negativePrompt: 'dog',
            aspectRatio: '1:1',
            size: '1.5k',
            mode: 'pro',
            promptHelper: 'disable',
            batchSize: 1,
            seed: 7,
            loras: [{ modelVersionId: LORA, weight: 0.5 }],
            style: 'anime',
            colorPalette: 'warm',
        },
        effectiveParameters: { family: 'tsubaki' },
    });

    test('sends the media IDs and removes every field PixAI refuses next to them', () => {
        const request = base();
        const { body, effectiveParameters } = withPixaiContextImages(request, ['11', '22', '33'], { aspectRatio: '2:3' });
        expect(body).toEqual({ modelVersionId: TSUBAKI_35, prompt: 'cat', aspectRatio: '2:3', mode: 'pro', batchSize: 1, seed: 7, contextImages: ['11', '22', '33'] });
        expect(effectiveParameters).toEqual({
            family: 'tsubaki',
            contextImages: ['11', '22', '33'],
            aspectRatio: '2:3',
            size: 'auto',
            promptHelper: 'medium',
            dropped: ['loras', 'style', 'colorPalette', 'negativePrompt', 'size', 'promptHelper'],
        });
        // The caller's request is left alone.
        expect(request.body).toHaveProperty('size', '1.5k');
        expect(request.body).toHaveProperty('loras');
    });

    test('keeps the request ratio when the first reference has no known size', () => {
        const { body } = withPixaiContextImages(base(), ['11']);
        expect(body.aspectRatio).toBe('1:1');
    });

    test('drops the model focus too, because PixAI refuses it next to references', () => {
        const { body, effectiveParameters } = withPixaiContextImages({ body: { modelVersionId: TSUBAKI_3, modelFocus: 'female' }, effectiveParameters: {} }, ['11']);
        expect(body).not.toHaveProperty('modelFocus');
        expect(effectiveParameters.dropped).toEqual(['modelFocus']);
    });

    test.each([
        [[], 'PixAI takes 1 to 3 reference images.'],
        [['1', '2', '3', '4'], 'PixAI takes at most 3 reference images.'],
        [['1', ''], 'A PixAI reference image is still uploading. Try again in a moment.'],
        [['1', 'has spaces'], 'A PixAI reference image is still uploading. Try again in a moment.'],
    ])('refuses %j before any paid call (%#)', (list, message) => {
        expect(catchFailure(() => withPixaiContextImages(base(), list))).toMatchObject({ message, code: 'QIG_INVALID_INPUT' });
    });

    test('names the models that take references when the selected model has none', () => {
        const failure = catchFailure(() => withPixaiContextImages({ body: { modelVersionId: TSUBAKI_2 } }, ['1']));
        expect(failure).toMatchObject({ code: 'QIG_INVALID_INPUT' });
        expect(failure.message).toContain('Tsubaki 3.5');
    });
});

describe('PixAI editing: Toolbox on an image request', () => {
    test('keeps the prompt, which PixAI requires, and removes what it ignores', () => {
        const { body, effectiveParameters } = withPixaiToolbox(
            { body: { modelVersionId: TSUBAKI_35_FLASH, prompt: 'ignored', aspectRatio: '1:1', size: '1k', promptHelper: 'low', batchSize: 1, negativePrompt: 'dog' }, effectiveParameters: { family: 'tsubaki' } },
            { key: 'expression', mode: 'default', values: { expression: { option: 'shy' } }, subject: SUBJECT },
            { aspectRatio: '2:3' },
        );
        expect(body).toEqual({
            modelVersionId: TSUBAKI_35_FLASH,
            prompt: 'ignored',
            aspectRatio: '2:3',
            batchSize: 1,
            toolbox: { key: 'expression', mode: 'default', values: { expression: { option: 'shy' } }, subject: SUBJECT },
        });
        expect(effectiveParameters).toMatchObject({ size: 'auto', promptHelper: 'medium', dropped: ['negativePrompt', 'promptHelper', 'size'] });
        expect(effectiveParameters.toolbox).toEqual(body.toolbox);
    });

    test('sends no ratio when the subject size is unknown, so PixAI keeps the subject ratio', () => {
        const { body } = withPixaiToolbox({ body: { modelVersionId: TSUBAKI_35, prompt: 'p', aspectRatio: '1:1' }, effectiveParameters: {} }, { key: 'body-shape', mode: 'default', values: { shape: { option: 'slimmer' } }, subject: SUBJECT });
        expect(body).toEqual({ modelVersionId: TSUBAKI_35, prompt: 'p', toolbox: { key: 'body-shape', mode: 'default', values: { shape: { option: 'slimmer' } }, subject: SUBJECT } });
    });

    test('refuses the Toolbox on a model that has none, before the paid call', () => {
        const failure = catchFailure(() => withPixaiToolbox({ body: { modelVersionId: TSUBAKI_3 } }, outfit));
        expect(failure).toMatchObject({ message: 'The PixAI Toolbox needs Tsubaki 3.5 or Tsubaki 3.5 Flash. Pick one in the PixAI settings.', code: 'QIG_INVALID_INPUT' });
    });
});

describe('PixAI editing: inpaint, outpaint and redraw tasks', () => {
    const inpaint = { fillType: 'inpaint', baseImageMediaId: '11', maskMediaId: '22', maskedImageMediaId: '33', prompt: 'a red knitted scarf' };

    test('builds the documented inpaint body on preset v1', () => {
        const request = buildPixaiInpaintRequest(inpaint);
        expect(request.url).toBe(PIXAI_INPAINT_URL);
        expect(request.body).toEqual({ modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: '11', maskMediaId: '22', maskedImageMediaId: '33', prompt: 'a red knitted scarf', promptHelper: 'disable' });
        expect(request.effectiveParameters).toMatchObject({ kind: 'inpaint', fillType: 'inpaint', promptHelper: 'disable', strength: null, seed: null });
    });

    test('a redraw is an inpaint without a mask, with a strength and an optional preset', () => {
        const request = buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', prompt: 'same cat', strength: 0.5, seed: 42, sdeditPreset: 'following' });
        expect(request.body).toEqual({ modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: '11', prompt: 'same cat', strength: 0.5, seed: 42, promptHelper: 'disable', sdeditPreset: 'following' });
        expect(request.effectiveParameters).toMatchObject({ kind: 'redraw', strength: 0.5, sdeditPreset: 'following', seed: 42 });
        // Without a strength or a preset PixAI applies its own defaults.
        expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11' }).body).toEqual({ modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: '11', promptHelper: 'disable' });
    });

    test('an outpaint is the canvas with a mask over the new area', () => {
        const request = buildPixaiInpaintRequest({ ...inpaint, fillType: 'outpaint', prompt: 'a cat on a wider beach' });
        expect(request.body.fillType).toBe('outpaint');
        expect(request.effectiveParameters).toMatchObject({ kind: 'outpaint', maskMediaId: '22' });
    });

    test.each([
        [{ fillType: 'repaint', baseImageMediaId: '11' }, 'PixAI edits use inpaint or outpaint.'],
        [{ fillType: undefined, baseImageMediaId: '11' }, 'PixAI edits use inpaint or outpaint.'],
        [{ fillType: 'inpaint' }, 'Choose the image for PixAI to edit.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', maskMediaId: '22' }, 'PixAI needs the mask and the masked image together. Paint the area again.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', maskedImageMediaId: '33' }, 'PixAI needs the mask and the masked image together. Paint the area again.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', maskMediaId: '22', maskedImageMediaId: 'not valid!' }, 'PixAI needs the mask and the masked image together. Paint the area again.'],
        [{ fillType: 'outpaint', baseImageMediaId: '11' }, 'PixAI outpaint needs a mask over the new area. Extend the canvas again.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', strength: 1.2 }, 'PixAI strength runs from 0 to 1.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', strength: -0.1 }, 'PixAI strength runs from 0 to 1.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', strength: 'soft' }, 'PixAI strength runs from 0 to 1.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', promptHelper: 'turbo' }, 'PixAI prompt help must be enable, disable, low or medium.'],
        [{ ...inpaint, sdeditPreset: 'following' }, 'PixAI redraw presets apply to a whole-image redraw, not to a painted area.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', sdeditPreset: 'wild' }, 'PixAI does not know the redraw preset wild.'],
        [{ fillType: 'inpaint', baseImageMediaId: '11', sdeditPreset: 'creative', knownSdeditPresets: ['original'] }, 'PixAI does not know the redraw preset creative.'],
    ])('stops an invalid task before the paid call (%#)', (input, message) => {
        expect(catchFailure(() => buildPixaiInpaintRequest(input))).toMatchObject({ message, code: 'QIG_INVALID_INPUT' });
    });

    test('rounds the strength to the documented 0.01 steps and accepts every documented preset and prompt help', () => {
        expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', strength: 0.555 }).body.strength).toBe(0.56);
        for (const sdeditPreset of PIXAI_SDEDIT_PRESETS) {
            expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', sdeditPreset }).body.sdeditPreset).toBe(sdeditPreset);
        }
        for (const promptHelper of ['enable', 'low', 'medium']) {
            expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', promptHelper }).body.promptHelper).toBe(promptHelper);
        }
    });

    test('a live preset list from the constraints endpoint replaces the published one', () => {
        const live = { ...PIXAI_INPAINT_CONSTRAINTS, presets: ['original', ' painterly '] };
        expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', sdeditPreset: 'painterly', knownSdeditPresets: live.presets }).body.sdeditPreset).toBe('painterly');
    });

    test('omits a seed that is not a non-negative safe integer and truncates a long prompt to 10000 characters', () => {
        expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', seed: -1 }).body).not.toHaveProperty('seed');
        expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', seed: '7' }).body.seed).toBe(7);
        expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', seed: 2.5 }).body).not.toHaveProperty('seed');
        expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', prompt: 'a'.repeat(10001) }).body.prompt).toHaveLength(10000);
        expect(buildPixaiInpaintRequest({ fillType: 'inpaint', baseImageMediaId: '11', prompt: '' }).body).not.toHaveProperty('prompt');
    });
});

describe('PixAI editing: the saved edit', () => {
    test('normalises each kind and returns null when nothing usable is saved', () => {
        expect(normalizePixaiEdit({ kind: 'references', images: ['/user/images/a.png', { mediaId: '22' }, { source: '' }, null] })).toEqual({
            kind: 'references',
            images: [{ source: '/user/images/a.png', mediaId: '', width: 0, height: 0 }, { source: '', mediaId: '22', width: 0, height: 0 }],
        });
        expect(normalizePixaiEdit({ kind: 'references', images: ['1', '2', '3', '4', '5'] }).images).toHaveLength(3);
        expect(normalizePixaiEdit({ kind: 'references', images: [] })).toBeNull();
        expect(normalizePixaiEdit({ kind: 'toolbox', toolbox: outfit, subject: { mediaId: SUBJECT }, reference: '777' }))
            .toEqual({ kind: 'toolbox', toolbox: outfit, subject: { source: '', mediaId: SUBJECT, width: 0, height: 0 }, reference: { source: '777', mediaId: '', width: 0, height: 0 } });
        expect(normalizePixaiEdit({ kind: 'toolbox', toolbox: outfit })).toBeNull();
        expect(normalizePixaiEdit({ kind: 'redraw', base: '11', strength: 0.555, sdeditPreset: 'creative' })).toEqual({
            kind: 'redraw',
            base: { source: '11', mediaId: '', width: 0, height: 0 },
            strength: 0.56,
            sdeditPreset: 'creative',
        });
        expect(normalizePixaiEdit({ kind: 'redraw', base: { mediaId: '11' }, strength: 'soft' })).toMatchObject({ strength: null, sdeditPreset: '' });
        expect(normalizePixaiEdit({ kind: 'inpaint', base: { mediaId: '11' }, sdeditPreset: 'creative' })).toMatchObject({ sdeditPreset: '', mask: null, masked: null });
        expect(normalizePixaiEdit({ kind: 'outpaint', base: { mediaId: '11' }, offset: { left: -5, top: 10.6 } })).toMatchObject({ offset: { left: 0, top: 11 } });
        expect(normalizePixaiEdit({ kind: 'inpaint' })).toBeNull();
        expect(normalizePixaiEdit({ kind: 'inpaint' })).toBeNull();
        expect(normalizePixaiEdit({ kind: 'sparkle', base: '11' })).toBeNull();
        expect(normalizePixaiEdit(null)).toBeNull();
        expect(normalizePixaiEdit('inpaint')).toBeNull();
    });

    test('knows when every image has its media ID', () => {
        expect(pixaiEditHasMediaIds({ kind: 'references', images: [{ mediaId: '1' }, { mediaId: '2' }] })).toBe(true);
        expect(pixaiEditHasMediaIds({ kind: 'references', images: [{ mediaId: '1' }, { source: 'a.png' }] })).toBe(false);
        expect(pixaiEditHasMediaIds({ kind: 'redraw', base: { mediaId: '1' } })).toBe(true);
        expect(pixaiEditHasMediaIds({ kind: 'inpaint', base: { mediaId: '1' }, mask: { mediaId: '2' } })).toBe(false);
        expect(pixaiEditHasMediaIds({ kind: 'inpaint', base: { mediaId: '1' }, mask: { mediaId: '2' }, masked: { mediaId: '3' } })).toBe(true);
        expect(pixaiEditHasMediaIds({ kind: 'toolbox', toolbox: outfit, subject: { mediaId: '1' }, reference: { source: 'r.png' } })).toBe(false);
        expect(pixaiEditHasMediaIds({ kind: 'toolbox', toolbox: outfit, subject: { mediaId: '1' } })).toBe(true);
        expect(pixaiEditHasMediaIds(null)).toBe(false);
    });
});

describe('PixAI editing: one builder for the browser and the queued job', () => {
    const settings = { pixaiModel: TSUBAKI_35, pixaiMode: 'pro', pixaiPromptHelper: 'disable', pixaiLoras: `${LORA}:0.5` };

    test('reference images ride on the selected model with the first image ratio and without the refused fields', () => {
        const request = buildPixaiEditRequest({
            edit: { kind: 'references', images: [{ source: pngDataUrl(), mediaId: '11', width: 848, height: 1280 }, { mediaId: '22' }] },
            settings,
            prompt: 'the cat from image1 wearing the hat from image2',
            negative: 'dog',
            seed: 9,
        });
        expect(request.kind).toBe('references');
        expect(request.url).toBe(PIXAI_CREATE_URL);
        expect(request.body).toEqual({ modelVersionId: TSUBAKI_35, prompt: 'the cat from image1 wearing the hat from image2', aspectRatio: '2:3', mode: 'pro', batchSize: 1, seed: 9, contextImages: ['11', '22'] });
        expect(request.effectiveParameters).toMatchObject({ contextImages: ['11', '22'], size: 'auto', promptHelper: 'medium', dropped: expect.arrayContaining(['loras', 'negativePrompt', 'size', 'promptHelper']) });
        // The same settings without an edit do send all of those, so the drop is real.
        expect(buildPixaiEditRequest({ edit: { kind: 'references', images: [{ mediaId: '11' }] }, settings, prompt: 'cat', negative: 'dog', seed: 9, base: undefined }).effectiveParameters.dropped)
            .toEqual(expect.arrayContaining(['loras', 'negativePrompt', 'size', 'promptHelper']));
    });

    test('a Toolbox edit sends a fixed prompt when the prompt box is empty and follows the subject ratio', () => {
        const request = buildPixaiEditRequest({
            edit: { kind: 'toolbox', toolbox: { key: 'expression', mode: 'default', values: { expression: { option: 'smile' } }, subject: 'ignored' }, subject: { mediaId: SUBJECT, width: 848, height: 1280 } },
            settings,
            prompt: '',
            negative: 'dog',
            seed: 9,
        });
        expect(request.url).toBe(PIXAI_CREATE_URL);
        // The inference profile stays, as the capability data lists it next to the Toolbox.
        expect(request.body).toEqual({
            modelVersionId: TSUBAKI_35,
            prompt: PIXAI_TOOLBOX_PROMPT,
            aspectRatio: '2:3',
            batchSize: 1,
            mode: 'pro',
            seed: 9,
            toolbox: { key: 'expression', mode: 'default', values: { expression: { option: 'smile' } }, subject: SUBJECT },
        });
    });

    test('painted edits run on the inpaint preset whatever model is selected, and take the saved prompt help', () => {
        const request = buildPixaiEditRequest({
            edit: { kind: 'inpaint', base: { mediaId: '11' }, mask: { mediaId: '22' }, masked: { mediaId: '33' } },
            settings: { pixaiModel: TSUBAKI_2, pixaiPromptHelper: 'low' },
            prompt: 'a red scarf',
            seed: 5,
        });
        expect(request).toMatchObject({ kind: 'inpaint', url: PIXAI_INPAINT_URL });
        expect(request.body).toEqual({ modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: '11', maskMediaId: '22', maskedImageMediaId: '33', prompt: 'a red scarf', promptHelper: 'low', seed: 5 });
        expect(buildPixaiEditRequest({ edit: { kind: 'redraw', base: { mediaId: '11' }, strength: 0.4, sdeditPreset: 'following' }, settings: {}, prompt: '' }).body)
            .toEqual({ modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: '11', promptHelper: 'disable', strength: 0.4, sdeditPreset: 'following' });
        expect(buildPixaiEditRequest({ edit: { kind: 'outpaint', base: { mediaId: '44' }, mask: { mediaId: '55' }, masked: { mediaId: '66' }, offset: { left: 100, top: 0 } }, settings: {}, prompt: 'wider beach' }).body)
            .toEqual({ modelPreset: 'v1', fillType: 'outpaint', baseImageMediaId: '44', maskMediaId: '55', maskedImageMediaId: '66', prompt: 'wider beach', promptHelper: 'disable' });
    });

    test('refuses to build without a usable edit', () => {
        expect(catchFailure(() => buildPixaiEditRequest({ settings }))).toMatchObject({ message: 'Choose a PixAI edit first.', code: 'QIG_INVALID_INPUT' });
        expect(catchFailure(() => buildPixaiEditRequest({ edit: { kind: 'inpaint' }, settings }))).toMatchObject({ message: 'Choose a PixAI edit first.' });
    });

    test('a prebuilt request from the queued job is used as it is', () => {
        const base = { body: { modelVersionId: TSUBAKI_3, prompt: 'cat', aspectRatio: '1:1', size: '1k', promptHelper: 'medium', batchSize: 1, seed: 1 }, effectiveParameters: { family: 'tsubaki', model: TSUBAKI_3 } };
        const request = buildPixaiEditRequest({ edit: { kind: 'references', images: [{ mediaId: '11' }, { mediaId: '22' }] }, base });
        expect(request.body).toEqual({ modelVersionId: TSUBAKI_3, prompt: 'cat', aspectRatio: '1:1', batchSize: 1, seed: 1, contextImages: ['11', '22'] });
        expect(request.effectiveParameters).toMatchObject({ family: 'tsubaki', model: TSUBAKI_3, size: 'auto' });
    });
});

describe('PixAI editing: the upload flow', () => {
    test('asks for an address, puts the bytes there with their real type and no API key, then registers', async () => {
        const picture = pngHeader(848, 1280);
        const { fetchImpl, calls } = scriptedFetch([ticket(), json({}, 200), media()]);
        const result = await uploadPixaiImage({ apiKey: ' k ', bytes: picture, mime: 'image/png', fetchImpl, wait: async () => {} });

        expect(result).toEqual({ id: SUBJECT, width: 848, height: 1280, externalId: EXTERNAL_ID });
        expect(calls).toHaveLength(3);
        expect(calls[0]).toMatchObject({ url: PIXAI_UPLOAD_URL_URL, init: { method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer k', 'Content-Type': 'application/json' }, body: '{}' } });
        expect(calls[1]).toMatchObject({ url: UPLOAD_URL, init: { method: 'PUT', redirect: 'error', headers: { 'Content-Type': 'image/png' } } });
        expect(calls[1].init.headers).toEqual({ 'Content-Type': 'image/png' });
        expect(calls[1].init.body).toBeInstanceOf(Uint8Array);
        expect([...calls[1].init.body]).toEqual([...picture]);
        expect(calls[2]).toMatchObject({ url: PIXAI_REGISTER_URL, init: { method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer k', 'Content-Type': 'application/json' }, body: JSON.stringify({ externalId: EXTERNAL_ID }) } });
        // The key goes to api.pixai.art and nowhere else.
        const offsite = calls.filter(call => !String(call.url).startsWith(PIXAI_API_BASE));
        expect(offsite.map(call => call.url)).toEqual([UPLOAD_URL]);
        for (const { init } of offsite) expect(init.headers).not.toHaveProperty('Authorization');
    });

    test('an ephemeral upload says so on both authenticated calls and accepts a data URL as the picture', async () => {
        const { fetchImpl, calls } = scriptedFetch([ticket(), json({}, 200), media(512, 512, '99')]);
        await uploadPixaiImage({ apiKey: 'k', bytes: pngDataUrl(512, 512), mime: 'image/png', fetchImpl, isEphemeral: true, wait: async () => {} });
        expect(JSON.parse(calls[0].init.body)).toEqual({ isEphemeral: true });
        expect(JSON.parse(calls[2].init.body)).toEqual({ externalId: EXTERNAL_ID, isEphemeral: true });
        expect(calls[1].init.headers).toEqual({ 'Content-Type': 'image/png' });
    });

    test('takes the size from the picture while the registration has not measured it yet', async () => {
        const { fetchImpl } = scriptedFetch([ticket(), json({}, 200), json({ id: SUBJECT, type: 'IMAGE', width: 0, height: 0 })]);
        expect(await uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(848, 1280), mime: 'image/png', fetchImpl, wait: async () => {} })).toMatchObject({ id: SUBJECT, width: 848, height: 1280 });
    });

    test('retries a busy or dropped upload step and keeps the same address instead of asking again', async () => {
        const { waits, wait } = recordingWait();
        const busy = scriptedFetch([ticket(), json({}, 500), new Response('', { status: 429, headers: { 'retry-after': '2' } }), json({}, 200), media()]);
        await uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: busy.fetchImpl, wait });
        expect(busy.calls.map(call => call.url)).toEqual([PIXAI_UPLOAD_URL_URL, UPLOAD_URL, UPLOAD_URL, UPLOAD_URL, PIXAI_REGISTER_URL]);
        // The wait grows with the attempt: one and a half seconds, then twice the server's two seconds.
        expect(waits).toEqual([1500, 4000]);

        const { waits: laterWaits, wait: laterWait } = recordingWait();
        const dropped = scriptedFetch([ticket(), json({}, 200), () => { throw new TypeError('fetch failed'); }, media()]);
        await uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: dropped.fetchImpl, wait: laterWait });
        expect(dropped.calls).toHaveLength(4);
        expect(laterWaits).toEqual([1500]);
    });

    test('gives up after three tries when PixAI cannot be reached', async () => {
        const { waits, wait } = recordingWait();
        const unreachable = () => { throw new TypeError('fetch failed'); };
        const down = scriptedFetch([unreachable, unreachable, unreachable]);
        const failure = await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: down.fetchImpl, wait, createError }));
        expect(failure).toMatchObject({ message: 'PixAI could not be reached.', code: 'QIG_PROVIDER_ERROR' });
        expect(down.calls).toHaveLength(3);
        expect(waits).toEqual([1500, 3000]);
    });

    test.each([
        [{ mime: 'image/bmp' }, 'PixAI takes PNG, JPEG, WebP or GIF images.', 'QIG_INVALID_INPUT'],
        [{ mime: 'image/svg+xml' }, 'PixAI takes PNG, JPEG, WebP or GIF images.', 'QIG_INVALID_INPUT'],
        [{ bytes: new Uint8Array(0) }, 'PixAI could not read the image to upload.', 'QIG_INVALID_INPUT'],
        [{ bytes: 'not a picture' }, 'PixAI could not read the image to upload.', 'QIG_INVALID_INPUT'],
        [{ apiKey: '  ' }, 'PixAI needs an API key to upload images.', 'QIG_INVALID_INPUT'],
    ])('refuses an unusable upload before any request (%#)', async (input, message, code) => {
        const { fetchImpl, calls } = scriptedFetch([]);
        const failure = await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl, createError, ...input }));
        expect(failure).toMatchObject({ message, code });
        expect(calls).toHaveLength(0);
    });

    test('a rejected key stops the flow with the server reason', async () => {
        const { fetchImpl, calls } = scriptedFetch([json({ code: 'UNAUTHORIZED', status: 401, message: 'Invalid token' }, 401)]);
        const failure = await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl, createError }));
        expect(failure).toMatchObject({ message: 'PixAI rejected the API key (401 UNAUTHORIZED): Invalid token', code: 'QIG_PROVIDER_ERROR' });
        expect(calls).toHaveLength(1);
    });

    test('the presigned address is a credential and never shows up in an error', async () => {
        const refused = scriptedFetch([ticket(), json({ code: 'AccessDenied', message: 'Signature does not match' }, 403)]);
        const refusal = await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: refused.fetchImpl, createError }));
        expect(refusal).toMatchObject({ message: 'PixAI could not take the upload (403).', code: 'QIG_PROVIDER_ERROR' });
        expect(refused.calls).toHaveLength(2);
        for (const text of [refusal.message, refusal.stack, JSON.stringify(refusal)]) expect(text).not.toMatch(/SECRET|pixai-uploads/);

        // A dropped upload line is retried three times; the address never reaches the error, not even as a cause.
        const { waits, wait } = recordingWait();
        const dropped = scriptedFetch([
            ticket(),
            () => { throw new TypeError(`fetch failed for ${UPLOAD_URL}`); },
            () => { throw new TypeError(`fetch failed for ${UPLOAD_URL}`); },
            () => { throw new TypeError(`fetch failed for ${UPLOAD_URL}`); },
        ]);
        const failure = await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: dropped.fetchImpl, createError, wait }));
        expect(failure).toMatchObject({ message: 'PixAI could not be reached.', code: 'QIG_PROVIDER_ERROR' });
        expect(failure).not.toHaveProperty('cause');
        for (const text of [failure.message, failure.stack, JSON.stringify(failure)]) expect(text).not.toMatch(/SECRET|pixai-uploads/);
        expect(waits).toEqual([1500, 3000]);
        expect(dropped.calls).toHaveLength(4);

        // The api.pixai.art calls keep their cause for diagnosis.
        const { waits: apiWaits, wait: apiWait } = recordingWait();
        const apiDown = scriptedFetch([
            () => { throw new TypeError('getaddrinfo ENOTFOUND api.pixai.art'); },
            () => { throw new TypeError('getaddrinfo ENOTFOUND api.pixai.art'); },
            () => { throw new TypeError('getaddrinfo ENOTFOUND api.pixai.art'); },
        ]);
        const apiFailure = await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: apiDown.fetchImpl, createError, wait: apiWait }));
        expect(apiFailure).toHaveProperty('cause');
        expect(apiFailure).toMatchObject({ message: 'PixAI could not be reached.', code: 'QIG_PROVIDER_ERROR' });
        expect(apiWaits).toEqual([1500, 3000]);
    });

    test('an address that is not a secure web address is never used', async () => {
        for (const uploadUrl of ['http://pixai-uploads.example.com/abc?X-Amz-Signature=SECRET', 'ftp://example.com/abc', 'not a url']) {
            const { fetchImpl, calls } = scriptedFetch([json({ uploadUrl, externalId: EXTERNAL_ID })]);
            const failure = await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl, createError }));
            expect(failure).toMatchObject({ message: 'PixAI returned an upload address that is not a secure web address.', code: 'QIG_PROVIDER_ERROR' });
            expect(calls).toHaveLength(1);
        }
    });

    test('an upload without an ID or a registration without a media ID is an error, not a retry', async () => {
        const noExternal = scriptedFetch([json({ uploadUrl: UPLOAD_URL })]);
        expect(await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: noExternal.fetchImpl, createError })))
            .toMatchObject({ message: 'PixAI did not return an upload ID.', code: 'QIG_PROVIDER_ERROR' });
        expect(noExternal.calls).toHaveLength(1);

        const noMedia = scriptedFetch([ticket(), json({}, 200), json({ type: 'IMAGE', width: 848, height: 1280 })]);
        expect(await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: noMedia.fetchImpl, createError })))
            .toMatchObject({ message: 'PixAI did not return a media ID for the upload.' });
        expect(noMedia.calls).toHaveLength(3);

        // A JSON number this large has already lost digits: it is not trusted as an ID.
        const oversized = new Response('{"id":1943547603237249965,"type":"IMAGE","width":848,"height":1280}', { status: 200, headers: { 'content-type': 'application/json' } });
        const numeric = scriptedFetch([ticket(), json({}, 200), oversized]);
        expect(await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl: numeric.fetchImpl, createError })))
            .toMatchObject({ message: 'PixAI did not return a media ID for the upload.' });
    });

    test('a rejected registration is reported with the server reason and not retried', async () => {
        const { fetchImpl, calls } = scriptedFetch([ticket(), json({}, 200), json({ code: 'BAD_REQUEST', status: 400, message: 'externalId is unknown' }, 400)]);
        const failure = await catchRejection(uploadPixaiImage({ apiKey: 'k', bytes: pngHeader(8, 8), mime: 'image/png', fetchImpl, createError }));
        expect(failure).toMatchObject({ message: 'PixAI could not register the upload (400 BAD_REQUEST): externalId is unknown', code: 'QIG_PROVIDER_ERROR' });
        expect(calls).toHaveLength(3);
    });
});

describe('PixAI editing: the paid submission', () => {
    test('posts the body once, with the key, and returns the task ID as a string', async () => {
        const { fetchImpl, calls } = scriptedFetch([json({ id: 'task_123', taskStatus: 'waiting' }, 201), json({ id: 123456, taskStatus: 'waiting' }, 201)]);
        const body = { modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: '11' };
        expect(await createPixaiEditTask({ url: PIXAI_INPAINT_URL, body, apiKey: 'k', fetchImpl })).toBe('task_123');
        expect(await createPixaiEditTask({ body, apiKey: 'k', fetchImpl })).toBe('123456');
        expect(calls[0]).toMatchObject({ url: PIXAI_INPAINT_URL, init: { method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer k', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } });
        expect(calls[1].url).toBe(PIXAI_CREATE_URL);
    });

    test('is never retried, whatever went wrong', async () => {
        for (const answer of [json({ code: 'CreationFailed', status: 500, message: 'try later' }, 500), json({ code: 'INSUFFICIENT_BALANCE', status: 403, message: 'Not enough credits' }, 403), () => { throw new TypeError('fetch failed'); }]) {
            const { fetchImpl, calls } = scriptedFetch([answer]);
            const failure = await catchRejection(createPixaiEditTask({ body: { modelPreset: 'v1' }, apiKey: 'k', fetchImpl, createError }));
            expect(calls).toHaveLength(1);
            expect(failure).not.toHaveProperty('pixaiTransient');
            expect(failure).toMatchObject({ code: 'QIG_PROVIDER_ERROR' });
        }
        const busy = scriptedFetch([json({ code: 'CreationFailed', status: 500, message: 'try later' }, 500)]);
        expect(await catchRejection(createPixaiEditTask({ body: {}, apiKey: 'k', fetchImpl: busy.fetchImpl, createError }))).toMatchObject({ message: 'PixAI image request failed (500 CreationFailed): try later' });
        const denied = scriptedFetch([json({ code: 'UNAUTHORIZED', status: 401, message: 'Invalid token' }, 401)]);
        expect(await catchRejection(createPixaiEditTask({ body: {}, apiKey: 'k', fetchImpl: denied.fetchImpl, createError }))).toMatchObject({ message: 'PixAI rejected the API key (401 UNAUTHORIZED): Invalid token' });
    });

    test('a Toolbox refusal carries the server reason', async () => {
        const { fetchImpl } = scriptedFetch([json({ code: 'TOOLBOX_INPUT_INVALID', status: 422, reason: 'outfit is required', message: 'outfit is required' }, 422)]);
        const failure = await catchRejection(createPixaiEditTask({ body: {}, apiKey: 'k', fetchImpl, createError }));
        expect(failure.message).toMatch(/^PixAI image request failed \(422 TOOLBOX_INPUT_INVALID\): outfit is required$/);
    });
});

describe('PixAI editing: resolving the media IDs of an edit', () => {
    test('uploads only the images that have no media ID yet, once per picture, and keeps the saved size', async () => {
        const edit = {
            kind: 'outpaint',
            base: { source: '/user/images/cat.png', mediaId: '11' },
            mask: { source: pngDataUrl(1344, 1024, 2) },
            masked: { source: pngDataUrl(1344, 1024, 4) },
            offset: { left: 0, top: 0 },
        };
        const read = [];
        const readSource = async source => {
            read.push(source);
            return { bytes: pngHeader(1344, 1024), mime: 'image/png' };
        };
        const { fetchImpl, calls } = scriptedFetch([ticket(), json({}, 200), media(1344, 1024, '22'), ticket(), json({}, 200), media(1344, 1024, '33')]);
        const resolved = await resolvePixaiEditMediaIds(edit, { apiKey: 'k', fetchImpl, readSource, wait: async () => {} });

        expect(read).toEqual([edit.mask.source, edit.masked.source]);
        expect(calls).toHaveLength(6);
        expect(resolved).toMatchObject({
            kind: 'outpaint',
            base: { source: '/user/images/cat.png', mediaId: '11' },
            mask: { mediaId: '22', width: 1344, height: 1024 },
            masked: { mediaId: '33', width: 1344, height: 1024 },
            offset: { left: 0, top: 0 },
        });
        expect(pixaiEditHasMediaIds(resolved)).toBe(true);
        // The saved edit is left alone.
        expect(edit.mask.mediaId).toBeUndefined();
    });

    test('the same picture used twice is uploaded once', async () => {
        const shared = pngDataUrl(64, 64);
        const edit = { kind: 'inpaint', base: { mediaId: '11' }, mask: { source: shared }, masked: { source: shared } };
        const { fetchImpl, calls } = scriptedFetch([ticket(), json({}, 200), media(64, 64)]);
        const resolved = await resolvePixaiEditMediaIds(edit, { apiKey: 'k', fetchImpl, readSource: async () => ({ bytes: pngHeader(64, 64), mime: 'image/png' }), wait: async () => {} });
        expect(calls).toHaveLength(3);
        expect(resolved.mask.mediaId).toBe(resolved.masked.mediaId);
        expect(resolved.mask.mediaId).toBe(SUBJECT);
    });

    test('an edit that cannot be built is refused before any request', async () => {
        const { fetchImpl, calls } = scriptedFetch([]);
        const readSource = async () => ({ bytes: pngHeader(8, 8), mime: 'image/png' });
        const expected = { message: 'PixAI needs the mask and the masked image together. Paint the area again.', code: 'QIG_INVALID_INPUT' };
        for (const edit of [
            { kind: 'inpaint', base: { mediaId: '11' }, mask: {}, masked: { mediaId: '33' } },
            { kind: 'inpaint', base: { mediaId: '11' }, mask: { source: 'a.png' } },
            { kind: 'outpaint', base: { mediaId: '11' }, masked: { mediaId: '33' } },
        ]) {
            expect(await catchRejection(resolvePixaiEditMediaIds(edit, { apiKey: 'k', fetchImpl, readSource, createError }))).toMatchObject(expected);
        }
        // A file with no way to read it is refused as well.
        expect(await catchRejection(resolvePixaiEditMediaIds({ kind: 'redraw', base: { source: 'a.png' } }, { apiKey: 'k', fetchImpl, createError })))
            .toMatchObject({ message: 'A PixAI edit image has neither an upload nor a file to upload.', code: 'QIG_INVALID_INPUT' });
        expect(await catchRejection(resolvePixaiEditMediaIds(null, { apiKey: 'k', fetchImpl, createError }))).toMatchObject({ message: 'Choose a PixAI edit first.', code: 'QIG_INVALID_INPUT' });
        expect(calls).toHaveLength(0);
    });

    test('reference pictures are uploaded like the pictures of a painted edit', async () => {
        const edit = { kind: 'references', images: [{ source: pngDataUrl(848, 1280) }, { source: pngDataUrl(1024, 1024, 4) }] };
        const sources = new Map([[edit.images[0].source, pngHeader(848, 1280)], [edit.images[1].source, pngHeader(1024, 1024)]]);
        const readSource = async source => ({ bytes: sources.get(source), mime: 'image/png' });
        const { fetchImpl, calls } = scriptedFetch([
            ticket(), json({}, 200), media(848, 1280, '111'),
            ticket(), json({}, 200), media(1024, 1024, '222'),
        ]);
        const resolved = await resolvePixaiEditMediaIds(edit, { apiKey: 'k', fetchImpl, readSource, createError });
        expect(resolved.images.map(image => [image.mediaId, image.width, image.height])).toEqual([['111', 848, 1280], ['222', 1024, 1024]]);
        expect(calls).toHaveLength(6);
        expect(calls.filter(call => call.url === UPLOAD_URL).map(call => call.init.headers)).toEqual([
            { 'Content-Type': 'image/png' }, { 'Content-Type': 'image/png' },
        ]);
    });

    test('a painted area without its mask is refused when the request is built', () => {
        const settings = { pixaiModel: TSUBAKI_2, pixaiPromptHelper: 'low' };
        // Without its mask the same request would silently redraw the whole picture.
        for (const edit of [
            { kind: 'inpaint', base: { mediaId: '11' } },
            { kind: 'inpaint', base: { mediaId: '11' }, masked: { mediaId: '33' } },
            { kind: 'outpaint', base: { mediaId: '11' }, masked: { mediaId: '33' } },
        ]) {
            expect(() => buildPixaiEditRequest({ edit, settings, prompt: 'a scarf', seed: 3 }))
                .toThrow('PixAI needs the mask and the masked image together. Paint the area again.');
        }
        // A whole-image redraw needs no mask.
        expect(buildPixaiEditRequest({ edit: { kind: 'redraw', base: { mediaId: '11' }, strength: 0.4 }, settings, prompt: 'a scarf', seed: 3 }).body)
            .toMatchObject({ fillType: 'inpaint', baseImageMediaId: '11', strength: 0.4 });
    });

    test('the queued path end to end: upload the mask, build the task, submit exactly once', async () => {
        const saved = { kind: 'inpaint', base: { source: pngDataUrl(848, 1280) }, mask: { source: pngDataUrl(848, 1280, 2) }, masked: { source: pngDataUrl(848, 1280, 4) } };
        const sources = new Map([[saved.base.source, pngHeader(848, 1280)], [saved.mask.source, pngHeader(848, 1280)], [saved.masked.source, pngHeader(848, 1280)]]);
        const { fetchImpl, calls } = scriptedFetch([
            ticket(), json({}, 200), media(848, 1280, '111'),
            ticket(), json({}, 200), media(848, 1280, '222'),
            ticket(), json({}, 200), media(848, 1280, '333'),
            json({ id: 'task_inpaint_1', taskStatus: 'waiting' }, 201),
        ]);
        const readSource = async source => ({ bytes: sources.get(source), mime: 'image/png' });
        const settings = { provider: 'pixai', pixaiKey: 'k', pixaiModel: TSUBAKI_2, pixaiPromptHelper: 'low' };

        const edit = await resolvePixaiEditMediaIds(saved, { apiKey: settings.pixaiKey, fetchImpl, readSource, wait: async () => {} });
        const request = buildPixaiEditRequest({ edit, settings, prompt: 'a red scarf', seed: 3 });
        const taskId = await createPixaiEditTask({ url: request.url, body: request.body, apiKey: settings.pixaiKey, fetchImpl });

        expect(taskId).toBe('task_inpaint_1');
        expect(request.body).toEqual({ modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: '111', maskMediaId: '222', maskedImageMediaId: '333', prompt: 'a red scarf', promptHelper: 'low', seed: 3 });
        const paid = calls.filter(call => call.url === PIXAI_INPAINT_URL);
        expect(paid).toHaveLength(1);
        expect(calls).toHaveLength(10);
        // Only the three upload lines leave api.pixai.art, and they carry no key.
        const offsite = calls.filter(call => !String(call.url).startsWith(PIXAI_API_BASE));
        expect(offsite).toHaveLength(3);
        for (const { init } of offsite) expect(init.headers).not.toHaveProperty('Authorization');
    });
});

describe('PixAI editing: inpaint constraints', () => {
    const payload = {
        modelPreset: 'v1',
        constraints: { minWidth: 512, maxWidth: 2048, minHeight: 512, maxHeight: 2048, maxPixels: 4194304, dimensionStep: 32 },
        sdeditPresets: { creative: { spectralScale: 0.5, hfsBlurSigma: 0, hfsEnd: 0 }, original: { spectralScale: 1, hfsBlurSigma: 0, hfsEnd: 0 } },
        defaultSdeditPreset: 'original',
    };

    test('reads the published answer', () => {
        expect(parsePixaiInpaintConstraints(payload)).toEqual({ modelPreset: 'v1', constraints: PIXAI_INPAINT_CONSTRAINTS, sdeditPresets: ['creative', 'original'], defaultSdeditPreset: 'original' });
    });

    test('an unknown preset answers null fields and falls back to the published limits', () => {
        const expected = { modelPreset: 'v99', constraints: PIXAI_INPAINT_CONSTRAINTS, sdeditPresets: [...PIXAI_SDEDIT_PRESETS], defaultSdeditPreset: 'original' };
        expect(parsePixaiInpaintConstraints({ modelPreset: 'v99', constraints: null, sdeditPresets: null, defaultSdeditPreset: null })).toEqual(expected);
        expect(parsePixaiInpaintConstraints(null)).toEqual({ ...expected, modelPreset: 'v1' });
        expect(parsePixaiInpaintConstraints({ constraints: { maxWidth: 100, dimensionStep: 'x' } }).constraints).toEqual({ ...PIXAI_INPAINT_CONSTRAINTS, maxWidth: 512 });
    });

    test('fetches without a key, caches the answer for an hour and fetches again after that', async () => {
        let now = 1000000;
        const cache = createPixaiConstraintsCache();
        const { fetchImpl, calls } = scriptedFetch([json(payload), json(payload)]);
        const first = await fetchPixaiInpaintConstraints({ fetchImpl, cache, now: () => now, wait: async () => {} });
        expect(first).toMatchObject({ source: 'pixai', modelPreset: 'v1', constraints: PIXAI_INPAINT_CONSTRAINTS, sdeditPresets: ['creative', 'original'] });
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe(`${PIXAI_INPAINT_CONSTRAINTS_URL}?modelPreset=v1`);
        expect(calls[0].init).toMatchObject({ method: 'GET', redirect: 'error' });
        expect(calls[0].init.headers).toBeUndefined();

        expect(await fetchPixaiInpaintConstraints({ fetchImpl, cache, now: () => now })).toBe(first);
        expect(calls).toHaveLength(1);
        now += PIXAI_CONSTRAINTS_CACHE_MS + 1;
        await fetchPixaiInpaintConstraints({ fetchImpl, cache, now: () => now, wait: async () => {} });
        expect(calls).toHaveLength(2);
    });

    test('retries a busy answer and a dropped connection, then falls back and remembers the fallback', async () => {
        const { waits, wait } = recordingWait();
        const cache = createPixaiConstraintsCache();
        const down = scriptedFetch([json({ code: 'INTERNAL', status: 500, message: 'boom' }, 500), () => { throw new TypeError('fetch failed'); }, json({ code: 'BAD_REQUEST', status: 400, message: 'nope' }, 400)]);
        const fallback = await fetchPixaiInpaintConstraints({ fetchImpl: down.fetchImpl, cache, wait });
        expect(fallback).toEqual({ source: 'fallback', modelPreset: 'v1', constraints: PIXAI_INPAINT_CONSTRAINTS, sdeditPresets: [...PIXAI_SDEDIT_PRESETS], defaultSdeditPreset: 'original' });
        expect(down.calls).toHaveLength(3);
        expect(waits).toEqual([1500, 3000]);
        // An unreachable PixAI is not asked again for every edit.
        expect(await fetchPixaiInpaintConstraints({ fetchImpl: down.fetchImpl, cache, wait })).toBe(fallback);
        expect(down.calls).toHaveLength(3);
    });

    test('an aborted lookup reports the abort instead of pretending to know the limits', async () => {
        const controller = new AbortController();
        controller.abort();
        const { fetchImpl } = scriptedFetch([json({ code: 'BAD_REQUEST', status: 400, message: 'nope' }, 400)]);
        await expect(fetchPixaiInpaintConstraints({ fetchImpl, signal: controller.signal })).rejects.toThrow('PixAI constraints answered 400');
    });
});

describe('PixAI editing: sizes inside the preset limits', () => {
    test.each([
        [848, 1280, 848, 1280, false],
        [512, 512, 512, 512, false],
        [2048, 2048, 2048, 2048, false],
        [300, 300, 512, 512, true],
        [3000, 2000, 2048, 1376, true],
        [4000, 100, 2048, 512, true],
        [0, 0, 512, 512, true],
    ])('fits %s x %s into %s x %s (changed: %s)', (width, height, outWidth, outHeight, changed) => {
        expect(normalizePixaiInpaintSize(width, height)).toEqual({ width: outWidth, height: outHeight, changed });
    });

    test('follows the live limits when they differ from the published ones', () => {
        const live = { ...PIXAI_INPAINT_CONSTRAINTS, maxWidth: 1024, maxHeight: 1024 };
        // The smallest side wins over the ratio under these limits.
        expect(normalizePixaiInpaintSize(1500, 500, live)).toEqual({ width: 1024, height: 512, changed: true });
        expect(normalizePixaiInpaintSize(1024, 1000, live)).toEqual({ width: 1024, height: 1000, changed: false });
    });

    test('plans an outpaint canvas that keeps the original pixels when it fits', () => {
        expect(planPixaiOutpaintCanvas(1024, 1024, { right: 256 })).toEqual({ width: 1280, height: 1024, left: 0, top: 0, baseWidth: 1024, baseHeight: 1024, scale: 1, rescaled: false });
        expect(planPixaiOutpaintCanvas(848, 1280, { left: 100, top: 50, right: 100, bottom: 50 })).toEqual({ width: 1056, height: 1408, left: 100, top: 50, baseWidth: 848, baseHeight: 1280, scale: 1, rescaled: false });
        // Rounding the canvas up to the step puts the extra pixels on the right, never over the original.
        expect(planPixaiOutpaintCanvas(1024, 1024, { right: 300 })).toMatchObject({ width: 1344, height: 1024, baseWidth: 1024, baseHeight: 1024, rescaled: false });
    });

    test('shrinks the picture and its padding together when the canvas would be too large', () => {
        const plan = planPixaiOutpaintCanvas(1800, 1800, { right: 400 });
        expect(plan).toEqual({ width: 2048, height: 1696, left: 0, top: 0, baseWidth: 1676, baseHeight: 1676, scale: expect.closeTo(2048 / 2200, 9), rescaled: true });
        expect(plan.left + plan.baseWidth).toBeLessThanOrEqual(plan.width);
        expect(plan.top + plan.baseHeight).toBeLessThanOrEqual(plan.height);
    });

    test('grows a tiny picture so the canvas meets the smallest side', () => {
        expect(planPixaiOutpaintCanvas(300, 300, {})).toEqual({ width: 512, height: 512, left: 0, top: 0, baseWidth: 512, baseHeight: 512, scale: expect.closeTo(512 / 300, 9), rescaled: true });
    });

    test('ignores negative or missing padding', () => {
        expect(planPixaiOutpaintCanvas(1024, 1024, { left: -50, top: 'x', right: null, bottom: 0 })).toEqual({ width: 1024, height: 1024, left: 0, top: 0, baseWidth: 1024, baseHeight: 1024, scale: 1, rescaled: false });
        expect(planPixaiOutpaintCanvas(1024, 1024)).toMatchObject({ width: 1024, height: 1024, baseWidth: 1024, baseHeight: 1024 });
    });
});

describe('PixAI editing: pixel helpers', () => {
    const pixel = (image, index) => [...image.data.slice(index * 4, index * 4 + 4)];

    test('the mask is pure white where painted and pure black elsewhere', () => {
        const coverage = new Uint8Array(16);
        coverage[5] = 255;
        coverage[10] = 100;
        const mask = composePixaiMask(coverage, 4, 4);
        expect(mask).toMatchObject({ width: 4, height: 4 });
        expect(pixel(mask, 5)).toEqual([255, 255, 255, 255]);
        expect(pixel(mask, 10)).toEqual([0, 0, 0, 255]);
        expect(pixel(mask, 0)).toEqual([0, 0, 0, 255]);
    });

    test('the masked image paints the masked area gray and leaves the base alone', () => {
        const coverage = new Uint8Array(16);
        coverage[5] = 200;
        const base = createPixaiImageData(4, 4, [10, 20, 30, 255]);
        const masked = composePixaiMasked(base, coverage);
        expect(pixel(masked, 5)).toEqual([128, 128, 128, 255]);
        expect(pixel(masked, 0)).toEqual([10, 20, 30, 255]);
        expect(pixel(base, 5)).toEqual([10, 20, 30, 255]);
        expect(masked.data).not.toBe(base.data);
    });

    test('an outpaint canvas is white, holds the original at the padding and masks the new area', () => {
        const base = { width: 2, height: 1, data: Uint8ClampedArray.from([1, 2, 3, 255, 4, 5, 6, 255]) };
        const out = composePixaiOutpaint(base, { left: 1, top: 1, right: 1, bottom: 0 });
        expect(out).toMatchObject({ width: 4, height: 2, left: 1, top: 1 });
        const at = (x, y) => y * 4 + x;
        expect(pixel(out.canvas, at(1, 1))).toEqual([1, 2, 3, 255]);
        expect(pixel(out.canvas, at(2, 1))).toEqual([4, 5, 6, 255]);
        expect(pixel(out.canvas, at(0, 0))).toEqual([255, 255, 255, 255]);
        expect(pixel(out.canvas, at(3, 1))).toEqual([255, 255, 255, 255]);
        expect(out.coverage).toEqual(Uint8Array.from([255, 255, 255, 255, 255, 0, 0, 255]));
        expect(pixel(out.mask, at(1, 1))).toEqual([0, 0, 0, 255]);
        expect(pixel(out.mask, at(0, 0))).toEqual([255, 255, 255, 255]);
        expect(pixel(out.masked, at(0, 0))).toEqual([128, 128, 128, 255]);
        expect(pixel(out.masked, at(2, 1))).toEqual([4, 5, 6, 255]);
        // The original is never modified.
        expect([...base.data]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
    });

    test('a brush stroke paints a round dot, leaves no gap along a fast stroke and erases', () => {
        const coverage = new Uint8Array(100);
        const box = paintPixaiMaskStroke(coverage, 10, 10, { from: { x: 5, y: 5 }, radius: 2 });
        expect(box).toEqual({ minX: 3, minY: 3, maxX: 7, maxY: 7 });
        expect(measurePixaiMask(coverage)).toEqual({ painted: 21, total: 100, fraction: 0.21 });

        const line = new Uint8Array(100);
        paintPixaiMaskStroke(line, 10, 10, { from: { x: 0, y: 5 }, to: { x: 9, y: 5 }, radius: 1 });
        expect([...line.slice(50, 60)]).toEqual(Array(10).fill(255));
        paintPixaiMaskStroke(line, 10, 10, { from: { x: 5, y: 5 }, radius: 1, erase: true });
        // A dot of radius one clears the three-by-three block around the touch point and nothing else.
        expect(line[55]).toBe(0);
        expect(line[56]).toBe(0);
        expect(line[45]).toBe(0);
        expect(line[65]).toBe(0);
        expect(line[57]).toBe(255);
        expect(line[67]).toBe(255);

        expect(paintPixaiMaskStroke(new Uint8Array(100), 10, 10, { from: { x: -5, y: -5 }, radius: 2 })).toEqual({ minX: 0, minY: 0, maxX: 2, maxY: 2 });
    });

    test('decodes the four picture types PixAI accepts and nothing else', () => {
        const decoded = decodePixaiDataUrl(pngDataUrl(848, 1280));
        expect(decoded.mime).toBe('image/png');
        expect([...decoded.bytes]).toEqual([...pngHeader(848, 1280)]);
        expect(decodePixaiDataUrl('data:image/jpg;base64,AAAA').mime).toBe('image/jpeg');
        expect(decodePixaiDataUrl('data:image/jpeg;base64,AAAA').mime).toBe('image/jpeg');
        expect(decodePixaiDataUrl('data:image/webp;base64,AAAA').mime).toBe('image/webp');
        expect(decodePixaiDataUrl('data:image/gif;base64,AAAA').mime).toBe('image/gif');
        expect(decodePixaiDataUrl('data:image/svg+xml;base64,AAAA')).toBeNull();
        expect(decodePixaiDataUrl('https://example.com/cat.png')).toBeNull();
        expect(decodePixaiDataUrl('/user/images/cat.png')).toBeNull();
        expect(decodePixaiDataUrl(null)).toBeNull();
    });

    test('reads the size from real PNG, GIF, JPEG and WebP headers', () => {
        expect(parsePixaiImageDimensions(pngHeader(848, 1280))).toEqual({ width: 848, height: 1280 });
        expect(parsePixaiImageDimensions(gifHeader(320, 200))).toEqual({ width: 320, height: 200 });
        expect(parsePixaiImageDimensions(jpegHeader(640, 480))).toEqual({ width: 640, height: 480 });
        expect(parsePixaiImageDimensions(webpLossyHeader(848, 1280))).toEqual({ width: 848, height: 1280 });
        expect(parsePixaiImageDimensions(webpExtendedHeader(1024, 768))).toEqual({ width: 1024, height: 768 });
        expect(parsePixaiImageDimensions(pngDataUrl(512, 512))).toEqual({ width: 512, height: 512 });
        expect(parsePixaiImageDimensions(bytes(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24))).toBeNull();
        expect(parsePixaiImageDimensions(bytes(1, 2, 3))).toBeNull();
        expect(parsePixaiImageDimensions('not a picture')).toBeNull();
        expect(parsePixaiImageDimensions(null)).toBeNull();
    });

    test('creates a filled image and never a zero-sized one', () => {
        expect(createPixaiImageData(2, 1, [0, 0, 0])).toEqual({ width: 2, height: 1, data: Uint8ClampedArray.from([0, 0, 0, 255, 0, 0, 0, 255]) });
        expect(createPixaiImageData(0, -3)).toMatchObject({ width: 1, height: 1 });
        expect(createPixaiImageData(1, 1).data).toEqual(Uint8ClampedArray.from([255, 255, 255, 255]));
    });
});
