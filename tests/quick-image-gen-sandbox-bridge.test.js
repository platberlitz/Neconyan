import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'quick-image-gen', 'index.js'), 'utf8').replace(/\r\n/g, '\n');

// Top-level declarations in index.js close with a brace in the first column.
function getDeclaration(start) {
    const from = source.indexOf(`\n${start}`);
    expect(from).toBeGreaterThanOrEqual(0);
    const end = source.indexOf('\n}', from + 1);
    const tail = source.slice(end + 1, source.indexOf('\n', end + 1));
    return source.slice(from + 1, end + 1) + tail;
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
