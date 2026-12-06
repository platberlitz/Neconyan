import { describe, expect, test } from '@jest/globals';
import { PROVIDER_OUTPUT_HOST_SUFFIXES, isTrustedProviderOutputUrl } from '../public/scripts/extensions/quick-image-gen/lib/hosted-provider.js';
import { materializeProviderImageSource } from '../public/scripts/extensions/quick-image-gen/lib/provider-adapters.js';

const NANOGPT_CREATE_URL = 'https://nano-gpt.com/api/v1/images';
const R2_URL = 'https://a1b2c3d4e5f6.r2.cloudflarestorage.com/nanogpt/images/output-1.png';
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'), character => character.charCodeAt(0));
const nanogptOutput = (fetchImpl, url = R2_URL) => materializeProviderImageSource(url, {
    requestUrl: NANOGPT_CREATE_URL,
    headers: { Authorization: 'Bearer secret' },
    fetchImpl,
    allowBrowserFallback: false,
    forceFetch: true,
    allowedHostSuffixes: PROVIDER_OUTPUT_HOST_SUFFIXES.nanogpt,
    credentialHostSuffixes: [],
    credentialOrigins: [],
});

describe('NanoGPT output hosts in Quick Image Gen', () => {
    test('downloads an image served from a Cloudflare R2 bucket without sending the key', async () => {
        const calls = [];
        const result = await nanogptOutput(async (url, init) => {
            calls.push({ url, init });
            return new Response(PNG, { headers: { 'content-type': 'image/png' } });
        });
        expect(result).toMatch(/^data:image\/png;base64,/);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe(R2_URL);
        expect(calls[0].init.headers).toEqual({});
        expect(calls[0].init.redirect).toBe('error');
    });

    test('keeps the R2 allowance inside NanoGPT only', () => {
        expect(isTrustedProviderOutputUrl('nanogpt', R2_URL, NANOGPT_CREATE_URL)).toBe(true);
        expect(PROVIDER_OUTPUT_HOST_SUFFIXES.chutes).not.toContain('r2.cloudflarestorage.com');
        expect(isTrustedProviderOutputUrl('chutes', R2_URL, 'https://image.chutes.ai/v1/images/generations')).toBe(false);
    });

    test('still rejects lookalike, insecure and unrelated output hosts', async () => {
        for (const url of [
            'https://r2.cloudflarestorage.com.evil.example/x.png',
            'https://eviltr2.cloudflarestorage.com/x.png',
            'http://a1b2c3d4e5f6.r2.cloudflarestorage.com/x.png',
            'https://user:pass@a1b2c3d4e5f6.r2.cloudflarestorage.com/x.png',
            'https://127.0.0.1/x.png',
            'https://evil.example/x.png',
        ]) {
            await expect(nanogptOutput(() => { throw new Error('fetched'); }, url)).rejects.toThrow();
        }
    });

    test('still sends the key only to the NanoGPT origin', async () => {
        const calls = [];
        await materializeProviderImageSource('https://nano-gpt.com/files/image.png', {
            requestUrl: NANOGPT_CREATE_URL,
            headers: { Authorization: 'Bearer secret' },
            fetchImpl: async (url, init) => {
                calls.push(init.headers);
                return new Response(PNG, { headers: { 'content-type': 'image/png' } });
            },
            forceFetch: true,
            allowedHostSuffixes: PROVIDER_OUTPUT_HOST_SUFFIXES.nanogpt,
        });
        expect(calls).toEqual([{ Authorization: 'Bearer secret' }]);
    });
});
