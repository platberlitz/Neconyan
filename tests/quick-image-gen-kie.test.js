import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { createKieProvider } from './kie-provider.js';
import {
    buildKieImageRequest, createKieTask, getKieAspectRatio, getKieModel, KIE_CREATE_URL, KIE_DEFAULT_MODEL, KIE_MODELS,
    pollKieTask, uploadKieReference,
} from '../public/scripts/extensions/quick-image-gen/lib/kie.js';
import { HOSTED_PROVIDER_IDS, PROVIDER_OUTPUT_HOST_SUFFIXES } from '../public/scripts/extensions/quick-image-gen/lib/hosted-provider.js';
import { getProviderGenerationCapabilities, providerSupportsNegativePrompt } from '../public/scripts/extensions/quick-image-gen/lib/provider-capabilities.js';
import { materializeProviderImageSource } from '../public/scripts/extensions/quick-image-gen/lib/provider-adapters.js';
import { sanitizeReproducibleSettings } from '../public/scripts/extensions/quick-image-gen/lib/provider-contract.js';
import { createSettingsExport } from '../public/scripts/extensions/quick-image-gen/lib/settings-transfer.js';

const REF = 'https://tempfile.redpandaai.co/x/images/a.png';
const index = readFileSync(new URL('../public/scripts/extensions/quick-image-gen/index.js', import.meta.url), 'utf8');
const wait = async (_ms, signal) => signal?.throwIfAborted();
let kie;

beforeEach(async () => { kie = await createKieProvider(); });
afterEach(() => kie.close());

async function draw(options = {}) {
    const { body } = buildKieImageRequest({ prompt: 'a cat', width: 1024, height: 1024 });
    const taskId = await createKieTask({ body, apiKey: 'secret', fetchImpl: kie.fetch, signal: options.signal });
    return pollKieTask({ taskId, apiKey: 'secret', fetchImpl: kie.fetch, wait, ...options });
}

describe('Kie.ai requests', () => {
    test('sends each model only the fields it documents', () => {
        const base = { prompt: 'a cat', negative: 'fog', width: 832, height: 1216, resolution: '2K', outputFormat: 'jpeg', quality: 'high', seed: 7 };
        const input = (model, extra) => buildKieImageRequest({ ...base, model, ...extra }).body.input;
        expect(input('google/nano-banana')).toEqual({ prompt: 'a cat', aspect_ratio: '2:3', output_format: 'jpeg' });
        expect(input('nano-banana-2')).toEqual({ prompt: 'a cat', aspect_ratio: '2:3', resolution: '2K', output_format: 'jpg', image_input: [] });
        expect(input('google/imagen4')).toEqual({ prompt: 'a cat', negative_prompt: 'fog', aspect_ratio: '3:4', seed: '7' });
        expect(input('4o-image-api')).toEqual({ prompt: 'a cat', size: '2:3' });
        expect(input('gpt-image/1.5-text-to-image')).toEqual({ prompt: 'a cat', aspect_ratio: '2:3', quality: 'high' });
        expect(input('seedream/4.5-text-to-image', { quality: 'standard' })).toEqual({ prompt: 'a cat', aspect_ratio: '2:3', quality: 'basic' });
        expect(input('qwen/text-to-image')).toEqual({ prompt: 'a cat', negative_prompt: 'fog', image_size: 'portrait_4_3', output_format: 'jpeg', seed: 7 });
        expect(input('z-image')).toEqual({ prompt: 'a cat', aspect_ratio: '3:4' });
        expect(input('topaz/image-upscale', { referenceUrls: [REF] })).toEqual({ upscale_factor: '2', image_url: REF });
    });

    test('asks for one picture where a model would make several, so one task is one charge', () => {
        expect(buildKieImageRequest({ model: 'wan/2-7-image', prompt: 'a cat' }).body.input.n).toBe(1);
        expect(buildKieImageRequest({ model: 'ideogram/character', prompt: 'a cat', referenceUrls: [REF] }).body.input.num_images).toBe('1');
    });

    test('puts input images in the field of the model and enforces its limits', () => {
        const input = (model, referenceUrls, extra) => buildKieImageRequest({ model, prompt: 'a cat', referenceUrls, ...extra }).body.input;
        expect(input('nano-banana-pro', [REF]).image_input).toEqual([REF]);
        expect(input('gpt-image-2-image-to-image', [REF]).input_urls).toEqual([REF]);
        const wan = input('wan/2-7-image-pro', [REF], { resolution: '4K' });
        expect(wan).toMatchObject({ input_urls: [REF], resolution: '2K' });
        expect(wan.aspect_ratio).toBeUndefined();
        expect(() => input('google/nano-banana-edit', [])).toThrow('Nano Banana Edit needs an input image');
        expect(() => input('z-image', [REF])).toThrow('does not take reference images');
        expect(() => input('qwen2/image-edit', Array(4).fill(REF))).toThrow('takes at most 3 reference images');
    });

    test('an unknown model is refused rather than swapped for another paid one', () => {
        expect(getKieModel('')?.id).toBe(KIE_DEFAULT_MODEL);
        expect(() => buildKieImageRequest({ model: 'made/up', prompt: 'a cat' })).toThrow('Choose a Kie.ai model');
        expect(() => buildKieImageRequest({ prompt: '  ' })).toThrow('Kie.ai needs a prompt');
        expect(new Set(KIE_MODELS.map(model => model.id)).size).toBe(KIE_MODELS.length);
    });

    test('shortens prompts to the model limit and keeps Wan seeds in range', () => {
        expect(buildKieImageRequest({ model: 'z-image', prompt: 'p'.repeat(1200) }).body.input.prompt).toHaveLength(1000);
        const { body, effectiveParameters } = buildKieImageRequest({ model: 'wan/2-7-image', prompt: 'a', seed: 4294967295 });
        expect(body.input.seed).toBe(2147483647);
        expect(effectiveParameters.seed).toBe(2147483647);
        expect(getKieAspectRatio(getKieModel('grok-imagine/text-to-image'), 1000, 1050)).toBe('1:1');
    });
});

describe('Kie.ai tasks', () => {
    test('returns one or several finished pictures from one submission', async () => {
        await expect(draw()).resolves.toEqual(['https://tempfile.aiquickdraw.com/images/a.png']);
        kie.mode = 'several';
        await expect(draw()).resolves.toHaveLength(2);
        expect(kie.submissions()).toHaveLength(2);
        expect(kie.calls.every(call => call.authorization === 'Bearer secret')).toBe(true);
    });

    test.each([
        ['fail', 'Kie.ai image failed: The prompt was refused', 1],
        ['badKey', 'Kie.ai rejected the API key: You do not have access permissions', 1],
        ['httpBadKey', 'Kie.ai rejected the API key: Unauthorized', 1],
        ['noCredit', 'Your Kie.ai account does not have enough credits for this image.', 1],
        ['empty', 'Kie.ai finished without an image', 1],
        ['offsite', 'Kie.ai returned an image address outside its own image host', 1],
    ])('%s is explained and never submitted again', async (mode, message, submissions) => {
        kie.mode = mode;
        await expect(draw()).rejects.toThrow(message);
        expect(kie.submissions()).toHaveLength(submissions);
    });

    test.each(['limited', 'unknownFirst', 'dropPoll'])('%s while polling is waited out without a second submission', async mode => {
        kie.mode = mode;
        await expect(draw()).resolves.toHaveLength(1);
        expect(kie.submissions()).toHaveLength(1);
    });

    test('a lost reply to the paid request is not repeated', async () => {
        kie.mode = 'dropCreate';
        await expect(draw()).rejects.toThrow();
        expect(kie.submissions()).toHaveLength(1);
    });

    test.each(['stop', 'timeout'])('%s ends the wait at once', async kind => {
        kie.mode = 'pending';
        const controller = new AbortController();
        const reason = new DOMException(kind, kind === 'stop' ? 'AbortError' : 'TimeoutError');
        let polls = 0;
        await expect(draw({ signal: controller.signal, wait: async (_ms, signal) => {
            if (++polls === 3) controller.abort(reason);
            signal.throwIfAborted();
        } })).rejects.toBe(reason);
        expect(kie.submissions()).toHaveLength(1);
        expect(kie.calls.filter(call => call.path.includes('recordInfo'))).toHaveLength(2);
    });

    test('uploads a reference image and returns its address', async () => {
        await expect(uploadKieReference({ dataUrl: 'data:image/png;base64,AAAA', fileName: 'a.png', apiKey: 'secret', fetchImpl: kie.fetch }))
            .resolves.toBe(REF);
        expect(kie.calls[0].body).toEqual({ base64Data: 'data:image/png;base64,AAAA', uploadPath: 'images', fileName: 'a.png' });
    });
});

describe('Kie.ai in Quick Image Gen', () => {
    test('downloads only from the documented image host, without the key', async () => {
        const options = { requestUrl: KIE_CREATE_URL, headers: { Authorization: 'Bearer secret' }, fetchImpl: kie.fetch, forceFetch: true,
            allowBrowserFallback: false, allowedHostSuffixes: PROVIDER_OUTPUT_HOST_SUFFIXES.kie, credentialHostSuffixes: [], credentialOrigins: [] };
        await expect(materializeProviderImageSource('https://tempfile.aiquickdraw.com/images/a.png', options)).resolves.toMatch(/^data:image\/png/);
        expect(kie.calls[0].authorization).toBeUndefined();
        await expect(materializeProviderImageSource('https://aiquickdraw.com/a.png', options)).rejects.toThrow('untrusted host');
    });

    test('controls follow the chosen model', () => {
        expect(HOSTED_PROVIDER_IDS.has('kie')).toBe(true);
        const capabilities = kieModel => getProviderGenerationCapabilities('kie', { kieModel });
        expect(capabilities('google/nano-banana')).toMatchObject({ steps: false, seed: false, referenceImages: false });
        expect(capabilities('wan/2-7-image')).toMatchObject({ steps: false, seed: true, referenceImages: true });
        expect(providerSupportsNegativePrompt('kie', { kieModel: 'google/imagen4' })).toBe(true);
        expect(providerSupportsNegativePrompt('kie', { kieModel: 'z-image' })).toBe(false);
    });

    test('the key and reference images never leave through exports or picture details', () => {
        const settings = { provider: 'kie', kieKey: 'secret-kie-key', kieModel: 'z-image', kieRefImages: ['data:image/png;base64,AAAA'] };
        const exported = JSON.stringify(createSettingsExport({ activeSettings: settings }));
        expect(exported).toContain('z-image');
        expect(exported).not.toMatch(/secret-kie-key|AAAA/);
        expect(JSON.stringify(sanitizeReproducibleSettings(settings, 'kie'))).not.toMatch(/secret-kie-key|AAAA/);
    });

    test('is registered for keys, configurations and generation', () => {
        for (const line of ['kie: "kieKey",', 'kie: { name: "Kie.ai", needsKey: true },', 'kie: genKie,', 'bind("qig-kie-key", "kieKey");',
            'kie: ["kieKey", "kieModel", "kieResolution", "kieOutputFormat", "kieQuality", "kieRefImages"],']) expect(index).toContain(line);
        expect(index).toContain('it may still finish and be charged');
    });
});
