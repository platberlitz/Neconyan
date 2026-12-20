import { describe, expect, test } from '@jest/globals';
import { getProviderNegativePrompt, providerSupportsNegativePrompt } from '../public/scripts/extensions/quick-image-gen/lib/provider-capabilities.js';

describe('Quick Image Gen negative prompt support', () => {
    test('NanoGPT gets no negative prompt, because it would be drawn as part of the prompt (#1178)', () => {
        expect(providerSupportsNegativePrompt('nanogpt')).toBe(false);
        expect(getProviderNegativePrompt('nanogpt', 'blurry, watermark')).toBe('');
    });

    test('providers with a negative prompt keep it unchanged', () => {
        for (const provider of ['pixai', 'novelai', 'local', 'pollinations', 'nanobanana', '']) {
            expect(providerSupportsNegativePrompt(provider)).toBe(true);
            expect(getProviderNegativePrompt(provider, 'blurry')).toBe('blurry');
        }
    });

    test('PixAI Tsubaki 3.5 Flash drops the unsupported negative prompt', () => {
        expect(providerSupportsNegativePrompt('pixai', { pixaiModel: '2088487252071792482' })).toBe(false);
        expect(getProviderNegativePrompt('pixai', 'blurry', { pixaiModel: '2088487252071792482' })).toBe('');
        expect(providerSupportsNegativePrompt('pixai', { pixaiModel: '2084181602237314823' })).toBe(true);
        expect(getProviderNegativePrompt('pixai', 'blurry', { pixaiModel: '2084181602237314823' })).toBe('blurry');
    });
});
