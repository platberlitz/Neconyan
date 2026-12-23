import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { collectBatchResults, normalizeBatchCount } from '../public/scripts/extensions/quick-image-gen/lib/generation.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'quick-image-gen', 'index.js'), 'utf8').replace(/\r\n/g, '\n');

// Top-level declarations in index.js close with a brace in the first column.
function getDeclaration(start) {
    const from = source.indexOf(`\n${start}`);
    expect(from).toBeGreaterThanOrEqual(0);
    const end = /\n\}[;)]*\n/g;
    end.lastIndex = from + 1;
    const match = end.exec(source);
    return source.slice(from + 1, match.index + match[0].length);
}

function build(declarations, returned, dependencies = {}) {
    const code = [...declarations.map(getDeclaration), `return ${returned};`].join('\n');
    return new Function(...Object.keys(dependencies), code)(...Object.values(dependencies));
}

describe('Quick Image Gen rules shared with the Image Sandbox', () => {
    const addReference = build(['function addReferenceImageToSettings('], 'addReferenceImageToSettings', {
        MAX_IMAGE_BYTES: 100,
        NANOBANANA_MAX_REFERENCE_IMAGES: 3,
        PIXAI_CONTEXT_IMAGE_LIMITS: { maxCount: 2 },
        getInlineImageBytes: value => value.length,
        getNanoGptReferenceLimit: () => 4,
        nanoGptReferencesFitRequest: images => images.join('').length <= 20,
        normalizeProxyRefImageSetting: value => value || 'auto',
        normalizePublicHttpsImageUrl: value => (value.startsWith('https://') ? value : ''),
        supportsPixaiContextImages: model => model === 'tsubaki',
    });

    test.each([
        ['proxy', 'proxyRefImages', 15],
        ['custom', 'customApiRefImages', 15],
        ['pixai', 'pixaiRefImages', 2],
        ['nanobanana', 'nanobananaRefImages', 3],
        ['nanogpt', 'nanogptRefImages', 4],
    ])('%s keeps its own list and limit', (provider, key, limit) => {
        const settings = { provider, pixaiModel: 'tsubaki' };
        for (let index = 0; index < limit; index++) expect(addReference(settings, `i${index}`)).toBe('');
        expect(settings[key]).toHaveLength(limit);
        expect(addReference(settings, 'extra')).toContain(`Maximum ${limit} reference images`);
        expect(settings[key]).toHaveLength(limit);
        expect(settings.localRefImage).toBeUndefined();
    });

    test('a refused image leaves the settings as they were', () => {
        const large = 'x'.repeat(101);
        const custom = { provider: 'custom' };
        expect(addReference(custom, large)).toContain('25 MiB');
        expect(custom).toEqual({ provider: 'custom' });
        const nano = { provider: 'nanogpt', nanogptRefImages: ['a'] };
        expect(addReference(nano, 'x'.repeat(30))).toContain('4 MiB');
        expect(nano.nanogptRefImages).toEqual(['a']);
        expect(addReference({ provider: 'pixai', pixaiModel: 'other' }, 'a')).toContain('Tsubaki');
        expect(addReference({ provider: 'proxy', proxyRefImageMode: 'url_only' }, 'data:a')).toContain('URL-only');
    });

    test('services without a list replace the single reference image', () => {
        const settings = { provider: 'local', localRefImage: 'old' };
        expect(addReference(settings, 'new')).toBe('');
        expect(settings).toEqual({ provider: 'local', localRefImage: 'new' });
    });

    test('the model key follows the service and the local backend', () => {
        const { getProviderModelKey, getProviderModelId } = build([
            'const PROVIDER_MODEL_KEYS =', 'function getProviderModelKey(', 'function getProviderModelId(',
        ], '{ getProviderModelKey, getProviderModelId }', { PIXAI_DEFAULT_MODEL: 'default-pixai' });
        expect(getProviderModelKey('local', { localType: 'a1111' })).toBe('a1111Model');
        expect(getProviderModelKey('local', { localType: 'comfyui' })).toBe('localModel');
        expect(getProviderModelKey('stability', {})).toBeNull();
        expect(getProviderModelKey('constructor', {})).toBeNull();
        expect(getProviderModelId({ provider: 'pixai', pixaiModel: ' ' })).toBe('default-pixai');
        expect(getProviderModelId({ provider: 'pollinations' })).toBe('flux');
        expect(getProviderModelId({ provider: 'novelai', naiModel: 'nai' })).toBe('nai');
        expect(getProviderModelId({ provider: 'unknown' })).toBeNull();
    });
});

describe('a Sandbox run', () => {
    function createRunner(options = {}) {
        const provider = jest.fn(async prompt => `raw:${prompt}`);
        const finalize = jest.fn(async raw => [{ url: raw }]);
        const execute = build(['async function executeSandboxGeneration('], 'executeSandboxGeneration', {
            normalizeBatchCount,
            collectBatchResults,
            getBatchBaseSeed: settings => settings.seed,
            seedForBatchIndex: (base, index) => base + index,
            setGenerationSeedValue: (settings, seed) => { settings.seed = seed; },
            enqueueExternalGeneration: async (task, signal) => {
                signal?.throwIfAborted();
                return task({ signal });
            },
            assertExternalGenerationRun: run => run.signal?.throwIfAborted(),
            applyStyle: (prompt, settings) => (settings.style === 'none' ? prompt : `${settings.style} ${prompt}`),
            expandWildcards: value => value,
            getProviderNegativePrompt: (_provider, negative) => negative,
            generateForProvider: provider,
            finalizeGeneratedResults: finalize,
            sanitizeServerSubfolder: value => value,
            releaseTransientProviderResult: jest.fn(),
            ...options,
        });
        return { execute, provider, finalize };
    }
    const settings = Object.freeze({
        provider: 'proxy', style: 'none', seed: 5, batchCount: 3, sequentialSeeds: true,
        appendQuality: true, qualityTags: 'best', proxyChatImageIncludePersonality: true,
    });

    test('sends nothing from the open chat and attaches its pictures to none', async () => {
        const { execute, provider, finalize } = createRunner();
        await execute({ prompt: 'a [cat|dog]', negative: 'blur', settings });
        const [prompt, negative, sent, , options] = provider.mock.calls[0];
        expect(prompt).toBe('best, a [cat|dog]');
        expect(negative).toBe('blur');
        expect(sent.proxyChatImageIncludePersonality).toBe(false);
        expect(options.context).toEqual({});
        expect(finalize.mock.calls[0][4]).toMatchObject({
            context: {}, promptWasLLM: false, sourceChatId: '', sourceMessageId: '', sourceMessageSignature: '',
        });
        expect(settings.seed).toBe(5);
    });

    test('hands over every picture as it finishes, with its own seed', async () => {
        const { execute, provider } = createRunner();
        const onEntries = jest.fn();
        const progress = [];
        await expect(execute({ prompt: 'cat', settings }, { onEntries, onProgress: value => progress.push(value) }))
            .resolves.toEqual({ failures: [] });
        expect(onEntries).toHaveBeenCalledTimes(3);
        expect(provider.mock.calls.map(call => call[2].seed)).toEqual([5, 6, 7]);
        expect(progress).toEqual([0, 1, 2].map(index => ({ index, count: 3 })));
    });

    test('keeps finished pictures after a stop and after a failure', async () => {
        const controller = new AbortController();
        const stopped = createRunner();
        const onEntries = jest.fn(() => controller.abort());
        await expect(stopped.execute({ prompt: 'cat', settings }, { signal: controller.signal, onEntries }))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(onEntries).toHaveBeenCalledTimes(1);
        expect(stopped.provider).toHaveBeenCalledTimes(1);

        let call = 0;
        const { execute } = createRunner({
            generateForProvider: async () => {
                call += 1;
                if (call === 2) throw new Error('no credit');
                return 'raw';
            },
        });
        const result = await execute({ prompt: 'cat', settings });
        expect(result.failures).toHaveLength(1);
        expect(result.failures[0]).toMatchObject({ index: 1, error: expect.objectContaining({ message: 'no credit' }) });
    });
});
